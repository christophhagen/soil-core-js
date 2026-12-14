import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { describe, test } from "node:test";
import {
    AuthenticationHandshake, canonicalEncoding, connect, JsonEncoding, Message, SampleTree, SharedKeyAuthentication,
    SignatureAuthentication, SoilAuthenticationError, SoilConnectionError, TokenAuthentication, Value,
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

    /** Wait for the next socket, until it's open (or closed), since servers can only send messages after opening */
    static async nextSocket() {
        while (FakeSocket.sockets.length === 0 || FakeSocket.sockets[0].readyState === 0) await settle();
        return FakeSocket.sockets.shift();
    }
}

function create(url, authentication, options = {}) {
    FakeSocket.sockets = [];
    return connect(url, {
        WebSocket: FakeSocket, authentication, minReconnectDelay: 0.01, maxReconnectDelay: 0.01, ...options,
    });
}

/** The confirmation of the server, after its method succeeded: Both sides send `accepted` */
async function confirm(socket) {
    socket.reply({ type: "accepted" });
    assert.deepStrictEqual(await socket.nextFields(), { type: "accepted" });
}

/** The proof data of soil-security-swift: The canonical encoding of a list with the label and the values */
function proofData(label, ...values) {
    return Buffer.from(canonicalEncoding(Value.list([Value.string(label), ...values])));
}

/** The server side of the shared key authentication, as implemented by `SharedKeyAuthentication` of soil-security-swift */
async function acceptSharedKey(socket, keys, { identity = "server" } = {}) {
    const nonce = randomBytes(32);
    socket.reply({ type: "hello", identity, nonce });
    const hello = await socket.nextFields();
    assert.equal(hello.type, "hello");
    assert.equal(hello.nonce.length, 32);
    const key = keys[hello.identity] ?? randomBytes(32);
    const local = [Value.string(identity), Value.data(nonce)];
    const remote = [Value.string(hello.identity), Value.data(hello.nonce)];
    const proof = createHmac("sha256", key).update(proofData("SOIL-shared-key", local[0], remote[0], local[1], remote[1])).digest();
    socket.reply({ type: "proof", proof });
    const response = await socket.nextFields();
    if (response.type !== "proof") return response;
    const expected = createHmac("sha256", key).update(proofData("SOIL-shared-key", remote[0], local[0], remote[1], local[1])).digest();
    const isValid = hello.identity in keys && Buffer.from(response.proof).equals(expected);
    if (isValid) {
        await confirm(socket);
    } else {
        socket.reply({ type: "rejected" });
        socket.drop();
    }
    return isValid;
}

