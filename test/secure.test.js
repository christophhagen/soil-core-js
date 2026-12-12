// Secure websockets and authentication with the Swift implementation, see `swift-server.js`.
// Runs in its own process, since it changes the trusted certificates of Node.js.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import tls from "node:tls";
import { generateKeyPairSync } from "node:crypto";
import { connect, SharedKeyAuthentication, SignatureAuthentication, SoilConnectionError, TokenAuthentication } from "../src/index.js";
import { skipWithoutServer, startServer as start } from "./swift-server.js";
import { createTestCertificates, skipWithoutOpenSSL } from "./certificates.js";

/** The started servers, which are stopped at the end, also if a test fails */
const servers = [];
after(() => Promise.all(servers.map((server) => server.stop())));

async function startServer(...args) {
    const server = await start(...args);
    servers.push(server);
    return server;
}

const skip = skipWithoutServer || skipWithoutOpenSSL
    || (tls.setDefaultCACertificates ? false : "Requires tls.setDefaultCACertificates (Node.js 22.19 or later)");

/** The certificate authority created for the tests, which issued the certificate of the server (for `localhost` and `127.0.0.1`) */
const certificates = skip ? null : createTestCertificates();
const authority = certificates?.authority;
after(() => certificates?.remove());

const KEY = Uint8Array.from({ length: 32 }, (_, index) => index * 3);
/** An Ed25519 key pair, as the Web Crypto keys of JavaScript, and the raw keys for the server (base64) */
async function ed25519() {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const raw = (key, type) => Buffer.from(key.export({ format: "jwk" })[type], "base64url").toString("base64");
    return {
        privateKey: await crypto.subtle.importKey("pkcs8", privateKey.export({ format: "der", type: "pkcs8" }), "Ed25519", false, ["sign"]),
        publicKey: await crypto.subtle.importKey("spki", publicKey.export({ format: "der", type: "spki" }), "Ed25519", false, ["verify"]),
        rawPrivate: raw(privateKey, "d"),
        rawPublic: raw(publicKey, "x"),
    };
}

const options = { minReconnectDelay: 0.05, maxReconnectDelay: 0.1, requestTimeout: 5 };

/** Write and read a value */
async function roundTrip(storage) {
    const value = Math.random();
    await storage.write(["secure"], value);
    assert.equal((await storage.currentValue(["secure"])).content, value);
}

describe("Secure websockets", { skip }, () => {

    let server;
    before(async () => { server = await startServer(0, "--tls", certificates.folder); });
    after(() => server.stop());

    test("Certificates of unknown authorities are rejected", async () => {
        assert.match(server.url, /^wss:/);
        const storage = connect(server.url, { reconnect: false });
        await assert.rejects(storage.currentValue(["a"]), SoilConnectionError);
    });

    test("Values are exchanged after trusting the authority", async () => {
        tls.setDefaultCACertificates([...tls.getCACertificates("default"), authority]);
        const storage = connect(server.url, options);
        await roundTrip(storage);
        storage.close();
    });
});

