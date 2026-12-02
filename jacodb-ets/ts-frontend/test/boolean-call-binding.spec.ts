import { describe, expect, it } from "vitest";
import { lower, lowerProject, methodByName, singleBlockStmts } from "./util";

describe("Boolean call binding", () => {
    it.each([
        ["missing", "Boolean()", { _: "Constant", value: "undefined" }],
        ["value", "Boolean(number)", { _: "Local", name: "number" }],
        ["parentheses", "(Boolean)(number)", { _: "Local", name: "number" }],
    ])("uses intrinsic truthiness for %s", (_name, call, firstOperand) => {
        const { file, diagnostics } = lower(`
            export function convert(number: number) { return ${call}; }
        `);
        const statements = singleBlockStmts(methodByName(file, "convert"));
        const negations = statements
            .filter(stmt => stmt._ === "AssignStmt" && stmt.right._ === "UnopExpr")
            .map(stmt => stmt._ === "AssignStmt" ? stmt.right : undefined);

        expect(diagnostics.messages).toEqual([]);
        expect(negations).toMatchObject([
            { _: "UnopExpr", op: "!", arg: firstOperand },
            { _: "UnopExpr", op: "!", arg: { _: "Local" } },
        ]);
    });

    it.each([
        ["extra arguments", "Boolean(first(), extra())"],
        ["fixed spreads", "Boolean(...[first(), extra()] as const)"],
    ])("evaluates %s before converting the first argument", (_name, expression) => {
        const { file, diagnostics } = lower(`
            export function convert(first: () => number, extra: () => number) {
                return ${expression};
            }
        `);
        const statements = singleBlockStmts(methodByName(file, "convert"));
        const operands = statements
            .filter(stmt => stmt._ === "AssignStmt" && stmt.right._ === "PtrCallExpr")
            .map(stmt => stmt._ === "AssignStmt" ? stmt.right : undefined);
        const firstNegationIndex = statements.findIndex(stmt => stmt._ === "AssignStmt" && stmt.right._ === "UnopExpr");
        const lastCallIndex = statements.findLastIndex(stmt => stmt._ === "AssignStmt" && stmt.right._ === "PtrCallExpr");

        expect(diagnostics.messages).toEqual([]);
        expect(operands).toMatchObject([{ method: { name: "first" } }, { method: { name: "extra" } }]);
        expect(firstNegationIndex).toBeGreaterThan(lastCallIndex);
    });

    it("preserves evaluation of an unsupported spread argument", () => {
        const { file, diagnostics } = lower(`
            export function convert(collect: () => number[]) { return Boolean(...collect()); }
        `);
        const statements = singleBlockStmts(methodByName(file, "convert"));
        const call = statements.findIndex(stmt => stmt._ === "AssignStmt" && stmt.right._ === "PtrCallExpr");
        const unsupported = statements.findIndex(stmt => stmt._ === "AssignStmt" && stmt.right._ === "UnsupportedValue");

        expect(diagnostics.messages).toContainEqual(expect.stringContaining("spread argument has no statically known length"));
        expect(call).toBeGreaterThanOrEqual(0);
        expect(unsupported).toBeGreaterThan(call);
    });

    it("keeps property-selected Boolean on the ordinary receiver path", () => {
        const { file, diagnostics } = lower(`
            export function convert(receiver: { Boolean: (value: number) => number }) {
                return receiver.Boolean(0);
            }
        `);

        expect(diagnostics.messages).toEqual([]);
        expect(singleBlockStmts(methodByName(file, "convert"))).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({ _: "PtrCallExpr", receiver: expect.anything() }),
        }));
    });

    it("leaves local and imported Boolean calls on their ordinary callable path", () => {
        const { file, diagnostics } = lowerProject({
            "/entry.ts": `
                import { Boolean } from "./local-bool";
                export function imported() { return Boolean(0); }
                export function shadowed(Boolean: (value: number) => number) { return Boolean(0); }
            `,
            "/local-bool.ts": "export function Boolean(value: number) { return value + 31; }",
        }, "/entry.ts");

        expect(diagnostics.messages).toEqual([]);
        for (const name of ["imported", "shadowed"]) {
            expect(singleBlockStmts(methodByName(file, name))).toContainEqual(expect.objectContaining({
                right: expect.objectContaining({ _: "PtrCallExpr", method: expect.objectContaining({ name: "Boolean" }) }),
            }));
        }
    });

    it.each(["Boolean", "globalThis.Boolean", 'globalThis["Boolean"]'])(
        "stops at a write to %s",
        (target) => {
            const { diagnostics } = lower(`
                export function replace(replacement: BooleanConstructor) {
                    ${target} = replacement;
                    return Boolean(1);
                }
            `);

            expect(diagnostics.messages).toContainEqual(expect.stringContaining(
                "mutation of the standard-library Boolean binding is unsupported",
            ));
        },
    );
});
