/*
 *  Copyright 2022 UnitTestBot contributors (utbot.org)
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *  http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */

/** Shared AST helpers used across the lowering modules. */

import * as ts from "typescript";
import { COMPUTED_MEMBER_NAME, CONSTRUCTOR_NAME, DEFAULT_ARK_CLASS_NAME, INSTANCE_INIT_METHOD_NAME, Modifier, PATTERN_PARAMETER_PREFIX, STATIC_INIT_METHOD_NAME } from "../dto/constants";
import { DecoratorDto } from "../dto/model";
import { KnownSymbolKey, MethodParameterDto, MethodSignatureDto } from "../dto/signatures";
import { FunctionTypeDto, TypeDto, UNKNOWN_TYPE } from "../dto/types";
import type { LoweringContext } from "./methodBuilder";

export function memberName(name: ts.PropertyName | ts.BindingName | ts.EntityName): string {
    const literal = ts.isComputedPropertyName(name) ? name.expression : name;
    if (ts.isNumericLiteral(literal)) return String(Number(literal.text));
    if (ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal)) return literal.text;
    if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) {
        return name.text;
    }
    return COMPUTED_MEMBER_NAME;
}

export interface ClassMemberKey {
    name: string;
    wellKnownSymbol?: KnownSymbolKey;
}

/** Literal keys and known Symbol identities. */
export function classMemberKey(name: ts.PropertyName, checker: ts.TypeChecker): ClassMemberKey | undefined {
    if (!ts.isComputedPropertyName(name)) return { name: memberName(name) };

    const expression = name.expression;
    const isLiteral = ts.isStringLiteral(expression)
        || ts.isNoSubstitutionTemplateLiteral(expression)
        || ts.isNumericLiteral(expression);
    if (isLiteral) return literalClassMemberKey(memberName(name));

    const isNegativeNumber = ts.isPrefixUnaryExpression(expression)
        && expression.operator === ts.SyntaxKind.MinusToken
        && ts.isNumericLiteral(expression.operand);
    if (isNegativeNumber) return literalClassMemberKey(String(-Number(expression.operand.text)));

    if (ts.isMethodDeclaration(name.parent) && isNodeInspectCustom(expression, checker)) {
        return { name: "nodejs.util.inspect.custom", wellKnownSymbol: "nodeInspectCustom" };
    }

    const isIteratorAccess = ts.isPropertyAccessExpression(expression)
        && expression.name.text === "iterator"
        && ts.isIdentifier(expression.expression)
        && expression.expression.text === "Symbol";
    if (!isIteratorAccess) return undefined;

    const symbolDeclarations = resolvedSymbolOf(expression.expression, checker)?.declarations ?? [];
    const iteratorDeclarations = resolvedSymbolOf(expression.name, checker)?.declarations ?? [];
    const isLibraryDeclaration = (declaration: ts.Declaration): boolean => {
        const source = declaration.getSourceFile();
        return source.isDeclarationFile && source.hasNoDefaultLib
            && /(?:^|[/\\])lib\.es\d+(?:\.\w+)*\.d\.ts$/.test(source.fileName);
    };
    const isIntrinsic = symbolDeclarations.length > 0 && iteratorDeclarations.length > 0
        && symbolDeclarations.every(isLibraryDeclaration) && iteratorDeclarations.every(isLibraryDeclaration);
    if (!isIntrinsic) return undefined;

    return { name: "Symbol.iterator", wellKnownSymbol: "iterator" };
}

function isNodeInspectCustom(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    if (!ts.isPropertyAccessExpression(expression) || expression.questionDotToken !== undefined
        || expression.name.text !== "custom") return false;

    const inspect = expression.expression;
    try {
        if (ts.isIdentifier(inspect)) {
            const binding = checker.getSymbolAtLocation(inspect)?.declarations?.find(ts.isImportSpecifier);
            if (binding === undefined || binding.isTypeOnly) return false;
            if ((binding.propertyName ?? binding.name).text !== "inspect") return false;
            return isNodeUtilImport(binding.parent.parent, checker);
        }

        const isNamespaceAccess = ts.isPropertyAccessExpression(inspect) && inspect.questionDotToken === undefined
            && inspect.name.text === "inspect" && ts.isIdentifier(inspect.expression);
        if (!isNamespaceAccess) return false;

        const binding = checker.getSymbolAtLocation(inspect.expression)?.declarations?.find(ts.isNamespaceImport);
        return binding !== undefined && isNodeUtilImport(binding.parent, checker);
    } catch {
        return false;
    }
}

