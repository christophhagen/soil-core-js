import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    Message, MessageType, RemoteObservableStorage, Sample, SampleTree,
    SoilConnectionError, SoilEncodingError, SoilTimeoutError, Value, JsonEncoding,
} from "../src/index.js";

/** A connection where the test acts as the remote */
class FakeConnection {
    isOpen = false;
    sent = [];
    #encoding = new JsonEncoding();

    setReceiver(receiver) { this.receiver = receiver; }
    send(message) {
        if (!this.isOpen) throw new SoilConnectionError("Not open");
        this.sent.push(this.#encoding.decode(this.#encoding.encode(message)));
    }
    close() { this.drop(false); }

    open() { this.isOpen = true; this.receiver.didOpen(); }
    drop(willReconnect = true) { this.isOpen = false; this.receiver.didClose(willReconnect); }
    receive(message) { this.receiver.didReceive(message); }
    update(path, value, time = null) { this.receive(Message.tree(SampleTree.value(value, time), path)); }
    /** Get and remove all sent messages */
    take() { return this.sent.splice(0); }
    get types() { return this.sent.map(({ type }) => type); }
}

function create({ open = true, ...options } = {}) {
    const connection = new FakeConnection();
    const storage = new RemoteObservableStorage(connection, { unsubscribeDelay: 0.01, ...options });
    if (open) connection.open();
    return { connection, storage };
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const settle = () => sleep(0);

describe("Reading", () => {

    test("Responses are combined in any order, and filtered", async () => {
        const { connection, storage } = create();
        const result = storage.tree(["a"], { from: 5, to: new Date(10_000), limit: 3, depth: 2 });
        const [request] = connection.take();
        assert.deepStrictEqual({ ...request, data: null }, {
            type: MessageType.request, path: ["a"], time: 5, end: 10, count: 3, depth: 2, id: 1, data: null,
        });
        const respond = (tree, path, id = 1) => connection.receive(Message.tree(tree, path, { id, count: 3 }));
        respond(SampleTree.value(2, 8), ["a", "c"]);
        // Ignored, and not counted: not requested, too deep, above the requested path
        respond(SampleTree.value(0, 8), ["x"]);
        respond(SampleTree.value(0, 8), ["a", "b", "c", "d"]);
        respond(SampleTree.from({ a: { e: 3 } }, 9), []);
        // A different request
        respond(SampleTree.value(0, 8), ["a"], 9);
        // Too deep parts of a tree are dropped
        respond(SampleTree.from({ e: 3, b: { c: { d: 0 } } }, 9), ["a"]);
        // Samples outside of the interval are dropped, and the oldest three are selected
        respond(new SampleTree([new Sample(1, 7), new Sample(0, 6), new Sample(0, 9), new Sample(0, 11), new Sample(0, 5)]), ["a"]);
        const tree = await result;
        assert.deepStrictEqual(tree.samples.map(({ time }) => time), [6, 7, 9]);
        assert.equal(tree.node(["c"]).newestValue.content, 2);
        assert.equal(tree.node(["e"]).newestValue.content, 3);
        assert.deepStrictEqual(Array.from(tree.nodes(), ({ path }) => path.join("/")).sort(), ["", "c", "e"]);
    });

    test("Responses without count complete after the timeout", async () => {
        const { connection, storage } = create({ requestTimeout: 0.05 });
        let isComplete = false;
        const result = storage.tree(["a"]).then((tree) => { isComplete = true; return tree; });
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1 }));
        connection.receive(Message.tree(SampleTree.value(2, 2), ["a"], { id: 1 }));
        await settle();
        assert.equal(isComplete, false);
        assert.equal((await result).samples.length, 2);
    });

