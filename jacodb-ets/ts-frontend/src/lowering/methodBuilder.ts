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

import * as ts from "typescript";
import { DEFAULT_ARK_CLASS_NAME, FORBIDDEN_LOCAL_PREFIX, TEMP_LOCAL_PREFIX } from "../dto/constants";
import { BodyDto, ClassDto, LocalDeclDto, MethodDto, SourceSpanDto } from "../dto/model";
import { ClassSignatureDto, FieldSignatureDto, FileSignatureDto } from "../dto/signatures";
import { ClassTypeDto, LexicalEnvTypeDto, TypeDto, UNDEFINED_TYPE, UNKNOWN_TYPE, VOID_TYPE } from "../dto/types";
import { ClosureFieldRefDto, LocalDto, StaticFieldRefDto, ValueDto } from "../dto/values";
import { TypeConverter } from "../types/convert";
import { scopeFunctionImplementation, scopeFunctionType } from "./astUtils";
import type { BuiltParameters } from "./astUtils";
import type { CommonJsBindings } from "./commonJs";
import { CfgBuilder } from "./cfg";
import { Diagnostics, LoweringError, syntaxKindName } from "./diagnostics";
import { mutableCapturedParameters, type MutableCapture } from "./mutableCaptures";

/**
 * Registry for anonymous methods (`%AM<n>$<method>`, closures) and anonymous
 * classes (`%AC<n>$<method>`, object literals) created while lowering bodies.
 * Methods are attached to their recorded declaring class and anonymous classes
 * to the top-level class list when the file is assembled.
 */
export interface AnonymousRegistry {
    defaultClassSignature: ClassSignatureDto;
    methods: MethodDto[];
    classes: ClassDto[];
    nextMethodId: number;
    nextClassId: number;
}

/** Shared per-file lowering context. */
export interface LoweringContext {
    checker: ts.TypeChecker;
    converter: TypeConverter;
    fileSignatureFor(sf: ts.SourceFile): FileSignatureDto;
    isDefaultLibrarySourceFile(sf: ts.SourceFile): boolean;
    diagnostics: Diagnostics;
    anonymous: AnonymousRegistry;
    buildClassExpression?: (node: ts.ClassExpression, name: string) => ClassDto;
    /** File/namespace bindings represented as static fields of the owning %dflt class. */
    moduleFields: Map<ts.Symbol, FieldSignatureDto>;
    commonJsBindings: CommonJsBindings;
}

export interface ClosureCapture {
    identifier: ts.Identifier;
    outerLocal: LocalDto;
    type: TypeDto;
    forwardedFieldName?: string;
}

/**
 * Per-method lowering state: locals table, temp counter, CFG builder.
 *
 * Prologue convention (matches ArkAnalyzer):
 *   `param_i := ParameterRef(i)` for each parameter, then `this := ThisRef(classType)`.
 */
export class MethodContext {
    readonly cfg = new CfgBuilder();
    private readonly locals = new Map<string, LocalDto>();
    private readonly symbolLocals = new Map<ts.Symbol, LocalDto>();
    private readonly capturedRefs = new Map<ts.Symbol, ClosureFieldRefDto>();
    private readonly sharedCaptures = new Map<ts.Symbol, MutableCapture>();
    private readonly localNameCounters = new Map<string, number>();
    private tempCount = 0;
    private closureEnvCount = 0;
    private readonly uninitializedParameters = new Set<ts.Symbol>();

    constructor(
        readonly ctx: LoweringContext,
        readonly declaringClass: ClassSignatureDto,
        readonly methodName: string,
        /** In static methods `this` refers to the class itself (static field access). */
        readonly isStaticMethod: boolean = false,
    ) {}

    get checker(): ts.TypeChecker {
        return this.ctx.checker;
    }

    get converter(): TypeConverter {
        return this.ctx.converter;
    }

    get diagnostics(): Diagnostics {
        return this.ctx.diagnostics;
    }

    /** Execute lowering while attributing emitted EtsIR statements to [node]. */
    withOrigin<T>(node: ts.Node, action: () => T): T {
        return this.cfg.withOrigin(this.sourceSpan(node), action);
    }

