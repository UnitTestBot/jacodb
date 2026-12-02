import { describe, expect, it } from "vitest";
import { lower, lowerProject, methodByName, singleBlockStmts } from "./util";

describe("Node inspect custom class methods", () => {
    const baseSource = `
        import * as nodeUtil from "util";
        export class Base {
            args = [1];
            get body() { return this.args; }
            [nodeUtil.inspect.custom]() { return "custom inspection"; }
            "nodejs.util.inspect.custom"() { return "ordinary string key"; }
        }
    `;

    it("keeps the custom method separate from a string-named method and retains lifecycle code", () => {
        const { file, diagnostics } = lower(baseSource);
        const base = file.classes.find(clazz => clazz.signature.name === "Base");
        const sameSpelling = base?.methods.filter(method => method.signature.name === "nodejs.util.inspect.custom");

        expect(diagnostics.messages).toEqual([]);
        expect(sameSpelling?.map(method => method.signature.wellKnownSymbol)).toEqual(["nodeInspectCustom", undefined]);
        const instanceInit = methodByName(file, "%instInit");
        expect(singleBlockStmts(instanceInit)).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "InstanceFieldRef", field: expect.objectContaining({ name: "args" }) }),
        }));
    });

    it("retains inherited data and getter access and the class value through a re-export", () => {
        const { file, diagnostics } = lowerProject({
            "/base.ts": baseSource,
            "/barrel.ts": "export { Base as Container } from './base';",
            "/derived.ts": `
                import { Container } from "./barrel";
                export class Derived extends Container {}
            `,
            "/entry.ts": `
                import { Container } from "./barrel";
                import { Derived } from "./derived";
                export function construct() { return new Derived(); }
                export function isContainer(value: unknown) { return value instanceof Container; }
                export function inherited(value: Derived) { return value.args.length + value.body.length; }
            `,
        }, "/entry.ts");

        expect(diagnostics.messages).toEqual([]);
        expect(singleBlockStmts(methodByName(file, "construct"))).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({
                _: "NewExpr",
                classType: expect.objectContaining({
                    signature: expect.objectContaining({
                        name: "Derived",
                        declaringFile: expect.objectContaining({ fileName: "/derived.ts" }),
                    }),
                }),
            }),
        }));
        expect(singleBlockStmts(methodByName(file, "isContainer"))).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({
                _: "InstanceOfExpr",
                checkType: expect.objectContaining({
                    signature: expect.objectContaining({
                        name: "Base",
                        declaringFile: expect.objectContaining({ fileName: "/base.ts" }),
                    }),
                }),
            }),
        }));
        const inherited = singleBlockStmts(methodByName(file, "inherited"));
        for (const name of ["args", "body"]) {
            expect(inherited).toContainEqual(expect.objectContaining({
                right: expect.objectContaining({ _: "InstanceFieldRef", field: expect.objectContaining({ name }) }),
            }));
        }
    });

    it("also identifies a named inspect import from node:util", () => {
        const { file, diagnostics } = lower(`
            import { inspect as display } from "node:util";
            export class NodeLike {
                static [display.custom]() { return "custom inspection"; }
            }
        `);
        const hook = methodByName(file, "nodejs.util.inspect.custom");

        expect(diagnostics.messages).toEqual([]);
        expect(hook.signature.wellKnownSymbol).toBe("nodeInspectCustom");
    });

    it.each([
        [
            "same-shaped local namespace",
            `import * as util from "./replacement";`,
        ],
        [
            "local binding",
            `const util = { inspect: { custom: "body" } };`,
        ],
        [
            "project ambient replacement of util",
            `import * as util from "util";`,
        ],
    ])("keeps the definition bound for a %s", (_name, importSource) => {
        const { file, diagnostics } = lowerProject({
            "/entry.ts": `
                ${importSource}
                export class Unresolved {
                    [util.inspect.custom]() { return "shadow"; }
                }
            `,
            "/replacement.ts": `export const inspect = { custom: "body" };`,
            "/replacement-util.d.ts": `declare module "util" { const inspect: { custom: string }; }`,
        }, "/entry.ts");
        const unresolved = file.classes.find(clazz => clazz.signature.name === "Unresolved");

        expect(unresolved?.methods.some(method => method.signature.wellKnownSymbol !== undefined)).toBe(false);
        expect(diagnostics.messages).toContainEqual(expect.stringContaining("computed class member needs definition-time key evaluation"));
    });
});