    test("Responses outside of the depth are not counted", async () => {
        const { connection, storage } = create();
        const result = storage.samples(["a"]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a", "b"], { id: 1, count: 1 }));
        connection.receive(Message.tree(SampleTree.value(2, 2), ["a"], { id: 1, count: 1 }));
        assert.deepStrictEqual((await result).map(({ time }) => time), [2]);
    });

    test("Missing values", async () => {
        const { connection, storage } = create();
        const result = storage.currentValue(["a"]);
        connection.receive(Message.tree(new SampleTree(), ["a"], { id: 1, count: 1 }));
        assert.equal(await result, null);
    });

    test("Incomplete responses deliver the received data", async () => {
        const { connection, storage } = create({ requestTimeout: 0.01 });
        let updates = 0;
        storage.observe([], () => { updates += 1; });
        const result = storage.tree([]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 2 }));
        assert.equal((await result).node(["a"]).newestValue.content, 1);
        // Late responses are dropped, and not distributed to observers
        connection.receive(Message.tree(SampleTree.value(1, 1), ["b"], { id: 1, count: 2 }));
        assert.equal(updates, 0);
    });

    test("Excess responses are dropped", async () => {
        const { connection, storage } = create();
        let updates = 0;
        storage.observe([], () => { updates += 1; });
        const result = storage.tree([]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 1 }));
        connection.receive(Message.tree(SampleTree.value(1, 1), ["b"], { id: 1, count: 1 }));
        assert.deepStrictEqual(Array.from((await result).nodes(), ({ path }) => path), [["a"]]);
        assert.equal(updates, 0);
    });

    test("Current values", async () => {
        const { connection, storage } = create();
        const result = storage.currentSample(["a"]);
        const [request] = connection.take();
        assert.deepStrictEqual([request.time, request.end, request.count, request.depth], [null, null, 1, 0]);
        // The newest sample is selected, even if the remote sends more
        connection.receive(Message.tree(new SampleTree([new Sample(1, 1), new Sample(2, 2)]), ["a"], { id: 1, count: 1 }));
        assert.equal((await result).time, 2);

        const before = storage.currentSample(["a"], { before: 5 });
        assert.deepStrictEqual([connection.sent[0].time, connection.sent[0].end], [null, 5]);
        connection.receive(Message.tree(new SampleTree([new Sample(1, 4), new Sample(2, 6)]), ["a"], { id: 2, count: 1 }));
        assert.equal((await before).time, 4);
    });

    test("Structure without samples", async () => {
        const { connection, storage } = create();
        const result = storage.tree(["a"], { limit: 0, depth: 1 });
        assert.equal(connection.sent[0].count, 0);
        connection.receive(Message.tree(SampleTree.from({ b: { c: 1 }, d: {} }, 1), ["a"], { id: 1, count: 1 }));
        const tree = await result;
        assert.ok(tree.isEmpty);
        assert.deepStrictEqual([...tree.children.keys()], ["b", "d"]);
        assert.equal(tree.node(["b", "c"]), null);
    });

    test("Requests are repeated after reconnecting", async () => {
        const { connection, storage } = create();
        const result = storage.tree([]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 2 }));
        connection.drop();
        connection.drop(); // A failed attempt to reconnect
        connection.open();
        assert.deepStrictEqual(connection.types, ["read", "read"]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["b"], { id: 1, count: 2 }));
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 2 }));
        assert.equal((await result).node(["a"]).samples.length, 1);
    });

    test("Invalid arguments", async () => {
        const { storage } = create();
        await assert.rejects(storage.tree("a"), TypeError);
        await assert.rejects(storage.tree(["a"], { from: "now" }), TypeError);
        await assert.rejects(storage.tree(["a"], { depth: -1 }), TypeError);
        await assert.rejects(storage.samples(["a"], { limit: 1.5 }), TypeError);
    });
});