    private sourceSpan(node: ts.Node): SourceSpanDto | undefined {
        if (node.pos < 0 || node.end < 0) return undefined;
        const sourceFile = node.getSourceFile();
        const startOffset = node.getStart(sourceFile, false);
        const endOffset = node.getEnd();
        const start = sourceFile.getLineAndCharacterOfPosition(startOffset);
        const end = sourceFile.getLineAndCharacterOfPosition(endOffset);
        // The enclosing file name is already present in the file signature; repeating it in
        // every origin entry inflates the JSON, so emit it only for foreign source files.
        const fileName = this.ctx.fileSignatureFor(sourceFile).fileName;
        const span: SourceSpanDto = {
            startOffset,
            endOffset,
            startLine: start.line,
            startColumn: start.character,
            endLine: end.line,
            endColumn: end.character,
            nodeKind: syntaxKindName(node.kind),
        };
        if (fileName !== this.declaringClass.declaringFile.fileName) {
            span.fileName = fileName;
        }
        return span;
    }

    thisType(): ClassTypeDto {
        return { _: "ClassType", signature: this.declaringClass };
    }

    /**
     * Local by name, declared on first use.
     * A known (non-Unknown) type upgrades a previously recorded UnknownType.
     */
    getOrCreateLocal(name: string, type: TypeDto = UNKNOWN_TYPE): LocalDto {
        const existing = this.locals.get(name);
        if (existing !== undefined) {
            this.upgradeLocalType(existing, type);
            return existing;
        }
        const local: LocalDto = { _: "Local", name, type };
        this.locals.set(name, local);
        return local;
    }

    /** Preserve a selected value before later evaluation; private temps are already stable. */
    snapshotToLocal(value: ValueDto, type: TypeDto): LocalDto {
        if (value._ === "Local" && value.name.startsWith(TEMP_LOCAL_PREFIX)) {
            return value;
        }
        const snapshot = this.newTemp(type);
        this.cfg.emit({ _: "AssignStmt", left: snapshot, right: value });
        return snapshot;
    }

    /**
     * Resolve a source identifier to a method local by TypeScript symbol.
     *
     * Text alone is insufficient because block-scoped declarations may shadow
     * one another. The first symbol keeps the source name; later same-named
     * symbols receive deterministic `$N` suffixes.
     */
    localForIdentifier(node: ts.Identifier, type: TypeDto = UNKNOWN_TYPE): LocalDto {
        const symbol = this.symbolForIdentifier(node);
        if (symbol === undefined) {
            return this.getOrCreateLocal(node.text, type);
        }

        const existing = this.symbolLocals.get(symbol);
        if (existing !== undefined) {
            this.upgradeLocalType(existing, type);
            return existing;
        }

        const name = this.freshSourceLocalName(node.text);
        const local: LocalDto = { _: "Local", name, type };
        this.locals.set(name, local);
        this.symbolLocals.set(symbol, local);
        return local;
    }

    /** Static storage shared by the scope default method and its free functions. */
    moduleFieldForIdentifier(node: ts.Identifier): StaticFieldRefDto | undefined {
        const symbol = this.symbolForIdentifier(node);
        if (symbol === undefined) return undefined;
        let field = this.ctx.moduleFields.get(symbol);
        if (field === undefined) {
            field = this.moduleFieldFromSymbol(symbol);
            if (field !== undefined) this.ctx.moduleFields.set(symbol, field);
        }
        return field === undefined ? undefined : { _: "StaticFieldRef", field };
    }

    planSharedCaptures(captures: readonly MutableCapture[]): void {
        for (const capture of captures) this.sharedCaptures.set(capture.symbol, capture);
    }

    initializeSharedCapture(identifier: ts.Identifier, local: LocalDto, hasInitializer: boolean): boolean {
        const symbol = this.symbolForIdentifier(identifier);
        if (symbol === undefined || this.sharedCaptures.get(symbol)?.supportsSharedCell !== true) return false;

        const slotType = hasInitializer ? local.type : UNKNOWN_TYPE;
        const type: LexicalEnvTypeDto = {
            _: "LexicalEnvType",
            method: { declaringClass: this.declaringClass, name: this.methodName, parameters: [], returnType: VOID_TYPE },
            closures: [{ name: local.name, type: slotType }],
        };
        const holder = this.newClosureEnvironment(type);
        const fresh = this.newClosureEnvironment(type);

        // Reading the unassigned environment materializes a fresh cell at the binding's declaration.
        this.cfg.withOrigin(undefined, () => {
            if (!hasInitializer) {
                this.cfg.emit({
                    _: "AssignStmt",
                    left: local,
                    right: { _: "Constant", type: UNDEFINED_TYPE, value: "undefined" },
                });
            }
            this.cfg.emit({ _: "AssignStmt", left: holder, right: fresh });
        });
        this.capturedRefs.set(symbol, {
            _: "ClosureFieldRef",
            base: { name: holder.name, type },
            fieldName: local.name,
            type: slotType,
        });
        return true;
    }

