import { describe, expect, it, vi } from "vitest";
import { ClassCategory } from "../src/dto/constants";
import { AssignStmtDto, StmtDto } from "../src/dto/stmts";
import { buildEtsFile } from "../src/lowering/fileBuilder";
import { serializeEtsFile } from "../src/serialize";
import { validateEtsFile } from "../src/validate";
import { consumers } from "./array-test-consumers";
import { compile, defaultMethod, lower, methodByName, singleBlockStmts } from "./util";

function allStmts(source: string): StmtDto[] {
    const { file } = lower(source);
    return file.classes
        .flatMap((c) => c.methods)
        .flatMap((m) => m.body?.cfg.blocks ?? [])
        .flatMap((b) => b.stmts);
}

describe("closures", () => {
    it("does not repeatedly resolve sibling function subtrees for forward references", () => {
        const declarations = Array.from({ length: 200 }, (_, index) =>
            `function sibling${index}() { return input; }`).join("\n");
        const { program, sourceFile, checker } = compile(`function outer(input: number) { ${declarations} }`);
        const resolutions = vi.spyOn(checker, "getSymbolAtLocation");

        try {
            const file = buildEtsFile(program, sourceFile, { projectName: "proj", fileName: "test.ts" });

            expect(validateEtsFile(file)).toEqual([]);
            // One identifier per sibling must not cause a quadratic number of checker lookups.
            expect(resolutions.mock.calls.length).toBeLessThan(5_000);
        } finally {
            resolutions.mockRestore();
        }
    });

    it("lifts arrow functions into %AM methods with FunctionType use-site locals", () => {
        const { file } = lower(`
            let arr = [1, 2, 3];
            arr.map((x: number) => x * 2);
        `);
        const closure = methodByName(file, "%AM0$%dflt");
        expect(closure.body).toBeDefined();
        expect(closure.signature.parameters).toEqual([{ name: "x", type: { _: "NumberType" } }]);

        // Expression body returns the value.
        const stmts = singleBlockStmts(closure);
        expect(stmts[stmts.length - 1]._).toBe("ReturnStmt");

        // Use site: the callback argument is a Local typed FunctionType.
        const callArgs = singleBlockStmts(defaultMethod(file))
            .filter((s): s is Extract<StmtDto, { _: "CallStmt" }> => s._ === "CallStmt")
            .flatMap((s) => s.expr.args);
        expect(callArgs).toContainEqual(
            expect.objectContaining({
                _: "Local",
                name: "%AM0$%dflt",
                type: expect.objectContaining({ _: "FunctionType" }),
            }),
        );
    });

    it("leaves ambient globals in the closure body and captures actual shadows", () => {
        const { file } = lower(`
            export const run = (fail: boolean): number => {
                if (fail) throw new Error("failure");
                return 1;
            };
            function makeShadow(Error: (message: string) => string) {
                return () => Error("shadow");
            }
        `);
        const ambient = methodByName(file, "%AM0$%dflt");
        const shadow = methodByName(file, "%AM1$makeShadow");

        expect(ambient.signature.parameters).toEqual([{ name: "fail", type: { _: "BooleanType" } }]);
        expect(ambient.body?.cfg.blocks.flatMap((block) => block.stmts)).toContainEqual(
            expect.objectContaining({ _: "ThrowStmt" }),
        );
        expect(shadow.signature.parameters[0]).toMatchObject({
            type: { _: "LexicalEnvType", closures: [{ name: "Error" }] },
        });
    });

    it("lowers function expressions and block bodies", () => {
        const { file } = lower(`
            const f = function (a: number): number {
                let b = a + 1;
                return b;
            };
            f(1);
        `);
        const closure = methodByName(file, "%AM0$%dflt");
        const stmts = singleBlockStmts(closure);
        expect(stmts.some((s) => s._ === "AssignStmt" && s.left._ === "Local" && s.left.name === "b")).toBe(true);
    });

    it("numbers nested closures by their enclosing method", () => {
        const { file } = lower(`
            const outer = () => {
                const inner = () => 1;
                return inner;
            };
        `);
        expect(methodByName(file, "%AM0$%dflt")).toBeDefined();
        expect(methodByName(file, "%AM1$%AM0$%dflt")).toBeDefined();
    });

    it("reads and writes captured locals through a lexical environment", () => {
        const { file } = lower(`
            function outer(seed: number): (delta: number) => number {
                let current = seed;
                return (delta: number): number => {
                    current += delta;
                    return current;
                };
            }
        `);
        const closure = methodByName(file, "%AM0$outer");
        const [environment] = closure.signature.parameters;
        expect(environment.type._).toBe("LexicalEnvType");
        if (environment.type._ !== "LexicalEnvType") throw new Error("Expected a lexical environment");
        const [cell] = environment.type.closures;
        expect(closure.signature.parameters).toMatchObject([
            {
                type: {
                    _: "LexicalEnvType",
                    closures: [{
                        type: {
                            _: "LexicalEnvType",
                            closures: [{ name: "current", type: { _: "NumberType" } }],
                        },
                    }],
                },
            },
            { name: "delta", type: { _: "NumberType" } },
        ]);
        const stmts = singleBlockStmts(closure);
        expect(stmts.slice(0, 3)).toMatchObject([
            { left: { name: environment.name }, right: { _: "ParameterRef", index: 0 } },
            { left: { name: cell.name }, right: { _: "ClosureFieldRef", fieldName: cell.name } },
            { left: { name: "delta" }, right: { _: "ParameterRef", index: 1 } },
        ]);
        expect(stmts).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({
                _: "ClosureFieldRef",
                base: { name: cell.name, type: expect.anything() },
                fieldName: "current",
            }),
        }));
        expect(validateEtsFile(file)).toEqual([]);
        expect(closure.body!.locals).not.toContainEqual(expect.objectContaining({ name: "current" }));
        const outer = methodByName(file, "outer");
        expect(outer.body!.locals).toContainEqual(expect.objectContaining({
            name: cell.name,
            type: cell.type,
        }));
    });

    it("reports a hoisted mutable capture used before its binding is initialized", () => {
        const { file } = lower(`
            function outer(): number {
                const result = read();
                let value = 1;
                value = 2;
                function read() { return value; }
                return result;
            }
        `);
        const outer = methodByName(file, "outer");
        const statements = singleBlockStmts(outer);

        expect(statements).toContainEqual(expect.objectContaining({
            _: "UnsupportedStmt",
            kindName: "FunctionDeclaration",
        }));
        expect(validateEtsFile(file)).toEqual([]);
    });

    it("retains lexical this and attaches lifted methods to the enclosing class", () => {
        const { file } = lower(`
            class Counter {
                value = 1;
                make(step: number): () => number {
                    return () => this.value + step;
                }
            }
        `);
        const counter = file.classes.find((clazz) => clazz.signature.name === "Counter")!;
        const closure = counter.methods.find((method) => method.signature.name === "%AM0$make");
        expect(closure).toBeDefined();
        expect(closure!.signature.declaringClass.name).toBe("Counter");
        expect(closure!.body!.locals).toContainEqual(expect.objectContaining({
            name: "this",
            type: { _: "ClassType", signature: expect.objectContaining({ name: "Counter" }) },
        }));
        expect(file.classes.find((clazz) => clazz.signature.name === "%dflt")!.methods).not.toContainEqual(
            expect.objectContaining({ signature: expect.objectContaining({ name: "%AM0$make" }) }),
        );
    });

    it.each([
        { interfaceFirst: true, namespace: false },
        { interfaceFirst: false, namespace: false },
        { interfaceFirst: true, namespace: true },
        { interfaceFirst: false, namespace: true },
    ])("attaches merged-class closures to the runtime owner: %o", ({ interfaceFirst, namespace }) => {
        const augmentation = `interface Counter { make(step: number): () => () => number; }`;
        const implementation = `
            class Counter {
                value = 1;
                make(step: number): () => () => number {
                    return () => () => this.value + step;
                }
            }
        `;
        const declarations = interfaceFirst
            ? augmentation + implementation
            : implementation + augmentation;
        const source = namespace ? `namespace Scope { ${declarations} }` : declarations;

        const { file, diagnostics } = lower(source);
        const roundTrip = JSON.parse(serializeEtsFile(file)) as typeof file;
        const classes = namespace ? roundTrip.namespaces[0].classes! : roundTrip.classes;
        const runtime = classes.find((owner) => owner.category === ClassCategory.CLASS
            && owner.signature.name === "Counter")!;
        const typeOnly = classes.find((owner) => owner.category === ClassCategory.INTERFACE)!;
        const closures = runtime.methods.filter((method) => method.signature.name.startsWith("%AM"));

        expect(diagnostics.messages).toEqual([]);
        expect(closures).toHaveLength(2);
        expect(closures.every((method) => method.signature.declaringClass.name === "Counter")).toBe(true);
        expect(closures.every((method) => method.body !== undefined)).toBe(true);
        expect(typeOnly.methods.some((method) => method.signature.name.startsWith("%AM"))).toBe(false);
        expect(validateEtsFile(roundTrip)).toEqual([]);
    });

    it("propagates transitive captures through nested closures", () => {
        const { file } = lower(`
            function outer(seed: number): () => () => number {
                let current = seed;
                return () => () => current;
            }
        `);
        const middle = methodByName(file, "%AM0$outer");
        const inner = methodByName(file, "%AM1$%AM0$outer");
        expect(middle.signature.parameters[0]).toMatchObject({
            type: { _: "LexicalEnvType", closures: [{ name: "current" }] },
        });
        expect(inner.signature.parameters[0]).toMatchObject({
            type: {
                _: "LexicalEnvType",
                closures: [{
                    name: "%closures0",
                    type: { _: "LexicalEnvType", closures: [{ name: "current" }] },
                }],
            },
        });
        expect(singleBlockStmts(middle)).not.toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "Local", name: "current" }),
            right: expect.objectContaining({ _: "ClosureFieldRef", fieldName: "current" }),
        }));
        expect(singleBlockStmts(inner)).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "Local", name: "%closures0" }),
            right: expect.objectContaining({ _: "ClosureFieldRef", fieldName: "%closures0" }),
        }));
        expect(singleBlockStmts(inner)).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({
                _: "ClosureFieldRef",
                base: expect.objectContaining({ name: "%closures0" }),
                fieldName: "current",
            }),
        }));
        expect(inner.signature.parameters[0].name).toBe("%closures1");
        expect(middle.body!.locals.filter((local) => local.type._ === "LexicalEnvType").map((local) => local.name)).toEqual([
            "%closures0",
            "%closures1",
        ]);
    });

    it("shares a transitive capture cell between a nested write and enclosing read", () => {
        const { file } = lower(`
            function outer(seed: number): () => number {
                let current = seed;
                return (): number => {
                    const update = (): void => { current = current + 1; };
                    update();
                    return current;
                };
            }
        `);
        const middle = methodByName(file, "%AM0$outer");
        const inner = methodByName(file, "%AM1$%AM0$outer");
        const middleStmts = singleBlockStmts(middle);
        const innerStmts = singleBlockStmts(inner);

        expect(inner.signature.parameters[0]).toMatchObject({
            name: "%closures1",
            type: {
                _: "LexicalEnvType",
                closures: [{
                    name: "%closures0",
                    type: { _: "LexicalEnvType", closures: [{ name: "current" }] },
                }],
            },
        });
        expect(innerStmts).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "Local", name: "%closures0" }),
            right: expect.objectContaining({
                _: "ClosureFieldRef",
                base: expect.objectContaining({ name: "%closures1" }),
                fieldName: "%closures0",
            }),
        }));

        const nestedWrite = innerStmts.find(
            (stmt) => stmt._ === "AssignStmt"
                && stmt.left._ === "ClosureFieldRef"
                && stmt.left.fieldName === "current",
        ) as AssignStmtDto;
        const updateCallIndex = middleStmts.findIndex(
            (stmt) => stmt._ === "CallStmt"
                && stmt.expr._ === "PtrCallExpr"
                && stmt.expr.ptr._ === "Local"
                && stmt.expr.ptr.name === "update",
        );
        const enclosingReadIndex = middleStmts.findIndex(
            (stmt, index) => index > updateCallIndex
                && stmt._ === "AssignStmt"
                && stmt.right._ === "ClosureFieldRef"
                && stmt.right.fieldName === "current",
        );
        const enclosingRead = middleStmts[enclosingReadIndex] as AssignStmtDto;

        expect(updateCallIndex).toBeGreaterThanOrEqual(0);
        expect(enclosingReadIndex).toBeGreaterThan(updateCallIndex);
        expect(nestedWrite.left).toMatchObject({
            _: "ClosureFieldRef",
            base: { name: "%closures0" },
            fieldName: "current",
        });
        expect(enclosingRead.right).toMatchObject({
            _: "ClosureFieldRef",
            base: { name: "%closures0" },
            fieldName: "current",
        });
        expect(middleStmts).not.toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "Local", name: "current" }),
            right: expect.objectContaining({ _: "ClosureFieldRef", fieldName: "current" }),
        }));
    });

    it("hoists nested function declarations and captures their outer bindings", () => {
        const { file } = lower(`
            function outer(seed: number): number {
                return inner();
                function inner(): number {
                    seed++;
                    return seed;
                }
            }
        `);
        const outer = methodByName(file, "outer");
        const inner = methodByName(file, "%AM0$outer");
        expect(singleBlockStmts(outer)).toContainEqual(expect.objectContaining({
            right: expect.objectContaining({ _: "PtrCallExpr", ptr: expect.objectContaining({ _: "Local" }) }),
        }));
        expect(singleBlockStmts(inner)).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "ClosureFieldRef", fieldName: "seed" }),
        }));
    });
});

