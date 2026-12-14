// The connection handling of `WebSocketConnection` without authentication (see `authentication.test.js` for the handshake).

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { JsonEncoding, Message, SampleTree, SoilConnectionError, WebSocketConnection } from "../src/index.js";

const encoding = new JsonEncoding();

/** A websocket which is opened and closed by the test, acting as the server. All events are delivered synchronously. */
class FakeSocket {
    static sockets = [];
    readyState = 0;
    sent = [];

    constructor(url, protocols) {
        this.url = String(url);
        this.protocols = protocols;
        FakeSocket.sockets.push(this);
    }

    send(data) {
        this.sent.push(encoding.decode(data));
    }

    close(code = 1005) {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason: "" });
    }

    // Server side

    accept() {
        this.readyState = 1;
        this.onopen?.();
    }

    /** The connection attempt fails */
    fail() {
        this.readyState = 3;
        this.onclose?.({ code: 1006, reason: "" });
    }

    /** The connection attempt fails with an error, but without a close event (as in Node.js 22) */
    failWithoutClose() {
        this.readyState = 3;
        this.onerror?.({});
    }

    /** The server closes an open connection */
    drop(code = 1001, reason = "Going away") {
        this.readyState = 3;
        this.onclose?.({ code, reason });
    }

    receive(data) {
        this.onmessage?.({ data });
    }
}

/** Create a connection, and record the events of its receiver */
function create(options = {}) {
    FakeSocket.sockets = [];
    const connection = new WebSocketConnection("ws://example.com/soil", {
        WebSocket: FakeSocket, minReconnectDelay: 1, maxReconnectDelay: 4, ...options,
    });
    const events = [];
    connection.setReceiver({
        didOpen: () => events.push("open"),
        didClose: (willReconnect, error) => events.push({ willReconnect, error }),
        didReceive: (message) => events.push(message),
    });
    return { connection, events, socket: () => FakeSocket.sockets.at(-1) };
}

/** Control the reconnection timer, and remove the random part of the delay */
function mockTimers(context) {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    context.mock.method(Math, "random", () => 1);
    return (seconds) => context.mock.timers.tick(seconds * 1000);
}

