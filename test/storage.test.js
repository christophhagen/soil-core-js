import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    InMemoryStorage, ObservingStorage, PathRules, Sample, SampleTree, SharedObservingStorage, Value,
} from "../src/index.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The values of samples (integers stored as numbers) */
const values = (samples) => samples.map(({ value }) => value.content);
const range = (start, end) => Array.from({ length: end - start }, (_, index) => start + index);

describe("Path rules", () => {

    // `/a=1`, `/b=2`, `/b/c=3`, `/d=4`
    const tree = SampleTree.from({ a: 1, b: { c: 3 }, d: 4 });
    tree.node(["b"]).merge(SampleTree.value(2));

    test("Copies are independent", () => {
        const rules = new PathRules();
        rules.include(["a"]);
        const copy = rules.copy();
        copy.exclude(["a"]);
        assert.ok(rules.isIncluded(["a"]));
        assert.ok(!copy.isIncluded(["a"]));
    });

    test("Rules apply below a path up to their depth, and smaller depths take precedence", () => {
        const rules = new PathRules();
        rules.include(["a"], 3);
        rules.exclude(["a"], 2);
        rules.include(["a"], 1);
        assert.deepStrictEqual([0, 1, 2, 3, 4].map((depth) => rules.isIncluded(["a", ..."xxxx".slice(0, depth)])),
            [true, true, false, true, false]);
        // A deeper node decides first
        rules.exclude(["a", "x"], 0);
        assert.ok(!rules.isIncluded(["a", "x"]));
        assert.ok(rules.isIncluded(["a", "y"]));
        // The opposite rule with the same depth is replaced, and negative depths are zero
        rules.include(["a", "x"], -1);
        assert.ok(rules.isIncluded(["a", "x"]));
        assert.equal(rules.totalNumberOfRules, 4);
        assert.ok(!new PathRules().isIncluded([]));
    });

    test("Full inclusion of a region", () => {
        const rules = new PathRules();
        rules.include(["a"], null);
        rules.exclude(["a", "x"], null);
        assert.ok(rules.includesAll(["a", "b"], null));
        assert.ok(!rules.includesAll(["a"], null));
        assert.ok(!rules.includesAll(["a", "x"], 0));
        assert.ok(!rules.includesAll([], 0));

        const limited = new PathRules();
        limited.include(["a"], 1);
        assert.ok(limited.includesAll(["a"], 1));
        assert.ok(!limited.includesAll(["a"], 2));
        assert.ok(!limited.includesAll(["a"], null));
    });

    test("Partial inclusion of a region", () => {
        const rules = new PathRules();
        rules.include(["a", "b"], 0);
        assert.ok(rules.includesAny([], null));
        assert.ok(rules.includesAny(["a"], 1));
        assert.ok(!rules.includesAny(["a"], 0));
        assert.ok(!rules.includesAny(["c"], null));
        assert.ok(!new PathRules().includesAny([], null));
    });

    test("Reduction keeps the structure leading to included nodes", () => {
        const rules = new PathRules();
        rules.include(["a"]);
        rules.include(["b", "c"]);
        const { tree: reduced, didRemove } = rules.reduceReportingRemovals(tree);
        assert.ok(didRemove);
        assert.deepStrictEqual([...reduced.children.keys()], ["a", "b"]);
        assert.equal(reduced.node(["b"]).samples.length, 0);
        assert.equal(reduced.node(["b", "c"]).currentValue.content, 3);
    });

    test("Reduction without removals", () => {
        const rules = new PathRules();
        rules.include([]);
        const { tree: reduced, didRemove } = rules.reduceReportingRemovals(tree);
        assert.equal(reduced.totalNumberOfSamples, 4);
        assert.ok(!didRemove);
    });

    test("Reduction of trees without samples", () => {
        const structure = new SampleTree([], { a: new SampleTree(), b: new SampleTree() });
        const rules = new PathRules();
        rules.include(["a"]);
        assert.equal(rules.reduce(structure), null);
        assert.deepStrictEqual([...rules.reduce(structure, [], { keepingEmptyNodes: true }).children.keys()], ["a"]);
    });

    test("Reduction at a path", () => {
        const rules = new PathRules();
        rules.include(["x", "a"]);
        assert.deepStrictEqual([...rules.reduce(tree, ["x"]).children.keys()], ["a"]);
    });

    test("Included nodes of a tree", () => {
        const rules = new PathRules();
        rules.include([]);
        rules.exclude(["b"], 0);
        assert.deepStrictEqual(rules.includedNodes(tree), [[], ["a"], ["b", "c"], ["d"]]);
    });

    test("Delete rules", () => {
        const rules = new PathRules();
        rules.include(["a", "b"]);
        rules.include(["c"]);
        rules.deleteRules(["a"]);
        assert.ok(!rules.isIncluded(["a", "b"]));
        assert.ok(rules.isIncluded(["c"]));
        assert.equal(rules.totalNumberOfRules, 1);
        assert.deepStrictEqual([...rules.rules()], [{ type: "include", path: ["c"], depth: null }]);
        rules.deleteAllRules();
        assert.ok(rules.isEmpty);
        assert.ok(!rules.hasRulesInTree);
        // Deletion with a depth keeps deeper rules
        rules.include(["a"]);
        rules.include(["a", "b", "c"]);
        rules.deleteRules([], 1);
        assert.deepStrictEqual([...rules.rules()], [{ type: "include", path: ["a", "b", "c"], depth: null }]);
    });
});

