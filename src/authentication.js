// Authentication with a handshake of SOIL messages at the start of a connection,
// compatible with `SoilAuthentication` of soil-security-swift.

import { SoilAuthenticationError } from "./errors.js";
import { Message, MessageType } from "./message.js";
import { SampleTree } from "./sample-tree.js";
import { Value } from "./value.js";

/**
 * The client side of an authentication method, e.g. `TokenAuthentication` or `ChallengeResponseAuthentication`.
 *
 * Implementations exchange messages with the server until it can decide whether to accept the client.
 * The final decision of the server (`type = "accepted"` or `"rejected"`) is received by the connection.
 * @typedef {Object} AuthenticationMethod
 * @property {(handshake: AuthenticationHandshake) => Promise<void>} authenticate
 *   Perform the client side of the handshake. Throw a `SoilAuthenticationError` if it fails.
 */

/** The name of the field which identifies the step of the handshake */
const TYPE_FIELD = "type";

/**
 * Exchanges handshake messages with the server, before the connection is used for other messages.
 *
 * Each handshake message is a data message with an empty path and a set of named fields:
 * The data tree has no samples at the root, and each field is a child node with exactly one sample without a timestamp.
 * The `type` field (a string) identifies the step of the handshake.
 *
 * Handshakes are created by `WebSocketConnection` for each connection attempt.
 */
export class AuthenticationHandshake {

    /** The maximum number of fields in a received handshake message */
    static maxFieldCount = 16;

    /**
     * Indicate that the connection is encrypted, or to the local machine.
     * @type {boolean}
     */
    isSecure;

    #send;
    /** @type {Message[]} Received messages, which were not consumed yet */
    #messages = [];
    /** @type {{resolve: Function, reject: Function}|null} */
    #waiter = null;
    /** @type {SoilAuthenticationError|null} */
    #failure = null;

    /**
     * @param {(message: Message) => void} send Send a message over the connection
     * @param {Object} [options]
     * @param {boolean} [options.isSecure] Indicate that the connection is encrypted, or to the local machine
     */
    constructor(send, { isSecure = false } = {}) {
        this.#send = send;
        this.isSecure = isSecure;
    }