describe("Writing", () => {

    test("Writes finish once sent", async () => {
        const { connection, storage } = create();
        await storage.write(["a"], Value.double(5), { time: 3 });
        const [message] = connection.take();
        // No id, since there are no acknowledgements
        assert.deepStrictEqual(message, new Message({ path: ["a"], data: SampleTree.value(Value.double(5), 3) }));
    });

    test("Operations are sent in order once connected", async () => {
        const { connection, storage } = create({ open: false });
        storage.observe(["x"], () => {}, { depth: 1 });
        let isDone = false;
        const operations = Promise.all([
            storage.write(["a"], 1),
            storage.delete(["a"], { to: 5, depth: 0, limit: 2 }),
        ]).then(() => { isDone = true; });
        await settle();
        assert.ok(!isDone);
        assert.equal(connection.sent.length, 0);
        connection.open();
        await operations;
        assert.deepStrictEqual(connection.types, ["include", "data", "delete"]);
        const deletion = connection.sent[2];
        assert.deepStrictEqual([deletion.path, deletion.time, deletion.end, deletion.depth, deletion.count, deletion.id], [["a"], null, 5, 0, 2, null]);
    });

    test("Expired writes are not sent later", async () => {
        const { connection, storage } = create({ open: false });
        await assert.rejects(storage.write(["a"], 1, { timeout: 0.01 }), SoilTimeoutError);
        connection.open();
        assert.equal(connection.sent.length, 0);
    });

    test("Sent writes are not repeated after reconnecting", async () => {
        const { connection, storage } = create();
        await storage.write(["a"], 1);
        connection.drop();
        // Kept until reconnected
        const write = storage.write(["b"], 1);
        connection.open();
        await write;
        assert.deepStrictEqual(connection.sent.map(({ path }) => path), [["a"], ["b"]]);
    });

    test("Infinite timeouts don't expire immediately", async () => {
        const { connection, storage } = create();
        const result = storage.tree(["a"], { timeout: Infinity });
        await sleep(0.01);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 1 }));
        assert.equal((await result).newestValue.content, 1);
    });

    test("A timeout of null doesn't expire", async () => {
        const { connection, storage } = create({ requestTimeout: null });
        const results = [storage.tree(["a"], { timeout: null }), storage.tree(["a"])];
        await sleep(0.01);
        for (const id of [1, 2]) connection.receive(Message.tree(SampleTree.value(id, 1), ["a"], { id, count: 1 }));
        assert.deepStrictEqual((await Promise.all(results)).map((tree) => tree.newestValue.content), [1, 2]);
        await assert.rejects(storage.tree(["a"], { timeout: -1 }), TypeError);
        await assert.rejects(storage.write(["a"], 1, { timeout: NaN }), TypeError);
        await assert.rejects(storage.write(["a"], 1, { timeout: "1" }), TypeError);
    });

    test("Errors", async () => {
        const { connection, storage } = create();
        await assert.rejects(storage.write(["a"], () => {}), TypeError);
        await assert.rejects(storage.write(["a"], 1, { time: Infinity }), TypeError);
        assert.equal(connection.sent.length, 0);
        connection.send = () => { throw new SoilEncodingError("Invalid"); };
        await assert.rejects(storage.write(["a"], 1), SoilEncodingError);
    });
});

