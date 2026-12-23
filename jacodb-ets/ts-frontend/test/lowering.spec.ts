import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { StmtDto, AssignStmtDto, CallStmtDto } from "../src/dto/stmts";
import { serializeEtsFile } from "../src/serialize";
import { defaultMethod, lower, methodByName, singleBlockStmts } from "./util";

const FILE_SIG = { projectName: "proj", fileName: "test.ts" };

/** Statements of the %dflt method between the prologue (`this := ThisRef`) and the final return. */
function bodyStmts(source: string): StmtDto[] {
    const { file } = lower(source);
    const stmts = singleBlockStmts(defaultMethod(file));
    // prologue of %dflt: [this := ThisRef]; epilogue: ReturnVoidStmt
    return stmts.slice(1, -1);
}

function assigns(stmts: StmtDto[]): AssignStmtDto[] {
    return stmts.filter((s): s is AssignStmtDto => s._ === "AssignStmt");
}

function assignmentTo(stmts: StmtDto[], name: string): AssignStmtDto | undefined {
    return assigns(stmts).find((stmt) =>
        (stmt.left._ === "Local" && stmt.left.name === name)
        || (stmt.left._ === "StaticFieldRef" && stmt.left.field.name === name),
    );
}

describe("straight-line lowering", () => {
    it("initializes a local let without confusing it with a global or resetting a redeclared var", () => {
        const { file } = lower(`
            function shadow() { let Math!: Math; return Math; }
            function builtin() { return Math; }
            function redeclare() { var count = 1; var count; return count; }
        `);

        const local = singleBlockStmts(methodByName(file, "shadow"));
        const global = singleBlockStmts(methodByName(file, "builtin"));
        const redeclared = singleBlockStmts(methodByName(file, "redeclare"));

        expect(assignmentTo(local, "Math")?.right).toEqual({
            _: "Constant", value: "undefined", type: { _: "UndefinedType" },
        });
        expect(assignmentTo(global, "Math")).toBeUndefined();
        expect(assigns(redeclared).filter(({ left }) => left._ === "Local" && left.name === "count")).toHaveLength(1);
    });

    it("lowers literal initializers to constants", () => {
        const stmts = bodyStmts(`let x = 42; let s = "hi"; let b = true; let n = null; let u = undefined;`);
        expect(stmts).toEqual([
            asgn("x", { _: "Constant", value: "42", type: { _: "NumberType" } }),
            asgn("s", { _: "Constant", value: "hi", type: { _: "StringType" } }),
            asgn("b", { _: "Constant", value: "true", type: { _: "BooleanType" } }),
            asgn("n", { _: "Constant", value: "null", type: { _: "NullType" } }),
            asgn("u", { _: "Constant", value: "undefined", type: { _: "UndefinedType" } }),
        ]);

        function asgn(name: string, right: unknown) {
            return {
                _: "AssignStmt",
                left: expect.objectContaining({ _: "StaticFieldRef", field: expect.objectContaining({ name }) }),
                right,
            };
        }
    });

    it("preserves bigint operations and exact literals through JSON", () => {
        const source = `
            export function increment(x: bigint): bigint { return x + 1n; }
            export const large = 9007199254740993n;
            export const negative = -0x20n;
        `;
        const { file, diagnostics } = lower(source);
        const roundTripped = JSON.parse(serializeEtsFile(file));
        const increment = methodByName(roundTripped, "increment");
        const defaultStatements = singleBlockStmts(defaultMethod(roundTripped));
        const incrementStatements = singleBlockStmts(increment);

        expect(diagnostics.messages).toEqual([]);
        expect(increment.signature.parameters[0].type).toEqual({ _: "BigIntType" });
        expect(increment.signature.returnType).toEqual({ _: "BigIntType" });
        expect(incrementStatements).toContainEqual(expect.objectContaining({
            _: "AssignStmt",
            right: expect.objectContaining({
                _: "BinopExpr",
                op: "+",
                right: { _: "Constant", value: "1", type: { _: "BigIntType" } },
                type: { _: "BigIntType" },
            }),
        }));
        expect(assignmentTo(defaultStatements, "large")?.right).toEqual({
            _: "Constant", value: "9007199254740993", type: { _: "BigIntType" },
        });
        expect(assignmentTo(defaultStatements, "negative")?.right).toEqual({
            _: "Constant", value: "-32", type: { _: "BigIntType" },
        });

        const javascript = ts.transpileModule(source, {
            compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
        }).outputText;
        const concrete = new Function("exports", `${javascript}\nreturn [exports.increment(1n), exports.large, exports.negative];`)({});
        expect(concrete).toEqual([2n, 9007199254740993n, -32n]);
    });

    it("lowers binary expressions with immediate operands", () => {
        const stmts = bodyStmts("let a = 1; let b = 2; let c = a + b;");
        const c = assignmentTo(stmts, "c")!;
        expect(c.right).toMatchObject({
            _: "BinopExpr",
            op: "+",
            left: expect.objectContaining({ _: "Local" }),
            right: expect.objectContaining({ _: "Local" }),
            type: { _: "NumberType" },
        });
    });

    it("hoists nested expressions into %N temps", () => {
        const stmts = bodyStmts("let a = 1; let b = 2; let d = (a + b) * 2;");
        const all = assigns(stmts);
        const addition = all.find((stmt) => stmt.right._ === "BinopExpr" && stmt.right.op === "+")!;
        expect(addition.left).toMatchObject({ _: "Local" });
        const d = assignmentTo(stmts, "d")!;
        expect(d.right).toMatchObject({
            _: "BinopExpr",
            op: "*",
            left: { _: "Local" },
            right: { _: "Constant", value: "2" },
        });
    });

    it("lowers comparisons in value position to ConditionExpr", () => {
        const stmts = bodyStmts("let a = 1; let e = a < 2;");
        expect(assignmentTo(stmts, "e")!.right).toMatchObject({
            _: "ConditionExpr",
            op: "<",
            type: { _: "BooleanType" },
        });
    });

    it("captures callable properties before invoking them with their receiver", () => {
        const stmts = bodyStmts(`console.log("hello");`);
        const call = stmts.find((s): s is CallStmtDto => s._ === "CallStmt");
        expect(call).toBeDefined();
        expect(call!.expr).toMatchObject({
            _: "PtrCallExpr",
            ptr: { _: "Local" },
            receiver: { _: "Local" },
            method: { name: "log" },
            args: [{ _: "Constant", value: "hello", type: { _: "StringType" } }],
        });
    });

    it("lowers free project function calls through their shared binding", () => {
        const source = `
            function add(a: number, b: number): number { return a + b; }
            let s = add(1, 2);
        `;
        const { file } = lower(source);
        const stmts = singleBlockStmts(defaultMethod(file));
        const sAssign = assignmentTo(stmts, "s");
        expect(sAssign!.right).toMatchObject({
            _: "PtrCallExpr",
            method: {
                declaringClass: { name: "%dflt", declaringFile: { projectName: "proj", fileName: "test.ts" } },
                name: "add",
                parameters: [
                    { name: "a", type: { _: "NumberType" } },
                    { name: "b", type: { _: "NumberType" } },
                ],
                returnType: { _: "NumberType" },
            },
            args: [
                { _: "Constant", value: "1" },
                { _: "Constant", value: "2" },
            ],
        });
    });

    it("keeps the namespace on free-function call targets", () => {
        const { file } = lower(`
            namespace Geometry {
                export function area(): number { return 1; }
                export function twiceArea(): number { return area() * 2; }
            }
        `);
        const namespace = file.namespaces[0]!;
        const defaultClass = namespace.classes!.find((clazz) => clazz.signature.name === "%dflt")!;
        const twiceArea = defaultClass.methods.find((method) => method.signature.name === "twiceArea")!;
        const call = singleBlockStmts(twiceArea).find(
            (stmt): stmt is AssignStmtDto => stmt._ === "AssignStmt" && stmt.right._ === "PtrCallExpr",
        );

        expect(call).toMatchObject({
            right: {
                method: {
                    name: "area",
                    declaringClass: {
                        name: "%dflt",
                        declaringNamespace: { name: "Geometry", declaringFile: FILE_SIG },
                    },
                },
            },
        });
    });

    it("lowers function declarations to %dflt methods with prologue and immediate return", () => {
        const source = "function add(a: number, b: number): number { return a + b; }";
        const { file } = lower(source);
        const method = methodByName(file, "add");
        const stmts = singleBlockStmts(method);
        expect(stmts[0]).toMatchObject({
            _: "AssignStmt",
            left: { _: "Local", name: "a" },
            right: { _: "ParameterRef", index: 0, type: { _: "NumberType" } },
        });
        expect(stmts[1]).toMatchObject({
            _: "AssignStmt",
            left: { _: "Local", name: "b" },
            right: { _: "ParameterRef", index: 1 },
        });
        expect(stmts[2]).toMatchObject({ _: "AssignStmt", left: { _: "Local", name: "this" }, right: { _: "ThisRef" } });
        // return arg is an immediate: %0 := a + b; return %0
        expect(stmts[3]).toMatchObject({ _: "AssignStmt", left: { _: "Local", name: "%0" } });
        expect(stmts[4]).toEqual({ _: "ReturnStmt", arg: expect.objectContaining({ _: "Local", name: "%0" }) });
    });

    it("lowers `new` into NewExpr + constructor call", () => {
        const stmts = bodyStmts("class C {}\nlet o = new C();");
        const all = assigns(stmts);
        const classSig = { name: "C", declaringFile: { projectName: "proj", fileName: "test.ts" } };
        expect(all[0]).toMatchObject({
            left: { _: "Local", name: "%0" },
            right: { _: "NewExpr", classType: { _: "ClassType", signature: classSig } },
        });
        expect(all[1]).toMatchObject({
            left: { _: "Local", name: "%0" },
            right: {
                _: "InstanceCallExpr",
                instance: { _: "Local", name: "%0" },
                method: { declaringClass: classSig, name: "constructor" },
                args: [],
            },
        });
        expect(all[2]).toMatchObject({
            left: { _: "StaticFieldRef", field: { name: "o" } },
            right: { _: "Local", name: "%0" },
        });
    });

    it("lowers ambient `new` with the %unk file signature", () => {
        const stmts = bodyStmts("let d = new Date();");
        expect(assigns(stmts)[0].right).toMatchObject({
            _: "NewExpr",
            classType: {
                _: "ClassType",
                signature: { name: "Date", declaringFile: { projectName: "%unk", fileName: "%unk" } },
            },
        });
    });

    it("lowers array literals to NewArrayExpr plus indexed stores", () => {
        const stmts = bodyStmts("let arr = [10, 20];");
        const all = assigns(stmts);
        expect(all[0].right).toEqual({
            _: "NewArrayExpr",
            elementType: { _: "NumberType" },
            size: { _: "Constant", value: "2", type: { _: "NumberType" } },
        });
        expect(all[1]).toMatchObject({
            left: { _: "ArrayRef", index: { _: "Constant", value: "0" } },
            right: { _: "Constant", value: "10" },
        });
        expect(all[2]).toMatchObject({
            left: { _: "ArrayRef", index: { _: "Constant", value: "1" } },
            right: { _: "Constant", value: "20" },
        });
        expect(all[3]).toMatchObject({ left: { _: "StaticFieldRef", field: { name: "arr" } } });
    });

    it("preserves array holes separately from stored undefined through JSON", () => {
        const { file, diagnostics } = lower("const sparse = [, undefined, 3, ,]; const dense = [undefined, undefined, 3, undefined];");
        const roundTrip = JSON.parse(serializeEtsFile(file));
        const stmts = singleBlockStmts(defaultMethod(roundTrip));
        const allocations = assigns(stmts).filter((stmt) => stmt.right._ === "NewArrayExpr");
        const nativeArrays = [[, undefined, 3, ,], [undefined, undefined, 3, undefined]];

        expect(allocations).toHaveLength(nativeArrays.length);
        expect(diagnostics.messages).toEqual([]);

        allocations.forEach((allocation, arrayIndex) => {
            expect(allocation.left._).toBe("Local");
            if (allocation.left._ !== "Local" || allocation.right._ !== "NewArrayExpr") return;

            const arrayName = allocation.left.name;
            const stores = assigns(stmts).filter((stmt) =>
                stmt.left._ === "ArrayRef"
                && stmt.left.array._ === "Local"
                && stmt.left.array.name === arrayName,
            );
            const storedIndices = stores.map((stmt) =>
                stmt.left._ === "ArrayRef" && stmt.left.index._ === "Constant" ? stmt.left.index.value : "invalid",
            );

            expect(allocation.right.size).toMatchObject({ _: "Constant", value: String(nativeArrays[arrayIndex].length) });
            expect(storedIndices).toEqual(Object.keys(nativeArrays[arrayIndex]));
        });
    });

    it("uses the contextual element type for an empty array literal", () => {
        const all = assigns(bodyStmts("const values: number[] = [];"));
        expect(all[0]).toMatchObject({
            left: { _: "Local", type: { _: "ArrayType", elementType: { _: "NumberType" } } },
            right: { _: "NewArrayExpr", elementType: { _: "NumberType" } },
        });
    });

    it("preserves the element type of a numeric Array constructor", () => {
        const all = assigns(bodyStmts("let n = 3; let flags = new Array<boolean>(n);"));
        const allocation = all.find((stmt) => stmt.right._ === "NewArrayExpr");
        expect(allocation).toMatchObject({
            left: { _: "Local", type: { _: "ArrayType", elementType: { _: "BooleanType" } } },
            right: {
                _: "NewArrayExpr",
                elementType: { _: "BooleanType" },
                size: { _: "Local", type: { _: "NumberType" } },
            },
        });
        expect(all.some((stmt) => stmt.right._ === "InstanceCallExpr")).toBe(false);
    });

    it("preserves nested element types for multidimensional arrays", () => {
        const literal = assigns(bodyStmts("const matrix: number[][] = [[1], [2]];"));
        const outerAllocation = literal.find(
            (stmt) => stmt.right._ === "NewArrayExpr" && stmt.right.size.value === "2" && stmt.left._ === "Local" && stmt.left.type._ === "ArrayType" && stmt.left.type.dimensions === 2,
        );
        expect(outerAllocation).toMatchObject({
            right: {
                _: "NewArrayExpr",
                elementType: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 1 },
            },
        });
        expect(literal.some((stmt) => stmt.left._ === "ArrayRef" && stmt.left.type._ === "ArrayType" && stmt.left.type.dimensions === 1)).toBe(true);

        const inferred = assigns(bodyStmts("const matrix = [[1], [2]];"));
        expect(inferred.find((stmt) => stmt.right._ === "NewArrayExpr" && stmt.left._ === "Local" && stmt.left.type._ === "ArrayType" && stmt.left.type.dimensions === 2)).toMatchObject({
            right: {
                _: "NewArrayExpr",
                elementType: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 1 },
            },
        });

        const constructor = assigns(bodyStmts("const matrix = new Array<number[]>(3);"));
        expect(constructor.find((stmt) => stmt.right._ === "NewArrayExpr")).toMatchObject({
            right: {
                _: "NewArrayExpr",
                elementType: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 1 },
            },
        });

        const cube = assigns(bodyStmts("const cube = new Array<number[][]>(3);"));
        expect(cube.find((stmt) => stmt.right._ === "NewArrayExpr")).toMatchObject({
            left: { _: "Local", type: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 3 } },
            right: {
                _: "NewArrayExpr",
                elementType: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 2 },
            },
        });

        const hypercube = assigns(bodyStmts("const hypercube = new Array<number[][][]>(3);"));
        expect(hypercube.find((stmt) => stmt.right._ === "NewArrayExpr")).toMatchObject({
            left: { _: "Local", type: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 4 } },
            right: {
                _: "NewArrayExpr",
                elementType: { _: "ArrayType", elementType: { _: "NumberType" }, dimensions: 3 },
            },
        });
    });

    it("keeps the one-element Array overload as a constructor call", () => {
        const all = assigns(bodyStmts('let values = new Array<string>("x");'));
        expect(all.some((stmt) => stmt.right._ === "NewArrayExpr")).toBe(false);
        expect(all.some((stmt) => stmt.right._ === "InstanceCallExpr")).toBe(true);
    });

    it("lowers element reads and writes through ArrayRef", () => {
        const stmts = bodyStmts("let arr = [1]; let v = arr[0]; arr[0] = 5;");
        const all = assigns(stmts);
        const read = assignmentTo(stmts, "v")!;
        expect(read.right).toMatchObject({ _: "ArrayRef", array: { _: "Local" } });
        const write = all[all.length - 1];
        expect(write).toMatchObject({
            left: { _: "ArrayRef", array: { _: "Local" } },
            right: { _: "Constant", value: "5" },
        });
    });

    it("lowers instance field reads/writes through InstanceFieldRef", () => {
        const source = `
            class A { f: number = 0; }
            let a = new A();
            let v = a.f;
            a.f = 5;
        `;
        const stmts = bodyStmts(source);
        const all = assigns(stmts);
        const classSig = { name: "A", declaringFile: { projectName: "proj", fileName: "test.ts" } };
        const read = assignmentTo(stmts, "v")!;
        expect(read.right).toEqual({
            _: "InstanceFieldRef",
            instance: expect.objectContaining({ _: "Local" }),
            field: { declaringClass: classSig, name: "f", type: { _: "NumberType" } },
        });
        const write = all[all.length - 1];
        expect(write.left).toMatchObject({ _: "InstanceFieldRef", field: { name: "f" } });
        expect(write.right).toEqual({ _: "Constant", value: "5", type: { _: "NumberType" } });
    });

    it("lowers static field access (enum members) through StaticFieldRef", () => {
        const stmts = bodyStmts("enum E { A, B }\nlet v = E.A;");
        const read = assigns(stmts)[0];
        expect(read.right).toEqual({
            _: "StaticFieldRef",
            field: {
                declaringClass: { name: "E", declaringFile: { projectName: "proj", fileName: "test.ts" } },
                name: "A",
                type: {
                    _: "EnumValueType",
                    signature: { name: "E", declaringFile: { projectName: "proj", fileName: "test.ts" } },
                    name: "A",
                },
            },
        });
    });

    it("desugars compound assignment into load-op-store", () => {
        const stmts = bodyStmts("let x = 1; x += 2;");
        const all = assigns(stmts);
        const compound = all.find((stmt) => stmt.right._ === "BinopExpr" && stmt.right.op === "+")!;
        expect(compound).toMatchObject({
            left: { _: "Local" },
            right: {
                _: "BinopExpr",
                op: "+",
                left: { _: "Local" },
                right: { _: "Constant", value: "2" },
            },
        });
        expect(all).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "StaticFieldRef", field: expect.objectContaining({ name: "x" }) }),
            right: compound.left,
        }));
    });

    it("keeps shadowed block-scoped declarations in distinct typed locals", () => {
        const { file } = lower(`
            function f(): number {
                let value = 1;
                { let value = "inner"; console.log(value); }
                return value;
            }
        `);
        const method = methodByName(file, "f");
        expect(method.body!.locals).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: "value", type: { _: "NumberType" } }),
            expect.objectContaining({ name: "value$1", type: { _: "StringType" } }),
        ]));
        const stmts = singleBlockStmts(method);
        expect(stmts.find((stmt) => stmt._ === "CallStmt")).toMatchObject({
            expr: { args: [{ _: "Local", name: "value$1" }] },
        });
        expect(stmts.find((stmt) => stmt._ === "ReturnStmt")).toMatchObject({ arg: { _: "Local", name: "value" } });
    });

    it("lowers increments with the ++ unop", () => {
        const stmts = bodyStmts("let x = 1; x++;");
        const inc = assigns(stmts).find((a) => a.right._ === "UnopExpr")!;
        expect(inc).toMatchObject({
            left: { _: "Local" },
            right: { _: "UnopExpr", op: "++", arg: { _: "Local" } },
        });
        expect(assigns(stmts)).toContainEqual(expect.objectContaining({
            left: expect.objectContaining({ _: "StaticFieldRef", field: expect.objectContaining({ name: "x" }) }),
            right: inc.left,
        }));
    });

    it("returns the OLD value for postfix and the NEW value for prefix inc/dec on fields", () => {
        const source = `
            class C { f: number = 0; }
            let c = new C();
            let post = c.f++;
            let pre = ++c.f;
        `;
        const stmts = bodyStmts(source);
        const all = assigns(stmts);

        // Postfix returns the numeric old value after loading the field once.
        const postAssign = assignmentTo(stmts, "post")!;
        const postSource = (postAssign.right as { name: string }).name;
        const oldLoad = all.find((a) => a.left._ === "Local" && a.left.name === postSource)!;
        expect(oldLoad.right._).toBe("ToNumericExpr");
        if (oldLoad.right._ !== "ToNumericExpr" || oldLoad.right.arg._ !== "Local") {
            throw new Error("expected a converted numeric old value");
        }
        const rawSource = oldLoad.right.arg.name;
        const rawLoad = all.find((a) => a.left._ === "Local" && a.left.name === rawSource)!;
        expect(rawLoad.right._).toBe("InstanceFieldRef");

        // Prefix returns the updated value.
        const preAssign = assignmentTo(stmts, "pre")!;
        const preSource = (preAssign.right as { name: string }).name;
        const newCompute = all.find((a) => a.left._ === "Local" && a.left.name === preSource)!;
        expect(newCompute.right._).toBe("UnopExpr"); // holds the UPDATED value
    });

    it("ignores TS fake `this` parameters", () => {
        const { file } = lower(`
            function f(this: Window, x: number): number {
                return x;
            }
        `);
        const method = methodByName(file, "f");
        expect(method.signature.parameters).toEqual([{ name: "x", type: { _: "NumberType" } }]);
        const stmts = singleBlockStmts(method);
        // x binds to ParameterRef(0) — the fake `this` must not shift indices
        expect(stmts[0]).toMatchObject({
            left: { _: "Local", name: "x" },
            right: { _: "ParameterRef", index: 0 },
        });
        // and the `this` local still comes from ThisRef, not a ParameterRef
        expect(stmts[1]).toMatchObject({ left: { name: "this" }, right: { _: "ThisRef" } });
    });

    it("lifts nested function declarations as lexical closures", () => {
        const source = `
            function outer(n: number): number {
                function inner(k: number): number {
                    return k + 1;
                }
                return inner(n);
            }
        `;
        const { file } = lower(source);
        const inner = methodByName(file, "%AM0$outer");
        expect(inner.body).toBeDefined();
        expect(inner.signature.parameters).toEqual([{ name: "k", type: { _: "NumberType" } }]);
        // and the hoisted local is called through its closure pointer
        const outer = methodByName(file, "outer");
        const call = outer
            .body!.cfg.blocks.flatMap((b) => b.stmts)
            .find((s) => s._ === "AssignStmt" && s.right._ === "PtrCallExpr");
        expect(call).toMatchObject({
            right: { _: "PtrCallExpr", ptr: { _: "Local" } },
        });
    });

    it("lowers template literals into string concatenation chains", () => {
        const stmts = bodyStmts("let n = 1; let s = `a${n}b`;");
        const all = assigns(stmts);
        const concatenations = all.filter((stmt) => stmt.right._ === "BinopExpr" && stmt.right.op === "+");
        expect(concatenations[0].right).toMatchObject({
            _: "BinopExpr",
            op: "+",
            left: { _: "Constant", value: "a" },
            right: { _: "Local" },
        });
        expect(concatenations[1].right).toMatchObject({
            _: "BinopExpr",
            op: "+",
            left: { _: "Local" },
            right: { _: "Constant", value: "b" },
        });
        expect(assignmentTo(stmts, "s")).toBeDefined();
    });

    it("lowers throw statements", () => {
        const { file } = lower(`throw new Error("boom");`);
        const stmts = singleBlockStmts(defaultMethod(file));
        const last = stmts[stmts.length - 1];
        expect(last).toMatchObject({ _: "ThrowStmt", arg: { _: "Local" } });
    });

    it("degrades unsupported expressions to raw fallback values hoisted into temps", () => {
        const { file, diagnostics } = lower("let p = class { static x = 1; };");
        const stmts = singleBlockStmts(defaultMethod(file));
        // raw values are only legal as the RHS of a Local assignment: %0 := <raw>; p := %0
        const rawAssign = stmts.find(
            (s): s is AssignStmtDto => s._ === "AssignStmt" && (s.right as { _: string })._ === "UnsupportedValue",
        );
        expect(rawAssign).toBeDefined();
        expect(rawAssign!.left).toMatchObject({ _: "Local", name: "%0" });
        expect((rawAssign!.right as unknown as { type: unknown }).type).toBeDefined();
        const pAssign = assignmentTo(stmts, "p");
        expect(pAssign!.right).toMatchObject({ _: "Local", name: "%0" });
        expect(diagnostics.messages.length).toBeGreaterThan(0);
    });

    it("hoists raw fallbacks out of ref stores and call arguments", () => {
        const { file } = lower(`
            let holder: { ctor?: unknown } = {};
            holder.ctor = class { static x = 1; };
            console.log(class { static y = 2; });
        `);
        const stmts = defaultMethod(file).body!.cfg.blocks.flatMap((block) => block.stmts);

        expect(stmts.filter((stmt) => stmt._ === "AssignStmt" && stmt.right._ === "UnsupportedValue"))
            .toHaveLength(2);

        for (const s of stmts) {
            if (s._ === "AssignStmt" && s.left._ !== "Local") {
                expect((s.right as { _: string })._).not.toMatch(/^Unsupported/);
            }
            if (s._ === "CallStmt") {
                for (const arg of s.expr.args) {
                    expect((arg as { _: string })._).not.toMatch(/^Unsupported/);
                }
            }
        }
    });

    it("lowers typeof/await/cast expressions", () => {
        const stmts = bodyStmts(`
            let x = 1;
            let t = typeof x;
            let c = x as unknown;
        `);
        const all = assigns(stmts);
        expect(all.find((stmt) => stmt.right._ === "TypeOfExpr")!.right)
            .toMatchObject({ _: "TypeOfExpr", arg: { _: "Local" } });
        expect(all.find((stmt) => stmt.right._ === "CastExpr")!.right)
            .toMatchObject({ _: "CastExpr", arg: { _: "Local" }, type: { _: "UnknownType" } });
    });

    it("lowers instanceof", () => {
        const stmts = bodyStmts("class C {}\nlet o = new C();\nlet b = o instanceof C;");
        const check = assigns(stmts).find((a) => a.right._ === "InstanceOfExpr")!;
        expect(check.right).toMatchObject({
            _: "InstanceOfExpr",
            arg: { _: "Local" },
            checkValue: { _: "ClassValueRef", signature: { name: "C" } },
            checkType: { _: "ClassType", signature: { name: "C" } },
        });
    });
});