    /**
     * Send a handshake message to the server.
     * @param {Object<string, *>|Map<string, *>} fields The fields of the message, converted using `Value.from()`
     * @throws {SoilAuthenticationError} if the handshake already ended
     */
    async send(fields) {
        if (this.#failure) throw this.#failure;
        const entries = fields instanceof Map ? fields : Object.entries(fields);
        const children = new Map(Array.from(entries, ([name, value]) => [name, SampleTree.value(value)]));
        this.#send(new Message({ data: new SampleTree([], children) }));
    }

    /**
     * Wait for the next handshake message from the server.
     * @param {string} [type] The expected value of the `type` field.
     *   If set, a message with `type = "rejected"` throws a `SoilAuthenticationError` with the reason `rejected`,
     *   and other types throw with the reason `invalidMessage`.
     * @returns {Promise<Map<string, Value>>} The fields of the message
     * @throws {SoilAuthenticationError} if the message is not a valid handshake message, or no message arrives
     */
    async receive(type) {
        const fields = decodeFields(await this.#next());
        if (type === undefined) return fields;
        switch (fields.get(TYPE_FIELD)?.content) {
            case type: return fields;
            case "rejected": throw new SoilAuthenticationError("rejected");
            default: throw new SoilAuthenticationError("invalidMessage");
        }
    }

    #next() {
        if (this.#messages.length > 0) return Promise.resolve(this.#messages.shift());
        if (this.#failure) return Promise.reject(this.#failure);
        if (this.#waiter) throw new Error("Only one handshake message can be awaited at a time");
        return new Promise((resolve, reject) => { this.#waiter = { resolve, reject }; });
    }

    /**
     * Add a message received from the server. Used by the connection.
     * @param {Message} message
     */
    push(message) {
        // Messages may still arrive after the closing was reported
        if (this.#failure && this.#failure.reason !== "connectionClosed") return;
        const waiter = this.#waiter;
        this.#waiter = null;
        if (waiter) waiter.resolve(message);
        else this.#messages.push(message);
    }

    /**
     * Stop waiting for messages. Used by the connection.
     *
     * When the connection is closed, already received messages can still be consumed,
     * e.g. the rejection which the server sends right before closing. Otherwise they are discarded.
     * @param {SoilAuthenticationError} error The reason, only the first one is kept
     */
    finish(error) {
        this.#failure ??= error;
        if (error.reason !== "connectionClosed") this.#messages = [];
        const waiter = this.#waiter;
        this.#waiter = null;
        waiter?.reject(this.#failure);
    }

    /**
     * End the handshake, and get the messages received after it. Used by the connection.
     * @returns {Message[]}
     */
    complete() {
        this.#failure ??= new SoilAuthenticationError("connectionClosed", "The handshake is complete");
        return this.#messages.splice(0);
    }
}

/**
 * Indicate that a message is the rejection of a server that requires authentication (`type = "rejected"`).
 *
 * Such a server sends it instead of processing the first message of a client that didn't authenticate, and closes the connection.
 * @param {Message} message
 */
export function isRejection(message) {
    try {
        return decodeFields(message).get(TYPE_FIELD)?.content === "rejected";
    } catch {
        return false;
    }
}

/**
 * Check the form of a handshake message, as `AuthenticationHandshake` of soil-security-swift does.
 * @param {Message} message
 * @returns {Map<string, Value>}
 */
function decodeFields(message) {
    // The `time`, `id` and `count` fields are ignored, as for other data messages
    const { type, path, data } = message;
    if (type !== MessageType.data || path.length > 0 || data.samples.length > 0
        || data.children.size > AuthenticationHandshake.maxFieldCount) {
        throw new SoilAuthenticationError("invalidMessage");
    }
    const fields = new Map();
    for (const [name, field] of data.children) {
        if (field.children.size > 0 || field.samples.length !== 1) throw new SoilAuthenticationError("invalidMessage");
        fields.set(name, field.samples[0].value);
    }
    return fields;
}

/**
 * Authenticate with a token, which the server checks.
 *
 * 1. Client to server: `type = "token"`, `token` (string)
 * 2. Server to client: `type = "accepted"`, or `type = "rejected"` and the connection is closed.
 *
 * The token is transmitted as is, so it's only sent over secure connections (`wss://`) or to the local machine,
 * unless `allowInsecure` is set. Use `ChallengeResponseAuthentication` to avoid sending the secret.
 * @implements {AuthenticationMethod}
 */
export class TokenAuthentication {

    #token;
    #allowInsecure;

    /**
     * @param {string} token The token sent to the server
     * @param {Object} [options]
     * @param {boolean} [options.allowInsecure] Also send the token over unencrypted connections to other machines (default: `false`)
     */
    constructor(token, { allowInsecure = false } = {}) {
        if (typeof token !== "string") throw new TypeError("The token must be a string");
        this.#token = token;
        this.#allowInsecure = allowInsecure;
    }

    /** @param {AuthenticationHandshake} handshake */
    async authenticate(handshake) {
        if (!handshake.isSecure && !this.#allowInsecure) throw new SoilAuthenticationError("insecureConnection");
        await handshake.send({ [TYPE_FIELD]: "token", token: this.#token });
    }
}

const NONCE_SIZE = 32;
const SERVER_LABEL = new TextEncoder().encode("SOIL-auth-server");
const CLIENT_LABEL = new TextEncoder().encode("SOIL-auth-client");

/**
 * Authenticate with a key shared with the server.
 *
 * Client and server prove to each other that they know the same key, without transmitting it.
 * Each side contributes 32 random bytes (a nonce), and the proofs are HMAC-SHA256 codes over a label and both nonces:
 *
 * 1. Client to server: `type = "hello"`, `identity` (string), `nonce` (data, client nonce)
 * 2. Server to client: `type = "challenge"`, `nonce` (data, server nonce),
 *    `proof` (data, `HMAC(key, "SOIL-auth-server" + client nonce + server nonce)`)
 * 3. The client checks the proof of the server, and closes the connection if it is invalid.
 * 4. Client to server: `type = "response"`, `proof` (data, `HMAC(key, "SOIL-auth-client" + client nonce + server nonce)`)
 * 5. Server to client: `type = "accepted"`, or `type = "rejected"` and the connection is closed.
 *
 * Requires the Web Crypto API, which browsers only provide in secure contexts (`https://` or `localhost`).
 * The handshake only authenticates the start of the connection, use `wss://` to also protect the connection afterwards.
 * @implements {AuthenticationMethod}
 */
export class ChallengeResponseAuthentication {

    /** @type {Promise<CryptoKey>} */
    #key;
    #identity;

    /**
     * @param {ArrayBuffer|ArrayBufferView} key The key shared with the server, which should have at least 32 random bytes
     * @param {Object} [options]
     * @param {string} [options.identity] The identity of the client, which the server uses to select the key (default: empty)
     */
    constructor(key, { identity = "" } = {}) {
        const bytes = Value.data(key).content;
        if (bytes.length === 0) throw new RangeError("The key must not be empty");
        if (typeof identity !== "string") throw new TypeError("The identity must be a string");
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) {
            throw new TypeError("The Web Crypto API is not available, which requires a secure context (https:// or localhost) in browsers");
        }
        // The key is not extractable, and the bytes are not kept
        this.#key = subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
        this.#key.catch(() => {}); // Reported when used
        this.#identity = identity;
    }

    /** @param {AuthenticationHandshake} handshake */
    async authenticate(handshake) {
        const key = await this.#key;
        const clientNonce = crypto.getRandomValues(new Uint8Array(NONCE_SIZE));
        await handshake.send({ [TYPE_FIELD]: "hello", identity: this.#identity, nonce: clientNonce });

        const challenge = await handshake.receive("challenge");
        const serverNonce = challenge.get("nonce");
        const serverProof = challenge.get("proof");
        if (serverNonce?.type !== "data" || serverNonce.content.length !== NONCE_SIZE || serverProof?.type !== "data") {
            throw new SoilAuthenticationError("invalidMessage");
        }
        const nonces = [clientNonce, serverNonce.content];
        // Verification is constant time
        if (!(await crypto.subtle.verify("HMAC", key, serverProof.content, concat(SERVER_LABEL, ...nonces)))) {
            throw new SoilAuthenticationError("serverNotAuthenticated");
        }
        const proof = new Uint8Array(await crypto.subtle.sign("HMAC", key, concat(CLIENT_LABEL, ...nonces)));
        await handshake.send({ [TYPE_FIELD]: "response", proof });
    }
}

/** @param {...Uint8Array} parts */
function concat(...parts) {
    const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}
