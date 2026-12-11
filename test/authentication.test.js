import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { describe, test } from "node:test";
import {
    AuthenticationHandshake, ChallengeResponseAuthentication, connect, JsonEncoding, Message, SampleTree,
    SoilAuthenticationError, SoilConnectionError, TokenAuthentication, Value,
} from "../src/index.js";
import { isSecure } from "../src/websocket-connection.js";

const encoding = new JsonEncoding();
const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
const settle = () => sleep(0.001);

/** A websocket where the test acts as the server */
class FakeSocket {
    static sockets = [];
    readyState = 0;
    sent = [];
    waiting = [];

    constructor(url) {
        this.url = new URL(url).href;
        FakeSocket.sockets.push(this);
        setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = 1;
            this.onopen?.();
        });
    }

    send(data) {
        if (this.readyState !== 1) return;
        this.sent.push(encoding.decode(data));
        this.waiting.splice(0).forEach((resolve) => resolve());
    }

    close() {
        if (this.readyState >= 2) return;
        this.readyState = 3;
        setTimeout(() => this.onclose?.());
    }

    // Server side

    /** Wait for the next message from the client */
    async next() {
        while (this.sent.length === 0) await new Promise((resolve) => this.waiting.push(resolve));
        return this.sent.shift();
    }

    /** Wait for the next handshake message, and get its fields as JavaScript values */
    async nextFields() {
        const message = await this.next();
        assert.equal(message.path.length, 0);
        assert.equal(message.data.samples.length, 0);
        return Object.fromEntries(Array.from(message.data.children, ([name, { samples }]) => [name, samples[0].value.toJS()]));
    }

    receive(message) {
        this.onmessage?.({ data: encoding.encode(message) });
    }

    /** Send a handshake message */
    reply(fields) {
        const children = new Map(Object.entries(fields).map(([name, value]) => [name, SampleTree.value(value)]));
        this.receive(new Message({ data: new SampleTree([], children) }));
    }

    /** Close from the server side */
    drop() {
        this.readyState = 3;
        this.onclose?.();
    }

    static async nextSocket() {
        while (FakeSocket.sockets.length === 0) await settle();
        return FakeSocket.sockets.shift();
    }
}

function create(url, authentication, options = {}) {
    FakeSocket.sockets = [];
    return connect(url, {
        WebSocket: FakeSocket, authentication, minReconnectDelay: 0.01, maxReconnectDelay: 0.01, ...options,
    });
}

/** The server side of the challenge-response authentication, as implemented in soil-security-swift */
async function acceptChallenge(socket, keys) {
    const hello = await socket.nextFields();
    assert.equal(hello.type, "hello");
    assert.equal(hello.nonce.length, 32);
    const key = keys[hello.identity] ?? randomBytes(32);
    const serverNonce = randomBytes(32);
    const proof = (label) => createHmac("sha256", key).update(label).update(hello.nonce).update(serverNonce).digest();
    socket.reply({ type: "challenge", nonce: serverNonce, proof: proof("SOIL-auth-server") });
    const response = await socket.nextFields();
    assert.equal(response.type, "response");
    const isValid = hello.identity in keys && Buffer.from(response.proof).equals(proof("SOIL-auth-client"));
    socket.reply({ type: isValid ? "accepted" : "rejected" });
    if (!isValid) socket.drop();
    return isValid;
}

