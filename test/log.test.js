import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import {
    compareLogLevels, ConsoleLogger, formatLogMessage, getDefaultLogger, HierarchicalLogger, HostedStorage, InMemoryStorage,
    isLogLevel, LocalConnection, Logger, LogLevel, Message, NoLogger, PrintingMessageConnection, PrintReceiver, RemoteStorage,
    SampleTree, separatedPathFormatter, setDefaultLogger, SimpleLogger, StreamConnection, Value,
} from "../src/index.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A console replacement collecting the calls */
function recordingConsole() {
    const lines = [];
    const record = (method) => (...args) => lines.push([method, ...args]);
    return { lines, debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error") };
}

/** The messages stored for a log path, oldest first */
function messages(storage, path) {
    return storage.samplesSync(path).map((sample) => sample.value.stringValue);
}

describe("Log levels", () => {

    test("are ordered by priority", () => {
        assert.ok(compareLogLevels(LogLevel.trace, LogLevel.debug) < 0);
        assert.ok(compareLogLevels(LogLevel.error, LogLevel.warning) > 0);
        assert.equal(compareLogLevels(LogLevel.info, "info"), 0);
        assert.throws(() => compareLogLevels("verbose", LogLevel.info), TypeError);
    });

    test("are validated", () => {
        assert.ok(isLogLevel("warning"));
        assert.ok(!isLogLevel("warn"));
        assert.ok(!isLogLevel(null));
    });

    test("messages are formatted from parts", () => {
        assert.equal(formatLogMessage(["Value", 3, Value.integer(4), { a: 1 }, new TypeError("bad")]),
            'Value 3 4 {"a":1} TypeError: bad');
    });
});

describe("Loggers", () => {

    test("SimpleLogger filters by level and writes to a receiver", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger(["app"], storage);
        assert.equal(await logger.logLevel(), LogLevel.warning);
        await logger.info("ignored");
        await logger.warning("careful", 1);
        await logger.error("failed");
        assert.deepEqual(messages(storage, ["app", "info"]), []);
        assert.deepEqual(messages(storage, ["app", "warning"]), ["careful 1"]);
        assert.deepEqual(messages(storage, ["app", "error"]), ["failed"]);

        await logger.setLevel(LogLevel.trace);
        await logger.trace("now visible");
        assert.deepEqual(messages(storage, ["app", "trace"]), ["now visible"]);
        await logger.setLevel(null);
        assert.equal(await logger.logLevel(), LogLevel.warning);
    });

    test("messages in the same millisecond are kept", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger([], storage, { level: LogLevel.info });
        await Promise.all([1, 2, 3, 4, 5].map((index) => logger.info(`message ${index}`)));
        assert.deepEqual(messages(storage, ["info"]), ["message 1", "message 2", "message 3", "message 4", "message 5"]);
    });

    test("parts are only evaluated for messages that pass the level", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger([], storage);
        let calls = 0;
        await logger.debug(() => { calls += 1; return "expensive"; });
        assert.equal(calls, 0);
        await logger.error("result:", () => { calls += 1; return "expensive"; });
        assert.equal(calls, 1);
        assert.deepEqual(messages(storage, ["error"]), ["result: expensive"]);
    });

    test("SimpleLogger children copy the level", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger(["app"], storage, { level: LogLevel.info });
        const child = logger.child("network");
        assert.equal(await child.logLevel(), LogLevel.info);
        const other = logger.child("storage", LogLevel.error);
        await settle();
        assert.equal(await other.logLevel(), LogLevel.error);
        await logger.setLevel(LogLevel.error);
        assert.equal(await child.logLevel(), LogLevel.info);
        await child.info("connected");
        assert.deepEqual(messages(storage, ["app", "network", "info"]), ["connected"]);
    });

    test("invalid levels are rejected", async () => {
        const logger = new SimpleLogger([], new InMemoryStorage());
        await assert.rejects(logger.setLevel("verbose"), TypeError);
        await assert.rejects(logger.log("verbose", "message"), TypeError);
        assert.throws(() => logger.child("a", "verbose"), TypeError);
        assert.throws(() => new SimpleLogger([], {}), TypeError);
    });

    test("errors of the receiver don't reach the caller", async (context) => {
        const errors = context.mock.method(console, "error", () => { });
        const logger = new SimpleLogger([], { accept: async () => { throw new Error("full"); } });
        await logger.error("message");
        assert.equal(errors.mock.callCount(), 1);
    });

    test("HierarchicalLogger stores its level, and inherits the level of the parent", async () => {
        const storage = new InMemoryStorage();
        const root = new HierarchicalLogger(storage, ["log"]);
        const child = root.child("network");
        const grandchild = child.child("socket");
        assert.equal(await grandchild.logLevel(), LogLevel.warning);

        await root.setLevel(LogLevel.debug);
        assert.equal(storage.valueSync(["log", "level"]).stringValue, "debug");
        assert.equal(await grandchild.logLevel(), LogLevel.debug);

        await child.setLevel(LogLevel.error);
        assert.equal(await grandchild.logLevel(), LogLevel.error);
        await grandchild.warning("ignored");
        await grandchild.error("failed");
        await root.debug("visible");
        assert.deepEqual(messages(storage, ["log", "network", "socket", "warning"]), []);
        assert.deepEqual(messages(storage, ["log", "network", "socket", "error"]), ["failed"]);
        assert.deepEqual(messages(storage, ["log", "debug"]), ["visible"]);

        // Removing the level uses the parent again
        await child.setLevel(null);
        assert.equal(await grandchild.logLevel(), LogLevel.debug);
    });

    test("HierarchicalLogger level can be changed in the storage", async () => {
        const storage = new InMemoryStorage();
        const logger = new HierarchicalLogger(storage, ["device"]);
        await logger.info("ignored");
        storage.acceptSync(SampleTree.value(Value.string("info")), ["device", "level"]);
        await logger.info("visible");
        // Invalid levels are ignored
        storage.acceptSync(SampleTree.value(Value.string("loud")), ["device", "level"]);
        await logger.info("ignored again");
        assert.deepEqual(messages(storage, ["device", "info"]), ["visible"]);
    });

    test("child with a level", async () => {
        const storage = new InMemoryStorage();
        const child = new HierarchicalLogger(storage).child("a", LogLevel.trace);
        await settle();
        assert.equal(await child.logLevel(), LogLevel.trace);
    });

    test("NoLogger ignores all messages", async () => {
        const logger = new NoLogger();
        let calls = 0;
        await logger.error(() => { calls += 1; return "message"; });
        assert.equal(calls, 0);
        await logger.setLevel(LogLevel.debug);
        assert.equal(await logger.logLevel(), LogLevel.debug);
        assert.ok(logger.child("a") instanceof NoLogger);
        await assert.rejects(logger.log("verbose"), TypeError);
    });

    test("ConsoleLogger writes to the console with the path as prefix", async () => {
        const output = recordingConsole();
        const logger = new ConsoleLogger({ console: output });
        const error = new Error("closed");
        await logger.warning("Lost", error);
        await logger.info("ignored");
        const child = logger.child("remote");
        await logger.setLevel(LogLevel.trace);
        // The child uses the current level of the parent
        await child.trace("trace");
        await child.info("info");
        assert.deepEqual(output.lines, [
            ["warn", "SOIL:", "Lost", error],
            ["debug", "SOIL.remote:", "trace"],
            ["info", "SOIL.remote:", "info"],
        ]);
    });

    test("custom loggers implement the abstract functions", async () => {
        class ArrayLogger extends Logger {
            entries = [];
            async logLevel() { return LogLevel.info; }
            async setLevel() { }
            write(level, parts) { this.entries.push(`${level}: ${formatLogMessage(parts)}`); }
            makeChild() { return this; }
        }
        const logger = new ArrayLogger();
        await logger.debug("ignored");
        await logger.info("a", 1);
        assert.deepEqual(logger.entries, ["info: a 1"]);
    });
});

