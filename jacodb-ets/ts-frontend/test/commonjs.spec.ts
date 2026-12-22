import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lower, methodByName, singleBlockStmts } from "./util";

describe("CommonJS import-equals call provenance", () => {
    let root: string;
    let dependency: string;
    const implementation = "throw Error('the frontend must not execute this dependency');";
    const client = 'import same = require("compare-values"); export function run() { return same(1, 2); }';

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "commonjs-"));
        dependency = path.join(root, "node_modules", "compare-values");
        fs.mkdirSync(dependency, { recursive: true });
        fs.writeFileSync(path.join(dependency, "package.json"), JSON.stringify({
            name: "compare-values", version: "2.0.1", main: "main.js",
        }));
        fs.writeFileSync(path.join(dependency, "main.js"), implementation);
    });

    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    function inspect(source: string) {
        const { file, diagnostics } = lower(source, "project", path.join(root, "src", "entry.ts"));
        const instructions = singleBlockStmts(methodByName(file, "run"));
        const assignment = instructions.find(s => s._ === "AssignStmt" && s.right._ === "StaticCallExpr");
        const call = assignment?._ === "AssignStmt" && assignment.right._ === "StaticCallExpr"
            ? assignment.right
            : undefined;
        return { call, instructions, warnings: diagnostics.messages };
    }

    it("binds the actual resolved entry bytes independently of the alias", () => {
        const expectedOwner = {
            name: "%commonjs",
            declaringFile: {
                projectName: "sha256:" + createHash("sha256").update(implementation).digest("hex"),
                fileName: "compare-values@2.0.1/main.js",
            },
        };

        for (const alias of ["same", "renamed"]) {
            const result = inspect(client.replaceAll("same", alias));

            expect(result.warnings).toEqual([]);
            expect(result.call?.method).toMatchObject({ declaringClass: expectedOwner, name: "%exports" });
            expect(result.call?.args).toHaveLength(2);
        }
    });

    it("invalidates evidence after a dependency edit", () => {
        const first = inspect(client);
        fs.writeFileSync(path.join(dependency, "main.js"), "module.exports = () => true;");

        const second = inspect(client);

        expect(first.call?.method.declaringClass).not.toEqual(second.call?.method.declaringClass);
    });

    it("does not confuse a parameter with the imported binding", () => {
        const result = inspect(client.replace("run()", "run(same: (a: number, b: number) => boolean)"));

        expect(result.call).toBeUndefined();
        expect(result.instructions).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({ _: "PtrCallExpr" }),
        }));
    });

    it.each([
        client.replace("compare-values", "absent-package"),
        client.replace("import same", "import type same"),
        client.replace("import same", "const require = () => null; import same"),
        client.replace("return same", "same = () => true; return same"),
        client.replace("return same", "({ same } = { same: () => true }); return same"),
        client.replace("return same", 'eval("same = () => true"); return same'),
    ])("makes unverified bindings explicit for %s", source => {
        const result = inspect(source);

        expect(result.call).toBeUndefined();
        expect(result.warnings.join("\n")).toContain("CommonJS");
    });

    it.each([
        { name: "alias", version: "2.0.1" },
        { name: "compare-values", version: "2.0.1", exports: "./main.js" },
        { name: "compare-values", version: "2.0.1", type: "module" },
    ])("does not bind a mismatched or ESM package", metadata => {
        fs.writeFileSync(path.join(dependency, "package.json"), JSON.stringify({ ...metadata, main: "main.js" }));

        const result = inspect(client);

        expect(result.call).toBeUndefined();
        expect(result.warnings.join("\n")).toContain("CommonJS");
    });
});