describe("Token authentication", () => {

    test("The token is sent before other messages", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        const message = await socket.next();
        assert.equal(encoding.encode(message), '{"children":{"type":{"value":"token"},"token":{"value":"secret"}}}');
        await settle();
        assert.equal(socket.sent.length, 0, "Operations wait for the authentication");
        assert.equal(storage.status, "connecting");

        socket.reply({ type: "accepted" });
        const request = await socket.next();
        assert.equal(request.type, "read");
        assert.equal(storage.status, "connected");
        socket.receive(Message.tree(SampleTree.value(5, 1), ["a"], { id: request.id, count: 1 }));
        assert.equal((await read).content, 5);
        storage.close();
    });

    test("Messages following the acceptance are received", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"));
        const values = [];
        storage.observe(["a"], (tree) => values.push(tree.newestValue.content));
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.reply({ type: "accepted" });
        socket.receive(Message.tree(SampleTree.value(1), ["a"]));
        await settle();
        assert.deepStrictEqual(values, [1]);
        storage.close();
    });

    test("Rejection closes the connection", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("wrong"));
        const statuses = [];
        storage.onStatus((status, error) => statuses.push([status, error?.reason]));
        const write = storage.write(["a"], 1);
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.reply({ type: "rejected" });
        socket.drop();
        await assert.rejects(write, { name: "SoilAuthenticationError", reason: "rejected" });
        assert.equal(storage.status, "closed");
        assert.equal(storage.error.reason, "rejected");
        assert.deepStrictEqual(statuses, [["connecting", undefined], ["closed", "rejected"]]);
        await assert.rejects(storage.currentValue(["a"]), (error) => error instanceof SoilConnectionError && error.cause.reason === "rejected");
        await sleep(0.05);
        assert.equal(FakeSocket.sockets.length, 0, "No reconnection");
        storage.close();
        assert.equal(storage.error.reason, "rejected");
    });

    test("Tokens are only sent over secure connections", async () => {
        const storage = create("ws://example.com/soil", new TokenAuthentication("secret"));
        await assert.rejects(storage.currentValue(["a"]), { reason: "insecureConnection" });
        const socket = await FakeSocket.nextSocket();
        assert.equal(socket.sent.length, 0);

        for (const url of ["ws://localhost:8080/", "ws://127.0.0.1/", "ws://[::1]/"]) {
            const local = create(url, new TokenAuthentication("secret"));
            assert.equal((await (await FakeSocket.nextSocket()).nextFields()).token, "secret");
            local.close();
        }
        const allowed = create("ws://example.com/soil", new TokenAuthentication("secret", { allowInsecure: true }));
        assert.equal((await (await FakeSocket.nextSocket()).nextFields()).token, "secret");
        allowed.close();
    });

    test("Secure URLs", () => {
        for (const url of ["wss://example.com", "https://example.com", "ws://localhost", "ws://app.localhost:80/a", "ws://127.0.0.2", "ws://[::1]:80"]) {
            assert.ok(isSecure(url), url);
        }
        for (const url of ["ws://example.com", "ws://192.168.1.1", "ws://127.0.0.1.example.com", "not a url", "ws://localhost.example.com"]) {
            assert.ok(!isSecure(url), url);
        }
    });

    test("Invalid arguments", () => {
        assert.throws(() => new TokenAuthentication(5), TypeError);
        assert.throws(() => connect("wss://example.com", { WebSocket: FakeSocket, authentication: {} }), TypeError);
    });
});

