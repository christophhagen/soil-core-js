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

    test("Responses are combined in any order", async () => {
        const { connection, storage } = create();
        const result = storage.tree(["a"], { from: 5, to: new Date(10_000), limit: 3, depth: 2 });
        const [request] = connection.take();
        assert.deepStrictEqual({ ...request, data: null }, {
            type: MessageType.request, path: ["a"], time: 5, end: 10, count: 3, depth: 2, id: 1, data: null,
        });
        connection.receive(Message.tree(SampleTree.value(2, 8), ["a", "c"], { id: 1, count: 2 }));
        // Ignored: not requested, too deep, different id
        connection.receive(Message.tree(SampleTree.value(0, 8), ["x"], { id: 1, count: 2 }));
        connection.receive(Message.tree(SampleTree.value(0, 8), ["a", "b", "c", "d"], { id: 1, count: 2 }));
        connection.receive(Message.tree(SampleTree.value(0, 8), ["a"], { id: 9, count: 2 }));
        connection.receive(Message.tree(new SampleTree([new Sample(1, 7), new Sample(0, 6)]), ["a"], { id: 1, count: 2 }));
        const tree = await result;
        assert.deepStrictEqual(tree.samples.map(({ time }) => time), [6, 7]);
        assert.equal(tree.node(["c"]).newestValue.content, 2);
    });

    test("Missing values", async () => {
        const { connection, storage } = create();
        const result = storage.currentValue(["a"]);
        connection.receive(Message.tree(new SampleTree(), ["a"], { id: 1, count: 1 }));
        assert.equal(await result, null);
    });

    test("Incomplete responses time out", async () => {
        const { connection, storage } = create({ requestTimeout: 0.01 });
        let updates = 0;
        storage.observe([], () => { updates += 1; });
        const result = storage.tree([]);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 2 }));
        await assert.rejects(result, SoilTimeoutError);
        // Late responses are not distributed to observers
        connection.receive(Message.tree(SampleTree.value(1, 1), ["b"], { id: 1, count: 2 }));
        assert.equal(updates, 0);
    });

    test("Current values are determined when connected", async () => {
        const { connection, storage } = create({ open: false });
        const result = storage.currentSample(["a"]);
        await sleep(0.05);
        const connected = Date.now() / 1000;
        connection.open();
        assert.ok(connection.sent[0].end >= connected);
        connection.receive(Message.tree(SampleTree.value(1, 1), ["a"], { id: 1, count: 1 }));
        assert.equal((await result).time, 1);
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

    test("Waits for the acknowledgement", async () => {
        const { connection, storage } = create();
        let isDone = false;
        const result = storage.write(["a"], Value.double(5), { time: 3 }).then(() => { isDone = true; });
        await settle();
        assert.ok(!isDone);
        const [message] = connection.take();
        assert.deepStrictEqual(message, new Message({ path: ["a"], data: SampleTree.value(Value.double(5), 3), id: 1 }));
        connection.receive(new Message({ path: ["a"], id: 1 }));
        await result;
    });

    test("Without acknowledgement", async () => {
        const { connection, storage } = create({ open: false });
        const result = storage.write(["a"], 1, { acknowledge: false });
        connection.open();
        await result;
        assert.equal(connection.sent[0].id, null);
    });

    test("Operations are sent in order once connected", async () => {
        const { connection, storage } = create({ open: false });
        storage.observe(["x"], () => {}, { depth: 1 });
        const write = storage.write(["a"], 1);
        const deletion = storage.delete(["a"], { to: 5, depth: 0 });
        assert.equal(connection.sent.length, 0);
        connection.open();
        assert.deepStrictEqual(connection.types, ["include", "data", "delete"]);
        connection.receive(new Message({ path: ["a"], id: 1 }));
        connection.receive(new Message({ path: ["a"], id: 2 }));
        await Promise.all([write, deletion]);
    });

    test("Expired writes are not sent later", async () => {
        const { connection, storage } = create({ open: false });
        await assert.rejects(storage.write(["a"], 1, { timeout: 0.01 }), SoilTimeoutError);
        connection.open();
        assert.equal(connection.sent.length, 0);
    });

    test("Unconfirmed writes fail when the connection is lost", async () => {
        const { connection, storage } = create();
        const result = storage.write(["a"], 1);
        connection.drop();
        await assert.rejects(result, SoilConnectionError);
        connection.open();
        assert.deepStrictEqual(connection.types, ["data"]);
    });

    test("Infinite timeouts don't expire immediately", async () => {
        const { connection, storage } = create();
        const result = storage.write(["a"], 1, { timeout: Infinity });
        await sleep(0.01);
        connection.receive(new Message({ path: ["a"], id: 1 }));
        await result;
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
        const { storage } = create({ requestTimeout: 0.01 });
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
            if (status === "connected") storage.write(["a"], 1, { acknowledge: false });
        });
        connection.open();
        await settle();
        assert.deepStrictEqual(connection.types, ["data"]);
    });
});
