import * as ts from "typescript";
import type { TypeConverter } from "../types/convert";
import { isStrictMode } from "./strictMode";
import { unwrapTransparentExpression } from "./astUtils";

export interface MutableCapture {
    symbol: ts.Symbol;
    supportsSharedCell: boolean;
    initializeBeforeValue: boolean;
}

interface Binding {
    declaration: ts.VariableDeclaration | ts.ParameterDeclaration;
    identifier: ts.Identifier;
    supportsSharedCell: boolean;
    deferredInitializer?: ts.Expression;
}

interface BindingUsage extends Binding {
    captured: boolean;
    capturedBeforeInitialization: boolean;
    capturedInDeferredInitializer: boolean;
    written: boolean;
}

export function mutableCapturedLocals(
    statements: readonly ts.Statement[],
    converter: TypeConverter,
): MutableCapture[] {
    const bindings: Binding[] = [];
    const pending: ts.Node[] = [...statements];
    while (pending.length > 0) {
        const node = pending.pop()!;
        if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isTypeNode(node)) continue;

        if (ts.isVariableDeclaration(node) && isLocalVariable(node)) {
            const supportsSharedCell = ts.isIdentifier(node.name) && isBlockLexical(node);
            const initializer = node.initializer;
            const deferredInitializer = supportsSharedCell && initializer !== undefined && isDeferredInitializer(initializer)
                ? initializer
                : undefined;
            for (const identifier of bindingIdentifiers(node.name)) {
                bindings.push({ declaration: node, identifier, supportsSharedCell, deferredInitializer });
            }
        }
        ts.forEachChild(node, (child) => { pending.push(child); });
    }
    return analyzeCaptures(statements, bindings, converter);
}

export function mutableCapturedParameters(
    declaration: ts.ParameterDeclaration,
    converter: TypeConverter,
): MutableCapture[] {
    const owner = declaration.parent;
    if (!ts.isFunctionLike(owner) || !("body" in owner) || owner.body === undefined) return [];

    const hasSimpleParameters = owner.parameters.every((parameter) =>
        ts.isIdentifier(parameter.name) && parameter.initializer === undefined && parameter.dotDotDotToken === undefined,
    );
    const usesMappedArguments = !isStrictMode(owner) && hasArgumentsReference(owner.body);
    const supportsSharedCell = hasSimpleParameters && !usesMappedArguments;
    const bindings = owner.parameters.flatMap((parameter) =>
        bindingIdentifiers(parameter.name).map((identifier) => ({
            declaration: parameter, identifier, supportsSharedCell,
        })),
    );
    return analyzeCaptures([...owner.parameters, owner.body], bindings, converter, usesMappedArguments);
}

function hasArgumentsReference(root: ts.Node): boolean {
    const pending = [root];
    while (pending.length > 0) {
        const node = pending.pop()!;
        if (ts.isIdentifier(node) && node.text === "arguments") return true;
        ts.forEachChild(node, (child) => { pending.push(child); });
    }
    return false;
}

function analyzeCaptures(
    roots: readonly ts.Node[],
    declarations: readonly Binding[],
    converter: TypeConverter,
    writesThroughArguments: boolean = false,
): MutableCapture[] {
    const bindings = new Map<ts.Symbol, BindingUsage>();
    const localNames = new Set<string>();
    for (const binding of declarations) {
        const symbol = converter.symbolOf(binding.identifier);
        if (symbol === undefined) continue;

        bindings.set(symbol, {
            ...binding,
            captured: false,
            capturedBeforeInitialization: false,
            capturedInDeferredInitializer: false,
            written: writesThroughArguments,
        });
        localNames.add(binding.identifier.text);
    }
    if (bindings.size === 0) return [];

    const references = roots.map((node) => ({ node, inClosure: false }));
    while (references.length > 0) {
        const { node, inClosure } = references.pop()!;
        if (ts.isTypeNode(node)) continue;

        if (ts.isIdentifier(node) && localNames.has(node.text)) {
            const symbol = converter.symbolOf(node);
            const binding = symbol === undefined ? undefined : bindings.get(symbol);
            if (binding !== undefined) {
                if (inClosure) {
                    binding.captured = true;
                    if (node.end <= binding.declaration.end) {
                        const initializer = binding.deferredInitializer;
                        if (initializer !== undefined && node.pos >= initializer.pos) {
                            binding.capturedInDeferredInitializer = true;
                        } else {
                            binding.capturedBeforeInitialization = true;
                        }
                    }
                }
                if (!binding.written) binding.written = assignmentTarget(node);
            }
        }

        const inNestedFunction = inClosure || ts.isFunctionLike(node);
        ts.forEachChild(node, (child) => { references.push({ node: child, inClosure: inNestedFunction }); });
    }

    return [...bindings.entries()].flatMap(([symbol, binding]) => {
        const needsCell = binding.written || binding.capturedBeforeInitialization || binding.capturedInDeferredInitializer;
        if (!binding.captured || !needsCell) return [];

        const supportsSharedCell = binding.supportsSharedCell && !binding.capturedBeforeInitialization;
        return [{ symbol, supportsSharedCell, initializeBeforeValue: binding.capturedInDeferredInitializer }];
    });
}

function bindingIdentifiers(name: ts.BindingName): ts.Identifier[] {
    if (ts.isIdentifier(name)) return [name];

    return name.elements.flatMap((element) => ts.isBindingElement(element) ? bindingIdentifiers(element.name) : []);
}

function isLocalVariable(declaration: ts.VariableDeclaration): boolean {
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list)) return true;
    const statement = list.parent;
    if (!ts.isVariableStatement(statement)) return true;

    // Top-level and namespace variables use existing shared module-field storage.
    return !ts.isSourceFile(statement.parent) && !ts.isModuleBlock(statement.parent);
}

function isBlockLexical(declaration: ts.VariableDeclaration): boolean {
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list)) return false;

    const statement = list.parent;
    return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0
        && ts.isVariableStatement(statement)
        && ts.isBlock(statement.parent);
}

/** A deferred initializer can capture its own cell, but its evaluation cannot call or read any of its members. */
function isDeferredInitializer(initializer: ts.Expression): boolean {
    const value = unwrapTransparentExpression(initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isLiteralExpression(value)) return true;
    if (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword
        || value.kind === ts.SyntaxKind.NullKeyword) return true;

    if (ts.isArrayLiteralExpression(value)) {
        return value.elements.every((element) => ts.isOmittedExpression(element) || isDeferredInitializer(element));
    }
    if (ts.isObjectLiteralExpression(value)) {
        return value.properties.every((property) => {
            if (property.name === undefined || ts.isComputedPropertyName(property.name)) return false;
            if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)
                || ts.isSetAccessorDeclaration(property)) return true;

            return ts.isPropertyAssignment(property) && isDeferredInitializer(property.initializer);
        });
    }
    return false;
}

function assignmentTarget(identifier: ts.Identifier): boolean {
    let target: ts.Node = identifier;
    for (;;) {
        const parent = target.parent;
        const inPattern = (ts.isShorthandPropertyAssignment(parent) && parent.name === target)
            || (ts.isPropertyAssignment(parent) && parent.initializer === target)
            || ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent)
            || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent);
        if (ts.isParenthesizedExpression(parent) || inPattern) {
            target = parent;
            continue;
        }

        if (ts.isBinaryExpression(parent) && parent.left === target) {
            const operator = parent.operatorToken.kind;
            return operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
        }
        if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
            return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
        }
        return (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer === target;
    }
}
