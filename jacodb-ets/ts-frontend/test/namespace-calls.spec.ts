import { describe, expect, it } from "vitest";
import { lowerProject, methodByName } from "./util";

function lowerCall(consumer: string, module = "export function present(x: unknown) { return x !== undefined; }") {
    const sources = {
        "/util.ts": module,
        "/other.ts": "export function present(x: unknown) { return x === undefined; }",
        "/consumer.ts": consumer,
    };

    const { file, diagnostics } = lowerProject(sources, "/consumer.ts");
    const statements = methodByName(file, "check").body!.cfg.blocks.flatMap((block) => block.stmts);
    const values = statements.flatMap((stmt) => stmt._ === "AssignStmt" ? [stmt.right] : []);

    return { diagnostics: diagnostics.messages, values, statements };
}

describe("module namespace function calls", () => {
    it("resolves the utility guard used by LinkedList.add", () => {
        const module = "export function isUndefined(value: unknown) { return typeof value === 'undefined'; }";
        const consumer = `
            import * as util from "./util";
            export function check(index?: number) { return util.isUndefined(index); }
        `;

        const { values, diagnostics } = lowerCall(consumer, module);
        const read = values.find((value) => value._ === "StaticFieldRef");
        const call = values.find((value) => value._ === "PtrCallExpr");

        expect(diagnostics).toEqual([]);
        expect(read?.field.name).toBe("isUndefined");
        expect(read?.field.declaringClass.declaringFile.fileName).toBe("/util.ts");
        expect(call?.method.name).toBe("isUndefined");
        expect(call?.method.declaringClass).toEqual(read?.field.declaringClass);
        expect(call?.args).toEqual([expect.objectContaining({ _: "Local", name: "index" })]);
        expect(call?.receiver).toBeUndefined();
    });

    it("selects the exported binding in each file before evaluating the arguments", () => {
        const consumer = `
            import * as util from "./util";
            import * as other from "./other";
            export function check(x?: number) { return util.present(other.present(x)); }
        `;

        const { values, diagnostics, statements } = lowerCall(consumer);
        const fields = values.filter((value) => value._ === "StaticFieldRef");
        const calls = values.filter((value) => value._ === "PtrCallExpr");
        const reads = statements.filter((stmt) => stmt._ === "AssignStmt" && stmt.right._ === "StaticFieldRef");

        expect(diagnostics).toEqual([]);
        expect(fields.map((value) => value.field.declaringClass.declaringFile.fileName)).toEqual(["/util.ts", "/other.ts"]);
        expect(calls.map((call) => call.method.declaringClass.declaringFile.fileName)).toEqual(["/other.ts", "/util.ts"]);
        expect(calls.map((call) => call.ptr)).toEqual(reads.reverse().map((stmt) => stmt._ === "AssignStmt" && stmt.left));
        expect(calls.every((call) => call.receiver === undefined)).toBe(true);
    });

    it("preserves the receiver of a shadowing parameter", () => {
        const consumer = `
            import * as util from "./util";
            export function check(util: { present(): boolean }) { return util.present(); }
        `;

        const { values, diagnostics } = lowerCall(consumer);

        expect(diagnostics).toEqual([]);
        expect(values.some((value) => value._ === "StaticFieldRef")).toBe(false);
        expect(values).toContainEqual(expect.objectContaining({ _: "PtrCallExpr", receiver: expect.anything() }));
    });

    it.each([
        ["missing export", "import * as util from './util';", "util.missing()"],
        ["type-only import", "import type * as util from './util';", "util.present(0)"],
    ])("keeps a %s unsupported", (_label, binding, expression) => {
        const consumer = `${binding} export function check() { return ${expression}; }`;

        const { values, diagnostics } = lowerCall(consumer);

        expect(diagnostics.length).toBeGreaterThan(0);
        expect(values).toContainEqual(expect.objectContaining({ _: "UnsupportedValue" }));
        expect(values.some((value) => value._ === "PtrCallExpr")).toBe(false);
    });

    it.each([
        "export function present(x = this) { return x; }",
        "export function present() { return () => this; }",
        "export function present() { return eval('this'); }",
        "export function present() { return 1; } export function set() { eval('present = () => 2'); }",
        "export function present() { return 1; } export function set() { ({ present } = replacement); }",
        "export function present() { return 1; } export function set() { present = function () { return this; }; }",
        "export function present() { return 1; } export function set() { [present] = [function () { return this; }]; }",
        "export function present() { return 1; } export function set() { for (present of [function () { return this; }]) {} }",
    ])("keeps receiver-sensitive calls unsupported for %s", (module) => {
        const consumer = `
            import * as util from "./util";
            export function check() { return util.present(); }
        `;

        const { values, diagnostics } = lowerCall(consumer, module);

        expect(diagnostics).toContainEqual(expect.stringContaining("module namespace call receiver"));
        expect(values).toContainEqual(expect.objectContaining({ _: "UnsupportedValue" }));
    });
});

describe("namespace export resolution", () => {
    it.each([
        "function present() { return 1; } export type { present };",
        "export function helper() { return 1; } export { type helper as present };",
        "function local() { return 1; } export { local as present };",
        "export { present } from './other';",
        "export const present = () => 1;",
    ])("rejects indirect or erased functions from %s", (module) => {
        const consumer = "import * as util from './util'; export function check() { return util.present(); }";

        const { values, diagnostics } = lowerCall(consumer, module);

        expect(diagnostics.length).toBeGreaterThan(0);
        expect(values).toContainEqual(expect.objectContaining({ _: "UnsupportedValue" }));
        expect(values.some((value) => value._ === "PtrCallExpr")).toBe(false);
    });

    it.each(["util?.present()", "util.present?.()"])("rejects optional access in %s", (expression) => {
        const consumer = `import * as util from './util'; export function check() { return ${expression}; }`;

        const { values, diagnostics } = lowerCall(consumer);

        expect(diagnostics.length).toBeGreaterThan(0);
        expect(values).toContainEqual(expect.objectContaining({ _: "UnsupportedValue" }));
        expect(values.some((value) => value._ === "PtrCallExpr")).toBe(false);
    });

    it("handles deep expressions without recursively walking the imported module", () => {
        const expression = Array.from({ length: 4000 }, () => "0").join(",");
        const module = `export function present() { return (${expression}, true); }`;
        const consumer = "import * as util from './util'; export function check() { return util.present(); }";

        const { values, diagnostics } = lowerCall(consumer, module);

        expect(diagnostics).toEqual([]);
        expect(values).toContainEqual(expect.objectContaining({ _: "PtrCallExpr" }));
    });
});