function isNodeUtilImport(clause: ts.ImportClause, checker: ts.TypeChecker): boolean {
    const declaration = clause.parent;
    if (clause.isTypeOnly || !ts.isImportDeclaration(declaration)) return false;

    const specifier = declaration.moduleSpecifier;
    if (!ts.isStringLiteral(specifier) || (specifier.text !== "node:util" && specifier.text !== "util")) return false;

    // Node itself provides this module when the project omits Node's type
    // declarations. A resolved project replacement is outside that contract.
    const moduleSymbol = checker.getSymbolAtLocation(specifier);
    if (moduleSymbol === undefined) return true;

    const moduleDeclarations = moduleSymbol.declarations ?? [];
    return moduleDeclarations.length > 0 && moduleDeclarations.every((member) => {
        const file = member.getSourceFile();
        return file.isDeclarationFile && /(?:^|[/\\])@types[/\\]node[/\\]util\.d\.ts$/.test(file.fileName);
    });
}

function literalClassMemberKey(name: string): ClassMemberKey | undefined {
    const isLifecycleName = [CONSTRUCTOR_NAME, INSTANCE_INIT_METHOD_NAME, STATIC_INIT_METHOD_NAME].includes(name);
    return isLifecycleName ? undefined : { name };
}

/** Definition semantics that prevent constructing a class value, independently of its retained method bodies. */
export function unsupportedClassDeclarationReason(decl: ts.ClassDeclaration, checker: ts.TypeChecker): string | undefined {
    const visited = new Set<ts.ClassDeclaration>();
    const reasonOf = (current: ts.ClassDeclaration): string | undefined => {
        if (visited.has(current)) return undefined;
        visited.add(current);

        const hasUnsupportedComputedMember = current.members.some((member) => {
            if (member.name === undefined || !ts.isComputedPropertyName(member.name)) return false;

            const key = classMemberKey(member.name, checker);
            if (key === undefined) return true;

            const hasAccessorCollision = current.members.some((other) => {
                if (!ts.isGetAccessorDeclaration(other) && !ts.isSetAccessorDeclaration(other)) return false;

                const otherKey = classMemberKey(other.name, checker);
                return otherKey?.name === key.name && otherKey?.wellKnownSymbol === key.wellKnownSymbol
                    && (modifiersOf(other) & Modifier.STATIC) === (modifiersOf(member) & Modifier.STATIC);
            });
            return hasAccessorCollision;
        });
        if (hasUnsupportedComputedMember) return "computed class member needs definition-time key evaluation";

        const extendsType = current.heritageClauses
            ?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
            ?.types[0];
        if (extendsType === undefined) return undefined;

        const base = classLikeDeclarationOf(extendsType.expression, checker);
        if (base === undefined || !ts.isClassDeclaration(base)) {
            return `base expression '${extendsType.expression.getText()}' has no directly resolved class declaration`;
        }
        if (base.getSourceFile().isDeclarationFile) {
            return undefined;
        }

        const baseReason = reasonOf(base);
        return baseReason === undefined ? undefined : `base class '${base.name?.getText() ?? "<anonymous>"}' is unsupported: ${baseReason}`;
    };

    return reasonOf(decl);
}