describe("Challenge-response authentication", () => {

    const key = randomBytes(32);

    test("Both sides are authenticated", async () => {
        const storage = create("ws://example.com/soil", new ChallengeResponseAuthentication(key, { identity: "sensor" }));
        const write = storage.write(["a"], 1);
        const socket = await FakeSocket.nextSocket();
        assert.ok(await acceptChallenge(socket, { sensor: key }));
        const message = await socket.next();
        assert.equal(message.data.newestValue.content, 1);
        socket.receive(Message.tree(new SampleTree(), [], { id: message.id }));
        await write;
        storage.close();
    });

    test("The handshake has the documented format", async () => {
        const storage = create("ws://example.com/soil", new ChallengeResponseAuthentication(new Uint8Array([1, 2, 3])));
        const socket = await FakeSocket.nextSocket();
        const json = JSON.parse(encoding.encode(await socket.next()));
        assert.deepStrictEqual(Object.keys(json), ["children"]);
        assert.deepStrictEqual(json.children.type, { value: "hello" });
        assert.deepStrictEqual(json.children.identity, { value: "" });
        assert.equal(json.children.nonce.type, "data");
        assert.equal(Buffer.from(json.children.nonce.value, "base64").length, 32);
        storage.close();
    });

    test("Wrong keys are rejected", async () => {
        const storage = create("ws://example.com/soil", new ChallengeResponseAuthentication(key, { identity: "sensor" }));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        // The server proves a different key, so the client stops before sending its proof
        const hello = await socket.nextFields();
        socket.reply({ type: "challenge", nonce: randomBytes(32), proof: randomBytes(32) });
        await assert.rejects(read, { reason: "serverNotAuthenticated" });
        assert.equal(socket.sent.length, 0);
        assert.equal(socket.readyState, 3);
        assert.equal(hello.identity, "sensor");
    });

    test("The server rejects a wrong client key", async () => {
        const storage = create("ws://example.com/soil", new ChallengeResponseAuthentication(key));
        const read = storage.currentValue(["a"]);
        // The server knows the key, but the client proof is checked against another key
        const socket = await FakeSocket.nextSocket();
        const hello = await socket.nextFields();
        const serverNonce = randomBytes(32);
        const proof = createHmac("sha256", key).update("SOIL-auth-server").update(hello.nonce).update(serverNonce).digest();
        socket.reply({ type: "challenge", nonce: serverNonce, proof });
        assert.equal((await socket.nextFields()).type, "response");
        socket.reply({ type: "rejected" });
        socket.drop();
        await assert.rejects(read, { reason: "rejected" });
    });

    test("Invalid challenges", async () => {
        for (const challenge of [
            { type: "challenge", nonce: randomBytes(31), proof: randomBytes(32) },
            { type: "challenge", nonce: "text", proof: randomBytes(32) },
            { type: "challenge", nonce: randomBytes(32) },
            { type: "accepted" },
        ]) {
            const storage = create("ws://example.com/soil", new ChallengeResponseAuthentication(key));
            const statuses = [];
            storage.onStatus((status, error) => statuses.push(error?.reason ?? status));
            const socket = await FakeSocket.nextSocket();
            await socket.next();
            socket.reply(challenge);
            // Invalid messages are temporary errors, so the client connects again
            await FakeSocket.nextSocket();
            assert.deepStrictEqual(statuses, ["connecting", "invalidMessage"]);
            assert.equal(socket.readyState, 3);
            storage.close();
        }
    });

    test("Invalid keys", () => {
        assert.throws(() => new ChallengeResponseAuthentication(new Uint8Array()), RangeError);
        assert.throws(() => new ChallengeResponseAuthentication("key"), TypeError);
        assert.throws(() => new ChallengeResponseAuthentication(key, { identity: 1 }), TypeError);
    });
});

