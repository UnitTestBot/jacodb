import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { Modifier } from "../src/dto/constants";
import { serializeEtsFile } from "../src/serialize";
import { executeObjectIr } from "./object-runtime";
import { lower, methodByName } from "./util";

function expectNativeResult(source: string, expected: unknown): void {
    const { file, diagnostics } = lower(source);
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const native = runInNewContext(`${outputText}\nexports.value()`, { exports: {} });

    expect(diagnostics.messages).toEqual([]);
    expect(native).toBe(expected);
    expect(executeObjectIr(JSON.parse(serializeEtsFile(file)), "value")).toBe(native);
}

describe("object literal methods", () => {
    it("shares reassignments of a simple parameter across returned methods", () => {
        expectNativeResult(`
            export function value() {
                function make(count: number) {
                    return { increment() { ++count; }, read() { return count; } };
                }
                const pair = make(1);
                pair.increment();
                return pair.read();
            }
        `, 2);
    });

    it("shares a let declared without an initializer and starts it at undefined", () => {
        expectNativeResult(`
            export function value() {
                let count: number;
                const pair = { increment() { ++count; }, read() { return count; } };
                if (pair.read() !== undefined) return -1;
                count = 1;
                pair.increment();
                return pair.read();
            }
        `, 2);
    });

    it("keeps deferred self-captures live after object construction and reassignment", () => {
        expectNativeResult(`
            export function value() {
                let counter = {
                    read() { return counter.value; },
                    value: 1,
                };
                const original = counter;
                counter = { read() { return 2; }, value: 2 };
                return original.read();
            }
        `, 2);
    });

    it.each([
        ["possible TDZ access during a non-deferred initializer", `
            const counter = { read() { return counter.value; }, value: (() => counter.read())() };
            return counter.read();
        `],
        ["mutable var", `
            var count = 1;
            const pair = { increment() { ++count; }, read() { return count; } };
            pair.increment();
            return pair.read();
        `],
        ["mutable parameter in defaults", `
            function make(count: number, read = () => count) { count++; return read(); }
            return make(1);
        `],
        ["per-iteration let", `
            for (let count = 1; count < 3; count++) {
                const pair = { read() { return count; } };
                return pair.read();
            }
            return 0;
        `],
    ])("makes unsupported %s an explicit capture boundary", (_name, body) => {
        const { diagnostics } = lower(`export function value() { ${body} }`);

        expect(diagnostics.messages).toContainEqual(expect.stringContaining("requires a supported initialized lexical cell"));
    });

    it("creates a fresh own function on each evaluation of one method definition", () => {
        expectNativeResult(`
            export function value() {
                let i = 0;
                let previous: unknown;
                while (i !== 2) {
                    const current = { method() { return 1; } };
                    if (i === 1) return current.method !== previous && current.method === current.method;
                    previous = current.method;
                    ++i;
                }
                return false;
            }
        `, true);
    });

    it("calls with the selected receiver and shares reassignments with sibling methods", () => {
        expectNativeResult(`
            export function value() {
                let current = 3;
                const original = {
                    base: 2,
                    method(delta = current) {
                        current += delta;
                        return this.base * 10 + current;
                    },
                    read() { return current; },
                };
                const borrowed = { base: 5, method: original.method };
                return original.method(1) * 100 + borrowed.method() + original.read();
            }
        `, 2466);
    });

    it("evaluates computed keys in order and allows later stores and spread to overwrite methods", () => {
        expectNativeResult(`
            export function value() {
                let order = 0;
                const orderStep = (step: number) => {
                    order = order * 10 + step;
                    return "method";
                };
                const source = { method: 4 };
                const first = {
                    before: orderStep(1),
                    [orderStep(2)]() { return 5; },
                    ...source,
                    after: orderStep(3),
                };
                const second = { ...source, method() { return 8; } };
                const third = { method() { return 1; }, method: 9 };
                return order * 1000 + first.method * 100 + second.method() * 10 + third.method;
            }
        `, 123489);
    });

    it("retains async and strict metadata and defers the body", () => {
        const source = `
            export function value() {
                let executions = 0;
                const object = {
                    async method() {
                        ++executions;
                        return await 7;
                    },
                };
                return executions;
            }
        `;
        const { file } = lower(source);
        const method = file.classes.flatMap(clazz => clazz.methods).find(candidate =>
            (candidate.modifiers & Modifier.OBJECT_LITERAL_METHOD) !== 0,
        );

        expect(method).toMatchObject({ isStrictMode: true });
        expect(method!.modifiers & Modifier.ASYNC).toBe(Modifier.ASYNC);
        expect(method!.body!.cfg.blocks.flatMap(block => block.stmts)).toContainEqual(
            expect.objectContaining({ right: expect.objectContaining({ _: "AwaitExpr" }) }),
        );
        expectNativeResult(source, 0);
    });

    it.each([
        ["method() { return () => super.toString(); }", "[[HomeObject]]"],
        ["*method() { yield 1; }", "generator method"],
        ["method() { return arguments[0]; }", "arguments object"],
        ["method() { return new.target; }", "new.target"],
    ])("retains the own property and limits invocation for %s", (property, reason) => {
        const { file, diagnostics } = lower(`export function value() { return { ${property} }; }`);
        const factory = methodByName(file, "value");
        const method = file.classes.flatMap(clazz => clazz.methods).find(candidate =>
            (candidate.modifiers & Modifier.OBJECT_LITERAL_METHOD) !== 0,
        );

        expect(factory.body!.cfg.blocks.flatMap(block => block.stmts)).toContainEqual(
            expect.objectContaining({ _: "DefineDataPropertyStmt" }),
        );
        expect(method?.body?.cfg.blocks.flatMap(block => block.stmts)).toContainEqual(
            expect.objectContaining({ _: "UnsupportedStmt", kindName: "MethodDeclaration" }),
        );
        expect(diagnostics.messages).toContainEqual(expect.stringContaining(reason));
    });
});