export function modifiersOf(node: ts.Node): number {
    const flags = ts.getCombinedModifierFlags(node as ts.Declaration);
    let result = 0;
    if (flags & ts.ModifierFlags.Private) result |= Modifier.PRIVATE;
    if (flags & ts.ModifierFlags.Protected) result |= Modifier.PROTECTED;
    if (flags & ts.ModifierFlags.Public) result |= Modifier.PUBLIC;
    if (flags & ts.ModifierFlags.Export) result |= Modifier.EXPORT;
    if (flags & ts.ModifierFlags.Static) result |= Modifier.STATIC;
    if (flags & ts.ModifierFlags.Abstract) result |= Modifier.ABSTRACT;
    if (flags & ts.ModifierFlags.Async) result |= Modifier.ASYNC;
    if (flags & ts.ModifierFlags.Const) result |= Modifier.CONST;
    if (flags & ts.ModifierFlags.Accessor) result |= Modifier.ACCESSOR;
    if (flags & ts.ModifierFlags.Default) result |= Modifier.DEFAULT;
    if (flags & ts.ModifierFlags.In) result |= Modifier.IN;
    if (flags & ts.ModifierFlags.Readonly) result |= Modifier.READONLY;
    if (flags & ts.ModifierFlags.Out) result |= Modifier.OUT;
    if (flags & ts.ModifierFlags.Override) result |= Modifier.OVERRIDE;
    if (flags & ts.ModifierFlags.Ambient) result |= Modifier.DECLARE;
    return result;
}

/** The simple binding whose current value an expression denotes, if any. */
export function bindingIdentifier(node: ts.Expression): ts.Identifier | undefined {
    while (
        ts.isParenthesizedExpression(node)
        || ts.isAsExpression(node)
        || ts.isTypeAssertionExpression(node)
        || ts.isNonNullExpression(node)
        || ts.isSatisfiesExpression(node)
    ) {
        node = node.expression;
    }
    return ts.isIdentifier(node) ? node : undefined;
}

/** A directly referenced project class has a runtime constructor value. */
export function classValueDeclarationOf(node: ts.Expression, checker: ts.TypeChecker): ts.ClassDeclaration | undefined {
    const identifier = bindingIdentifier(node);
    if (identifier === undefined) return undefined;

    return resolvedSymbolOf(identifier, checker)?.declarations?.find(
        (declaration): declaration is ts.ClassDeclaration =>
            ts.isClassDeclaration(declaration)
            && !declaration.getSourceFile().isDeclarationFile
            && (ts.isSourceFile(declaration.parent) || ts.isModuleBlock(declaration.parent)),
    );
}

/** Resolve a name through import aliases and shorthand-property value symbols. */
export function resolvedSymbolOf(node: ts.Node, checker: ts.TypeChecker): ts.Symbol | undefined {
    try {
        let symbol = checker.getSymbolAtLocation(node);
        const parent = node.parent;
        if (parent !== undefined && ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
            symbol = checker.getShorthandAssignmentValueSymbol(parent) ?? symbol;
        }
        if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
            return checker.getAliasedSymbol(symbol);
        }
        return symbol;
    } catch {
        return undefined;
    }
}

/** The exact class/enum receiver syntax recognized by ExprLowerer for static access. */
export function classLikeDeclarationOf(
    node: ts.Expression,
    checker: ts.TypeChecker,
): ts.ClassDeclaration | ts.EnumDeclaration | undefined {
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;

    const identifier = ts.isIdentifier(node) ? node : node.name;
    if (!ts.isIdentifier(identifier)) return undefined;

    return resolvedSymbolOf(identifier, checker)?.declarations?.find(
        (declaration): declaration is ts.ClassDeclaration | ts.EnumDeclaration =>
            ts.isClassDeclaration(declaration) || ts.isEnumDeclaration(declaration),
    );
}

