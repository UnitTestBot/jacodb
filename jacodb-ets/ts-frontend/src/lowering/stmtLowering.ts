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

/**
 * Statement lowering: ts.Statement -> stmts/terminators in the CFG builder.
 *
 * Any statement kind that cannot be lowered degrades to a raw fallback stmt
 * plus a diagnostic — the frontend never fails on parseable input.
 */

import * as ts from "typescript";
import { MethodSignatureDto, UNKNOWN_CLASS_SIGNATURE, UNKNOWN_FILE_SIGNATURE } from "../dto/signatures";
import { BOOLEAN_TYPE, NUMBER_TYPE, STRING_TYPE, SYMBOL_TYPE, TypeDto, UNDEFINED_TYPE, UNKNOWN_TYPE } from "../dto/types";
import { ImmediateDto, LValueDto, LocalDto, ValueDto } from "../dto/values";
import { exportAssignmentSupport, unsupportedClassDeclarationReason } from "./astUtils";
import type { BuiltParameters } from "./astUtils";
import { Label } from "./cfg";
import { IteratorLowerer, throwRuntimeError } from "./iteratorLowering";
import { unsupportedStmt } from "./diagnostics";
import { ExprLowerer, LoweringError, arrayElementType, constant } from "./exprLowering";
import { MethodContext } from "./methodBuilder";
import { mutableCapturedLocals } from "./mutableCaptures";

/** The lowered loop variable of a for-of/for-in statement. */
interface LoopBinding {
    target: LValueDto;
    type: TypeDto;
    pattern?: ts.BindingPattern;
    patternSource?: LocalDto;
}

/** Target labels for break/continue resolution. */
interface BreakableContext {
    kind: "loop" | "switch" | "labeled-block";
    breakTarget: Label;
    continueTarget?: Label;
    labels: readonly string[];
    /** finallyScopes depth at the moment this breakable was entered. */
    finallyDepth?: number;
    /** Iterator cleanup also runs on break from this loop, but not on continue. */
    breakFinallyDepth?: number;
}

interface CatchContext {
    target: Label;
    finallyDepth: number;
}

export class StmtLowerer {
    readonly expr: ExprLowerer;
    private readonly breakables: BreakableContext[] = [];
    /** Finally blocks and iterator cleanup of enclosing statements (outermost first). */
    private readonly finallyScopes: (ts.Block | (() => void))[] = [];
    private readonly finallyExceptionTargets: Label[] = [];
    private readonly catchScopes: CatchContext[] = [];
    private readonly unsupportedForwardFunctionCaptures = new Set<ts.Statement>();
    private sharedCapturesPrepared = false;
    private pendingLabels: readonly string[] = [];

    constructor(
        private readonly m: MethodContext,
        afterSuperCall?: () => void,
    ) {
        // Nested function bodies (closures, object-literal methods) are lowered
        // with a fresh StmtLowerer over their own MethodContext.
        this.expr = new ExprLowerer(m, (nestedContext, body, emitPrologue) => {
            const nested = new StmtLowerer(nestedContext);
            emitPrologue((parameter, local) => nested.lowerParameterBinding(parameter, local));
            if (ts.isBlock(body)) {
                nested.lowerStatements(body.statements);
            } else {
                nestedContext.cfg.ret(nested.expr.lowerToImmediate(body));
            }
        }, afterSuperCall);
    }

    lowerStatements(statements: readonly ts.Statement[]): void {
        if (!this.sharedCapturesPrepared) {
            this.sharedCapturesPrepared = true;
            this.m.planSharedCaptures(mutableCapturedLocals(statements, this.m.converter));
        }

        // Function declarations are hoisted in JavaScript, but lowering materializes
        // their captured values at the creation point: hoisting unconditionally would
        // snapshot captures BEFORE the captured variables are assigned. Hoist only the
        // declarations whose values are evaluated earlier in the same statement list;
        // a reference in a deferred closure body cannot force early capture.
        const declarations = new Map<ts.Symbol, { statement: ts.Statement; index: number }[]>();
        statements.forEach((statement, index) => {
            if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) return;
            const symbol = this.m.converter.symbolOf(statement.name);
            if (symbol === undefined) return;

            const existing = declarations.get(symbol) ?? [];
            existing.push({ statement, index });
            declarations.set(symbol, existing);
        });