    initializeDeferredSharedCapture(identifier: ts.Identifier, local: LocalDto): ClosureFieldRefDto | undefined {
        const symbol = this.symbolForIdentifier(identifier);
        if (symbol === undefined) return undefined;

        const capture = this.sharedCaptures.get(symbol);
        if (capture?.initializeBeforeValue !== true || !capture.supportsSharedCell) return undefined;

        this.initializeSharedCapture(identifier, local, /* hasInitializer */ false);
        return this.capturedRefs.get(symbol);
    }

    /** Captured slots handle reads and writes in both the declaring and lifted methods. */
    capturedRefForIdentifier(node: ts.Identifier): ClosureFieldRefDto | undefined {
        const symbol = this.symbolForIdentifier(node);
        if (symbol === undefined) return undefined;

        const captured = this.capturedRefs.get(symbol);
        if (captured === undefined && this.sharedCaptures.has(symbol)) {
            throw new LoweringError(`mutable capture of '${node.text}' requires a supported initialized lexical cell`);
        }
        return captured;
    }

    /** Preserve the original lexical-environment reference for a transitive capture. */
    captureForIdentifier(node: ts.Identifier, type: TypeDto): ClosureCapture {
        const captured = this.capturedRefForIdentifier(node);
        if (captured === undefined) {
            return { identifier: node, outerLocal: this.localForIdentifier(node, type), type };
        }
        return {
            identifier: node,
            outerLocal: this.getOrCreateLocal(captured.base.name, captured.base.type),
            type: captured.type,
            forwardedFieldName: captured.fieldName,
        };
    }

    private symbolForIdentifier(node: ts.Identifier): ts.Symbol | undefined {
        // Unresolved identifiers (for example ambient globals in malformed input)
        // yield undefined here and retain the name-based fallback. Shorthand-property
        // names are redirected to their value symbol inside `symbolOf`.
        const symbol = this.converter.symbolOf(node);
        const declaration = symbol?.declarations?.find(ts.isParameter);
        const parameterProperty = declaration !== undefined && ts.isConstructorDeclaration(declaration.parent)
            && declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.PublicKeyword
                || modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword
                || modifier.kind === ts.SyntaxKind.ReadonlyKeyword);
        if (!parameterProperty) return symbol;