describe("Observation", () => {

    test("Data is filtered by path and depth", () => {
        const { connection, storage } = create();
        const received = [];
        storage.observe(["a"], (tree, path) => {
            received.push(Array.from(tree.nodes(path), ({ path }) => path.join("/")));
        }, { depth: 1 });
        connection.update(["a"], 1);
        connection.update(["a", "b"], 1);
        connection.update(["a", "b", "c"], 1);
        connection.update(["b"], 1);
        connection.receive(Message.tree(SampleTree.from({ a: { b: 1, c: { d: 1 } }, b: 1 }), []));
        connection.receive(Message.tree(SampleTree.from({ b: 1 }), []));
        // Responses are not distributed
        connection.receive(Message.tree(SampleTree.value(1), ["a"], { id: 5, count: 1 }));
        assert.deepStrictEqual(received, [["a"], ["a/b"], ["a/b"]]);
    });

    test("Rules are shared between observers", async () => {
        const { connection, storage } = create();
        const stops = [
            storage.observe(["a"], () => {}, { depth: 1 }),
            storage.observe(["a"], () => {}, { depth: 0 }),
            storage.observe(["a"], () => {}),
            storage.observe(["a"], () => {}, { depth: 5 }),
        ];
        assert.deepStrictEqual(connection.take().map(({ type, depth }) => [type, depth]), [["include", 1], ["include", null]]);
        stops.slice(1).forEach((stop) => stop());
        await sleep(0.03);
        assert.equal(connection.sent.length, 0);
        stops[0]();
        stops[0]();
        // Observing again shortly after keeps the rule
        const stop = storage.observe(["a"], () => {});
        await sleep(0.03);
        assert.equal(connection.sent.length, 0);
        stop();
        await sleep(0.03);
        assert.deepStrictEqual(connection.take().map(({ type, path, depth }) => [type, path, depth]), [["clear", ["a"], 0]]);
        storage.observe(["a"], () => {});
        assert.deepStrictEqual(connection.types, ["include"]);
    });

    test("Subscriptions are restored", () => {
        const { connection, storage } = create();
        storage.observe(["a"], () => {}, { depth: 2 });
        connection.drop();
        storage.observe(["b"], () => {});
        connection.take();
        connection.open();
        assert.deepStrictEqual(connection.sent.map(({ path, depth }) => [path, depth]), [[["a"], 2], [["b"], null]]);
    });

    test("Rules deleted while disconnected are cleared before restoring", async () => {
        const { connection, storage } = create();
        await storage.include(["a"]);
        await storage.include(["b"], 1);
        connection.drop();
        await storage.deleteRules(["a"]);
        connection.take();
        connection.open();
        // All rules are removed at the remote, since the deletion was not sent
        assert.deepStrictEqual(connection.sent.map(({ type, path, depth }) => [type, path, depth]), [
            ["clear", [], null], ["include", ["b"], 1],
        ]);
        // Only once
        connection.drop();
        connection.take();
        connection.open();
        assert.deepStrictEqual(connection.types, ["include"]);
        // Also for the rules of observers removed while disconnected
        const stop = storage.observe(["c"], () => {});
        connection.drop();
        stop();
        await sleep(0.02);
        connection.take();
        connection.open();
        assert.deepStrictEqual(connection.types, ["clear", "include"]);
    });

    test("Observers can be removed by callbacks, and errors are contained", (context) => {
        const error = context.mock.method(console, "error", () => {});
        const { connection, storage } = create();
        let count = 0;
        storage.observe(["a"], () => { stop(); throw new Error("Expected"); });
        const stop = storage.observe(["a"], () => { count += 1; });
        storage.observe(["a"], () => { count += 10; });
        connection.update(["a"], 1);
        assert.equal(count, 10);
        assert.equal(error.mock.callCount(), 1);
    });
});