        const hoisted = new Set<ts.Statement>();
        if (declarations.size > 0) {
            statements.forEach((statement, index) => {
                // Collect all forward references in one traversal instead of rescanning
                // every earlier subtree separately for every later declaration.
                for (const [symbol, uses] of this.functionUses(statement, declarations)) {
                    for (const declaration of declarations.get(symbol)!) {
                        if (declaration.index <= index) continue;
                        if (uses.eager) hoisted.add(declaration.statement);
                        if (uses.deferred) this.unsupportedForwardFunctionCaptures.add(statement);
                    }
                }
            });
        }
        for (const statement of statements) {
            if (hoisted.has(statement)) {
                this.lowerStatement(statement);
            }
        }
        for (const statement of statements) {
            if (!hoisted.has(statement)) {
                this.lowerStatement(statement);
            }
        }
    }

    private functionUses(
        node: ts.Node,
        functionSymbols: ReadonlyMap<ts.Symbol, unknown>,
    ): Map<ts.Symbol, { eager: boolean; deferred: boolean }> {
        const uses = new Map<ts.Symbol, { eager: boolean; deferred: boolean }>();
        const visit = (current: ts.Node, inDeferredBody: boolean): void => {
            if (ts.isTypeNode(current)) {
                return;
            }

            if (ts.isCallExpression(current)) {
                const invokedFunction = this.immediatelyCalledFunction(current.expression);
                if (invokedFunction !== undefined) {
                    for (const argument of current.arguments) {
                        visit(argument, inDeferredBody);
                    }
                    for (const parameter of invokedFunction.parameters) {
                        visit(parameter, inDeferredBody);
                    }
                    visit(invokedFunction.body, inDeferredBody);
                    return;
                }
            }

            if (ts.isFunctionLike(current)) {
                if (current.name !== undefined && ts.isComputedPropertyName(current.name)) {
                    visit(current.name.expression, inDeferredBody);
                }
                for (const parameter of current.parameters) {
                    visit(parameter, true);
                }
                const hasRuntimeBody = ts.isFunctionDeclaration(current)
                    || ts.isFunctionExpression(current)
                    || ts.isArrowFunction(current)
                    || ts.isMethodDeclaration(current)
                    || ts.isConstructorDeclaration(current)
                    || ts.isGetAccessorDeclaration(current)
                    || ts.isSetAccessorDeclaration(current);
                if (hasRuntimeBody && current.body !== undefined) {
                    visit(current.body, true);
                }
                return;
            }

            if (ts.isIdentifier(current)) {
                const parent = current.parent;
                const isPropertyName = (ts.isPropertyAccessExpression(parent) && parent.name === current)
                    || (ts.isPropertyAssignment(parent) && parent.name === current);
                const isBindingName = (ts.isVariableDeclaration(parent)
                    || ts.isBindingElement(parent)
                    || ts.isParameter(parent)) && parent.name === current;
                const isValueReference = !isPropertyName && !isBindingName;
                if (isValueReference) {
                    const referenceSymbol = this.m.converter.symbolOf(current);
                    const isScopeFunction = referenceSymbol !== undefined && functionSymbols.has(referenceSymbol);
                    if (isScopeFunction) {
                        const referenceUses = uses.get(referenceSymbol) ?? { eager: false, deferred: false };
                        if (inDeferredBody) referenceUses.deferred = true;
                        else referenceUses.eager = true;
                        uses.set(referenceSymbol, referenceUses);
                        return;
                    }
                }
            }

            ts.forEachChild(current, (child) => visit(child, inDeferredBody));
        };

        visit(node, false);
        return uses;
    }

    private immediatelyCalledFunction(expression: ts.Expression): ts.ArrowFunction | ts.FunctionExpression | undefined {
        while (
            ts.isParenthesizedExpression(expression)
            || ts.isAsExpression(expression)
            || ts.isTypeAssertionExpression(expression)
            || ts.isNonNullExpression(expression)
            || ts.isSatisfiesExpression(expression)
        ) {
            expression = expression.expression;
        }

        return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression) ? expression : undefined;
    }

    lowerStatement(node: ts.Statement): void {
        this.m.withOrigin(node, () => {
            try {
                this.lowerStatementImpl(node);
            } catch (e) {
                if (e instanceof LoweringError) {
                    this.m.diagnostics.warn(node, `unsupported statement: ${e.message}`);
                    this.m.cfg.emit(unsupportedStmt(node));
                    return;
                }
                throw e;
            }
        });
    }

    private lowerStatementImpl(node: ts.Statement): void {
        // Contiguous labels name the same directly wrapped loop or switch.
        const labels = this.pendingLabels;
        this.pendingLabels = [];

        if (this.unsupportedForwardFunctionCaptures.has(node)) {
            throw new LoweringError("closure capturing a later function binding requires a runtime binding cell");
        }

        if (ts.isVariableStatement(node)) {
            this.lowerVariableDeclarations(node.declarationList);
            return;
        }
        if (ts.isIfStatement(node)) {
            this.lowerIf(node);
            return;
        }
        if (ts.isWhileStatement(node)) {
            this.lowerWhile(node, labels);
            return;
        }
        if (ts.isDoStatement(node)) {
            this.lowerDoWhile(node, labels);
            return;
        }
        if (ts.isForStatement(node)) {
            this.lowerFor(node, labels);
            return;
        }
        if (ts.isForOfStatement(node)) {
            this.lowerForOf(node, labels);
            return;
        }
        if (ts.isForInStatement(node)) {
            this.lowerForIn(node);
            return;
        }
        if (ts.isSwitchStatement(node)) {
            this.lowerSwitch(node, labels);
            return;
        }
        if (ts.isBreakStatement(node)) {
            this.lowerBreak(node);
            return;
        }
        if (ts.isContinueStatement(node)) {
            this.lowerContinue(node);
            return;
        }
        if (ts.isLabeledStatement(node)) {
            this.lowerLabeled(node);
            return;
        }
        if (ts.isTryStatement(node)) {
            this.lowerTry(node);
            return;
        }
        if (ts.isExpressionStatement(node)) {
            this.expr.lowerDiscarded(node.expression);
            return;
        }
        if (ts.isExportAssignment(node)) {
            switch (exportAssignmentSupport(node, this.m.checker)) {
                case "exportEquals":
                    throw new LoweringError("export = has no EtsIR default binding");
                case "computedObjectKey":
                    throw new LoweringError("export default contains a computed object key without EtsIR lowering");
                case "moduleLexicalThis":
                    throw new LoweringError("export default reads module-level lexical this");
                case "mutableClassProperty":
                    throw new LoweringError("export default reads a mutable class property without an EtsIR runtime value");
                case "unmaterializedValue":
                    throw new LoweringError(`export default ${node.expression.getText()} has no EtsIR value reference`);
                case "supported":
                    break;
            }

            const value = this.expr.lowerToImmediate(node.expression);
            this.m.cfg.emit({
                _: "AssignStmt",
                left: {
                    _: "StaticFieldRef",
                    field: {
                        declaringClass: this.m.declaringClass,
                        name: "default",
                        type: value.type,
                    },
                },
                right: value,
            });
            return;
        }
        if (ts.isReturnStatement(node)) {
            // JS evaluates the return value BEFORE finally blocks run; capture it
            // in a temp so finally-code mutations cannot change what is returned.
            let value = node.expression !== undefined ? this.expr.lowerToImmediate(node.expression) : undefined;
            if (value !== undefined && value._ === "Local" && this.finallyScopes.length > 0) {
                value = this.m.snapshotToLocal(value, value.type);
            }
            this.emitFinallies(0);
            this.m.cfg.ret(value);
            return;
        }
        if (ts.isThrowStatement(node)) {
            // An enclosing catch runs before its own finally. Only finallies
            // nested inside the selected catch run on the way to that handler.
            let value = this.expr.lowerToImmediate(node.expression);
            const catchDepth = this.catchScopes.at(-1)?.finallyDepth ?? 0;
            if (value._ === "Local" && this.finallyScopes.length > catchDepth) {
                value = this.m.snapshotToLocal(value, value.type);
            }
            this.emitFinallies(catchDepth);
            this.m.cfg.withExceptionTarget(
                this.catchScopes.at(-1)?.target,
                () => this.m.cfg.throwValue(value),
            );
            return;
        }
        if (ts.isBlock(node)) {
            this.lowerStatements(node.statements);
            return;
        }
        if (node.kind === ts.SyntaxKind.EmptyStatement) {
            return;
        }
        if (ts.isFunctionDeclaration(node)) {
            // Top-level / namespace-level functions are lowered by the scope
            // builder (fileBuilder); NESTED functions would otherwise be lost —
            // lift them onto the file's %dflt class, like closures but keeping
            // their real name (call sites resolve them as %dflt static calls).
            const parent: ts.Node | undefined = node.parent;
            const handledByScopeBuilder =
                parent !== undefined && (ts.isSourceFile(parent) || ts.isModuleBlock(parent));
            if (!handledByScopeBuilder) {
                this.lowerNestedFunction(node);
            }
            return;
        }
        const unsupportedClassReason = ts.isClassDeclaration(node)
            ? unsupportedClassDeclarationReason(node, this.m.checker)
            : undefined;
        if (unsupportedClassReason !== undefined) {
            throw new LoweringError(unsupportedClassReason);
        }

        const isDeclarationHandledOutsideBody =
            ts.isClassDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isEnumDeclaration(node) ||
            ts.isModuleDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            ts.isImportDeclaration(node) ||
            ts.isExportDeclaration(node) ||
            ts.isImportEqualsDeclaration(node);

        if (isDeclarationHandledOutsideBody) {
            // Declarations are handled at file/class level, not as body statements.
            return;
        }
        throw new LoweringError(ts.SyntaxKind[node.kind]);
    }

    // ------------------------------------------------------------------
    // Control flow
    // ------------------------------------------------------------------

    private lowerIf(node: ts.IfStatement): void {
        const cfg = this.m.cfg;
        const thenLabel = cfg.newLabel();
        const endLabel = cfg.newLabel();
        const elseLabel = node.elseStatement !== undefined ? cfg.newLabel() : endLabel;

        this.expr.lowerCondition(node.expression, thenLabel, elseLabel);
        cfg.placeLabel(thenLabel);
        this.lowerStatement(node.thenStatement);
        cfg.goto(endLabel);
        if (node.elseStatement !== undefined) {
            cfg.placeLabel(elseLabel);
            this.lowerStatement(node.elseStatement);
            cfg.goto(endLabel);
        }
        cfg.placeLabel(endLabel);
    }

    private lowerWhile(node: ts.WhileStatement, labels: readonly string[]): void {
        const cfg = this.m.cfg;
        const headLabel = cfg.newLabel();
        const bodyLabel = cfg.newLabel();
        const exitLabel = cfg.newLabel();

        cfg.placeLabel(headLabel);
        this.expr.lowerCondition(node.expression, bodyLabel, exitLabel);
        cfg.placeLabel(bodyLabel);
        this.inBreakable({ kind: "loop", breakTarget: exitLabel, continueTarget: headLabel, labels }, () => {
            this.lowerStatement(node.statement);
        });
        cfg.goto(headLabel);
        cfg.placeLabel(exitLabel);
    }

    private lowerDoWhile(node: ts.DoStatement, labels: readonly string[]): void {
        const cfg = this.m.cfg;
        const bodyLabel = cfg.newLabel();
        const condLabel = cfg.newLabel();
        const exitLabel = cfg.newLabel();

        cfg.placeLabel(bodyLabel);
        this.inBreakable({ kind: "loop", breakTarget: exitLabel, continueTarget: condLabel, labels }, () => {
            this.lowerStatement(node.statement);
        });
        cfg.placeLabel(condLabel);
        this.expr.lowerCondition(node.expression, bodyLabel, exitLabel);
        cfg.placeLabel(exitLabel);
    }

    private lowerFor(node: ts.ForStatement, labels: readonly string[]): void {
        const cfg = this.m.cfg;
        if (node.initializer !== undefined) {
            if (ts.isVariableDeclarationList(node.initializer)) {
                this.lowerVariableDeclarations(node.initializer);
            } else {
                this.expr.lowerDiscarded(node.initializer);
            }
        }
        const headLabel = cfg.newLabel();
        const bodyLabel = cfg.newLabel();
        const updateLabel = cfg.newLabel();
        const exitLabel = cfg.newLabel();

        cfg.placeLabel(headLabel);
        if (node.condition !== undefined) {
            this.expr.lowerCondition(node.condition, bodyLabel, exitLabel);
        } else {
            cfg.goto(bodyLabel);
        }
        cfg.placeLabel(bodyLabel);
        this.inBreakable({ kind: "loop", breakTarget: exitLabel, continueTarget: updateLabel, labels }, () => {
            this.lowerStatement(node.statement);
        });
        cfg.goto(updateLabel);
        cfg.placeLabel(updateLabel);
        if (node.incrementor !== undefined) {
            this.expr.lowerDiscarded(node.incrementor);
        }
        cfg.goto(headLabel);
        cfg.placeLabel(exitLabel);
    }

    /** Lower iterator reads, including Async-from-Sync value unwrapping for `for await`. */
    private lowerForOf(node: ts.ForOfStatement, labels: readonly string[]): void {
        const cfg = this.m.cfg;
        const source = this.expr.lowerToLocal(node.expression);
        const isAsync = node.awaitModifier !== undefined;
        // GetMethod may invoke a getter that reassigns the source binding.
        const iterable = isAsync ? this.m.snapshotToLocal(source, source.type) : source;
        const syncIterator = isAsync ? undefined : new IteratorLowerer(this.m, iterable);
        const asyncIterator = isAsync ? this.lowerAsyncIterator(iterable) : undefined;

        const headLabel = cfg.newLabel();
        const bodyLabel = cfg.newLabel();
        const exitLabel = cfg.newLabel();

        cfg.placeLabel(headLabel);
        const result = syncIterator?.step() ?? this.m.newTemp(UNKNOWN_TYPE);
        if (asyncIterator !== undefined) {
            const nextResult = this.m.newTemp(UNKNOWN_TYPE);
            cfg.emit({ _: "AssignStmt", left: nextResult, right: {
                _: "PtrCallExpr", ptr: asyncIterator.next, receiver: asyncIterator.iterator,
                method: unknownMethod("next"), args: [],
            } });

            const syncResult = cfg.newLabel();
            const asyncResult = cfg.newLabel();
            const resultReady = cfg.newLabel();
            cfg.branch(asyncIterator.fromSync, syncResult, asyncResult);

            cfg.placeLabel(syncResult);
            cfg.emit({ _: "AssignStmt", left: result, right: nextResult });
            cfg.goto(resultReady);

            cfg.placeLabel(asyncResult);
            cfg.emit({ _: "AssignStmt", left: result, right: { _: "AwaitExpr", arg: nextResult } });
            cfg.placeLabel(resultReady);
            this.requireIteratorObject(result);
        }

        let done: ValueDto;
        if (syncIterator !== undefined) {
            done = syncIterator.isDone();
        } else {
            const rawDone = this.expr.materialize(this.iteratorField(result, "done"));
            // IteratorComplete uses ToBoolean, including non-boolean truthy done values.
            const notDone = this.expr.materialize({ _: "UnopExpr", op: "!", arg: rawDone }, BOOLEAN_TYPE);
            done = this.expr.materialize({ _: "UnopExpr", op: "!", arg: notDone }, BOOLEAN_TYPE);
        }

        const value = asyncIterator === undefined ? undefined : this.m.newTemp(UNKNOWN_TYPE);
        if (asyncIterator !== undefined && value !== undefined) {
            const unwrap = cfg.newLabel();
            const valueReady = cfg.newLabel();
            cfg.branch(asyncIterator.fromSync, unwrap, valueReady);
            cfg.placeLabel(unwrap);
            // Async-from-Sync reads done and value before awaiting value, even when done is true.
            // Awaiting the result object would incorrectly assimilate a user-defined then method.
            cfg.emit({ _: "AssignStmt", left: value, right: this.iteratorField(result, "value") });
            cfg.emit({ _: "AssignStmt", left: value, right: { _: "AwaitExpr", arg: value } });
            cfg.placeLabel(valueReady);
        }

        // if (done == true) -> exit, else -> body
        cfg.branch(this.expr.relation("==", done, constant("true", BOOLEAN_TYPE)), exitLabel, bodyLabel);

        cfg.placeLabel(bodyLabel);
        if (syncIterator !== undefined) {
            // IteratorValue happens before the body, so a failed getter does not close the iterator.
            const value = this.m.newTemp(UNKNOWN_TYPE);
            cfg.emit({ _: "AssignStmt", left: value, right: syncIterator.valueOf(result, UNKNOWN_TYPE) });
            this.lowerLoopBodyWithClose(node, labels, headLabel, exitLabel, () => syncIterator.close(), value);
            cfg.placeLabel(exitLabel);
            return;
        }

        if (asyncIterator !== undefined && value !== undefined) {
            const asyncValue = cfg.newLabel();
            const valueReady = cfg.newLabel();
            cfg.branch(asyncIterator.fromSync, valueReady, asyncValue);
            cfg.placeLabel(asyncValue);
            cfg.emit({ _: "AssignStmt", left: value, right: this.iteratorField(result, "value") });
            cfg.placeLabel(valueReady);
        }
        if (asyncIterator !== undefined && value !== undefined) {
            this.lowerLoopBodyWithClose(node, labels, headLabel, exitLabel,
                () => this.lowerAsyncIteratorClose(asyncIterator), value);
        }
        cfg.placeLabel(exitLabel);
    }

    private lowerLoopBodyWithClose(
        node: ts.ForOfStatement,
        labels: readonly string[],
        headLabel: Label,
        exitLabel: Label,
        close: () => void,
        value: LocalDto,
    ): void {
        const cfg = this.m.cfg;
        const closeOnThrow = cfg.newLabel();
        const rethrow = cfg.newLabel();
        const outerFinallyDepth = this.finallyScopes.length;

        this.finallyScopes.push(close);
        this.finallyExceptionTargets.push(closeOnThrow);
        this.catchScopes.push({ target: closeOnThrow, finallyDepth: this.finallyScopes.length });
        try {
            cfg.withExceptionTarget(closeOnThrow, () => {
                this.emitLoopBinding(node.initializer, () => value);
                this.inBreakable({ kind: "loop", breakTarget: exitLabel, continueTarget: headLabel,
                    labels, breakFinallyDepth: outerFinallyDepth }, () => this.lowerStatement(node.statement));
            });
        } finally {
            this.catchScopes.pop();
            this.finallyScopes.pop();
            this.finallyExceptionTargets.pop();
        }

        cfg.goto(headLabel);
        cfg.placeLabel(closeOnThrow);
        const original = this.m.newTemp(UNKNOWN_TYPE);
        cfg.emit({ _: "AssignStmt", left: original, right: { _: "CaughtExceptionRef", type: UNKNOWN_TYPE } });
        // IteratorClose preserves the original throw over a cleanup failure.
        cfg.withExceptionTarget(rethrow, close);
        cfg.goto(rethrow);
        cfg.placeLabel(rethrow);
        cfg.throwValue(original);
    }

    private lowerAsyncIteratorClose(record: { iterator: LocalDto; fromSync: LocalDto }): void {
        const cfg = this.m.cfg;
        const method = this.expr.materialize(this.iteratorField(record.iterator, "return"));
        const missing = cfg.newLabel();
        const invoke = cfg.newLabel();
        const sync = cfg.newLabel();
        const async = cfg.newLabel();
        const done = cfg.newLabel();
        cfg.branch(this.expr.relation("==", method, constant("null", { _: "NullType" })), missing, invoke);

        cfg.placeLabel(missing);
        const missingSync = cfg.newLabel();
        cfg.branch(record.fromSync, missingSync, done);
        cfg.placeLabel(missingSync);
        // Async-from-Sync still returns a resolved Promise when its return is absent.
        const unused = this.m.newTemp(UNKNOWN_TYPE);
        cfg.emit({ _: "AssignStmt", left: unused, right: { _: "AwaitExpr", arg: constant("undefined", UNDEFINED_TYPE) } });
        cfg.goto(done);

        cfg.placeLabel(invoke);
        const result = this.expr.materialize({
            _: "PtrCallExpr", ptr: method, receiver: record.iterator, method: unknownMethod("return"), args: [],
        });
        cfg.branch(record.fromSync, sync, async);

        cfg.placeLabel(sync);
        // The wrapper validates the raw result and reads done before awaiting value.
        this.requireIteratorObject(result);
        this.expr.materialize(this.iteratorField(result, "done"));
        const value = this.expr.materialize(this.iteratorField(result, "value"));
        cfg.emit({ _: "AssignStmt", left: unused, right: { _: "AwaitExpr", arg: value } });
        cfg.goto(done);

        cfg.placeLabel(async);
        cfg.emit({ _: "AssignStmt", left: result, right: { _: "AwaitExpr", arg: result } });
        this.requireIteratorObject(result);
        cfg.placeLabel(done);
    }

    /** GetAsyncIterator chooses the async method first and caches the chosen iterator's next. */
    private lowerAsyncIterator(iterable: LocalDto): { iterator: LocalDto; next: LocalDto; fromSync: LocalDto } {
        const cfg = this.m.cfg;
        const method = this.iteratorMethod(iterable, "asyncIterator");
        const iterator = this.m.newTemp(UNKNOWN_TYPE);
        const fromSync = this.m.newTemp(BOOLEAN_TYPE);
        const sync = cfg.newLabel();
        const async = cfg.newLabel();
        const acquired = cfg.newLabel();
        cfg.branch(this.expr.relation("==", method, constant("null", { _: "NullType" })), sync, async);

        cfg.placeLabel(sync);
        const syncMethod = this.iteratorMethod(iterable, "iterator");
        cfg.emit({ _: "AssignStmt", left: iterator, right: {
            _: "PtrCallExpr", ptr: syncMethod, receiver: iterable, method: unknownMethod("Symbol.iterator"), args: [],
        } });
        cfg.emit({ _: "AssignStmt", left: fromSync, right: constant("true", BOOLEAN_TYPE) });
        cfg.goto(acquired);

        cfg.placeLabel(async);
        // A present non-callable async method throws at the call; it must never select the fallback.
        cfg.emit({ _: "AssignStmt", left: iterator, right: {
            _: "PtrCallExpr", ptr: method, receiver: iterable, method: unknownMethod("Symbol.asyncIterator"), args: [],
        } });
        cfg.emit({ _: "AssignStmt", left: fromSync, right: constant("false", BOOLEAN_TYPE) });
        cfg.placeLabel(acquired);
        this.requireIteratorObject(iterator);
        const next = this.expr.materialize(this.iteratorField(iterator, "next"));
        return { iterator, next, fromSync };
    }

    private iteratorMethod(iterable: LocalDto, name: "iterator" | "asyncIterator"): LocalDto {
        const key = this.expr.materialize({
            _: "StaticFieldRef",
            field: { declaringClass: { name: "Symbol", declaringFile: UNKNOWN_FILE_SIGNATURE }, name, type: SYMBOL_TYPE },
        }, SYMBOL_TYPE);
        return this.expr.materialize({ _: "PropertyRef", instance: iterable, key, type: UNKNOWN_TYPE });
    }

    private iteratorField(instance: LocalDto, name: string, type: TypeDto = UNKNOWN_TYPE): ValueDto {
        return { _: "InstanceFieldRef", instance, field: { declaringClass: UNKNOWN_CLASS_SIGNATURE, name, type } };
    }

    private requireIteratorObject(value: LocalDto): void {
        const cfg = this.m.cfg;
        const kind = this.expr.materialize({ _: "TypeOfExpr", arg: value }, STRING_TYPE);
        const object = cfg.newLabel();
        const functionCheck = cfg.newLabel();
        const valid = cfg.newLabel();
        const invalid = cfg.newLabel();
        cfg.branch(this.expr.relation("===", kind, constant("object", STRING_TYPE)), object, functionCheck);
        cfg.placeLabel(object);
        cfg.branch(this.expr.relation("===", value, constant("null", { _: "NullType" })), invalid, valid);
        cfg.placeLabel(functionCheck);
        cfg.branch(this.expr.relation("===", kind, constant("function", STRING_TYPE)), valid, invalid);
        cfg.placeLabel(invalid);
        throwRuntimeError(this.m, "TypeError", "Iterator protocol requires an object");
        cfg.placeLabel(valid);
    }

    /** EtsIR has no prototype-aware, live for-in key enumerator. */
    private lowerForIn(node: ts.ForInStatement): void {
        this.m.diagnostics.warn(node, "unsupported for-in enumeration: inherited and changing keys cannot be represented");
        this.m.cfg.emit(unsupportedStmt(node));
    }

    /**
     * Bind the loop variable inside an already placed body block.
     *
     * An unsupported binding (`for (obj.x of xs)`, `for (const [a, ...rest] of xs)`, ...)
     * must NOT escape as a LoweringError: the enclosing labels of the loop are already
     * allocated, and aborting here would leave them unplaced, which makes `finalize()`
     * fail and takes the whole file down. Degrade to a raw fallback statement instead.
     */
    private emitLoopBinding(
        initializer: ts.ForInitializer,
        right: (binding: LoopBinding) => ValueDto,
    ): void {
        try {
            const binding = this.loopBinding(initializer);
            this.m.cfg.emit({ _: "AssignStmt", left: binding.target, right: right(binding) });
            if (binding.pattern !== undefined && binding.patternSource !== undefined) {
                this.lowerBindingPattern(binding.pattern, binding.patternSource);
            }
        } catch (e) {
            if (e instanceof LoweringError) {
                this.m.diagnostics.warn(initializer, `unsupported loop binding: ${e.message}`);
                this.m.cfg.emit(unsupportedStmt(initializer));
                return;
            }
            throw e;
        }
    }

    /** The loop variable of for-of/for-in; destructuring goes through a temp + pattern. */
    private loopBinding(initializer: ts.ForInitializer): LoopBinding {
        if (ts.isVariableDeclarationList(initializer)) {
            const decl = initializer.declarations[0];
            if (decl !== undefined && ts.isIdentifier(decl.name)) {
                const type = this.m.converter.typeOfNode(decl.name);
                return {
                    target: this.m.moduleFieldForIdentifier(decl.name) ?? this.m.localForIdentifier(decl.name, type),
                    type,
                };
            }
            if (decl !== undefined) {
                const patternSource = this.m.newTemp(UNKNOWN_TYPE);
                return {
                    target: patternSource,
                    type: UNKNOWN_TYPE,
                    pattern: decl.name as ts.BindingPattern,
                    patternSource,
                };
            }
            throw new LoweringError("empty loop binding");
        }
        if (ts.isIdentifier(initializer)) {
            const type = this.m.converter.typeOfNode(initializer);
            return {
                target: this.expr.lowerLValue(initializer),
                type,
            };
        }
        throw new LoweringError("unsupported loop binding");
    }

    private lowerSwitch(node: ts.SwitchStatement, labels: readonly string[]): void {
        const cfg = this.m.cfg;
        const caseExpressions = node.caseBlock.clauses.flatMap((clause) =>
            ts.isCaseClause(clause) ? [clause.expression] : []);
        const discriminant = this.expr.lowerImmediateBefore(node.expression, caseExpressions);
        const exitLabel = cfg.newLabel();

        const clauses = node.caseBlock.clauses;
        const bodyLabels = clauses.map(() => cfg.newLabel());

        // Comparison chain (=== per case, default last).
        let defaultIndex = -1;
        clauses.forEach((clause, i) => {
            if (ts.isCaseClause(clause)) {
                const nextTest = cfg.newLabel();
                const caseValue = this.expr.lowerToImmediate(clause.expression);
                cfg.branch(this.expr.relation("===", discriminant, caseValue), bodyLabels[i], nextTest);
                cfg.placeLabel(nextTest);
            } else {
                defaultIndex = i;
            }
        });
        cfg.goto(defaultIndex >= 0 ? bodyLabels[defaultIndex] : exitLabel);

        // Bodies in source order with natural fallthrough.
        this.inBreakable({ kind: "switch", breakTarget: exitLabel, labels }, () => {
            clauses.forEach((clause, i) => {
                cfg.placeLabel(bodyLabels[i]);
                for (const statement of clause.statements) {
                    this.lowerStatement(statement);
                }
                // fallthrough to the next body (or exit) happens via placeLabel/goto below
            });
        });
        cfg.goto(exitLabel);
        cfg.placeLabel(exitLabel);
    }

    private lowerBreak(node: ts.BreakStatement): void {
        const target = this.findBreakable(node.label?.text, /* forContinue */ false);
        if (target === undefined) {
            throw new LoweringError(`break outside of a breakable context`);
        }
        // Run nested finally blocks, plus this loop's iterator cleanup when present.
        this.emitFinallies(target.breakFinallyDepth ?? target.finallyDepth ?? 0);
        this.m.cfg.goto(target.breakTarget);
    }

    private lowerContinue(node: ts.ContinueStatement): void {
        const target = this.findBreakable(node.label?.text, /* forContinue */ true);
        if (target === undefined || target.continueTarget === undefined) {
            throw new LoweringError(`continue outside of a loop`);
        }
        // Run finally blocks of try statements entered INSIDE the target loop.
        this.emitFinallies(target.finallyDepth ?? 0);
        this.m.cfg.goto(target.continueTarget);
    }

    private lowerLabeled(node: ts.LabeledStatement): void {
        const labels: string[] = [];
        let target: ts.Statement = node;
        while (ts.isLabeledStatement(target)) {
            labels.push(target.label.text);
            target = target.statement;
        }

        const targetsLoop = ts.isWhileStatement(target) || ts.isDoStatement(target)
            || ts.isForStatement(target) || ts.isForOfStatement(target) || ts.isForInStatement(target);
        const targetsSwitch = ts.isSwitchStatement(target);
        if (targetsLoop || targetsSwitch) {
            this.pendingLabels = labels;
            this.lowerStatement(target);
            return;
        }

        // Labeled block: breakable region.
        const cfg = this.m.cfg;
        const exitLabel = cfg.newLabel();
        this.inBreakable({ kind: "labeled-block", breakTarget: exitLabel, labels: [node.label.text] }, () => {
            this.lowerStatement(node.statement);
        });
        cfg.goto(exitLabel);
        cfg.placeLabel(exitLabel);
    }

    /** Lower the catch as an exceptional target of statements inside the try body. */
    private lowerTry(node: ts.TryStatement): void {
        const catchBinding = node.catchClause?.variableDeclaration?.name;
        if (catchBinding !== undefined && !ts.isIdentifier(catchBinding)) {
            ensureSupportedBindingPattern(catchBinding);
        }

        const cfg = this.m.cfg;
        const joinLabel = cfg.newLabel();
        const finallyBlock = node.finallyBlock;
        const catchClause = node.catchClause;
        const finallyExceptionLabel = finallyBlock === undefined ? undefined : cfg.newLabel();

        if (finallyBlock !== undefined && finallyExceptionLabel !== undefined) {
            this.finallyScopes.push(finallyBlock);
            this.finallyExceptionTargets.push(finallyExceptionLabel);
        }
        try {
            if (catchClause !== undefined) {
                const catchLabel = cfg.newLabel();
                this.catchScopes.push({ target: catchLabel, finallyDepth: this.finallyScopes.length });
                try {
                    cfg.withExceptionTarget(catchLabel, () => this.lowerStatement(node.tryBlock));
                } finally {
                    this.catchScopes.pop();
                }
                cfg.goto(joinLabel);

                cfg.placeLabel(catchLabel);
                const decl = catchClause.variableDeclaration;
                const lowerCatch = (): void => {
                    const bindingName = decl?.name;
                    if (decl !== undefined && bindingName !== undefined && ts.isIdentifier(bindingName)) {
                        const bindingIsReferenced = this.referencesCatchBinding(catchClause.block, bindingName);
                        if (bindingIsReferenced) {
                            const caughtType =
                                decl.type !== undefined ? this.m.converter.convertTypeNode(decl.type) : UNKNOWN_TYPE;
                            const caught = this.m.localForIdentifier(bindingName, caughtType);
                            cfg.emit({
                                _: "AssignStmt",
                                left: caught,
                                right: { _: "CaughtExceptionRef", type: caughtType },
                            });
                        }
                    } else if (bindingName !== undefined && !ts.isIdentifier(bindingName)) {
                        const caught = this.m.newTemp(UNKNOWN_TYPE);
                        cfg.emit({ _: "AssignStmt", left: caught, right: { _: "CaughtExceptionRef", type: UNKNOWN_TYPE } });
                        this.lowerBindingPattern(bindingName, caught);
                    }

                    this.lowerStatement(catchClause.block);
                };
                if (finallyExceptionLabel === undefined) lowerCatch();
                else cfg.withExceptionTarget(finallyExceptionLabel, lowerCatch);
                cfg.goto(joinLabel);
            } else {
                if (finallyExceptionLabel === undefined) {
                    this.lowerStatement(node.tryBlock);
                } else {
                    cfg.withExceptionTarget(finallyExceptionLabel, () => this.lowerStatement(node.tryBlock));
                }
                cfg.goto(joinLabel);
            }
        } finally {
            if (finallyBlock !== undefined) {
                this.finallyScopes.pop();
                this.finallyExceptionTargets.pop();
            }
        }

        if (finallyBlock !== undefined && finallyExceptionLabel !== undefined) {
            cfg.placeLabel(finallyExceptionLabel);
            const caught = this.m.newTemp(UNKNOWN_TYPE);
            cfg.emit({
                _: "AssignStmt",
                left: caught,
                right: { _: "CaughtExceptionRef", type: UNKNOWN_TYPE },
            });
            this.lowerStatement(finallyBlock);
            cfg.throwValue(caught);
        }

        // Normal (fall-through) path.
        cfg.placeLabel(joinLabel);
        if (finallyBlock !== undefined) {
            this.lowerStatement(finallyBlock);
        }
    }

    private referencesCatchBinding(block: ts.Block, name: ts.Identifier): boolean {
        const bindingSymbol = this.m.converter.symbolOf(name);
        if (bindingSymbol === undefined) {
            return referencesName(block, name.text);
        }

        let found = false;
        const visit = (node: ts.Node): void => {
            if (found || ts.isTypeNode(node)) return;
            if (ts.isIdentifier(node) && this.m.converter.symbolOf(node) === bindingSymbol) {
                found = true;
                return;
            }
            ts.forEachChild(node, visit);
        };
        visit(block);
        return found;
    }

    /**
     * Emit enclosing finally blocks and cleanup callbacks with stack depth >= `downTo`,
     * innermost first — used before abrupt exits (return/throw/break/continue).
     * While a finally body is being emitted, its own scope (and deeper ones) is
     * masked so a nested abrupt exit only re-runs the OUTER finallies.
     */
    private emitFinallies(downTo: number): void {
        for (let i = this.finallyScopes.length - 1; i >= downTo; i--) {
            const masked = this.finallyScopes.splice(i);
            const maskedTargets = this.finallyExceptionTargets.splice(i);
            const firstMaskedCatch = this.catchScopes.findIndex((scope) => scope.finallyDepth > i);
            const maskedCatches = firstMaskedCatch < 0 ? [] : this.catchScopes.splice(firstMaskedCatch);
            try {
                const outerCatch = this.catchScopes.at(-1);
                const outerFinally = this.finallyExceptionTargets.at(-1);
                const target = outerCatch !== undefined && outerCatch.finallyDepth >= i
                    ? outerCatch.target
                    : outerFinally ?? outerCatch?.target;
                this.m.cfg.withExceptionTarget(target, () => {
                    const scope = masked[0];
                    if (typeof scope === "function") scope();
                    else this.lowerStatement(scope);
                });
            } finally {
                this.finallyScopes.push(...masked);
                this.finallyExceptionTargets.push(...maskedTargets);
                this.catchScopes.push(...maskedCatches);
            }
        }
    }

    private inBreakable(context: BreakableContext, body: () => void): void {
        context.finallyDepth = this.finallyScopes.length;
        this.breakables.push(context);
        try {
            body();
        } finally {
            this.breakables.pop();
        }
    }

    private findBreakable(label: string | undefined, forContinue: boolean): BreakableContext | undefined {
        for (let i = this.breakables.length - 1; i >= 0; i--) {
            const context = this.breakables[i];
            if (label !== undefined) {
                if (context.labels.includes(label) && (!forContinue || context.kind === "loop")) {
                    return context;
                }
            } else if (!forContinue || context.kind === "loop") {
                return context;
            }
        }
        return undefined;
    }

    lowerVariableDeclarations(list: ts.VariableDeclarationList): void {
        for (const decl of list.declarations) {
            if (!ts.isIdentifier(decl.name)) {
                ensureSupportedBindingPattern(decl.name);
            }
        }

        for (const decl of list.declarations) {
            this.lowerVariableDeclaration(decl);
        }
    }

    private lowerVariableDeclaration(decl: ts.VariableDeclaration): void {
        if (!ts.isIdentifier(decl.name)) {
            // Destructuring: evaluate the initializer into a temp, then unpack.
            if (decl.initializer === undefined) {
                throw new LoweringError("destructuring declaration without initializer");
            }
            const source = this.expr.lowerToLocal(decl.initializer);
            this.lowerBindingPattern(decl.name, source);
            return;
        }
        const declaredType =
            decl.type !== undefined
                ? this.m.converter.convertTypeNode(decl.type)
                : this.m.converter.typeOfNode(decl.name);
        const local = this.m.moduleFieldForIdentifier(decl.name)
            ?? this.m.localForIdentifier(decl.name, declaredType);
        if (decl.initializer !== undefined) {
            const deferredCell = local._ === "Local"
                ? this.m.initializeDeferredSharedCapture(decl.name, local)
                : undefined;
            if (deferredCell !== undefined) {
                const value = this.expr.lowerToImmediate(decl.initializer);
                this.m.cfg.emit({ _: "AssignStmt", left: deferredCell, right: value });
                return;
            }

            const value = this.expr.lowerExpr(decl.initializer);
            this.m.cfg.emit({ _: "AssignStmt", left: local, right: value });
        }

        if (local._ === "Local") {
            const hasInitializer = decl.initializer !== undefined;
            const shared = this.m.initializeSharedCapture(decl.name, local, hasInitializer);
            const isLet = (decl.parent.flags & ts.NodeFlags.Let) !== 0;

            // A shared cell already stores undefined. A var redeclaration must not reset its value.
            if (isLet && !shared && !hasInitializer) {
                this.m.cfg.emit({ _: "AssignStmt", left: local, right: constant("undefined", UNDEFINED_TYPE) });
            }
        }
    }

    /** A function declared inside a method body -> hoisted lexical closure. */
    private lowerNestedFunction(decl: ts.FunctionDeclaration): void {
        if (decl.name === undefined || decl.body === undefined) {
            return;
        }
        const closure = this.expr.lowerFunctionDeclaration(decl);
        const binding = this.m.localForIdentifier(decl.name, closure.type);
        this.m.cfg.emit({ _: "AssignStmt", left: binding, right: closure });
    }

    // ------------------------------------------------------------------
    // Destructuring
    // ------------------------------------------------------------------

    /** Apply a parameter default and unpack its pattern before the next argument is bound. */
    lowerParameterBinding(parameter: BuiltParameters["prologueParams"][number], source: LocalDto): void {
        const initializer = parameter.initializer;
        if (initializer !== undefined) {
            this.m.withOrigin(initializer, () => this.emitDefaultValue(source, parameter.type, initializer));
        }
        if (parameter.pattern !== undefined) {
            this.lowerBindingPattern(parameter.pattern, source);
        }
    }

    /** Object bindings read properties; array bindings consume the iterator protocol. */
    private lowerBindingPattern(pattern: ts.BindingPattern, source: LocalDto): void {
        ensureSupportedBindingPattern(pattern);

        if (ts.isObjectBindingPattern(pattern)) {
            const stableSource = this.expr.materialize({
                _: "RequireObjectCoercibleExpr",
                arg: source,
                type: source.type,
            }, source.type);
            const excludedKeys: ImmediateDto[] = [];

            for (const element of pattern.elements) {
                if (element.dotDotDotToken !== undefined) {
                    if (!ts.isIdentifier(element.name)) {
                        throw new LoweringError("nested object-rest target");
                    }

                    const rest = this.expr.newEmptyObject();
                    this.m.cfg.emit({
                        _: "CopyDataPropertiesStmt",
                        target: rest,
                        source: stableSource,
                        excludedKeys,
                        throwOnNullishSource: true,
                    });
                    this.bindDestructured(element.name, rest, element.initializer);
                    continue;
                }
                if (element.propertyName !== undefined && ts.isComputedPropertyName(element.propertyName)) {
                    const key = this.expr.lowerPropertyKey(element.propertyName.expression);
                    const ref: ValueDto = {
                        _: "PropertyRef",
                        instance: stableSource,
                        key,
                        type: this.bindingType(element.name),
                    };
                    excludedKeys.push(key);
                    this.bindDestructured(element.name, ref, element.initializer);
                    continue;
                }

                const propName =
                    element.propertyName !== undefined
                        ? propertyNameText(element.propertyName)
                        : ts.isIdentifier(element.name)
                          ? element.name.text
                          : undefined;
                if (propName === undefined) {
                    throw new LoweringError("computed property in destructuring");
                }
                excludedKeys.push(constant(propName, STRING_TYPE));
                const ref: ValueDto = {
                    _: "PropertyRef",
                    instance: stableSource,
                    key: constant(propName, STRING_TYPE),
                    type: this.bindingType(element.name),
                };
                this.bindDestructured(element.name, ref, element.initializer);
            }
            return;
        }
        // Every array binding consumes the iterator, including patterns without rest and omitted elements.
        const iterator = new IteratorLowerer(this.m, source);
        for (const element of pattern.elements) {
            if (ts.isOmittedExpression(element)) {
                iterator.take(UNKNOWN_TYPE, { readValue: false });
                continue;
            }
            if (element.dotDotDotToken === undefined) {
                const value = iterator.take(this.bindingType(element.name));
                iterator.closeOnException(() => this.bindDestructured(element.name, value, element.initializer));
                continue;
            }

            const type = this.bindingType(element.name);
            const elementType = type._ === "ArrayType" ? arrayElementType(type) : UNKNOWN_TYPE;
            const rest = this.m.newTemp(type._ === "ArrayType" ? type : { _: "ArrayType", elementType, dimensions: 1 });
            this.m.cfg.emit({ _: "AssignStmt", left: rest, right: { _: "NewArrayExpr", elementType, size: constant("0", NUMBER_TYPE) } });
            const offset = this.m.newTemp(NUMBER_TYPE);
            this.m.cfg.emit({ _: "AssignStmt", left: offset, right: constant("0", NUMBER_TYPE) });
            iterator.appendTo(rest, offset, elementType);
            this.bindDestructured(element.name, rest, undefined);
        }
        iterator.close();
    }

    private bindingType(name: ts.BindingName): TypeDto {
        return ts.isIdentifier(name) ? this.m.converter.typeOfNode(name) : UNKNOWN_TYPE;
    }

    private bindDestructured(target: ts.BindingName, ref: ValueDto, defaultInit: ts.Expression | undefined): void {
        if (ts.isIdentifier(target)) {
            const type = this.m.converter.typeOfNode(target);
            const destination = this.m.moduleFieldForIdentifier(target)
                ?? this.m.localForIdentifier(target, type);
            this.m.cfg.emit({ _: "AssignStmt", left: destination, right: ref });
            if (defaultInit !== undefined) {
                this.emitDefaultValue(destination, type, defaultInit);
            }
            this.m.markParameterInitialized(target);
            return;
        }
        // Nested pattern: unpack through a temp.
        const temp = this.m.newTemp(UNKNOWN_TYPE);
        this.m.cfg.emit({ _: "AssignStmt", left: temp, right: ref });
        if (defaultInit !== undefined) {
            this.emitDefaultValue(temp, UNKNOWN_TYPE, defaultInit);
        }
        this.lowerBindingPattern(target, temp);
    }

    /** `if (target === undefined) target := <default>` */
    private emitDefaultValue(target: LValueDto, type: TypeDto, defaultInit: ts.Expression): void {
        const cfg = this.m.cfg;
        const setLabel = cfg.newLabel();
        const doneLabel = cfg.newLabel();
        const tested = target._ === "Local" ? target : this.expr.materialize(target, type);
        cfg.branch(
            this.expr.relation("===", tested, constant("undefined", UNDEFINED_TYPE)),
            setLabel,
            doneLabel,
        );
        cfg.placeLabel(setLabel);
        cfg.emit({ _: "AssignStmt", left: target, right: this.expr.lowerExpr(defaultInit) });
        cfg.goto(doneLabel);
        cfg.placeLabel(doneLabel);
    }
}

