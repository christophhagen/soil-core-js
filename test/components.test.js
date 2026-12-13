import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    BinaryEncoding, ByteRingBuffer, CompactJsonEncoding, DataMessageSplitter, HostedObservable, HostedObservableStorage,
    HostedStorage, InMemoryStorage, JsonEncoding, LocalConnection, Message, ObservingStorage, RemoteConnection,
    RemoteObservable, RemoteObservableStorage, RemoteStorage, RemoteTransmitter, SampleTree, SharedObservingStorage,
    StreamConnection, SyncByteLengthFraming,
} from "../src/index.js";

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const settle = () => sleep(0.005);

/** Collects the messages received over a connection */
function recorder(connection) {
    const messages = [];
    connection.setReceiver({ didReceive: (message) => messages.push(message) });
    return messages;
}

/** A receiver collecting the received trees */
function receiver() {
    const received = [];
    return { received, accept: (tree, path) => { received.push([path.join("/"), tree.toJS()]); } };
}

describe("Framing", () => {

    const framing = () => new SyncByteLengthFraming();
    const frames = (instance, ...chunks) => chunks.flatMap((chunk) => instance.processStreamBytes(new Uint8Array(chunk)).map((frame) => Array.from(frame)));

    test("Frames have a header", () => {
        assert.deepStrictEqual(Array.from(framing().encodeForStream(new Uint8Array([1, 2, 3]))), [0xAA, 0x55, 0, 3, 1, 2, 3]);
        assert.deepStrictEqual(Array.from(framing().encodeForStream(new Uint8Array())), [0xAA, 0x55, 0, 0]);
        assert.throws(() => new SyncByteLengthFraming({ maxPayloadLength: 2 }).encodeForStream(new Uint8Array(3)), RangeError);
    });

    test("Frames are extracted from chunks", () => {
        assert.deepStrictEqual(frames(framing(), [0xAA, 0x55, 0, 3, 10, 11, 12]), [[10, 11, 12]]);
        assert.deepStrictEqual(frames(framing(), [0xAA, 0x55, 0, 1, 1, 0xAA, 0x55, 0, 2, 2, 3]), [[1], [2, 3]]);
        assert.deepStrictEqual(frames(framing(), [0xAA], [0x55, 0x00], [0x02, 7, 8]), [[7, 8]]);
        assert.deepStrictEqual(frames(framing(), [1, 2, 0xAA, 3, 0xAA, 0x55, 0, 1, 42]), [[42]]);
        assert.deepStrictEqual(frames(framing(), [0xAA, 0x55, 0, 3, 1], [2, 3]), [[1, 2, 3]]);
    });

    test("Invalid lengths are skipped", () => {
        const instance = new SyncByteLengthFraming({ maxPayloadLength: 4 });
        assert.deepStrictEqual(frames(instance, [0xAA, 0x55, 0, 9, 0xAA, 0x55, 0, 1, 7]), [[7]]);
        assert.equal(instance.bufferedBytes, 0);
    });

    test("Large chunks", () => {
        const instance = new SyncByteLengthFraming({ maxPayloadLength: 10 });
        const payload = new Uint8Array([1, 2, 3, 4, 5]);
        const stream = Array(20).fill(Array.from(instance.encodeForStream(payload))).flat();
        assert.equal(frames(instance, stream).length, 20);
    });

    test("Ring buffer", () => {
        const ring = new ByteRingBuffer(4);
        ring.write([1, 2, 3, 4, 5]);
        assert.equal(ring.count, 4);
        assert.deepStrictEqual(Array.from(ring.read(2)), [2, 3]);
        ring.write([6, 7]);
        assert.equal(ring.findSequence([5, 6]), 1);
        assert.equal(ring.findSequence([6, 5]), null);
        assert.deepStrictEqual(Array.from(ring.read(4)), [4, 5, 6, 7]);
        const limited = new ByteRingBuffer(2, { overwriteWhenFull: false });
        limited.write([1, 2, 3]);
        assert.deepStrictEqual(Array.from(limited.read(2)), [1, 2]);
        assert.throws(() => limited.read(1), RangeError);
    });

    test("Messages over a stream", async () => {
        const storage = new InMemoryStorage();
        let client;
        let server;
        // Deliver bytes in single-byte chunks, to test reassembly
        const deliver = (target) => async (bytes) => { for (const byte of bytes) target().receive(new Uint8Array([byte])); };
        client = new StreamConnection({ write: deliver(() => server) }, { encoding: new CompactJsonEncoding() });
        server = new StreamConnection({ write: deliver(() => client) }, { encoding: new CompactJsonEncoding() });
        new HostedStorage(storage, server);
        const remote = new RemoteStorage(client, { requestTimeout: 1 });
        server.didOpen();
        client.didOpen();
        await remote.write(["a"], 5, { time: 1 });
        await settle();
        assert.equal((await remote.currentValue(["a"])).content, 5);
        remote.close();
        assert.ok(!client.isOpen);
    });

    test("Incomplete frames are discarded when the stream is interrupted", () => {
        const instance = framing();
        const encoding = new BinaryEncoding();
        const frame = (value, path) => instance.encodeForStream(encoding.encode(Message.value(value, path)));
        const connection = new StreamConnection({ write: () => {} }, { framing: instance, encoding });
        const messages = recorder(connection);
        connection.didOpen();
        // The stream breaks within a frame
        connection.receive(frame(0, ["lost"]).subarray(0, 6));
        connection.didClose({ willReconnect: true });
        assert.equal(instance.bufferedBytes, 0);
        connection.didOpen();
        for (const [value, name] of [[1, "a"], [2, "b"]]) connection.receive(frame(value, [name]));
        assert.deepStrictEqual(messages.map(({ path, data }) => [path[0], data.newestValue.content]), [["a", 1], ["b", 2]]);
        // Also when the stream reopens without reporting the interruption
        connection.receive(frame(3, ["c"]).subarray(0, 6));
        instance.reset();
        assert.equal(instance.bufferedBytes, 0);
    });

    test("Closing is reported once", () => {
        const events = [];
        const create = () => {
            // The stream reports its closing, as in the example of `StreamConnection`
            const connection = new StreamConnection({ write: () => {}, close: () => connection.didClose() });
            connection.setReceiver({ didOpen: () => events.push("open"), didClose: (willReconnect) => events.push(`close ${willReconnect}`) });
            return connection;
        };
        const connection = create();
        connection.didOpen();
        connection.close();
        assert.deepStrictEqual(events.splice(0), ["open", "close false"]);
        // Closed by the stream first
        const other = create();
        other.didOpen();
        other.didClose({ willReconnect: true });
        other.didClose();
        other.close();
        assert.deepStrictEqual(events.splice(0), ["open", "close true", "close false"]);
        // Closed before it was opened
        create().close();
        assert.deepStrictEqual(events.splice(0), ["close false"]);
        // Reopened after closing
        other.didOpen();
        other.close();
        assert.deepStrictEqual(events.splice(0), ["open", "close false"]);
    });
});