describe("object literals", () => {
    it("creates %AC classes with fields and per-property stores", () => {
        const { file } = lower(`
            let radius = 3;
            const shape = { kind: "circle", radius };
        `);
        const anonClass = file.classes.find((c) => c.signature.name.startsWith("%AC0"));
        expect(anonClass).toBeDefined();
        expect(anonClass!.category).toBe(5);
        expect(anonClass!.fields.map((f) => f.signature.name)).toEqual(["kind", "radius"]);
        expect(anonClass!.methods).toEqual([]);

        const stmts = singleBlockStmts(defaultMethod(file));
        const newExpr = stmts.find(
            (s): s is AssignStmtDto => s._ === "AssignStmt" && s.right._ === "NewExpr",
        );
        expect(newExpr).toBeDefined();
        const fieldStores = stmts.filter(
            (s) => s._ === "DefineDataPropertyStmt",
        );
        expect(fieldStores).toHaveLength(2);
        expect(stmts).toContainEqual(expect.objectContaining({
            _: "AssignStmt",
            right: expect.objectContaining({
                _: "StaticFieldRef",
                field: expect.objectContaining({ name: "radius" }),
            }),
        }));
    });

    it("resolves shorthand properties through captured bindings", () => {
        const { file } = lower(`
            function make(radius: number): () => object {
                return () => ({ radius });
            }
        `);
        const closure = methodByName(file, "%AM0$make");
        expect(singleBlockStmts(closure)).toContainEqual(expect.objectContaining({
            _: "AssignStmt",
            right: expect.objectContaining({ _: "ClosureFieldRef", fieldName: "radius" }),
        }));
    });
});