describe("Token authentication", () => {

    test("The token is sent before other messages", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        const message = await socket.next();
        assert.equal(encoding.encode(message), '{"children":{"type":{"value":"token"},"token":{"value":"secret"}}}');
        // The client confirms its method
        assert.deepStrictEqual(await socket.nextFields(), { type: "accepted" });
        await settle();
        assert.equal(socket.sent.length, 0, "Operations wait for the confirmation of the server");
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

    test("A rejection is reported, even if it arrives after the connection closed", async () => {
        // The server rejects the token and closes, while the client sends its confirmation
        class RejectingSocket extends FakeSocket {
            send(data) {
                if (encoding.decode(data).data.node(["type"])?.newestValue.content === "accepted") {
                    this.reply({ type: "rejected" });
                    this.drop();
                }
                super.send(data);
            }
        }
        const storage = create("wss://example.com/soil", new TokenAuthentication("wrong"), { WebSocket: RejectingSocket });
        await assert.rejects(storage.write(["a"], 1), { reason: "rejected" });
        const socket = await FakeSocket.nextSocket();
        assert.deepStrictEqual(socket.sent.map((message) => message.data.node(["type"]).newestValue.content), ["token"]);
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

describe("Canonical encoding", () => {

    const range = (start) => Uint8Array.from({ length: 32 }, (_, index) => start + index);
    const hex = (bytes) => Buffer.from(bytes).toString("hex");

    test("Values", () => {
        const cases = [
            [Value.null, "00"],
            [Value.integer(-2), "01fffffffffffffffe"],
            [Value.integer(2n ** 62n), "014000000000000000"],
            [Value.double(1.5), "023ff8000000000000"],
            [Value.string("é"), "030000000000000002c3a9"],
            [Value.data(Uint8Array.of(1, 2)), "0400000000000000020102"],
            [Value.path(["a", "bc"]), "05000000000000000200000000000000016100000000000000026263"],
            [Value.list([1, null]), "060000000000000002010000000000000001" + "00"],
            // Sorted by the UTF-8 bytes of the keys
            [Value.map({ b: 1, a: null }), "070000000000000002" + "000000000000000161" + "00" + "000000000000000162" + "010000000000000001"],
        ];
        for (const [value, expected] of cases) assert.equal(hex(canonicalEncoding(value)), expected, String(value));
    });

    test("Proof data of the specification", () => {
        assert.equal(hex(new AuthenticationHandshake(() => {}).proofData("L", Value.string("a"), Value.null)),
            "060000000000000003" + "0300000000000000014c" + "03000000000000000161" + "00");
    });

    // The test vectors of `docs/Authentication.md` in soil-security-swift
    test("Shared key test vectors", async () => {
        const key = await crypto.subtle.importKey("raw", range(0), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const proof = async (handshake, ...values) => hex(await crypto.subtle.sign("HMAC", key, handshake.proofData("SOIL-shared-key", ...values)));
        const [sensor, server, nc, ns] = [Value.string("sensor"), Value.string("server"), Value.data(range(0x20)), Value.data(range(0x40))];
        const plain = new AuthenticationHandshake(() => {});
        assert.equal(await proof(plain, sensor, server, nc, ns), "956b8fb243b68ab75e3fa84c3c10699ca726f9226616bdbbf94f3c39a852bb0d");
        assert.equal(await proof(plain, server, sensor, ns, nc), "e9d2447df53aad4a91db181a36f605528142146a93164c3a389d041b29cef589");
        const bound = new AuthenticationHandshake(() => {}, { channelBinding: range(0x80) });
        assert.equal(await proof(bound, sensor, server, nc, ns), "6cea51cbd617f40ad999e55ad4973f5d6dec6acbbfddb05172e3c24431f8b274");
        assert.equal(await proof(bound, server, sensor, ns, nc), "43b0e9b3c9fa79817239668dcc1df87dadacfe984d893a8d86b31416462e7779");
    });

    test("Signature test vectors", async () => {
        const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), range(0x60)]);
        const key = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
        const signature = async (handshake, ...values) => hex(await crypto.subtle.sign("Ed25519", key, handshake.proofData("SOIL-signature", ...values)));
        const [sensor, server, nc, ns] = [Value.string("sensor"), Value.string("server"), Value.data(range(0x20)), Value.data(range(0x40))];
        const plain = new AuthenticationHandshake(() => {});
        assert.equal(await signature(plain, sensor, server, ns, nc),
            "623687a81659f14ed00052c8b3f4000f2a5120943ee5e064157c99875a80fedc1b3fcece23315d3e6252eae803b9ea9925d625ba6e181e235399f1571dc6ee01");
        assert.equal(await signature(plain, sensor, Value.null, ns, Value.null),
            "775bccf2b54ca117599f4fa17480f911b0fe1473d23e7c9826acb3fa6f7e2c69c4170cb00f6ef4e297d9dc995716a5e54101c026595582dbd0a2e735538dd304");
        const bound = new AuthenticationHandshake(() => {}, { channelBinding: range(0x80) });
        assert.equal(await signature(bound, sensor, server, ns, nc),
            "2431ec203d2985f465267c97ba37ec4e4227b1b507259b8676f182cb451f9fb9b4be3def40ab14c8f8d258626eafd1cb0a1b0ea55c2aaaf267cf2e509d0ec400");
    });
});

describe("Shared key authentication", () => {

    const key = randomBytes(32);
    const method = (options = {}) => new SharedKeyAuthentication({ identity: "sensor", key, remoteIdentity: "server", ...options });

    test("Both sides are authenticated", async () => {
        const storage = create("ws://example.com/soil", method());
        const write = storage.write(["a"], 1);
        const socket = await FakeSocket.nextSocket();
        assert.equal(await acceptSharedKey(socket, { sensor: key }), true);
        const message = await socket.next();
        assert.equal(message.data.newestValue.content, 1);
        socket.receive(Message.tree(new SampleTree(), [], { id: message.id }));
        await write;
        storage.close();
    });

    test("The identity of the server is available", async () => {
        const connection = new (await import("../src/websocket-connection.js")).WebSocketConnection("ws://example.com/soil", {
            WebSocket: FakeSocket, authentication: method(),
        });
        FakeSocket.sockets = [];
        const opened = new Promise((resolve) => connection.setReceiver({ didOpen: resolve }));
        connection.open();
        await acceptSharedKey(await FakeSocket.nextSocket(), { sensor: key });
        await opened;
        assert.equal(connection.remoteIdentity, "server");
        connection.close();
        assert.equal(connection.remoteIdentity, null);
    });

    test("The handshake has the documented format", async () => {
        const storage = create("ws://example.com/soil", method());
        const socket = await FakeSocket.nextSocket();
        const json = JSON.parse(encoding.encode(await socket.next()));
        assert.deepStrictEqual(Object.keys(json), ["children"]);
        assert.deepStrictEqual(json.children.type, { value: "hello" });
        assert.deepStrictEqual(json.children.identity, { value: "sensor" });
        assert.equal(json.children.nonce.type, "data");
        assert.equal(Buffer.from(json.children.nonce.value, "base64").length, 32);
        storage.close();
    });

    test("A server with a wrong key or identity is rejected", async () => {
        for (const [serverKey, identity] of [[randomBytes(32), "server"], [key, "other"]]) {
            const storage = create("ws://example.com/soil", method());
            const read = storage.currentValue(["a"]);
            const socket = await FakeSocket.nextSocket();
            const nonce = randomBytes(32);
            socket.reply({ type: "hello", identity, nonce });
            const hello = await socket.nextFields();
            const data = proofData("SOIL-shared-key", Value.string(identity), Value.string("sensor"), Value.data(nonce), Value.data(hello.nonce));
            socket.reply({ type: "proof", proof: createHmac("sha256", serverKey).update(data).digest() });
            // The client sends its proof before checking the proof of the server, and then rejects the server
            assert.equal((await socket.nextFields()).type, "proof");
            assert.deepStrictEqual(await socket.nextFields(), { type: "rejected" });
            await assert.rejects(read, { reason: "invalidCredentials" });
            assert.equal(socket.readyState, 3);
            assert.equal(storage.status, "closed");
        }
    });

    test("The server rejects a wrong client key", async () => {
        const storage = create("ws://example.com/soil", method());
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        // The server proves the key, and then rejects the proof of the client
        const nonce = randomBytes(32);
        socket.reply({ type: "hello", identity: "server", nonce });
        const hello = await socket.nextFields();
        const data = proofData("SOIL-shared-key", Value.string("server"), Value.string("sensor"), Value.data(nonce), Value.data(hello.nonce));
        socket.reply({ type: "proof", proof: createHmac("sha256", key).update(data).digest() });
        assert.equal((await socket.nextFields()).type, "proof");
        socket.reply({ type: "rejected" });
        socket.drop();
        await assert.rejects(read, { reason: "rejected" });
    });

    test("Reflected messages are detected", async () => {
        const storage = create("ws://example.com/soil", method({ remoteIdentity: "sensor" }));
        const statuses = [];
        storage.onStatus((status, error) => statuses.push(error?.reason ?? status));
        const socket = await FakeSocket.nextSocket();
        socket.reply(await socket.nextFields());
        await FakeSocket.nextSocket();
        assert.deepStrictEqual(statuses, ["connecting", "invalidMessage"]);
        storage.close();
    });

    test("Invalid messages", async () => {
        for (const hello of [
            { type: "hello", identity: "server", nonce: randomBytes(31) },
            { type: "hello", identity: "server", nonce: "text" },
            { type: "hello", nonce: randomBytes(32) },
            { type: "proof", proof: randomBytes(32) },
            { type: "accepted" },
        ]) {
            const storage = create("ws://example.com/soil", method());
            const statuses = [];
            storage.onStatus((status, error) => statuses.push(error?.reason ?? status));
            const socket = await FakeSocket.nextSocket();
            await socket.next();
            socket.reply(hello);
            // Invalid messages are temporary errors, so the client connects again
            await FakeSocket.nextSocket();
            assert.deepStrictEqual(statuses, ["connecting", "invalidMessage"]);
            assert.equal(socket.readyState, 3);
            assert.equal(socket.sent.length, 0, "No rejection is sent");
            storage.close();
        }
    });

    test("Keys for multiple identities", async () => {
        const lookups = [];
        const storage = create("ws://example.com/soil", new SharedKeyAuthentication({
            identity: "sensor",
            keys: async (identity) => { lookups.push(identity); return identity === "server" ? key : null; },
        }));
        assert.equal(await acceptSharedKey(await FakeSocket.nextSocket(), { sensor: key }), true);
        assert.deepStrictEqual(lookups, ["server"]);
        storage.close();
    });

    test("Invalid arguments", () => {
        assert.throws(() => new SharedKeyAuthentication({ identity: "a", key: new Uint8Array(), remoteIdentity: "b" }), RangeError);
        assert.throws(() => new SharedKeyAuthentication({ identity: "a", key: "key", remoteIdentity: "b" }), TypeError);
        assert.throws(() => new SharedKeyAuthentication({ identity: 1, key, remoteIdentity: "b" }), TypeError);
        assert.throws(() => new SharedKeyAuthentication({ identity: "a", key }), TypeError);
        assert.throws(() => new SharedKeyAuthentication({ identity: "a" }), TypeError);
    });
});

describe("Signature authentication", () => {

    const client = generateKeyPairSync("ed25519");
    const server = generateKeyPairSync("ed25519");
    const signed = (...values) => proofData("SOIL-signature", ...values);
    const S = Value.string;
    const D = Value.data;

    /** The keys of the client, as Web Crypto keys */
    async function clientKeys() {
        return {
            privateKey: await crypto.subtle.importKey("pkcs8", client.privateKey.export({ format: "der", type: "pkcs8" }), "Ed25519", false, ["sign"]),
            serverKey: await crypto.subtle.importKey("spki", server.publicKey.export({ format: "der", type: "spki" }), "Ed25519", false, ["verify"]),
        };
    }

    test("Mutual authentication", async () => {
        const { privateKey, serverKey } = await clientKeys();
        const storage = create("ws://example.com/soil", new SignatureAuthentication({
            identity: "sensor", key: privateKey, remoteKeys: (identity) => identity === "server" ? serverKey : null,
        }));
        const socket = await FakeSocket.nextSocket();
        const nonce = randomBytes(32);
        socket.reply({ type: "hello", identity: "server", nonce });
        const hello = await socket.nextFields();
        assert.equal(hello.identity, "sensor");
        assert.equal(hello.nonce.length, 32);
        const proof = await socket.nextFields();
        assert.ok(verify(null, signed(S("sensor"), S("server"), D(nonce), D(hello.nonce)), client.publicKey, proof.signature));
        socket.reply({ type: "proof", signature: sign(null, signed(S("server"), S("sensor"), D(hello.nonce), D(nonce)), server.privateKey) });
        await confirm(socket);
        await settle();
        assert.equal(storage.status, "connected");
        storage.close();
    });

    test("Only the client is authenticated", async () => {
        const { privateKey } = await clientKeys();
        const storage = create("ws://example.com/soil", new SignatureAuthentication({ identity: "sensor", key: privateKey }));
        const socket = await FakeSocket.nextSocket();
        const nonce = randomBytes(32);
        socket.reply({ type: "hello", nonce });
        assert.deepStrictEqual(await socket.nextFields(), { type: "hello", identity: "sensor" });
        const proof = await socket.nextFields();
        assert.ok(verify(null, signed(S("sensor"), Value.null, D(nonce), Value.null), client.publicKey, proof.signature));
        await confirm(socket);
        storage.close();
    });

    test("Only the server is authenticated", async () => {
        const { serverKey } = await clientKeys();
        const storage = create("ws://example.com/soil", new SignatureAuthentication({ remoteKeys: () => serverKey }));
        const socket = await FakeSocket.nextSocket();
        const hello = await socket.nextFields();
        assert.deepStrictEqual(Object.keys(hello), ["type", "nonce"]);
        socket.reply({ type: "hello", identity: "server" });
        socket.reply({ type: "proof", signature: sign(null, signed(S("server"), Value.null, D(hello.nonce), Value.null), server.privateKey) });
        await confirm(socket);
        storage.close();
    });

    test("Invalid signatures and unknown identities are rejected", async () => {
        const { privateKey, serverKey } = await clientKeys();
        for (const [identity, signature] of [["server", randomBytes(64)], ["server", randomBytes(3)], ["other", null]]) {
            const storage = create("ws://example.com/soil", new SignatureAuthentication({
                identity: "sensor", key: privateKey, remoteKeys: (name) => name === "server" ? serverKey : null,
            }));
            const read = storage.currentValue(["a"]);
            const socket = await FakeSocket.nextSocket();
            const nonce = randomBytes(32);
            socket.reply({ type: "hello", identity, nonce });
            const hello = await socket.nextFields();
            await socket.nextFields();
            const valid = sign(null, signed(S(identity), S("sensor"), D(hello.nonce), D(nonce)), server.privateKey);
            socket.reply({ type: "proof", signature: signature ?? valid });
            assert.deepStrictEqual(await socket.nextFields(), { type: "rejected" });
            await assert.rejects(read, { reason: "invalidCredentials" });
        }
    });

    test("A server without identity is rejected, if it must be verified", async () => {
        const { serverKey } = await clientKeys();
        const storage = create("ws://example.com/soil", new SignatureAuthentication({ remoteKeys: () => serverKey }));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.reply({ type: "hello", nonce: randomBytes(32) });
        assert.deepStrictEqual(await socket.nextFields(), { type: "rejected" });
        await assert.rejects(read, { reason: "invalidCredentials" });
    });

    test("ECDSA P-256 signatures", async () => {
        const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
        const storage = create("ws://example.com/soil", new SignatureAuthentication({ identity: "sensor", key: pair.privateKey }));
        const socket = await FakeSocket.nextSocket();
        const nonce = randomBytes(32);
        socket.reply({ type: "hello", nonce });
        await socket.nextFields();
        const { signature } = await socket.nextFields();
        // The raw concatenation `r ‖ s`, as used by soil-security-swift
        assert.equal(signature.length, 64);
        const data = signed(S("sensor"), Value.null, D(nonce), Value.null);
        assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, signature, data));
        storage.close();
    });

    test("Invalid arguments", async () => {
        const { privateKey, serverKey } = await clientKeys();
        assert.throws(() => new SignatureAuthentication({}), TypeError);
        assert.throws(() => new SignatureAuthentication({ key: privateKey }), TypeError);
        assert.throws(() => new SignatureAuthentication({ identity: "a" }), TypeError);
        assert.throws(() => new SignatureAuthentication({ identity: "a", key: serverKey }), TypeError);
        assert.throws(() => new SignatureAuthentication({ identity: "a", key: new Uint8Array(32) }), TypeError);
        const rsa = await crypto.subtle.generateKey({ name: "RSA-PSS", modulusLength: 1024, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256" }, false, ["sign"]);
        assert.throws(() => new SignatureAuthentication({ identity: "a", key: rsa.privateKey }), TypeError);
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
        await confirm(third);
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
        await confirm(socket);
        await settle();
        assert.equal(storage.status, "connected");
        storage.close();
    });

    test("Methods may only return a string identity", async () => {
        const storage = create("wss://example.com/soil", { authenticate: async () => 5 });
        await assert.rejects(storage.currentValue(["a"]), TypeError);
    });

    test("Invalid handshake messages", async () => {
        const invalid = [
            Message.request([]),
            Message.tree(SampleTree.value(1), []),
            Message.tree(SampleTree.from({ type: "accepted" }), ["path"]),
            Message.tree(SampleTree.from({ type: { nested: 1 } }), []),
            Message.tree(SampleTree.from({ type: 1 }), []),
            Message.tree(SampleTree.from({ other: "accepted" }), []),
            Message.tree(new SampleTree([], { type: new SampleTree([1, 2].map((time) => ({ value: Value.from("accepted"), time }))) }), []),
            Message.tree(SampleTree.from(Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`f${index}`, 1]))), []),
        ];
        for (const message of invalid) {
            const handshake = new AuthenticationHandshake(() => {});
            handshake.push(message);
            await assert.rejects(handshake.receive(), { reason: "invalidMessage" });
        }
    });

    test("Too many queued messages fail the handshake", async () => {
        const handshake = new AuthenticationHandshake(() => {}, { maxQueuedBytes: 10 });
        handshake.push(Message.tree(SampleTree.from({ type: "a" }), []), 6);
        handshake.push(Message.tree(SampleTree.from({ type: "b" }), []), 6);
        await assert.rejects(handshake.receive(), { reason: "invalidMessage" });
    });

    test("Messages received before closing can be consumed", async () => {
        const sent = [];
        const handshake = new AuthenticationHandshake((message) => sent.push(message));
        handshake.push(Message.tree(SampleTree.from({ type: "rejected" }), []));
        handshake.finish(new SoilAuthenticationError("connectionClosed"));
        // Sending after closing has no effect
        await handshake.send({ type: "accepted" });
        assert.equal(sent.length, 0);
        await assert.rejects(handshake.receive("accepted"), { reason: "rejected" });
        await assert.rejects(handshake.receive(), { reason: "connectionClosed" });

        const timedOut = new AuthenticationHandshake(() => {});
        timedOut.push(Message.tree(SampleTree.from({ type: "accepted" }), []));
        timedOut.finish(new SoilAuthenticationError("timedOut"));
        await assert.rejects(timedOut.receive(), { reason: "timedOut" });
        await assert.rejects(timedOut.send({ type: "x" }), { reason: "timedOut" });

        const complete = new AuthenticationHandshake(() => {});
        complete.complete();
        await assert.rejects(complete.send({ type: "x" }), { reason: "connectionClosed" });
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

    test("Servers that require authentication are detected by their handshake messages", async () => {
        for (const message of [{ type: "hello", identity: "server", nonce: randomBytes(32) }, { type: "rejected" }]) {
            const storage = create("ws://localhost/soil", null);
            const read = storage.currentValue(["a"]);
            const socket = await FakeSocket.nextSocket();
            socket.reply(message);
            socket.drop();
            await assert.rejects(read, { name: "SoilAuthenticationError", reason: "authenticationRequired" });
            assert.equal(storage.status, "closed");
            // Without reconnecting
            await sleep(0.03);
            assert.equal(FakeSocket.sockets.length, 0);
        }
    });

    test("Only the first message can be a handshake message", async () => {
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

    test("A connection that closes right after the acceptance is not opened", async () => {
        const storage = create("wss://example.com/soil", new TokenAuthentication("secret"));
        const statuses = [];
        storage.onStatus((status, error) => statuses.push([status, error?.name ?? null]));
        const first = await FakeSocket.nextSocket();
        await first.next();
        assert.deepStrictEqual(await first.nextFields(), { type: "accepted" });
        // Closing, before the close event is delivered
        first.reply({ type: "accepted" });
        first.readyState = 2;
        const second = await FakeSocket.nextSocket();
        assert.deepStrictEqual(statuses, [["connecting", null], ["connecting", "SoilConnectionError"]]);
        await second.next();
        await confirm(second);
        await settle();
        assert.equal(storage.status, "connected");
        storage.close();
    });

    test("A rejection that can't be sent still closes the connection", async () => {
        const storage = create("ws://example.com/soil", new SharedKeyAuthentication({ identity: "sensor", key: randomBytes(32), remoteIdentity: "server" }));
        const read = storage.currentValue(["a"]);
        const socket = await FakeSocket.nextSocket();
        // The socket fails when the client sends the rejection
        const send = socket.send.bind(socket);
        socket.send = (data) => {
            if (encoding.decode(data).data.node(["type"])?.newestValue.content === "rejected") throw new Error("Closed");
            send(data);
        };
        socket.reply({ type: "hello", identity: "server", nonce: randomBytes(32) });
        await socket.nextFields();
        socket.reply({ type: "proof", proof: randomBytes(32) });
        assert.equal((await socket.nextFields()).type, "proof");
        await assert.rejects(read, { reason: "invalidCredentials" });
        assert.equal(storage.status, "closed");
        assert.equal(socket.readyState, 3);
    });

    test("Data at the root path is not a handshake message", async () => {
        const storage = create("ws://localhost/soil", null);
        const received = [];
        storage.observe([], (tree) => received.push(tree));
        const socket = await FakeSocket.nextSocket();
        await socket.next();
        socket.receive(Message.tree(SampleTree.from({ type: "hello" }, 1), []));
        await settle();
        assert.equal(storage.status, "connected");
        assert.equal(received.length, 1);
        storage.close();
    });
});