describe("Authentication", { skip }, () => {

    before(() => {
        tls.setDefaultCACertificates([...tls.getCACertificates("default"), authority]);
    });

    describe("Token", () => {
        let server;
        before(async () => { server = await startServer(0, "--tls", certificates.folder, "--token", "secret"); });
        after(() => server.stop());

        test("Valid token", async () => {
            const storage = connect(server.url, { ...options, authentication: new TokenAuthentication("secret") });
            await roundTrip(storage);
            storage.close();
        });

        test("Invalid token", async () => {
            const storage = connect(server.url, { ...options, authentication: new TokenAuthentication("wrong") });
            await assert.rejects(storage.currentValue(["a"]), { name: "SoilAuthenticationError", reason: "rejected" });
            assert.equal(storage.status, "closed");
        });

        test("Clients without authentication are closed by the server", async () => {
            // The server waits for the token, so it can't be distinguished from other failures
            const storage = connect(server.url, { ...options, reconnect: false });
            await assert.rejects(storage.currentValue(["a"]), SoilConnectionError);
        });
    });

    describe("Shared key", () => {
        let server;
        const key = Buffer.from(KEY).toString("base64");
        before(async () => { server = await startServer(0, "--tls", certificates.folder, "--key", `sensor:${key}`); });
        after(() => server.stop());

        const method = (options = {}) => new SharedKeyAuthentication({ identity: "sensor", key: KEY, remoteIdentity: "server", ...options });

        test("Valid key", async () => {
            const storage = connect(server.url, { ...options, authentication: method() });
            await roundTrip(storage);
            storage.close();
        });

        test("Wrong key, unknown identity, or wrong server identity", async () => {
            for (const change of [{ key: KEY.map((byte) => byte + 1) }, { identity: "other" }, { remoteIdentity: "other" }]) {
                const storage = connect(server.url, { ...options, authentication: method(change) });
                // The proof of the server is checked first, so the client rejects the server
                await assert.rejects(storage.currentValue(["a"]), { reason: "invalidCredentials" });
                assert.equal(storage.status, "closed");
            }
        });

        test("Unauthenticated clients are told that authentication is required", async () => {
            const storage = connect(server.url, { ...options, requestTimeout: 2 });
            await assert.rejects(storage.currentValue(["a"]), { name: "SoilAuthenticationError", reason: "authenticationRequired" });
            assert.equal(storage.status, "closed");
            assert.equal(storage.error.reason, "authenticationRequired");
        });

        test("Methods that don't match", async () => {
            const storage = connect(server.url, { ...options, reconnect: false, authentication: new TokenAuthentication("secret") });
            await assert.rejects(storage.currentValue(["a"]), { reason: "invalidMessage" });
        });
    });

    describe("Signature", () => {

        test("Only the client is authenticated", async () => {
            const client = await ed25519();
            const server = await startServer(0, "--tls", certificates.folder, "--signature", `sensor:${client.rawPublic}`);
            const storage = connect(server.url, {
                ...options, authentication: new SignatureAuthentication({ identity: "sensor", key: client.privateKey }),
            });
            await roundTrip(storage);
            storage.close();

            const other = await ed25519();
            const rejected = connect(server.url, {
                ...options, authentication: new SignatureAuthentication({ identity: "sensor", key: other.privateKey }),
            });
            await assert.rejects(rejected.currentValue(["a"]), { reason: "rejected" });
            await server.stop();
        });

        test("Mutual authentication", async () => {
            const [client, serverKey] = [await ed25519(), await ed25519()];
            const server = await startServer(0, "--tls", certificates.folder, "--signature", `sensor:${client.rawPublic}`, "--server-key", serverKey.rawPrivate);
            const method = (remoteKey) => new SignatureAuthentication({
                identity: "sensor", key: client.privateKey, remoteKeys: (identity) => identity === "server" ? remoteKey : null,
            });
            const storage = connect(server.url, { ...options, authentication: method(serverKey.publicKey) });
            await roundTrip(storage);
            storage.close();

            // A server with a different key is rejected
            const impostor = connect(server.url, { ...options, authentication: method((await ed25519()).publicKey) });
            await assert.rejects(impostor.currentValue(["a"]), { reason: "invalidCredentials" });
            await server.stop();
        });
    });

    test("Unencrypted connections to the local machine", async () => {
        const server = await startServer(0, "--key", `:${Buffer.from(KEY).toString("base64")}`);
        assert.match(server.url, /^ws:\/\/127\.0\.0\.1/);
        const authentication = new SharedKeyAuthentication({ identity: "", key: KEY, remoteIdentity: "server" });
        const storage = connect(server.url, { ...options, authentication });
        await roundTrip(storage);
        storage.close();
        await server.stop();

        const tokenServer = await startServer(0, "--token", "secret");
        const tokenStorage = connect(tokenServer.url, { ...options, authentication: new TokenAuthentication("secret") });
        await roundTrip(tokenStorage);
        tokenStorage.close();
        await tokenServer.stop();
    });

    test("Authentication after reconnecting", async () => {
        let server = await startServer(0, "--tls", certificates.folder, "--token", "secret");
        const port = new URL(server.url).port;
        const storage = connect(server.url, { ...options, authentication: new TokenAuthentication("secret") });
        const values = [];
        storage.watch(["reconnect"], (sample) => values.push(sample?.value.content ?? null));
        await storage.write(["reconnect"], 1);

        await server.stop();
        // Writing fails if the client doesn't notice the closing before sending
        await new Promise((resolve) => {
            const stop = storage.onStatus((status) => { if (status === "connecting") { resolve(); queueMicrotask(() => stop()); } });
        });
        const write = storage.write(["reconnect"], 2);
        server = await startServer(port, "--tls", certificates.folder, "--token", "secret");
        await write;
        assert.equal((await storage.currentValue(["reconnect"])).content, 2);
        assert.equal(values.at(-1), 2);
        storage.close();
        await server.stop();
    });
});