describe("Hosting", () => {

    test("Hosted storage responds with one message per node", async () => {
        const storage = new InMemoryStorage();
        await storage.writeTree(["r"], { a: 1, b: { c: 2 } }, { time: 1 });
        const [client, server] = LocalConnection.pair({ encoding: new JsonEncoding() });
        new HostedStorage(storage, server);
        const messages = recorder(client);
        client.open();
        client.send(Message.request(["r"], { id: 1 }));
        client.send(Message.request(["x"], { id: 2 }));
        client.send(Message.request(["r"], { limit: 0 }));
        client.send(Message.request(["r"], { limit: -1 })); // Clamped by the encoding
        await settle();
        const summary = messages.map(({ path, id, count, data }) => [path.join("/"), id, count, data.totalNumberOfSamples]);
        assert.deepStrictEqual(summary.slice(0, 2).sort(), [["r/a", 1, 2, 1], ["r/b/c", 1, 2, 1]]);
        // Without data, a single empty message. With a limit of 0, the structure in a single message.
        assert.deepStrictEqual(summary.slice(2), [["x", 2, 1, 0], ["r", null, 1, 0], ["r", null, 1, 0]]);
        assert.deepStrictEqual([...messages[3].data.node(["b"]).children.keys()], ["c"]);
        // Data and deletions
        client.send(Message.tree(SampleTree.value(3, 2), ["r", "a"]));
        client.send(Message.delete(["r", "b"]));
        await settle();
        assert.deepStrictEqual((await storage.currentTree(["r"])).toJS(), { a: 3, b: {} });
    });

    test("Hosted observable applies the rules, and sends the data", async () => {
        const observing = new ObservingStorage(new InMemoryStorage());
        const [client, server] = LocalConnection.pair({ encoding: new BinaryEncoding() });
        new HostedObservable(observing, server);
        const messages = recorder(client);
        client.open();
        client.send(Message.include(["a"]));
        client.send(Message.exclude(["a", "x"], 0));
        await settle();
        assert.ok(observing.isSubscribed(["a", "y"]));
        await observing.writeTree([], { a: { x: 1, y: 2 }, b: 3 });
        client.send(Message.request(["a"], { id: 1 })); // Ignored
        client.send(Message.deleteRules(["a"]));
        await settle();
        await observing.write(["a", "y"], 4);
        await settle();
        assert.deepStrictEqual(messages.map(({ path, data }) => [path.join("/"), data.toJS()]), [["a/y", 2]]);
        // The receiver is removed when the connection is closed
        client.close();
        assert.equal(observing.getReceiver(), null);
    });

    test("Remote observable storage with a hosted shared storage", async () => {
        const shared = new SharedObservingStorage(new InMemoryStorage());
        const connect = () => {
            const [client, server] = LocalConnection.pair({ encoding: new JsonEncoding() });
            new HostedObservableStorage(shared.makeClient(), server);
            const remote = new RemoteObservableStorage(client, { requestTimeout: 1 });
            client.open();
            return { client, remote };
        };
        const first = connect();
        const second = connect();
        const updates = [];
        const values = [];
        first.remote.observe(["room"], (tree, path) => updates.push([path.join("/"), tree.toJS()]), { depth: 1 });
        second.remote.watch(["room", "light"], (sample) => values.push(sample?.value.toJS() ?? null));
        const all = receiver();
        first.remote.setReceiver(all);
        await settle();
        await second.remote.writeTree(["room"], { light: 1, sensor: { co2: 400 } }, { time: 5 });
        await first.remote.write(["room", "light"], 0, { time: 6 });
        await settle();
        // The depth of the rule removes `sensor/co2`, so only the light remains
        assert.deepStrictEqual(updates, [["room/light", 1], ["room/light", 0]]);
        assert.deepStrictEqual(all.received, [["room/light", 1], ["room/light", 0]]);
        assert.deepStrictEqual(values, [null, 1, 0]);
        assert.ok(first.remote.isSubscribed(["room", "x"]));

        // Rules are restored after reconnecting
        await first.remote.exclude(["room", "light"]);
        first.client.interrupt();
        first.client.open();
        await settle();
        updates.length = 0;
        await second.remote.writeTree(["room"], { light: 2, door: 1 });
        await settle();
        assert.deepStrictEqual(updates.map(([path]) => path), ["room/door"]);
        assert.deepStrictEqual(values.slice(-1), [2]);
        first.remote.close();
        second.remote.close();
    });

    test("Rules deleted while interrupted are removed at the host", async () => {
        const observing = new ObservingStorage(new InMemoryStorage());
        const [client, server] = LocalConnection.pair();
        new HostedObservableStorage(observing, server);
        const remote = new RemoteObservableStorage(client);
        client.open();
        await remote.include(["a"]);
        await remote.include(["b"]);
        await settle();
        assert.equal(observing.rules.totalNumberOfRules, 2);
        // The host keeps its rules while the connection is interrupted
        client.interrupt();
        await remote.deleteRules(["a"]);
        client.open();
        await settle();
        assert.ok(!observing.isSubscribed(["a"]));
        assert.ok(observing.isSubscribed(["b"]));
        assert.equal(observing.rules.totalNumberOfRules, 1);
        remote.close();
    });

    test("Split responses are collected by the requester", async () => {
        const storage = new InMemoryStorage();
        const tree = SampleTree.from({ a: 1, b: { c: 2, d: 3 } }, 1);
        tree.merge(SampleTree.value("root", 2));
        await storage.accept(tree, ["xyz"]);
        const [client, server] = LocalConnection.pair({ encoding: new JsonEncoding() });
        const splitter = new DataMessageSplitter(server);
        new HostedStorage(storage, splitter);
        const remote = new RemoteStorage(client, { requestTimeout: 1 });
        client.open();
        assert.ok((await remote.tree(["xyz"])).equals(tree));

        // The messages of a response are only sent once complete
        const [observer, other] = LocalConnection.pair();
        const forwarded = recorder(observer);
        const splitting = new DataMessageSplitter(other);
        splitting.setReceiver({});
        other.open();
        await splitting.send(Message.tree(SampleTree.value(1), ["a"], { id: 3, count: 2 }));
        await settle();
        assert.equal(forwarded.length, 0);
        await splitting.send(Message.tree(SampleTree.from({ b: 2, c: 3 }), ["a"], { id: 3, count: 2 }));
        await splitting.send(Message.tree(SampleTree.value(1), ["x"])); // Not a response
        await splitting.send(Message.samples([], ["e"], { id: 4, count: 1 }));
        await settle();
        assert.deepStrictEqual(forwarded.map(({ path, id, count }) => [path.join("/"), id, count]),
            [["a", 3, 3], ["a/b", 3, 3], ["a/c", 3, 3], ["x", null, null], ["e", 4, 1]]);
    });
});