describe("Watching", () => {

    const respond = (connection, samples, path = ["a"]) => {
        const { id } = connection.take().findLast(({ type }) => type === MessageType.request);
        connection.receive(Message.tree(new SampleTree(samples), path, { id, count: 1 }));
        return settle();
    };

    test("Initial value and updates", async () => {
        const { connection, storage } = create();
        const values = [];
        const stop = storage.watch(["a"], (sample) => values.push(sample?.value.content ?? null));
        assert.deepStrictEqual(connection.types, ["include", "read"]);
        await respond(connection, []);
        connection.update(["a"], 1, 10);
        connection.update(["a"], 2, 9); // Older
        connection.update(["a"], 3);
        connection.update(["a"], 4, 11);
        connection.update(["a", "b"], 5, 12); // Different path
        stop();
        connection.update(["a"], 6, 13);
        assert.deepStrictEqual(values, [null, 1, 3, 4]);
    });

    test("Updates before the initial value", async () => {
        for (const [updateTime, loadedTime, expected] of [[10, 9, [1]], [10, 11, [1, 2]], [null, 11, [1]]]) {
            const { connection, storage } = create();
            const values = [];
            storage.watch(["a"], (sample) => values.push(sample.value.content));
            connection.update(["a"], 1, updateTime);
            await respond(connection, [new Sample(2, loadedTime)]);
            assert.deepStrictEqual(values, expected);
        }
    });

    test("Values are read again after reconnecting", async () => {
        const { connection, storage } = create({ open: false });
        const values = [];
        storage.watch(["a"], (sample) => values.push(sample.value.content));
        assert.equal(connection.sent.length, 0);
        connection.open();
        await respond(connection, [new Sample(1, 1)]);
        connection.drop();
        connection.open();
        await respond(connection, [new Sample(2, 2)]);
        // Connection lost while loading
        connection.drop();
        connection.open();
        connection.drop();
        connection.open();
        for (const { type, id } of connection.take()) {
            if (type !== MessageType.request) continue;
            connection.receive(Message.tree(SampleTree.value(3, 3), ["a"], { id, count: 1 }));
        }
        await settle();
        assert.deepStrictEqual(values, [1, 2, 3]);
    });

    test("Errors are reported", async () => {
        const { connection, storage } = create({ requestTimeout: 0.01 });
        // The socket is closing, so the request can't be sent
        connection.isOpen = false;
        const error = await new Promise((resolve) => storage.watch(["a"], () => {}, { onError: resolve }));
        assert.ok(error instanceof SoilTimeoutError);
    });

    test("Sample history", async () => {
        const { connection, storage } = create();
        let values = [];
        const time = Date.now() / 1000;
        storage.watchSamples(["a"], (samples) => { values = samples.map(({ value }) => value.content); }, { duration: 60, limit: 4 });
        const request = connection.sent[1];
        assert.ok(Math.abs(request.time - time) < 1 && Math.abs(request.time - request.end - 60) < 1e-3);
        assert.equal(request.count, 4);
        connection.update(["a"], 2, time - 2); // Part of the response
        connection.update(["a"], 3, time - 1); // Not part of the response
        connection.update(["a"], 4); // Assumed to be part of the response
        await respond(connection, [new Sample(2, time - 2), new Sample(1, time - 59.9)]);
        assert.deepStrictEqual(values, [1, 2, 3]);
        connection.update(["a"], 5, time - 1.5);
        assert.deepStrictEqual(values, [1, 2, 5, 3]);
        connection.update(["a"], 6);
        assert.deepStrictEqual(values, [2, 5, 3, 6]);
        connection.update(["a"], 7, time - 100);
        assert.deepStrictEqual(values, [2, 5, 3, 6]);
    });

    test("Sample history continues if loading fails", async () => {
        const { connection, storage } = create({ requestTimeout: 0.01 });
        connection.isOpen = false;
        let values = [];
        await new Promise((resolve) => {
            storage.watchSamples(["a"], (samples) => { values = samples.map(({ value }) => value.content); }, { onError: resolve });
            connection.update(["a"], 1, 1);
        });
        connection.update(["a"], 2, 2);
        assert.deepStrictEqual(values, [1, 2]);
    });
});

describe("Connection", () => {

    test("Status", () => {
        const { connection, storage } = create({ open: false });
        const statuses = [];
        storage.onStatus((status) => statuses.push(status));
        connection.open();
        connection.drop();
        connection.drop();
        connection.open();
        storage.close();
        assert.deepStrictEqual(statuses, ["connecting", "connected", "connecting", "connected", "closed"]);
    });

    test("Operations fail when closed", async () => {
        const { storage } = create();
        const read = storage.tree([]);
        storage.close();
        await assert.rejects(read, SoilConnectionError);
        await assert.rejects(storage.write([], 1), SoilConnectionError);
        assert.throws(() => storage.observe([], () => {}), SoilConnectionError);
    });

    test("Operations started by status callbacks are only sent once", async () => {
        const { connection, storage } = create({ open: false });
        storage.onStatus((status) => {
            if (status === "connected") storage.write(["a"], 1);
        });
        connection.open();
        await settle();
        assert.deepStrictEqual(connection.types, ["data"]);
    });
});
