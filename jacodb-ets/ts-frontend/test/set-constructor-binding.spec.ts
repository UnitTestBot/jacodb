import { describe, expect, it } from "vitest";
import type { EtsFileDto } from "../src/dto/model";
import { lower, lowerProject, methodByName, singleBlockStmts } from "./util";

const nativeSetSignature = {
    name: "Set",
    declaringFile: { projectName: "", fileName: "lib.es2015.collection.d.ts" },
};

function constructorStatements(file: EtsFileDto, methodName: string) {
    const statements = singleBlockStmts(methodByName(file, methodName));
    const allocation = statements.find(stmt => stmt._ === "AssignStmt" && stmt.right._ === "NewExpr");
    const call = statements.find(stmt =>
        stmt._ === "AssignStmt" && stmt.right._ === "InstanceCallExpr" && stmt.right.method.name === "constructor",
    );
    return { allocation, call };
}

describe("Set constructor binding", () => {
    it("assigns the native owner to the allocation and constructor while a project class has the same name", () => {
        const { file, diagnostics } = lowerProject({
            "/native.ts": `
                export function empty() { return new Set(); }
                export function withValues() { return new (Set)<number>([1, 2]); }
            `,
            "/local-set.ts": "export class Set { marker = 7; }",
        }, "/native.ts");

        expect(diagnostics.messages).toEqual([]);
        for (const methodName of ["empty", "withValues"]) {
            const { allocation, call } = constructorStatements(file, methodName);

            expect(allocation).toMatchObject({
                right: { _: "NewExpr", classType: { _: "ClassType", signature: nativeSetSignature } },
            });
            expect(call).toMatchObject({
                right: {
                    _: "InstanceCallExpr",
                    method: { declaringClass: nativeSetSignature },
                },
            });
        }
    });

    it("retains the project owner for an imported Set and its renamed import", () => {
        const { file, diagnostics } = lowerProject({
            "/entry.ts": `
                import { Set, Set as ImportedSet } from "./local-set";
                export function exact() { return new Set(); }
                export function alias() { return new ImportedSet(); }
            `,
            "/local-set.ts": "export class Set { marker = 7; }",
        }, "/entry.ts");
        const projectOwner = { name: "Set", declaringFile: { projectName: "proj", fileName: "/local-set.ts" } };

        expect(diagnostics.messages).toEqual([]);
        for (const methodName of ["exact", "alias"]) {
            const { allocation, call } = constructorStatements(file, methodName);

            expect(allocation).toMatchObject({
                right: { _: "NewExpr", classType: { _: "ClassType", signature: projectOwner } },
            });
            expect(call).toMatchObject({
                right: { _: "InstanceCallExpr", method: { declaringClass: projectOwner } },
            });
        }
    });

    it("keeps a module-local class and a shadowing parameter on their original construction paths", () => {
        const { file, diagnostics } = lower(`
            class Set { marker = 4; }
            export function declared() { return new Set(); }
            export function dynamic(Set: SetConstructor) { return new Set(); }
        `);
        const declared = constructorStatements(file, "declared");
        const dynamic = constructorStatements(file, "dynamic");
        const projectOwner = { name: "Set", declaringFile: { projectName: "proj", fileName: "test.ts" } };

        expect(diagnostics.messages).toEqual([]);
        expect(declared.allocation).toMatchObject({
            right: { _: "NewExpr", classType: { _: "ClassType", signature: projectOwner } },
        });
        expect(declared.call).toMatchObject({
            right: { _: "InstanceCallExpr", method: { declaringClass: projectOwner } },
        });
        expect(dynamic.allocation).toMatchObject({
            right: { _: "NewExpr", constructorValue: { _: "Local", name: "Set" } },
        });
    });

    it.each([
        "Set = replacement()",
        "globalThis.Set = replacement()",
        'globalThis["Set"] = replacement()',
        "globalThis[key] = replacement()",
        'delete globalThis["Set"]',
        "for (Set of replacements) {}",
    ])("reports overwriting the native binding by %s as unsupported", (write) => {
        const { file, diagnostics } = lower(`
            export function mutate(replacement: () => SetConstructor, replacements: SetConstructor[], key: string) {
                ${write};
                return new Set<number>();
            }
        `);
        const statements = methodByName(file, "mutate").body!.cfg.blocks.flatMap(block => block.stmts);
        const unsupported = statements.some(stmt =>
            stmt._ === "UnsupportedStmt" || (stmt._ === "AssignStmt" && stmt.right._ === "UnsupportedValue"),
        );

        const reason = write.includes("[key]")
            ? "mutation through an unknown intrinsic globalThis property is unsupported"
            : "mutation of the standard-library Set binding is unsupported";
        expect(diagnostics.messages).toContainEqual(expect.stringContaining(reason));
        expect(unsupported).toBe(true);
    });

    it("allows writes to a shadowing Set parameter and to a local property named Set", () => {
        const { diagnostics } = lower(`
            export function shadow(Set: SetConstructor, other: SetConstructor) {
                Set = other;
                const globalThis = { Set };
                globalThis.Set = other;
                return new Set<number>();
            }
        `);

        expect(diagnostics.messages).toEqual([]);
    });

    it("retains native construction when the project augments only the Set interface", () => {
        const { file, diagnostics } = lower(`
            declare global { interface Set<T> { extraProperty?: T; } }
            export function make() { return new Set<number>(); }
        `);
        const { allocation, call } = constructorStatements(file, "make");

        expect(diagnostics.messages).toEqual([]);
        expect(allocation).toMatchObject({
            right: { _: "NewExpr", classType: { _: "ClassType", signature: nativeSetSignature } },
        });
        expect(call).toMatchObject({
            right: { _: "InstanceCallExpr", method: { declaringClass: nativeSetSignature } },
        });
    });
});