describe("Logging of components", () => {

    afterEach(() => setDefaultLogger(null));

    test("the default logger can be replaced", async () => {
        assert.ok(getDefaultLogger() instanceof ConsoleLogger);
        const storage = new InMemoryStorage();
        setDefaultLogger(new SimpleLogger(["soil"], storage));
        const connection = new StreamConnection({ write: () => { } });
        connection.setReceiver({});
        connection.didOpen();
        connection.receive(new Uint8Array([0xaa, 0x55, 0x00, 0x01, 0xff]));
        await settle();
        assert.equal(messages(storage, ["soil", "error"]).length, 1);
        assert.match(messages(storage, ["soil", "error"])[0], /^Ignored invalid message/);
        assert.throws(() => setDefaultLogger({}), TypeError);
    });

    test("components use the logger option", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger(["host"], storage);
        const failing = { accept: async () => { throw new Error("read-only"); }, tree: async () => new SampleTree(), delete: async () => { } };
        const [client, server] = LocalConnection.pair({ logger });
        new HostedStorage(failing, server, { logger });
        const remote = new RemoteStorage(client, { logger });
        client.open();
        await remote.accept(SampleTree.value(Value.integer(1)), ["a"]);
        await settle();
        assert.deepEqual(messages(storage, ["host", "error"]), ["Failed to process a message Error: read-only"]);
        remote.close();
    });

    test("errors in callbacks of remote components are logged", async () => {
        const storage = new InMemoryStorage();
        const logger = new SimpleLogger([], storage);
        const [client] = LocalConnection.pair();
        const remote = new RemoteStorage(client, { logger });
        remote.onStatus(() => { throw new Error("callback"); });
        await settle();
        assert.deepEqual(messages(storage, ["error"]), ["Error in callback Error: callback"]);
        remote.close();
    });
});