/** Storage that ClassBuilder actually emits for a direct static class/enum member. */
function staticMemberStorage(
    node: ts.PropertyAccessExpression,
    checker: ts.TypeChecker,
): "field" | "method" | "unsupported" | undefined {
    const classDecl = classLikeDeclarationOf(node.expression, checker);
    if (classDecl === undefined) return undefined;
    if (!ts.isIdentifier(node.name)) return "unsupported";

    const declarations = resolvedSymbolOf(node.name, checker)?.declarations ?? [];
    const member = declarations.find((declaration) => {
        const belongsToClass = declaration.parent === classDecl;
        if (!belongsToClass) return false;

        const hasSupportedMemberKind = ts.isPropertyDeclaration(declaration)
            || ts.isMethodDeclaration(declaration)
            || ts.isEnumMember(declaration);
        if (!hasSupportedMemberKind) return false;

        return memberName(declaration.name) === node.name.text;
    });
    if (member === undefined) return "unsupported";

    if (ts.isEnumMember(member) && ts.isEnumDeclaration(classDecl)) return "field";
    if (ts.isPropertyDeclaration(member) && (modifiersOf(member) & Modifier.STATIC) !== 0) return "field";
    if (ts.isMethodDeclaration(member) && (modifiersOf(member) & Modifier.STATIC) !== 0) return "method";

    return "unsupported";
}

/** Ambient declarations, enums, and namespaces have no standalone value reference in EtsIR yet. */
function isUnmaterializedValue(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
    const symbol = resolvedSymbolOf(identifier, checker);
    const hasScopeFunctionBody = scopeFunctionImplementation(symbol) !== undefined;

    return symbol?.declarations?.some((declaration) =>
        (ts.isClassDeclaration(declaration)
            && (declaration.getSourceFile().isDeclarationFile
                || unsupportedClassDeclarationReason(declaration, checker) !== undefined))
        || (ts.isFunctionDeclaration(declaration)
            && !hasScopeFunctionBody
            && (ts.isSourceFile(declaration.parent) || ts.isModuleBlock(declaration.parent)))
        || ts.isEnumDeclaration(declaration)
        || ts.isModuleDeclaration(declaration),
    ) ?? false;
}

/** A qualified project class is a mutable object property, not the declared class's stable value. */
function usesMutableClassProperty(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    const visit = (node: ts.Node): boolean => {
        if (ts.isTypeNode(node)) return false;
        if (ts.isPropertyAccessExpression(node)) {
            const referencesProjectClass = resolvedSymbolOf(node.name, checker)?.declarations?.some(
                (declaration) => ts.isClassDeclaration(declaration) && !declaration.getSourceFile().isDeclarationFile,
            ) ?? false;
            if (referencesProjectClass) return true;
        }

        let found = false;
        ts.forEachChild(node, (child) => { found = visit(child) || found; });
        return found;
    };

    return visit(expression);
}

/** Direct calls and constructors use method/class signatures; other reads need a materialized value. */
export function usesUnmaterializedDeclarationValue(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    const visit = (node: ts.Node): boolean => {
        if (ts.isTypeNode(node)) return false;
        if (ts.isIdentifier(node)) return isUnmaterializedValue(node, checker);

        if (ts.isPropertyAccessExpression(node)) {
            const receiverClass = classLikeDeclarationOf(node.expression, checker);
            if (receiverClass !== undefined
                && ts.isClassDeclaration(receiverClass)
                && unsupportedClassDeclarationReason(receiverClass, checker) !== undefined) {
                return true;
            }
        }

        const constructedClass = ts.isNewExpression(node)
            ? classLikeDeclarationOf(node.expression, checker)
            : undefined;
        if (ts.isNewExpression(node) && constructedClass !== undefined) {
            if (ts.isClassDeclaration(constructedClass)
                && unsupportedClassDeclarationReason(constructedClass, checker) !== undefined) {
                return true;
            }

            return node.arguments?.some(visit) ?? false;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const storage = staticMemberStorage(node.expression, checker);
            if (storage !== undefined) {
                return ts.isOptionalChain(node) || storage !== "method" || (node.arguments?.some(visit) ?? false);
            }
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const directCall = ts.isCallExpression(node) && node.questionDotToken === undefined;
            const calleeNeedsValue = !(ts.isIdentifier(node.expression) && (directCall || ts.isNewExpression(node)))
                && visit(node.expression);
            return calleeNeedsValue || (node.arguments?.some(visit) ?? false);
        }
        if (ts.isPropertyAccessExpression(node)) {
            const storage = staticMemberStorage(node, checker);
            if (storage !== undefined) return ts.isOptionalChain(node) || storage !== "field";

            return visit(node.expression);
        }
        if (ts.isPropertyAssignment(node)) {
            return (ts.isComputedPropertyName(node.name) && visit(node.name.expression))
                || visit(node.initializer);
        }
        if (ts.isShorthandPropertyAssignment(node)) return visit(node.name);

        let found = false;
        ts.forEachChild(node, (child) => { found = visit(child) || found; });
        return found;
    };

    return visit(expression);
}

