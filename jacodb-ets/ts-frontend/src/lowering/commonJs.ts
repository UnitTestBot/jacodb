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

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as ts from "typescript";
import { ClassSignatureDto } from "../dto/signatures";

// A null entry keeps an unverified import distinct from an ordinary local.
export type CommonJsBindings = ReadonlyMap<ts.Symbol, ClassSignatureDto | null>;

/** Only direct calls to stable import-equals bindings can use the entry's identity. */
export function commonJsBindings(file: ts.SourceFile, program: ts.Program): CommonJsBindings {
    const checker = program.getTypeChecker();
    const commonJs = program.getCompilerOptions().module === ts.ModuleKind.CommonJS;
    const bindings = new Map<ts.Symbol, ClassSignatureDto | null>();
    const names = new Set<string>();
    let inImports = true;
    for (const statement of file.statements) {
        if (ts.isImportDeclaration(statement)) continue;
        if (!ts.isImportEqualsDeclaration(statement)) {
            inImports = false;
            continue;
        }

        const reference = statement.moduleReference;
        if (!ts.isExternalModuleReference(reference)) continue;
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (symbol === undefined) continue;

        names.add(statement.name.text);
        const stable = commonJs && inImports && !statement.isTypeOnly && !statement.modifiers?.length
            && symbol.declarations?.length === 1 && ts.isStringLiteral(reference.expression);
        bindings.set(symbol, stable ? resolveEntry(file.fileName, reference.expression.text) : null);
    }
    if (bindings.size === 0) return bindings;

    // Avoid assuming that the binding is immutable in invalid TS that Node can still run.
    const stack: ts.Node[] = [file];
    while (stack.length > 0) {
        const node = stack.pop()!;
        ts.forEachChild(node, child => { stack.push(child); });
        if (!ts.isIdentifier(node)) continue;
        if (node.text === "eval" || node.text === "require") {
            for (const key of bindings.keys()) bindings.set(key, null);
            break;
        }
        if (!names.has(node.text)) continue;

        const parent = node.parent;
        if (ts.isImportEqualsDeclaration(parent) && parent.name === node) continue;
        if (ts.isCallExpression(parent) && parent.expression === node && !parent.questionDotToken) continue;
        const symbol = ts.isShorthandPropertyAssignment(parent)
            ? checker.getShorthandAssignmentValueSymbol(parent)
            : checker.getSymbolAtLocation(node);
        if (symbol && bindings.has(symbol)) bindings.set(symbol, null);
    }
    return bindings;
}

/** Resolve without executing dependencies. Only ordinary package-root CommonJS entries qualify. */
function resolveEntry(importer: string, specifier: string): ClassSignatureDto | null {
    const simpleName = /^[a-z0-9][a-z0-9._-]*$/i.test(specifier);
    if (!simpleName || !path.isAbsolute(importer)) return null;

    try {
        const entry = createRequire(importer).resolve(specifier);
        const folder = path.dirname(entry);
        const base = path.basename(entry);
        const packageRoot = path.basename(folder) === specifier
            && path.basename(path.dirname(folder)) === "node_modules";
        if (!packageRoot || !/^[a-z0-9._-]+\.c?js$/i.test(base)) return null;

        const manifestPath = path.join(folder, "package.json");
        if (!ordinaryFile(manifestPath) || !ordinaryFile(entry)) return null;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        const main = manifest.main ?? "index.js";
        const matchingEntry = typeof main === "string" && path.resolve(folder, main) === entry;
        if (!matchingEntry || manifest.exports !== undefined) return null;

        const commonJs = manifest.type === undefined || manifest.type === "commonjs";
        const versioned = typeof manifest.version === "string" && /^[0-9a-z.+-]+$/i.test(manifest.version);
        if (!commonJs || manifest.name !== specifier || !versioned) return null;

        const digest = createHash("sha256").update(fs.readFileSync(entry)).digest("hex");
        return {
            name: "%commonjs",
            declaringFile: {
                projectName: "sha256:" + digest,
                fileName: specifier + "@" + manifest.version + "/" + base,
            },
        };
    } catch {
        // Missing, unreadable and malformed packages carry no binding evidence.
        return null;
    }
}

function ordinaryFile(file: string): boolean {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size <= 1024 * 1024;
}