describe("Debug tools", () => {

    test("separated path formatter", () => {
        assert.equal(separatedPathFormatter()(["a", "b"]), "a.b");
        assert.equal(separatedPathFormatter("/")(["a", "b"]), "a/b");
        assert.equal(separatedPathFormatter()([]), "");
    });

    test("PrintReceiver prints all samples", async () => {
        const lines = [];
        const receiver = new PrintReceiver({
            prefix: "> ",
            dateFormatter: (date) => date.toISOString(),
            print: (line) => lines.push(line),
        });
        const tree = SampleTree.from({ temperature: 21.5, sensor: { name: "kitchen" } }, 0);
        tree.children.get("sensor").children.set("id", SampleTree.value(Value.integer(3)));
        await receiver.accept(tree, ["home"]);
        assert.deepEqual(lines, [
            "> home.temperature: 21.5 (1970-01-01T00:00:00.000Z)",
            "> home.sensor.name: kitchen (1970-01-01T00:00:00.000Z)",
            "> home.sensor.id: 3 (now)",
        ]);
    });

    test("PrintReceiver uses the path formatter", async () => {
        const lines = [];
        const receiver = new PrintReceiver({ pathFormatter: (path) => `/${path.join("/")}`, print: (line) => lines.push(line) });
        await receiver.accept(SampleTree.value(Value.string("x")), ["a", "b"]);
        assert.deepEqual(lines, ["/a/b: x (now)"]);
    });

    test("PrintingMessageConnection prints messages and state changes", async () => {
        const lines = [];
        const [client, server] = LocalConnection.pair();
        const printing = new PrintingMessageConnection(client, { prefix: "[client] ", print: (line) => lines.push(line) });
        const received = [];
        printing.setReceiver({ didReceive: (message) => received.push(message) });
        const serverReceived = [];
        server.setReceiver({ didReceive: (message) => serverReceived.push(message) });
        assert.equal(printing.isOpen, false);
        printing.open();
        assert.equal(printing.isOpen, true);
        await printing.send(Message.value(Value.integer(1), ["a"]));
        server.send(Message.include(["b"], 1));
        await settle();
        printing.close();
        assert.equal(serverReceived.length, 1);
        assert.equal(received.length, 1);
        assert.deepEqual(lines, [
            "[client] Opened",
            "[client] Out: type: data\n    path: /a\n    data:\n      samples:\n        1 (now)",
            "[client] In: type: include\n    path: /b\n    depth: 1",
            "[client] Closed",
        ]);
    });
});