/** `export default` is a module statement; its lexical `this` is not `%dflt`'s synthetic receiver. */
export function usesModuleLexicalThis(expression: ts.Expression): boolean {
    const visit = (node: ts.Node): boolean => {
        if (node.kind === ts.SyntaxKind.ThisKeyword) return true;
        if (ts.isFunctionExpression(node)
            || ts.isFunctionDeclaration(node)
            || ts.isConstructorDeclaration(node)
            || ts.isClassExpression(node)) return false;
        if (ts.isMethodDeclaration(node)
            || ts.isGetAccessorDeclaration(node)
            || ts.isSetAccessorDeclaration(node)) {
            return ts.isComputedPropertyName(node.name) && visit(node.name.expression);
        }

        let found = false;
        ts.forEachChild(node, (child) => { found = visit(child) || found; });
        return found;
    };

    return visit(expression);
}

/** Computed method and setter names still lack a runtime definition. */
export function hasUnsupportedComputedObjectKey(expression: ts.Expression): boolean {
    const visit = (node: ts.Node): boolean => {
        if (ts.isObjectLiteralExpression(node)) {
            const hasComputedMethodOrSetter = node.properties.some((property) => {
                const isMethodOrSetter = ts.isMethodDeclaration(property) || ts.isSetAccessorDeclaration(property);
                return isMethodOrSetter && ts.isComputedPropertyName(property.name);
            });
            if (hasComputedMethodOrSetter) return true;
        }

        let found = false;
        ts.forEachChild(node, (child) => { found = visit(child) || found; });
        return found;
    };

    return visit(expression);
}

export type ExportAssignmentSupport =
    | "supported"
    | "exportEquals"
    | "computedObjectKey"
    | "moduleLexicalThis"
    | "mutableClassProperty"
    | "unmaterializedValue";

/** One decision for default-export metadata, storage, and statement lowering. */
export function exportAssignmentSupport(node: ts.ExportAssignment, checker: ts.TypeChecker): ExportAssignmentSupport {
    if (node.isExportEquals) return "exportEquals";
    if (hasUnsupportedComputedObjectKey(node.expression)) return "computedObjectKey";
    if (usesModuleLexicalThis(node.expression)) return "moduleLexicalThis";
    if (usesMutableClassProperty(node.expression, checker)) return "mutableClassProperty";
    if (usesUnmaterializedDeclarationValue(node.expression, checker)) return "unmaterializedValue";

    return "supported";
}

function decoratorName(expr: ts.Expression): string {
    if (ts.isCallExpression(expr)) return decoratorName(expr.expression);
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) {
        return `${decoratorName(expr.expression)}.${expr.name.text}`;
    }
    return expr.getText();
}

export function decoratorsOf(node: ts.Node): DecoratorDto[] {
    const decorators = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
    if (decorators === undefined) {
        return [];
    }
    return decorators.map((d) => {
        return { kind: decoratorName(d.expression) };
    });
}

export function parameterType(ctx: LoweringContext, p: ts.ParameterDeclaration): TypeDto {
    return p.type !== undefined ? ctx.converter.convertTypeNode(p.type) : ctx.converter.typeOfNode(p.name);
}

export interface BuiltParameters {
    parameters: MethodParameterDto[];
    prologueParams: {
        name: string;
        type: TypeDto;
        identifier?: ts.Identifier;
        pattern?: ts.BindingPattern;
        initializer?: ts.Expression;
    }[];
}

