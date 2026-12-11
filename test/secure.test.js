// Secure websockets and authentication with the Swift implementation, see `swift-server.js`.
// Runs in its own process, since it changes the trusted certificates of Node.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import tls from "node:tls";
import { ChallengeResponseAuthentication, connect, SoilConnectionError, TokenAuthentication } from "../src/index.js";
import { skipWithoutServer, startServer } from "./swift-server.js";

/** The test certificate authority, which issued the certificate of the server (for `localhost` and `127.0.0.1`) */
const authority = readFileSync(new URL("certificates/ca.pem", import.meta.url), "utf8");

const skip = skipWithoutServer || (tls.setDefaultCACertificates ? false : "Requires tls.setDefaultCACertificates (Node.js 22.19 or later)");

const KEY = Uint8Array.from({ length: 32 }, (_, index) => index * 3);
const options = { minReconnectDelay: 0.05, maxReconnectDelay: 0.1, requestTimeout: 5 };

/** Write and read a value */
async function roundTrip(storage) {
    const value = Math.random();
    await storage.write(["secure"], value);
    assert.equal((await storage.currentValue(["secure"])).content, value);
}

describe("Secure websockets", { skip }, () => {

    let server;
    before(async () => { server = await startServer(0, "--tls"); });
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
        before(async () => { server = await startServer(0, "--tls", "--token", "secret"); });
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

        test("Unauthenticated clients are told that authentication is required", async () => {
            const storage = connect(server.url, { ...options, requestTimeout: 2 });
            await assert.rejects(storage.currentValue(["a"]), { name: "SoilAuthenticationError", reason: "authenticationRequired" });
            assert.equal(storage.status, "closed");
            assert.equal(storage.error.reason, "authenticationRequired");
        });
    });

    describe("Challenge-response", () => {
        let server;
        before(async () => { server = await startServer(0, "--tls", "--key", `sensor:${Buffer.from(KEY).toString("base64")}`); });
        after(() => server.stop());

        test("Valid key", async () => {
            const storage = connect(server.url, { ...options, authentication: new ChallengeResponseAuthentication(KEY, { identity: "sensor" }) });
            await roundTrip(storage);
            storage.close();
        });

        test("Wrong key, or unknown identity", async () => {
            for (const [key, identity] of [[KEY.map((byte) => byte + 1), "sensor"], [KEY, "other"]]) {
                const storage = connect(server.url, { ...options, authentication: new ChallengeResponseAuthentication(key, { identity }) });
                // The server can't prove the key, so the client stops before sending its proof
                await assert.rejects(storage.currentValue(["a"]), { reason: "serverNotAuthenticated" });
                assert.equal(storage.status, "closed");
            }
        });
    });

    test("Unencrypted connections to the local machine", async () => {
        const server = await startServer(0, "--key", `:${Buffer.from(KEY).toString("base64")}`);
        assert.match(server.url, /^ws:\/\/127\.0\.0\.1/);
        const storage = connect(server.url, { ...options, authentication: new ChallengeResponseAuthentication(KEY) });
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
        let server = await startServer(0, "--tls", "--token", "secret");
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
        server = await startServer(port, "--tls", "--token", "secret");
        await write;
        assert.equal((await storage.currentValue(["reconnect"])).content, 2);
        assert.equal(values.at(-1), 2);
        storage.close();
        await server.stop();
    });
});