describe("In-memory storage", () => {

    test("The history is limited", () => {
        const storage = new InMemoryStorage({ historyLimit: 3 });
        for (const time of range(0, 5)) storage.acceptSync(SampleTree.from({ a: time, b: { c: time } }, time));
        // An older sample is removed right away
        storage.acceptSync(new SampleTree([new Sample(-1, -1)]), ["a"]);
        assert.deepStrictEqual(values(storage.samplesSync(["a"])), [2, 3, 4]);
        storage.acceptSync(new SampleTree([new Sample(5, 5)]), ["a"]);
        assert.deepStrictEqual(values(storage.samplesSync(["a"])), [3, 4, 5]);
        assert.deepStrictEqual(values(storage.samplesSync(["b", "c"])), [2, 3, 4]);
        assert.throws(() => new InMemoryStorage({ historyLimit: 0 }), RangeError);
    });

    /** A storage with the samples 0..<100 at path `a`, inserted in random order, with the value as the timestamp */
    function storageWithSamples() {
        const storage = new InMemoryStorage();
        const samples = range(0, 100).map((index) => new Sample(index, index));
        for (let index = samples.length - 1; index > 0; index -= 1) {
            const other = Math.floor(Math.random() * (index + 1));
            [samples[index], samples[other]] = [samples[other], samples[index]];
        }
        for (const sample of samples) storage.acceptSync(new SampleTree([sample]), ["a"]);
        return storage;
    }

    test("Selection of samples, as specified by the Swift `Provider`", async () => {
        const storage = storageWithSamples();
        const samples = (options) => storage.samples(["a"], options).then(values);
        assert.deepStrictEqual(await samples(), range(0, 100));
        // Without start, the limit selects the newest samples
        assert.deepStrictEqual(await samples({ limit: 10 }), range(90, 100));
        // With a start, the oldest after the start
        assert.deepStrictEqual(await samples({ from: 49.5 }), range(50, 100));
        assert.deepStrictEqual(await samples({ from: 49.5, limit: 20 }), range(50, 70));
        assert.deepStrictEqual(await samples({ from: 100 }), []);
        // The end is inclusive
        assert.deepStrictEqual(await samples({ to: 49 }), range(0, 50));
        assert.deepStrictEqual(await samples({ to: 49.5, limit: 20 }), range(30, 50));
        assert.deepStrictEqual(await samples({ to: -10 }), []);
        // The start is exclusive
        assert.deepStrictEqual(await samples({ from: 49, to: 69 }), range(50, 70));
        assert.deepStrictEqual(await samples({ from: 49.5, to: 69.5, limit: 10 }), range(50, 60));
        assert.deepStrictEqual(await samples({ from: -20, to: -10 }), []);
        // Reversed intervals select `to <= t < from`, newest first
        assert.deepStrictEqual(await samples({ from: 69.5, to: 49.5, limit: 10 }), range(60, 70));
        assert.deepStrictEqual(await samples({ from: 70, to: 50 }), range(50, 70));
        assert.deepStrictEqual(await samples({ from: -10, to: -20 }), []);
        assert.deepStrictEqual(await samples({ from: 50, to: 50 }), []);
        assert.deepStrictEqual(await samples({ limit: 0 }), []);
    });

    test("Samples without timestamp get the current time, and timestamps are unique", async () => {
        const storage = new InMemoryStorage();
        const before = Date.now() / 1000;
        await storage.write(["a"], 1);
        await storage.write(["a"], 2, { time: 5 });
        await storage.write(["a"], 3, { time: 5 });
        const samples = storage.samplesSync(["a"]);
        assert.deepStrictEqual(values(samples), [3, 1]);
        assert.ok(samples[1].time >= before);
        assert.equal(storage.valueSync(["a"]).content, 1);
        assert.equal(storage.valueSync(["a"], { before: 6 }).content, 3);
        assert.equal(storage.valueSync(["b"]), null);
    });

    test("Samples stored within the same millisecond are kept", (context) => {
        const millisecond = 1_700_000_000_123;
        context.mock.method(Date, "now", () => millisecond);
        const storage = new InMemoryStorage();
        for (const value of [1, 2, 3]) storage.acceptSync(SampleTree.value(value), ["a"]);
        const samples = storage.samplesSync(["a"]);
        assert.deepStrictEqual(values(samples), [1, 2, 3]);
        // Microsecond steps, within the current millisecond
        assert.deepStrictEqual(samples.map(({ time }) => Math.round(time * 1e6 - millisecond * 1e3)), [0, 1, 2]);
        assert.equal(storage.valueSync(["a"]).content, 3);
        assert.equal(storage.treeSync(["a"]).currentValue.content, 3);
        assert.deepStrictEqual(storage.treeSync([], { limit: 1 }).toJS(), { a: 3 });
        assert.deepStrictEqual(Object.fromEntries(Array.from(storage.childValues([]), ([name, value]) => [name, value.content])), { a: 3 });
        // A newer sample (e.g. in the future) doesn't change the time of the current one
        storage.acceptSync(SampleTree.value(4, 2e9), ["b"]);
        storage.acceptSync(SampleTree.value(5), ["b"]);
        assert.deepStrictEqual(storage.samplesSync(["b"]).map(({ time }) => time), [millisecond / 1000, 2e9]);
        // At most 1000 samples are kept apart within a millisecond, later ones replace the sample at the current time
        for (let index = 0; index < 1000; index += 1) storage.acceptSync(SampleTree.value(index), ["c"]);
        storage.acceptSync(SampleTree.value("last"), ["c"]);
        assert.equal(storage.samplesSync(["c"]).length, 1000);
        assert.ok(storage.samplesSync(["c"]).every(({ time }) => time < (millisecond + 1) / 1000));
    });

    test("Trees", async () => {
        const storage = new InMemoryStorage();
        await storage.writeTree(["r"], { a: 1, b: { c: 2, d: 3 } }, { time: 1 });
        await storage.writeTree(["r"], { a: 4, b: { c: 5 } }, { time: 2 });
        assert.deepStrictEqual((await storage.currentTree(["r"])).toJS(), { a: 4, b: { c: 5, d: 3 } });
        assert.deepStrictEqual((await storage.tree(["r"], { depth: 1 })).toJS(), { a: 4, b: {} });
        assert.deepStrictEqual(values((await storage.tree(["r"], { from: 0, to: 1 })).node(["b", "c"]).samples), [2]);
        // A limit of 0 provides the structure
        const structure = await storage.tree(["r"], { limit: 0 });
        assert.equal(structure.totalNumberOfSamples, 0);
        assert.deepStrictEqual([...structure.node(["b"]).children.keys()], ["c", "d"]);
        assert.ok((await storage.tree(["x"])).isEmpty);
        assert.deepStrictEqual(Object.fromEntries(Array.from(storage.childValues(["r", "b"]), ([key, value]) => [key, value.content])), { c: 5, d: 3 });
    });

    test("Deletion", async () => {
        const storage = storageWithSamples();
        // The newest sample
        await storage.delete(["a"], { limit: 1 });
        assert.deepStrictEqual(values(storage.samplesSync(["a"])), range(0, 99));
        // The oldest two samples after the start
        await storage.delete(["a"], { from: 9, limit: 2 });
        assert.deepStrictEqual(values(storage.samplesSync(["a"], { to: 15 })), [...range(0, 10), ...range(12, 16)]);
        // Reversed interval
        await storage.delete(["a"], { from: 20, to: 15 });
        assert.deepStrictEqual(values(storage.samplesSync(["a"], { from: 11, to: 22 })), [12, 13, 14, 20, 21, 22]);
        // A limit of zero deletes nothing
        await storage.delete(["a"], { limit: 0 });
        assert.equal(storage.samplesSync(["a"]).length, 92);

        // Empty nodes are removed, up to the depth
        await storage.writeTree(["t"], { a: { b: 1 }, c: 2 }, { time: 1 });
        await storage.delete(["t"], { depth: 1 });
        assert.deepStrictEqual((await storage.currentTree(["t"])).toJS(), { a: { b: 1 } });
        await storage.delete(["t"]);
        assert.deepStrictEqual([...(await storage.tree([], { limit: 0 })).children.keys()], ["a", "t"]);
        await storage.delete(["missing"]);
    });
});