        // A parameter property has separate Property and Variable symbols pointing
        // at the same parameter declaration. Constructor locals and captures use
        // the Variable symbol; the Property symbol remains class-field metadata.
        const localSymbol = this.ctx.checker.getSymbolsInScope(declaration, ts.SymbolFlags.Variable)
            .find((candidate) => candidate.declarations?.includes(declaration));
        return localSymbol ?? symbol;
    }

    /** Derive storage for an imported scope binding from its declaration. */
    private moduleFieldFromSymbol(symbol: ts.Symbol): FieldSignatureDto | undefined {
        const functionDeclaration = scopeFunctionImplementation(symbol);
        if (functionDeclaration !== undefined) {
            const type = scopeFunctionType(this.ctx, functionDeclaration);
            return {
                declaringClass: type.signature.declaringClass,
                name: type.signature.name,
                type,
            };
        }

        const identifier = symbol.declarations
            ?.map(declaredBindingIdentifier)
            .find((candidate): candidate is ts.Identifier => candidate !== undefined);
        if (identifier === undefined) return undefined;
        if (identifier.getSourceFile().isDeclarationFile) return undefined;

        let declaration: ts.Node | undefined = identifier.parent;
        while (declaration !== undefined && !ts.isVariableDeclaration(declaration)) {
            declaration = declaration.parent;
        }
        if (declaration === undefined) return undefined;
        const variableDeclaration = declaration;
        const declarationList = variableDeclaration.parent;
        if (!ts.isVariableDeclarationList(declarationList)) return undefined;
        const statement = declarationList.parent;
        const directScope = ts.isVariableStatement(statement)
            && (ts.isSourceFile(statement.parent) || ts.isModuleBlock(statement.parent));
        const functionScoped = (declarationList.flags & ts.NodeFlags.BlockScoped) === 0;
        const moduleScope = moduleScopeOf(variableDeclaration);
        const hasModuleStorage = directScope || (functionScoped && moduleScope !== undefined);
        if (!hasModuleStorage) return undefined;

        const declaringClass: ClassSignatureDto = {
            name: DEFAULT_ARK_CLASS_NAME,
            declaringFile: this.ctx.fileSignatureFor(identifier.getSourceFile()),
        };
        if (moduleScope !== undefined && ts.isModuleBlock(moduleScope) && ts.isModuleDeclaration(moduleScope.parent)) {
            const namespace = this.converter.namespaceSignatureOf(moduleScope.parent);
            if (namespace !== undefined) declaringClass.declaringNamespace = namespace;
        }
        return { declaringClass, name: identifier.text, type: this.converter.typeOfNode(identifier) };
    }

    private freshSourceLocalName(base: string): string {
        const safeBase = base.startsWith(FORBIDDEN_LOCAL_PREFIX) ? `$source$${base}` : base;
        if (!this.locals.has(safeBase)) {
            this.localNameCounters.set(safeBase, 1);
            return safeBase;
        }
        let suffix = this.localNameCounters.get(safeBase) ?? 1;
        let candidate: string;
        do {
            candidate = `${safeBase}$${suffix++}`;
        } while (this.locals.has(candidate));
        this.localNameCounters.set(safeBase, suffix);
        return candidate;
    }

    private upgradeLocalType(local: LocalDto, type: TypeDto): void {
        if (local.type._ === "UnknownType" && type._ !== "UnknownType") {
            local.type = type;
        }
    }

    /** Fresh temp local `%N`. */
    newTemp(type: TypeDto = UNKNOWN_TYPE): LocalDto {
        const name = `${TEMP_LOCAL_PREFIX}${this.tempCount++}`;
        const local: LocalDto = { _: "Local", name, type };
        this.locals.set(name, local);
        return local;
    }

    /** Reserve the lexical-environment local used implicitly by a closure value. */
    newClosureEnvironment(type: LexicalEnvTypeDto): LocalDto {
        let name: string;
        do {
            name = `%closures${this.closureEnvCount++}`;
        } while (this.locals.has(name));
        return this.getOrCreateLocal(name, type);
    }

    /** Parameter bindings are initially in the temporal dead zone, including patterns. */
    private beginParameterInitialization(parameters: BuiltParameters["prologueParams"]): void {
        const sourceParameter = parameters[0]?.identifier?.parent ?? parameters[0]?.pattern?.parent;
        if (sourceParameter !== undefined && ts.isParameter(sourceParameter)) {
            this.planSharedCaptures(mutableCapturedParameters(sourceParameter, this.converter));
        }
        const addBinding = (name: ts.BindingName): void => {
            if (ts.isIdentifier(name)) {
                const symbol = this.symbolForIdentifier(name);
                if (symbol !== undefined) this.uninitializedParameters.add(symbol);
            } else {
                for (const element of name.elements) {
                    if (ts.isBindingElement(element)) addBinding(element.name);
                }
            }
        };
        for (const parameter of parameters) {
            if (parameter.identifier !== undefined) addBinding(parameter.identifier);
            if (parameter.pattern !== undefined) addBinding(parameter.pattern);
        }
    }

    isUninitializedParameter(identifier: ts.Identifier): boolean {
        const symbol = this.symbolForIdentifier(identifier);
        return symbol !== undefined && this.uninitializedParameters.has(symbol);
    }

    markParameterInitialized(identifier: ts.Identifier): void {
        const symbol = this.symbolForIdentifier(identifier);
        if (symbol !== undefined) this.uninitializedParameters.delete(symbol);
    }

    /** Emit the standard prologue: parameter assignments, then `this := ThisRef`. */
    emitPrologue(
        parameters: BuiltParameters["prologueParams"],
        afterParameter?: (parameter: BuiltParameters["prologueParams"][number], local: LocalDto) => void,
    ): void {
        this.beginParameterInitialization(parameters);
        const earlyThis = parameters.some((parameter) => parameter.initializer !== undefined || parameter.pattern !== undefined);
        if (earlyThis) this.emitThisAssignment();
        parameters.forEach((param, index) => {
            const local = param.identifier !== undefined
                ? this.localForIdentifier(param.identifier, param.type)
                : this.getOrCreateLocal(param.name, param.type);
            this.cfg.emit({
                _: "AssignStmt",
                left: local,
                right: { _: "ParameterRef", index, type: param.type },
            });
            afterParameter?.(param, local);
            if (param.identifier !== undefined) {
                this.markParameterInitialized(param.identifier);
                this.initializeSharedCapture(param.identifier, local, /* hasInitializer */ true);
            }
        });
        this.uninitializedParameters.clear();
        if (!earlyThis) this.emitThisAssignment();
    }

    /**
     * ArkAnalyzer closure prologue: environment parameter, regular parameters,
     * captured-slot bindings, then `this := ThisRef`.
     */
    emitClosurePrologue(
        environmentName: string,
        environmentType: LexicalEnvTypeDto,
        captures: ClosureCapture[],
        parameters: BuiltParameters["prologueParams"],
        afterParameter?: (parameter: BuiltParameters["prologueParams"][number], local: LocalDto) => void,
        lexicalThis?: LocalDto,
    ): void {
        const environment = this.getOrCreateLocal(environmentName, environmentType);
        this.cfg.emit({
            _: "AssignStmt",
            left: environment,
            right: { _: "ParameterRef", index: 0, type: environmentType },
        });
        const forwardedEnvironments = new Map<string, LocalDto>();
        for (const capture of captures) {
            const symbol = this.symbolForIdentifier(capture.identifier);
            if (symbol !== undefined) {
                let base: LocalDto = environment;
                let fieldName = capture.outerLocal.name;
                if (capture.forwardedFieldName !== undefined) {
                    let forwardedEnvironment = forwardedEnvironments.get(capture.outerLocal.name);
                    if (forwardedEnvironment === undefined) {
                        forwardedEnvironment = this.getOrCreateLocal(
                            capture.outerLocal.name,
                            capture.outerLocal.type,
                        );
                        this.cfg.emit({
                            _: "AssignStmt",
                            left: forwardedEnvironment,
                            right: {
                                _: "ClosureFieldRef",
                                base: { name: environment.name, type: environment.type },
                                fieldName: capture.outerLocal.name,
                                type: capture.outerLocal.type,
                            },
                        });
                        forwardedEnvironments.set(capture.outerLocal.name, forwardedEnvironment);
                    }
                    base = forwardedEnvironment;
                    fieldName = capture.forwardedFieldName;
                }
                this.capturedRefs.set(symbol, {
                    _: "ClosureFieldRef",
                    base: { name: base.name, type: base.type },
                    fieldName,
                    type: capture.type,
                });
            }
        }
        const receiver: ClosureFieldRefDto | undefined = lexicalThis === undefined ? undefined : {
            _: "ClosureFieldRef",
            base: { name: environment.name, type: environment.type },
            fieldName: lexicalThis.name,
            type: lexicalThis.type,
        };

        this.beginParameterInitialization(parameters);
        const earlyThis = parameters.some((parameter) => parameter.initializer !== undefined || parameter.pattern !== undefined);
        if (earlyThis) this.emitThisAssignment(receiver);
        parameters.forEach((param, index) => {
            const local = param.identifier !== undefined
                ? this.localForIdentifier(param.identifier, param.type)
                : this.getOrCreateLocal(param.name, param.type);
            this.cfg.emit({
                _: "AssignStmt",
                left: local,
                right: { _: "ParameterRef", index: index + 1, type: param.type },
            });
            afterParameter?.(param, local);
            if (param.identifier !== undefined) {
                this.markParameterInitialized(param.identifier);
                this.initializeSharedCapture(param.identifier, local, /* hasInitializer */ true);
            }
        });
        this.uninitializedParameters.clear();
        if (!earlyThis) this.emitThisAssignment(receiver);
    }

    private emitThisAssignment(receiver?: ClosureFieldRefDto): void {
        const thisType = this.thisType();
        const thisLocal = this.getOrCreateLocal("this", thisType);
        this.cfg.emit({
            _: "AssignStmt",
            left: thisLocal,
            right: receiver ?? { _: "ThisRef", type: thisType },
        });
    }

    build(): BodyDto {
        const { cfg, stmtOrigins } = this.cfg.finalize();
        const locals: LocalDeclDto[] = [...this.locals.values()].map((l) => ({
            name: l.name,
            type: l.type,
        }));
        return stmtOrigins.length === 0 ? { locals, cfg } : { locals, cfg, stmtOrigins };
    }
}

function declaredBindingIdentifier(declaration: ts.Declaration): ts.Identifier | undefined {
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) return declaration.name;
    if (ts.isBindingElement(declaration) && ts.isIdentifier(declaration.name)) return declaration.name;
    return undefined;
}

function moduleScopeOf(node: ts.Node): ts.SourceFile | ts.ModuleBlock | undefined {
    for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
        if (ts.isSourceFile(current) || ts.isModuleBlock(current)) return current;
        const isFunctionBoundary = ts.isFunctionDeclaration(current)
            || ts.isFunctionExpression(current)
            || ts.isArrowFunction(current)
            || ts.isMethodDeclaration(current)
            || ts.isConstructorDeclaration(current)
            || ts.isGetAccessorDeclaration(current)
            || ts.isSetAccessorDeclaration(current)
            || ts.isClassStaticBlockDeclaration(current);
        if (isFunctionBoundary) return undefined;
    }
    return undefined;
}