describe("Remote components", () => {

    test("Transmitters forward all data, connections also send data", async () => {
        const [client, server] = LocalConnection.pair();
        const sent = recorder(server);
        const all = receiver();
        const transmitter = new RemoteConnection(client, all);
        client.open();
        server.send(Message.tree(SampleTree.value(1), ["a"]));
        server.send(Message.tree(SampleTree.value(2), ["b"], { id: 1 })); // A response, which is dropped
        server.send(Message.request(["c"]));
        await transmitter.accept(SampleTree.value(3), ["c"]);
        await settle();
        assert.deepStrictEqual(all.received, [["a", 1]]);
        assert.deepStrictEqual(sent.map(({ path }) => path), [["c"]]);
        assert.ok(new RemoteTransmitter(LocalConnection.pair()[0]).getReceiver() === null);
    });

    test("Remote observables send rules, and filter the received data", async () => {
        const [client, server] = LocalConnection.pair();
        const sent = recorder(server);
        const observable = new RemoteObservable(client);
        const all = receiver();
        observable.setReceiver(all);
        await observable.include(["a"], 1);
        client.open();
        await observable.exclude(["a", "b"]);
        await settle();
        const data = SampleTree.from({ b: 1, c: { d: 2 } });
        data.merge(SampleTree.value(5), ["c"]);
        server.send(Message.tree(data, ["a"]));
        await settle();
        assert.deepStrictEqual(sent.map(({ type, path, depth }) => [type, path.join("/"), depth]), [["include", "a", 1], ["exclude", "a/b", null]]);
        assert.deepStrictEqual(all.received, [["a", { c: 5 }]]);
        await observable.deleteRules(["a"]);
        assert.ok(!observable.isSubscribed(["a"]));
        assert.equal(observable.rules.totalNumberOfRules, 0);
    });
});