describe("destructuring", () => {
    it("unpacks object patterns with renames and defaults", () => {
        const stmts = allStmts(`
            const config = { host: "localhost", port: 8080 };
            const { host, port: p, missing = 42 } = config;
        `);
        const fieldReads = stmts.filter(
            (s): s is AssignStmtDto => s._ === "AssignStmt" && s.right._ === "PropertyRef",
        );
        const bound = fieldReads.map((s) => ({
            local: s.left._ === "Local"
                ? s.left.name
                : s.left._ === "StaticFieldRef"
                  ? s.left.field.name
                  : undefined,
            field: (s.right as { key: { value: string } }).key.value,
        }));
        expect(bound).toContainEqual({ local: "host", field: "host" });
        expect(bound).toContainEqual({ local: "p", field: "port" });
        expect(bound).toContainEqual({ local: "missing", field: "missing" });
        // default: guarded by === undefined check
        expect(
            stmts.some(
                (s) =>
                    s._ === "IfStmt" &&
                    s.condition._ === "ConditionExpr" &&
                    s.condition.op === "===" &&
                    (s.condition.right as { value?: string }).value === "undefined",
            ),
        ).toBe(true);
    });

    it("unpacks array patterns with holes and nesting", () => {
        const source = `
            const data: [number, number, [string, string]] = [1, 2, ["a", "b"]];
            const [first, , [inner]] = data;
            function result() { return [first, inner]; }
        `;
        const stmts = allStmts(source);
        const assignments = stmts.filter((stmt): stmt is AssignStmtDto => stmt._ === "AssignStmt");
        const iterators = assignments.flatMap((stmt) =>
            stmt.left._ === "Local" && stmt.right._ === "InstanceCallExpr"
                && stmt.right.wellKnownSymbol === "iterator" ? [stmt.left] : [],
        );
        const nextLookups = assignments.flatMap((stmt) =>
            stmt.right._ === "InstanceFieldRef" && stmt.right.field.name === "next"
                ? [{ iterator: stmt.right.instance, local: stmt.left }] : [],
        );
        const nextSteps = assignments.flatMap((stmt) =>
            stmt.right._ === "PtrCallExpr" && stmt.right.method.name === "next"
                ? [{ call: stmt.right, result: stmt.left }] : [],
        );
        const valueSources = assignments.flatMap((stmt) =>
            stmt.right._ === "InstanceFieldRef" && stmt.right.field.name === "value" ? [stmt.right.instance] : [],
        );
        const normalCloses = assignments.flatMap((stmt) =>
            stmt.right._ === "PtrCallExpr" && stmt.right.method.name === "return" ? [stmt.right.receiver] : [],
        );
        const { ir, native } = consumers(source, "result");

        expect(iterators).toHaveLength(2);
        const [outerIterator, innerIterator] = iterators;
        expect(nextLookups).toHaveLength(2);
        expect(nextLookups.map((lookup) => lookup.iterator)).toEqual(expect.arrayContaining(iterators));
        expect(nextSteps).toHaveLength(4);
        for (const { iterator, steps, values } of [
            { iterator: outerIterator, steps: 3, values: 2 },
            { iterator: innerIterator, steps: 1, values: 1 },
        ]) {
            const advances = nextSteps.filter((step) => step.call.receiver?.name === iterator.name);
            const lookup = nextLookups.find((read) => read.iterator.name === iterator.name)!;
            const yieldedValues = advances.filter((step) => {
                const result = step.result;
                return result._ === "Local" && valueSources.some((source) => source.name === result.name);
            });

            expect(advances).toHaveLength(steps);
            expect(advances.map((step) => step.call.ptr)).toEqual(Array.from({ length: steps }, () => lookup.local));
            // The omitted element advances the outer iterator without reading its value.
            expect(yieldedValues).toHaveLength(values);
        }
        expect(normalCloses).toHaveLength(2);
        expect(normalCloses).toEqual(expect.arrayContaining(iterators));
        expect(assignments.filter((stmt) => stmt.right._ === "ArrayRef")).toEqual([]);
        expect(stmts.some((s) =>
            s._ === "AssignStmt"
            && s.left._ === "StaticFieldRef"
            && s.left.field.name === "inner",
        )).toBe(true);
        expect(ir()).toEqual(native());
        expect(ir()).toEqual([1, "a"]);
    });

    it("supports destructuring in for-of", () => {
        const stmts = allStmts(`
            const pairs: [string, number][] = [["a", 1]];
            for (const [key, value] of pairs) {
                console.log(key, value);
            }
        `);
        expect(stmts.some((s) => s._ === "AssignStmt" && s.left._ === "Local" && s.left.name === "key")).toBe(true);
        expect(stmts.some((s) => s._ === "AssignStmt" && s.left._ === "Local" && s.left.name === "value")).toBe(true);
    });
});