export function buildParameters(ctx: LoweringContext, decl: ts.SignatureDeclarationBase): BuiltParameters {
    const parameters: MethodParameterDto[] = [];
    const prologueParams: BuiltParameters["prologueParams"] = [];
    for (const p of decl.parameters) {
        // A TS fake `this` parameter is a type annotation, not a real parameter:
        // it must not shift ParameterRef indices or shadow the `this` local.
        if (ts.isIdentifier(p.name) && p.name.text === "this") {
            continue;
        }
        // Pattern parameters need distinct names: a shared `%pat` would make the second
        // ParameterRef overwrite the first one and duplicate the name in the signature.
        const name = ts.isIdentifier(p.name)
            ? p.name.text
            : `${PATTERN_PARAMETER_PREFIX}${parameters.length}`;
        const type = parameterType(ctx, p);
        const param: MethodParameterDto = { name, type };
        if (p.questionToken !== undefined) param.isOptional = true;
        if (p.dotDotDotToken !== undefined) param.isRest = true;
        parameters.push(param);
        prologueParams.push({
            name,
            type,
            identifier: ts.isIdentifier(p.name) ? p.name : undefined,
            pattern: ts.isObjectBindingPattern(p.name) || ts.isArrayBindingPattern(p.name) ? p.name : undefined,
            initializer: p.initializer,
        });
    }
    return { parameters, prologueParams };
}

export function returnTypeOf(ctx: LoweringContext, decl: ts.SignatureDeclarationBase): TypeDto {
    if (decl.type !== undefined) {
        return ctx.converter.convertTypeNode(decl.type);
    }
    try {
        const signature = ctx.checker.getSignatureFromDeclaration(decl as ts.SignatureDeclaration);
        if (signature !== undefined) {
            return ctx.converter.convertType(ctx.checker.getReturnTypeOfSignature(signature));
        }
    } catch {
        // fall through
    }
    return UNKNOWN_TYPE;
}

/** The original body emitted for a file/namespace function declaration. */
export function scopeFunctionImplementation(symbol: ts.Symbol | undefined): ts.FunctionDeclaration | undefined {
    const implementations = symbol?.declarations?.filter((declaration): declaration is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(declaration)
        && declaration.name !== undefined
        && declaration.body !== undefined
        && !declaration.getSourceFile().isDeclarationFile
        && (ts.isSourceFile(declaration.parent) || ts.isModuleBlock(declaration.parent)),
    );
    return implementations?.length === 1 ? implementations[0] : undefined;
}

export function scopeFunctionSignature(ctx: LoweringContext, decl: ts.FunctionDeclaration): MethodSignatureDto {
    const declaringClass: MethodSignatureDto["declaringClass"] = {
        name: DEFAULT_ARK_CLASS_NAME,
        declaringFile: ctx.fileSignatureFor(decl.getSourceFile()),
    };
    const namespace = ctx.converter.namespaceSignatureOf(decl);
    if (namespace !== undefined) declaringClass.declaringNamespace = namespace;

    return {
        declaringClass,
        name: decl.name?.text ?? "default",
        parameters: buildParameters(ctx, decl).parameters,
        returnType: returnTypeOf(ctx, decl),
    };
}

/** The declared function value, including its generic binders. */
export function scopeFunctionType(ctx: LoweringContext, decl: ts.FunctionDeclaration): FunctionTypeDto {
    const type: FunctionTypeDto = { _: "FunctionType", signature: scopeFunctionSignature(ctx, decl) };
    const typeParameters = ctx.converter.convertTypeParameters(decl.typeParameters);
    if (typeParameters !== undefined) {
        type.typeParameters = typeParameters;
    }
    return type;
}

export function unwrapTransparentExpression(node: ts.Expression): ts.Expression {
    while (
        ts.isParenthesizedExpression(node)
        || ts.isAsExpression(node)
        || ts.isTypeAssertionExpression(node)
        || ts.isNonNullExpression(node)
        || ts.isSatisfiesExpression(node)
    ) {
        node = node.expression;
    }
    return node;
}