describe("Observing storage", () => {

    test("Data is stored, and the subscribed part is forwarded", async () => {
        const observing = new ObservingStorage(new InMemoryStorage());
        const received = [];
        observing.setReceiver({ accept: (tree, path) => { received.push([path.join("/"), tree.toJS()]); } });
        await observing.include(["a"]);
        await observing.exclude(["a", "x"]);
        await observing.writeTree([], { a: { x: 1, y: 2 }, b: 3 });
        await observing.writeTree(["b"], { c: 1 });
        await observing.writeTree(["a", "x"], 1);
        // The smallest tree containing the remaining data is forwarded
        assert.deepStrictEqual(received, [["a/y", 2]]);
        assert.deepStrictEqual((await observing.currentTree([])).toJS(), { a: { x: 1, y: 2 }, b: 3 });
        assert.equal((await observing.currentValue(["b", "c"])).content, 1);
        assert.ok(observing.isSubscribed(["a", "y"]));
        assert.ok(!observing.isSubscribed(["a", "x"]));
        await observing.deleteRules(["a"]);
        assert.ok(!observing.isSubscribed(["a", "y"]));
    });

    test("Shared storage distributes to all clients", async () => {
        const shared = new SharedObservingStorage(new InMemoryStorage());
        const first = shared.makeClient();
        const second = shared.makeClient();
        const received = { first: [], second: [] };
        first.setReceiver({ accept: (tree, path) => { received.first.push([path.join("/"), tree.toJS()]); } });
        second.setReceiver({ accept: (tree, path) => { received.second.push([path.join("/"), tree.toJS()]); } });
        await first.include(["a"]);
        await second.include([]);
        await second.write(["a"], 1);
        await first.write(["b"], 2);
        await settle();
        assert.deepStrictEqual(received, { first: [["a", 1]], second: [["a", 1], ["b", 2]] });
        assert.equal((await first.currentValue(["b"])).content, 2);
        assert.equal(shared.clientCount, 2);
        second.close();
        assert.equal(shared.clientCount, 1);
        await first.write(["a"], 3);
        await settle();
        assert.equal(received.second.length, 2);
    });
});

test("Values of trees", () => {
    const tree = SampleTree.from({ a: 1, b: { c: "x" } });
    assert.ok(tree.mergedValue.equals(Value.map({ a: 1, b: { c: "x" } })));
    assert.equal(tree.numberOfNodesWithSamples, 2);
});