describe("optional chaining", () => {
    it("guards property access with a null check diamond", () => {
        const stmts = allStmts(`
            class Box { size: number = 1; }
            function f(b: Box | null): number | undefined {
                return b?.size;
            }
        `);
        const nullCheck = stmts.find(
            (s) =>
                s._ === "IfStmt" &&
                s.condition._ === "ConditionExpr" &&
                (s.condition.right as { value?: string }).value === "null",
        );
        expect(nullCheck).toBeDefined();
        const undefinedAssign = stmts.find(
            (s) =>
                s._ === "AssignStmt" &&
                (s.right as { value?: string }).value === "undefined",
        );
        expect(undefinedAssign).toBeDefined();
    });

    it("guards optional calls", () => {
        const stmts = allStmts(`
            function f(cb?: () => void): void {
                cb?.();
            }
        `);
        expect(stmts.some((s) => s._ === "IfStmt")).toBe(true);
        expect(stmts.some((s) => s._ === "AssignStmt" && s.right._ === "PtrCallExpr")).toBe(true);
    });
});

describe("generators", () => {
    it("lowers yield expressions", () => {
        const { file } = lower(`
            function* gen(): Generator<number> {
                yield 1;
                yield 2;
            }
        `);
        const gen = methodByName(file, "gen");
        const stmts = gen.body!.cfg.blocks.flatMap((b) => b.stmts);
        const yields = stmts.filter((s) => s._ === "AssignStmt" && s.right._ === "YieldExpr");
        expect(yields).toHaveLength(2);
    });

    it("preserves yield-star delegation through JSON", () => {
        const source = "function* values() { yield* [1, 2]; yield [3]; }";
        const { file, diagnostics } = lower(source);
        const roundTripped = JSON.parse(serializeEtsFile(file));
        const statements = methodByName(roundTripped, "values").body!.cfg.blocks.flatMap((block) => block.stmts);
        const yields = statements.filter((statement) => statement._ === "AssignStmt" && statement.right._ === "YieldExpr");

        expect(diagnostics.messages).toEqual([]);
        expect(yields.map((statement) => statement.right.isDelegating)).toEqual([true, false]);

        const concrete = new Function(`${source}; return [...values()];`)();
        expect(concrete).toEqual([1, 2, [3]]);
    });
});
