import * as ts from "typescript";
import type { TypeConverter } from "../types/convert";

interface LocalBinding {
    declaration: ts.VariableDeclaration;
    captured: boolean;
    capturedBeforeInitialization: boolean;
    written: boolean;
}

/** Finds local lexical bindings that must retain their identity across closure calls. */
export function mutableCapturedLocals(
    statements: readonly ts.Statement[],
    converter: TypeConverter,
): ts.Symbol[] {
    const bindings = new Map<ts.Symbol, LocalBinding>();
    const localNames = new Set<string>();
    const pending: ts.Node[] = [...statements];
    while (pending.length > 0) {
        const node = pending.pop()!;
        if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isTypeNode(node)) continue;
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && initializedBlockLet(node)) {
            const symbol = converter.symbolOf(node.name);
            if (symbol !== undefined) {
                bindings.set(symbol, {
                    declaration: node,
                    captured: false,
                    capturedBeforeInitialization: false,
                    written: false,
                });
                localNames.add(node.name.text);
            }
        }
        ts.forEachChild(node, (child) => { pending.push(child); });
    }

    if (bindings.size === 0) return [];

    const references = statements.map((node: ts.Node) => ({ node, inClosure: false }));
    while (references.length > 0) {
        const { node, inClosure } = references.pop()!;
        if (ts.isTypeNode(node)) continue;
        if (ts.isIdentifier(node) && localNames.has(node.text)) {
            const symbol = converter.symbolOf(node);
            const binding = symbol === undefined ? undefined : bindings.get(symbol);
            if (binding !== undefined) {
                if (inClosure) {
                    binding.captured = true;
                    if (node.end <= binding.declaration.end) binding.capturedBeforeInitialization = true;
                }
                if (!binding.written) binding.written = assignmentTarget(node);
            }
        }

        const inNestedFunction = inClosure || ts.isFunctionLike(node);
        ts.forEachChild(node, (child) => { references.push({ node: child, inClosure: inNestedFunction }); });
    }

    // Creating a cell before the declaration would also require modeling the TDZ.
    return [...bindings.entries()]
        .filter(([, binding]) => binding.captured && binding.written && !binding.capturedBeforeInitialization)
        .map(([symbol]) => symbol);
}

function initializedBlockLet(node: ts.VariableDeclaration): boolean {
    const list = node.parent;
    if (node.initializer === undefined || !ts.isVariableDeclarationList(list)) return false;

    const statement = list.parent;
    return (list.flags & ts.NodeFlags.Let) !== 0
        && ts.isVariableStatement(statement)
        && ts.isBlock(statement.parent);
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