describe("WebSocket connection", () => {

    test("A WebSocket implementation is required", () => {
        assert.throws(() => new WebSocketConnection("ws://example.com", { WebSocket: undefined }), TypeError);
    });

    test("Messages are exchanged while open", () => {
        const { connection, events, socket } = create({ protocols: ["soil"] });
        assert.throws(() => connection.send(Message.value(1, ["a"])), SoilConnectionError);
        connection.open();
        connection.open(); // No effect while active
        assert.equal(FakeSocket.sockets.length, 1);
        assert.deepStrictEqual(socket().protocols, ["soil"]);
        assert.equal(socket().binaryType, "arraybuffer");
        assert.ok(!connection.isOpen);
        socket().accept();
        assert.ok(connection.isOpen);
        assert.deepStrictEqual(events.splice(0), ["open"]);

        connection.send(Message.value(1, ["a"]));
        assert.equal(socket().sent[0].data.newestValue.content, 1);
        socket().receive(encoding.encode(Message.value(2, ["b"])));
        // Binary messages are decoded as well
        socket().receive(new TextEncoder().encode(encoding.encode(Message.value(3, ["c"]))).buffer);
        assert.deepStrictEqual(events.splice(0).map(({ path }) => path), [["b"], ["c"]]);

        connection.close();
        assert.ok(!connection.isOpen);
        assert.equal(socket().readyState, 3);
        assert.deepStrictEqual(events, [{ willReconnect: false, error: null }]);
        connection.close(); // No effect after closing
        assert.equal(events.length, 1);
    });

    test("Invalid messages are logged and ignored", () => {
        const logged = [];
        const { connection, events, socket } = create({ logger: { error: (...parts) => logged.push(parts) } });
        connection.open();
        socket().accept();
        events.splice(0);
        socket().receive("{ invalid");
        socket().receive(encoding.encode(Message.value(1, ["a"])));
        assert.equal(logged.length, 1);
        assert.equal(logged[0][0], "Ignored invalid message");
        assert.equal(logged[0][1].name, "SoilEncodingError");
        assert.deepStrictEqual(events.map(({ path }) => path), [["a"]]);
        assert.ok(connection.isOpen);
        connection.close();
    });

    test("Reconnection delays grow exponentially, up to the maximum", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create();
        connection.open();
        // Each failed attempt doubles the delay: 1, 2, 4, 4 seconds
        for (const [attempt, delay] of [[1, 1], [2, 2], [3, 4], [4, 4]]) {
            socket().fail();
            assert.equal(connection.failedAttempts, attempt);
            const { willReconnect, error } = events.pop();
            assert.ok(willReconnect);
            assert.ok(error instanceof SoilConnectionError);
            assert.deepStrictEqual([error.code, error.attempts, error.wasOpen], [1006, attempt, false]);
            assert.match(error.message, /^Unable to connect to ws:\/\/example.com\/soil \(code 1006\)$/);
            const sockets = FakeSocket.sockets.length;
            advance(delay - 0.001);
            assert.equal(FakeSocket.sockets.length, sockets);
            advance(0.001);
            assert.equal(FakeSocket.sockets.length, sockets + 1);
        }
        // A successful connection resets the delay
        socket().accept();
        assert.equal(connection.failedAttempts, 0);
        assert.deepStrictEqual(events.splice(0), ["open"]);
        socket().drop();
        const [{ willReconnect, error }] = events.splice(0);
        assert.ok(willReconnect);
        assert.deepStrictEqual([error.code, error.closeReason, error.attempts, error.wasOpen], [1001, "Going away", 1, true]);
        assert.equal(error.message, "The connection was lost (code 1001: Going away)");
        const sockets = FakeSocket.sockets.length;
        advance(1);
        assert.equal(FakeSocket.sockets.length, sockets + 1);
        connection.close();
    });

    test("Events of replaced sockets are ignored", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create();
        connection.open();
        const first = socket();
        first.accept();
        first.drop();
        advance(1);
        const second = socket();
        assert.notEqual(first, second);
        events.splice(0);
        first.receive(encoding.encode(Message.value(1, ["a"])));
        first.onopen();
        first.onclose({ code: 1006 });
        assert.deepStrictEqual(events, []);
        second.accept();
        assert.deepStrictEqual(events, ["open"]);
        connection.close();
    });

    test("Retrying connects immediately, unless connected or closed", (context) => {
        const advance = mockTimers(context);
        const { connection, socket } = create();
        connection.retry(); // Not opened yet
        assert.equal(FakeSocket.sockets.length, 0);
        connection.open();
        connection.retry(); // A connection attempt is in progress
        assert.equal(FakeSocket.sockets.length, 1);
        socket().fail();
        connection.retry();
        assert.equal(FakeSocket.sockets.length, 2);
        // The scheduled attempt was cancelled
        advance(10);
        assert.equal(FakeSocket.sockets.length, 2);
        socket().accept();
        connection.retry();
        assert.equal(FakeSocket.sockets.length, 2);
        connection.close();
        connection.retry();
        assert.equal(FakeSocket.sockets.length, 2);
    });

    test("Closing cancels the scheduled attempt", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create();
        connection.open();
        socket().fail();
        connection.close();
        assert.deepStrictEqual(events.at(-1), { willReconnect: false, error: null });
        advance(10);
        assert.equal(FakeSocket.sockets.length, 1);
        // The connection can be opened again
        connection.open();
        assert.equal(FakeSocket.sockets.length, 2);
        socket().accept();
        assert.ok(connection.isOpen);
        connection.close();
    });

    test("Without reconnecting, the first closing is final", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create({ reconnect: false });
        connection.open();
        socket().accept();
        socket().drop(1011, "");
        const { willReconnect, error } = events.at(-1);
        assert.ok(!willReconnect);
        assert.equal(error.message, "The connection was lost (code 1011)");
        advance(10);
        assert.equal(FakeSocket.sockets.length, 1);
        // Opening again is possible
        connection.open();
        assert.equal(FakeSocket.sockets.length, 2);
        connection.close();
    });

    test("Errors without a close event close the connection", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create({ reconnect: false });
        connection.open();
        socket().failWithoutClose();
        assert.equal(events.length, 0);
        advance(0);
        const { willReconnect, error } = events.at(-1);
        assert.ok(!willReconnect);
        assert.equal(error.message, "Unable to connect to ws://example.com/soil (code 1006)");
        assert.equal(error.wasOpen, false);
        // A close event after the error is ignored
        socket().fail();
        assert.equal(events.length, 1);
    });

    test("A close event after an error is reported once", (context) => {
        const advance = mockTimers(context);
        const { connection, events, socket } = create({ reconnect: false });
        connection.open();
        socket().accept();
        socket().onerror({});
        socket().drop(1011, "");
        advance(0);
        assert.deepEqual(events.slice(1).map((event) => event.error.message), ["The connection was lost (code 1011)"]);
    });

    test("Invalid URLs fail when opening", () => {
        const { connection } = create({ WebSocket: class { constructor() { throw new SyntaxError("Invalid URL"); } } });
        assert.throws(() => connection.open(), SyntaxError);
        // The connection is not active, so opening can be repeated
        assert.throws(() => connection.open(), SyntaxError);
        connection.close();
    });

    test("Timed data at the root path is not mistaken for a handshake", () => {
        const { connection, events, socket } = create();
        connection.open();
        socket().accept();
        socket().receive(encoding.encode(Message.tree(SampleTree.from({ type: "hello" }, 1), [])));
        assert.equal(events.at(-1).data.node(["type"]).newestValue.content, "hello");
        assert.ok(connection.isOpen);
        connection.close();
    });
});
