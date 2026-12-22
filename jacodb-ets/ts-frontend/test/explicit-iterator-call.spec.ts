import { describe, expect, it } from "vitest";
import { lower, methodByName, singleBlockStmts } from "./util";

describe("explicit iterator calls", () => {
    it("distinguishes the intrinsic iterator key from a string or a shadowed Symbol", () => {
        const { file, diagnostics } = lower(`
            export class Source {
                [Symbol.iterator]() { return this; }
                "Symbol.iterator"() { return 31; }
            }
            export function intrinsic(source: Source) { return source[Symbol.iterator](); }
            export function stringKey(source: Source) { return source["Symbol.iterator"](); }
            export function shadowed(source: Source) {
                const Symbol = { iterator: "Symbol.iterator" as const };
                return source[Symbol.iterator]();
            }
        `);
        const calls = (name: string) => singleBlockStmts(methodByName(file, name)).filter(stmt =>
            stmt._ === "AssignStmt" && (stmt.right._ === "InstanceCallExpr" || stmt.right._ === "PtrCallExpr"),
        );

        expect(diagnostics.messages).toEqual([]);
        expect(calls("intrinsic")).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({ _: "InstanceCallExpr", wellKnownSymbol: "iterator" }),
        }));
        for (const name of ["stringKey", "shadowed"]) {
            expect(calls(name)).toContainEqual(expect.objectContaining({
                right: expect.objectContaining({ _: "PtrCallExpr" }),
            }));
        }
    });

    it.each(["Symbol", "globalThis.Symbol", 'globalThis["Symbol"]'])(
        "keeps replacement of %s an explicit boundary",
        (target) => {
            const { diagnostics } = lower(`
                export function mutate(replacement: SymbolConstructor) {
                    ${target} = replacement;
                    return [1][Symbol.iterator]();
                }
            `);

            expect(diagnostics.messages).toContainEqual(expect.stringContaining(
                "mutation of the standard-library Symbol binding is unsupported",
            ));
        },
    );

    it.each(["key", '"Sym" + "bol"'])(
        "stops before using the intrinsic iterator after a computed globalThis[%s] write",
        (key) => {
            const { file, diagnostics } = lower(`
                export function mutate(key: string, replacement: any) {
                    globalThis[${key}] = replacement;
                    return [1][Symbol.iterator]();
                }
            `);

            const statements = singleBlockStmts(methodByName(file, "mutate"));

            expect(diagnostics.messages).toContainEqual(expect.stringContaining(
                "mutation through an unknown intrinsic globalThis property is unsupported",
            ));
            expect(statements).toContainEqual(expect.objectContaining({
                right: expect.objectContaining({ _: "UnsupportedValue" }),
            }));
        },
    );

    it("allows writes to a shadowed globalThis", () => {
        const { diagnostics } = lower(`
            export function mutate(globalThis: any, key: string) {
                globalThis[key] = 1;
                return [1][Symbol.iterator]();
            }
        `);

        expect(diagnostics.messages).toEqual([]);
    });
});