/** Reject structural patterns before emitting any source effects or CFG labels. */
export function ensureSupportedBindingPattern(pattern: ts.BindingPattern): void {
    if (ts.isArrayBindingPattern(pattern)) {
        const hasRest = pattern.elements.some((element) => ts.isBindingElement(element)
            && element.dotDotDotToken !== undefined);
        const hasNestedBinding = pattern.elements.some((element) => ts.isBindingElement(element)
            && !ts.isIdentifier(element.name));
        if (hasRest && hasNestedBinding) {
            throw new LoweringError("nested bindings in array rest are not represented with iterator semantics");
        }
    }

    for (const element of pattern.elements) {
        if (!ts.isBindingElement(element)) continue;

        if (ts.isObjectBindingPattern(pattern)) {
            if (element.dotDotDotToken !== undefined && !ts.isIdentifier(element.name)) {
                throw new LoweringError("nested object-rest target");
            }

            const propertyName = element.propertyName;
            const unsupportedPropertyName = propertyName !== undefined
                && !ts.isComputedPropertyName(propertyName)
                && propertyNameText(propertyName) === undefined;
            if (unsupportedPropertyName) {
                throw new LoweringError("computed property in destructuring");
            }
        }

        if (!ts.isIdentifier(element.name)) {
            ensureSupportedBindingPattern(element.name);
        }
    }
}

/** Whether [node] mentions the identifier [name] anywhere in its subtree. */
function referencesName(node: ts.Node, name: string): boolean {
    let found = false;
    const visit = (current: ts.Node): void => {
        if (found) return;
        if (ts.isIdentifier(current) && current.text === name) {
            found = true;
            return;
        }
        ts.forEachChild(current, visit);
    };
    visit(node);
    return found;
}

function propertyNameText(name: ts.PropertyName): string | undefined {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
        return name.text;
    }
    return undefined;
}

function unknownMethod(name: string): MethodSignatureDto {
    return {
        declaringClass: UNKNOWN_CLASS_SIGNATURE,
        name,
        parameters: [],
        returnType: UNKNOWN_TYPE,
    };
}