describe("Handshake", () => {

    test("Timeouts and lost connections are retried", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"), { authenticationTimeout: 0.02 });
        const errors = [];
        storage.onStatus((status, error) => { if (error) errors.push(error.reason); });
        const read = storage.currentValue(["a"]);
        const first = await FakeSocket.nextSocket();
        await first.next();
        // No answer
        const second = await FakeSocket.nextSocket();
        assert.equal(first.readyState, 3);
        await second.next();
        second.drop();
        const third = await FakeSocket.nextSocket();
        await third.next();
        third.reply({ type: "accepted" });
        const request = await third.next();
        third.receive(Message.tree(SampleTree.value(1), ["a"], { id: request.id, count: 1 }));
        assert.equal((await read).content, 1);
        assert.deepStrictEqual(errors, ["timedOut", "connectionClosed"]);
        assert.equal(storage.error, null);
        storage.close();
    });

    test("Methods without a response time out", async () => {
        const storage = create("wss://example.com/soil", { authenticate: () => new Promise(() => {}) }, { authenticationTimeout: 0.01 });
        const errors = [];
        storage.onStatus((status, error) => { if (error) errors.push(error.reason); });
        await FakeSocket.nextSocket();
        await FakeSocket.nextSocket();
        assert.deepStrictEqual(errors, ["timedOut"]);
        storage.close();
    });

    test("Errors of custom methods close the connection", async () => {
        const storage = create("wss://example.com/soil", { authenticate: async () => { throw new Error("Failed"); } });
        await assert.rejects(storage.currentValue(["a"]), { message: "Failed" });
        assert.equal(storage.status, "closed");
    });

    test("Custom methods", async () => {
        const method = {
            async authenticate(handshake) {
                assert.ok(handshake.isSecure);
                await handshake.send(new Map([["type", "custom"], ["value", Value.double(1)]]));
                const fields = await handshake.receive("step");
                await handshake.send({ type: "done", echo: fields.get("value") });
            },
        };
        const storage = create("wss://example.com/soil", method);
        const socket = await FakeSocket.nextSocket();
        const first = await socket.next();
        assert.equal(first.data.node(["value"]).newestValue.type, "double");
        socket.reply({ type: "step", value: [1, "a"] });
        assert.deepStrictEqual(await socket.nextFields(), { type: "done", echo: [1, "a"] });
        socket.reply({ type: "accepted" });
        await settle();
        assert.equal(storage.status, "connected");
        storage.close();
    });

    test("Invalid handshake messages", async () => {
        const invalid = [
            Message.request([]),
            Message.tree(SampleTree.value(1), []),
            Message.tree(SampleTree.from({ type: "accepted" }), ["path"]),
            Message.tree(SampleTree.from({ type: { nested: 1 } }), []),
            Message.tree(new SampleTree([], { type: new SampleTree([1, 2].map((time) => ({ value: Value.from("accepted"), time }))) }), []),
            Message.tree(SampleTree.from(Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`f${index}`, 1]))), []),
        ];
        for (const message of invalid) {
            const handshake = new AuthenticationHandshake(() => {});
            handshake.push(message);
            await assert.rejects(handshake.receive(), { reason: "invalidMessage" });
        }
    });

    test("Messages received before closing can be consumed", async () => {
        const handshake = new AuthenticationHandshake(() => {});
        handshake.push(Message.tree(SampleTree.from({ type: "rejected" }), []));
        handshake.finish(new SoilAuthenticationError("connectionClosed"));
        await assert.rejects(handshake.receive("accepted"), { reason: "rejected" });
        await assert.rejects(handshake.receive(), { reason: "connectionClosed" });
        await assert.rejects(handshake.send({ type: "x" }), { reason: "connectionClosed" });

        const timedOut = new AuthenticationHandshake(() => {});
        timedOut.push(Message.tree(SampleTree.from({ type: "accepted" }), []));
        timedOut.finish(new SoilAuthenticationError("timedOut"));
        await assert.rejects(timedOut.receive(), { reason: "timedOut" });
    });

    test("Closing during the handshake", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        storage.close();
        await assert.rejects(read, SoilConnectionError);
        socket.reply({ type: "accepted" });
        await settle();
        assert.equal(storage.status, "closed");
        assert.equal(storage.error, null);
    });

    test("Servers that require authentication reject clients without it", async () => {
        const storage = create("ws://localhost/soil", null);
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.reply({ type: "rejected" });
        socket.drop();
        await assert.rejects(read, { name: "SoilAuthenticationError", reason: "authenticationRequired" });
        assert.equal(storage.status, "closed");
        // Without reconnecting
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(FakeSocket.sockets.length, 0);
    });

    test("Only the first message can be a rejection", async () => {
        const storage = create("ws://localhost/soil", null);
        const received = [];
        storage.observe([], (tree) => received.push(tree));
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.receive(Message.tree(SampleTree.from({ other: 1 }), []));
        socket.reply({ type: "rejected" });
        await settle();
        assert.equal(storage.status, "connected");
        assert.equal(received.length, 2);
        storage.close();
    });
});
