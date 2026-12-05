import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatPath, parsePath, Sample, SampleTree, Value } from "../src/index.js";

describe("Value", () => {

    test("Conversion from JavaScript", () => {
        const types = [
            [null, "null"], [undefined, "null"], [true, "integer"], [5, "integer"], [5n, "integer"], [5.5, "double"], [-0, "double"],
            [1e300, "double"], [NaN, "double"], ["a", "string"], [new Date(), "double"], [new ArrayBuffer(1), "data"],
            [new Uint16Array(2), "data"], [[1], "list"], [{ a: 1 }, "map"], [new Map([["a", 1]]), "map"], [Object.create(null), "map"],
        ];
        for (const [value, type] of types) {
            assert.equal(Value.from(value).type, type);
        }
        for (const value of [Symbol("a"), () => {}, new (class A {})(), new Map([[1, 1]]), [() => {}]]) {
            assert.throws(() => Value.from(value), TypeError);
        }
    });

    test("Conversion to JavaScript", () => {
        const object = { a: [1, "b", null, { c: 1.5 }], d: 2n ** 60n };
        assert.deepStrictEqual(Value.from(object).toJS(), object);
        assert.equal(Value.integer(2n ** 60n).number, 2 ** 60);
        assert.equal(Value.string("1").number, null);
    });

    test("Invalid values", () => {
        assert.throws(() => Value.integer(1.5), TypeError);
        assert.throws(() => Value.integer("1"), TypeError);
        assert.throws(() => Value.integer(2n ** 63n), RangeError);
        assert.throws(() => Value.double("1"), TypeError);
        assert.throws(() => Value.string(1), TypeError);
        assert.throws(() => Value.path("a"), TypeError);
        assert.throws(() => Value.data("a"), TypeError);
    });

    test("Equality", () => {
        const create = () => Value.from({ a: [1, 2.5, "x"], b: new Uint8Array([1]), c: Value.path(["a"]) });
        assert.ok(create().equals(create()));
        assert.ok(!Value.integer(1).equals(Value.double(1)));
        assert.ok(!Value.list([1]).equals(Value.list([1, 2])));
        assert.ok(!Value.map({ a: null }).equals(Value.map({ b: null })));
    });

    test("Data is copied", () => {
        const bytes = new Uint8Array([1, 2, 3]);
        const value = Value.data(bytes.subarray(1));
        bytes[1] = 9;
        assert.deepStrictEqual(value.content, new Uint8Array([2, 3]));
    });
});

describe("SampleTree", () => {

    test("Samples are sorted", () => {
        const tree = new SampleTree([new Sample(1), new Sample(2, 20), new Sample(3, new Date(10_000))]);
        assert.deepStrictEqual(tree.samples.map(({ time }) => time), [10, 20, null]);
        assert.equal(tree.newestValue.content, 1);
    });

    test("Creation from objects", () => {
        const tree = SampleTree.from({ a: { b: 1, c: Value.map({ d: 2 }) }, e: SampleTree.value(5) }, 7);
        assert.deepStrictEqual(Array.from(tree.nodes(["x"]), ({ path, samples }) => [path, samples[0].value.toJS(), samples[0].time]), [
            [["x", "a", "b"], 1, 7],
            [["x", "a", "c"], { d: 2 }, 7],
            [["x", "e"], 5, null],
        ]);
        assert.equal(tree.node(["a", "b"]).newestValue.content, 1);
        assert.equal(tree.node(["a", "x"]), null);
        assert.deepStrictEqual(Array.from(tree.limited(1).nodes(), ({ path }) => path), [["e"]]);
        assert.ok(tree.limited(0).isEmpty);
    });

    test("Invalid timestamps", () => {
        assert.throws(() => new Sample(1, NaN), TypeError);
        assert.throws(() => new Sample(1, new Date(NaN)), TypeError);
        assert.throws(() => new Sample(1, "2020"), TypeError);
    });
});

test("Path conversion", () => {
    assert.deepStrictEqual(parsePath("/a//b/"), ["a", "b"]);
    assert.deepStrictEqual(parsePath("/"), []);
    assert.equal(formatPath(["a", "b"]), "/a/b");
});

test("Unique timestamps", () => {
    const tree = new SampleTree([new Sample(1, 2), new Sample(2), new Sample(3, 2), new Sample(4), new Sample(5, 1)]);
    assert.deepStrictEqual(tree.samples.map(({ value }) => value.content), [5, 3, 4]);
    tree.merge(new SampleTree([new Sample(6, 1)]));
    assert.deepStrictEqual(tree.samples.map(({ value }) => value.content), [6, 3, 4]);
});

test("Equivalent names", () => {
    const composed = "é";
    const decomposed = "é";
    const tree = SampleTree.from({ [composed]: 1, [decomposed]: 2 });
    assert.deepStrictEqual([...tree.children.keys()], [composed]);
    assert.equal(tree.node([decomposed]).newestValue.content, 2);
    tree.merge(SampleTree.value(3), [decomposed]);
    assert.equal(tree.children.size, 1);
    assert.ok(Value.path([composed]).equals(Value.path([decomposed])));
    assert.deepStrictEqual([...Value.map({ [composed]: 1, [decomposed]: 2 }).content], [[composed, Value.integer(2)]]);
});
