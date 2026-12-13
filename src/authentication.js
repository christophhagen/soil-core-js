// Authentication with a handshake of SOIL messages at the start of a connection,
// compatible with `SoilAuthentication` of soil-security-swift (see `docs/Authentication.md` there).

import { SoilAuthenticationError } from "./errors.js";
import { Message, MessageType } from "./message.js";
import { SampleTree } from "./sample-tree.js";
import { Value } from "./value.js";

/**
 * One side of an authentication method, e.g. `TokenAuthentication`, `SharedKeyAuthentication` or `SignatureAuthentication`.
 *
 * Implementations exchange messages with the remote side, and return the identity of the remote side,
 * or nothing if the method doesn't authenticate it (e.g. a client presenting a token).
 * The connection then confirms the result with the remote side (both send `type = "accepted"`).
 * @typedef {Object} AuthenticationMethod
 * @property {(handshake: AuthenticationHandshake) => Promise<string|null|undefined|void>} authenticate
 *   Perform this side of the handshake. Throw a `SoilAuthenticationError` if it fails:
 *   With the reason `invalidCredentials` if the remote side failed to authenticate, which is reported to it with `type = "rejected"`.
 */

/** The name of the field which identifies the step of the handshake */
const TYPE_FIELD = "type";

/** The final message of a side which completed its method */
export const ACCEPTED = "accepted";
/** The final message of a side which rejects the remote side */
export const REJECTED = "rejected";

/**
 * Exchanges handshake messages with the remote side, before the connection is used for other messages.
 *
 * Each handshake message is a data message with an empty path and a set of named fields:
 * The data tree has no samples at the root, and each field is a child node with exactly one sample without a timestamp.
 * The `type` field (a string) identifies the step of the handshake.
 *
 * Handshakes are created by `WebSocketConnection` for each connection attempt.
 */
export class AuthenticationHandshake {

    /** The maximum number of fields in a received handshake message, including the `type` */
    static maxFieldCount = 16;

    /** The default maximum size of the received messages queued during the handshake (4 MiB) */
    static defaultMaxQueuedBytes = 4 * 1024 * 1024;

    /**
     * Indicate that the connection is encrypted, or to the local machine.
     * @type {boolean}
     */
    isSecure;

    /**
     * A secret value which is unique to an underlying encrypted connection, and identical on both sides, or `null`.
     * Methods include it in their proofs (see `proofData()`), so that they are only valid on this connection.
     * @type {Uint8Array|null}
     */
    channelBinding;

    #send;
    /** @type {Message[]} Received messages, which were not consumed yet */
    #messages = [];
    #sizes = [];
    #queuedBytes = 0;
    #maxQueuedBytes;
    /** @type {{resolve: Function, reject: Function}|null} */
    #waiter = null;
    /** @type {SoilAuthenticationError|null} */
    #failure = null;
    #isComplete = false;

    /**
     * @param {(message: Message) => void} send Send a message over the connection
     * @param {Object} [options]
     * @param {boolean} [options.isSecure] Indicate that the connection is encrypted, or to the local machine
     * @param {ArrayBuffer|ArrayBufferView|null} [options.channelBinding] The channel binding of an underlying encrypted connection
     * @param {number} [options.maxQueuedBytes] The maximum size of the queued messages, more fail the handshake with `invalidMessage`
     */
    constructor(send, { isSecure = false, channelBinding = null, maxQueuedBytes = AuthenticationHandshake.defaultMaxQueuedBytes } = {}) {
        this.#send = send;
        this.isSecure = isSecure;
        this.channelBinding = channelBinding === null ? null : Value.data(channelBinding).content;
        this.#maxQueuedBytes = maxQueuedBytes;
    }

    /**
     * Send a handshake message to the remote side.
     *
     * Sending after the connection was closed has no effect, so that the next `receive()`
     * still reports a rejection which the remote side sent before closing.
     * @param {Object<string, *>|Map<string, *>} fields The fields of the message, converted using `Value.from()`
     * @throws {SoilAuthenticationError} if the handshake already ended, e.g. after a timeout
     */
    async send(fields) {
        if (this.#isComplete) throw new SoilAuthenticationError("connectionClosed", "The handshake is complete");
        if (this.#failure && this.#failure.reason !== "connectionClosed") throw this.#failure;
        if (this.#failure) return;
        const entries = fields instanceof Map ? fields : Object.entries(fields);
        const children = new Map(Array.from(entries, ([name, value]) => [name, SampleTree.value(value)]));
        this.#send(new Message({ data: new SampleTree([], children) }));
    }

    /**
     * Wait for the next handshake message from the remote side.
     * @param {string} [type] The expected value of the `type` field.
     *   If set, a message with `type = "rejected"` throws a `SoilAuthenticationError` with the reason `rejected`,
     *   and other types throw with the reason `invalidMessage`.
     * @returns {Promise<Map<string, Value>>} The fields of the message, including the `type`
     * @throws {SoilAuthenticationError} if the message is not a valid handshake message, or no message arrives
     */
    async receive(type) {
        const fields = decodeFields(await this.#next());
        if (type === undefined) return fields;
        switch (fields.get(TYPE_FIELD).content) {
            case type: return fields;
            case REJECTED: throw new SoilAuthenticationError("rejected");
            default: throw new SoilAuthenticationError("invalidMessage");
        }
    }

    /**
     * Get the data covered by a proof (e.g. a signature or authentication code), bound to the channel of this handshake.
     *
     * It's the canonical encoding of a list with the label, the values and the `channelBinding` (if present),
     * as `AuthenticationHandshake.proofData()` of soil-security-swift computes it.
     * @param {string} label The purpose of the proof, unique to the method and step
     * @param {...Value} values The values bound to the proof, e.g. the identities and nonces of both sides
     * @returns {Uint8Array}
     */
    proofData(label, ...values) {
        const binding = this.channelBinding === null ? [] : [Value.data(this.channelBinding)];
        return canonicalEncoding(Value.list([Value.string(label), ...values, ...binding]));
    }

    #next() {
        if (this.#messages.length > 0) {
            this.#queuedBytes -= this.#sizes.shift();
            return Promise.resolve(this.#messages.shift());
        }
        if (this.#failure) return Promise.reject(this.#failure);
        if (this.#waiter) throw new Error("Only one handshake message can be awaited at a time");
        return new Promise((resolve, reject) => { this.#waiter = { resolve, reject }; });
    }

    /**
     * Add a message received from the remote side. Used by the connection.
     * @param {Message} message
     * @param {number} [size] The size of the encoded message in bytes, to limit the queued messages
     */
    push(message, size = 0) {
        // Messages may still arrive after the closing was reported
        if (this.#failure && this.#failure.reason !== "connectionClosed") return;
        const waiter = this.#waiter;
        this.#waiter = null;
        if (waiter) {
            waiter.resolve(message);
        } else if (size > this.#maxQueuedBytes - this.#queuedBytes) {
            this.finish(new SoilAuthenticationError("invalidMessage", "Too many messages were received during the authentication"));
        } else {
            this.#messages.push(message);
            this.#sizes.push(size);
            this.#queuedBytes += size;
        }
    }

    /**
     * Stop waiting for messages. Used by the connection.
     *
     * When the connection is closed, already received messages can still be consumed,
     * e.g. the rejection which the remote side sends right before closing. Otherwise they are discarded.
     * @param {SoilAuthenticationError} error The reason, only the first one is kept
     */
    finish(error) {
        if (this.#isComplete) return;
        this.#failure ??= error;
        if (error.reason !== "connectionClosed") {
            this.#messages = [];
            this.#sizes = [];
            this.#queuedBytes = 0;
        }
        const waiter = this.#waiter;
        this.#waiter = null;
        waiter?.reject(this.#failure);
    }

    /**
     * End the handshake, and get the messages received after it. Used by the connection.
     * @returns {Message[]}
     */
    complete() {
        this.#isComplete = true;
        this.#failure ??= new SoilAuthenticationError("connectionClosed", "The handshake is complete");
        this.#sizes = [];
        this.#queuedBytes = 0;
        return this.#messages.splice(0);
    }
}

/**
 * Indicate that a message is a handshake message sent by a server that requires authentication,
 * e.g. the `hello` of the shared key method, or a rejection.
 *
 * Such a server closes the connection of a client that doesn't authenticate.
 * The message is only recognized if all its samples are untimed, and it doesn't respond to a request,
 * which distinguishes it from data at the root path.
 * @param {Message} message
 */
export function isHandshakeMessage(message) {
    if (message.id !== null) return false;
    try {
        decodeFields(message);
    } catch {
        return false;
    }
    return Array.from(message.data.children.values()).every((field) => field.samples[0].time === null);
}

/**
 * Check the form of a handshake message, as `HandshakeMessage` of soil-security-swift does.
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
    if (fields.get(TYPE_FIELD)?.type !== "string") throw new SoilAuthenticationError("invalidMessage");
    return fields;
}

/**
 * Get a string field of a handshake message.
 * @param {Map<string, Value>} fields
 * @param {string} name
 * @param {Object} [options]
 * @param {boolean} [options.optional] Return `null` if the field is missing
 * @returns {string|null}
 * @throws {SoilAuthenticationError} `invalidMessage` if the field is missing (unless optional), or not a string
 */
export function stringField(fields, name, { optional = false } = {}) {
    const value = fields.get(name);
    if (value === undefined && optional) return null;
    if (value?.type !== "string") throw new SoilAuthenticationError("invalidMessage");
    return value.content;
}

/**
 * Get a data field of a handshake message.
 * @param {Map<string, Value>} fields
 * @param {string} name
 * @param {Object} [options]
 * @param {number} [options.length] The required number of bytes
 * @param {boolean} [options.optional] Return `null` if the field is missing
 * @returns {Uint8Array|null}
 * @throws {SoilAuthenticationError} `invalidMessage` if the field is missing (unless optional), not data, or has the wrong length
 */
export function dataField(fields, name, { length, optional = false } = {}) {
    const value = fields.get(name);
    if (value === undefined && optional) return null;
    if (value?.type !== "data" || (length !== undefined && value.content.length !== length)) {
        throw new SoilAuthenticationError("invalidMessage");
    }
    return value.content;
}

// MARK: Canonical encoding

const utf8 = new TextEncoder();

/**
 * Encode a value with the canonical encoding of soil-security-swift (`CanonicalEncoding`),
 * an unambiguous byte representation used for proofs and signatures.
 *
 * Each value starts with a type tag, followed by its content:
 * Numbers are 8 bytes big-endian (doubles as their bit pattern),
 * strings, data, paths, lists and maps are prefixed with their length (8 bytes big-endian),
 * and the entries of maps are sorted by the UTF-8 bytes of their keys.
 * @param {Value} value
 * @returns {Uint8Array}
 */
export function canonicalEncoding(value) {
    const parts = [];
    appendCanonical(Value.from(value), parts);
    return concat(...parts);
}

/** @param {number|bigint} number An unsigned integer, as 8 bytes big-endian */
function uint64(number) {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(number)));
    return bytes;
}

/** @param {Uint8Array} bytes */
function withLength(bytes) {
    return [uint64(bytes.length), bytes];
}

/** @param {Value} value @param {Uint8Array[]} parts */
function appendCanonical(value, parts) {
    const { type, content } = value;
    switch (type) {
        case "null":
            parts.push(Uint8Array.of(0));
            break;
        case "integer":
            parts.push(Uint8Array.of(1), uint64(content));
            break;
        case "double": {
            const bytes = new Uint8Array(8);
            new DataView(bytes.buffer).setFloat64(0, content);
            parts.push(Uint8Array.of(2), bytes);
            break;
        }
        case "string":
            parts.push(Uint8Array.of(3), ...withLength(utf8.encode(content)));
            break;
        case "data":
            parts.push(Uint8Array.of(4), ...withLength(content));
            break;
        case "path":
            parts.push(Uint8Array.of(5), uint64(content.length));
            for (const component of content) parts.push(...withLength(utf8.encode(component)));
            break;
        case "list":
            parts.push(Uint8Array.of(6), uint64(content.length));
            for (const element of content) appendCanonical(element, parts);
            break;
        case "map": {
            const entries = Array.from(content, ([key, element]) => [utf8.encode(key), element])
                .sort(([a], [b]) => compareBytes(a, b));
            parts.push(Uint8Array.of(7), uint64(entries.length));
            for (const [key, element] of entries) {
                parts.push(...withLength(key));
                appendCanonical(element, parts);
            }
            break;
        }
        default:
            throw new TypeError(`Unknown value type: ${type}`);
    }
}

/** Compare byte sequences lexicographically */
function compareBytes(a, b) {
    const length = Math.min(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
        if (a[index] !== b[index]) return a[index] - b[index];
    }
    return a.length - b.length;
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

// MARK: Methods

const NONCE_SIZE = 32;

/** The Web Crypto API, which browsers only provide in secure contexts */
function subtleCrypto() {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
        throw new TypeError("The Web Crypto API is not available, which requires a secure context (https:// or localhost) in browsers");
    }
    return subtle;
}

function randomBytes(count) {
    return crypto.getRandomValues(new Uint8Array(count));
}

/** @param {Uint8Array} a @param {Uint8Array} b Compare values which are not secret */
function bytesEqual(a, b) {
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** @param {string|undefined|null} value @param {string} name */
function checkIdentity(value, name) {
    if (typeof value !== "string") throw new TypeError(`The ${name} must be a string`);
    return value;
}

/**
 * Present a token, which the remote side checks with `TokenVerification` of soil-security-swift.
 *
 * 1. `type = "token"`, `token` (string)
 * 2. Both sides confirm the result (`accepted`, or `rejected` and the connection is closed).
 *
 * The remote side is not authenticated, and the token is transmitted as is,
 * so it's only sent over secure connections (`wss://`) or to the local machine, unless `allowInsecure` is set.
 * Use `SharedKeyAuthentication` or `SignatureAuthentication` to avoid sending the secret.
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

    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<null>} The method doesn't authenticate the remote side
     */
    async authenticate(handshake) {
        if (!handshake.isSecure && !this.#allowInsecure) throw new SoilAuthenticationError("insecureConnection");
        await handshake.send({ [TYPE_FIELD]: "token", token: this.#token });
        return null;
    }
}

const SHARED_KEY_LABEL = "SOIL-shared-key";

/**
 * Mutual authentication with a key shared with the remote side, compatible with `SharedKeyAuthentication` of soil-security-swift.
 *
 * Both sides prove to each other that they know the key, without transmitting it.
 * Each side has an identity, and selects the key based on the identity of the remote side:
 *
 * 1. Each side: `type = "hello"`, `identity` (string), `nonce` (data, 32 random bytes)
 * 2. Each side: `type = "proof"`, `proof` (data), the HMAC-SHA256 code over the canonical encoding of
 *    the label `SOIL-shared-key`, the identity of the sender, the identity of the receiver,
 *    the nonce of the sender, the nonce of the receiver, and the channel binding (only if provided).
 * 3. Both sides confirm the result (`accepted`, or `rejected` and the connection is closed).
 *
 * Fails with `invalidCredentials` if the remote side has an unknown identity or doesn't know the key,
 * which is reported to it with `type = "rejected"`.
 * Requires the Web Crypto API, which browsers only provide in secure contexts (`https://` or `localhost`).
 * The handshake only authenticates the start of the connection, use `wss://` to also protect the connection afterwards.
 * @implements {AuthenticationMethod}
 */
export class SharedKeyAuthentication {

    #identity;
    /** @type {(remoteIdentity: string) => Promise<CryptoKey|null>} */
    #keys;
    /** @type {(bytes: Uint8Array) => Promise<CryptoKey>} */
    #importKey;

    /**
     * Use a single key, e.g. on a client:
     * `new SharedKeyAuthentication({ identity: "sensor", key, remoteIdentity: "server" })`.
     *
     * Or select the key for the remote identity, e.g. on a server:
     * `new SharedKeyAuthentication({ identity: "server", keys: async (remoteIdentity) => ... })`.
     * @param {Object} options
     * @param {string} options.identity The identity of this side
     * @param {ArrayBuffer|ArrayBufferView} [options.key] The key shared with the remote side, which should have at least 32 random bytes
     * @param {string} [options.remoteIdentity] The required identity of the remote side, if a single `key` is used
     * @param {(remoteIdentity: string) => (ArrayBuffer|ArrayBufferView|null|undefined|Promise<ArrayBuffer|ArrayBufferView|null|undefined>)} [options.keys]
     *   Returns the key shared with a remote identity, or nothing for unknown identities
     */
    constructor({ identity, key, remoteIdentity, keys } = {}) {
        this.#identity = checkIdentity(identity, "identity");
        const subtle = subtleCrypto();
        const importKey = (bytes) => subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
        if (key !== undefined) {
            if (keys !== undefined) throw new TypeError("Provide either a `key` or a `keys` function");
            const bytes = Value.data(key).content;
            if (bytes.length === 0) throw new RangeError("The key must not be empty");
            checkIdentity(remoteIdentity, "remote identity");
            // The key is not extractable, and the bytes are not kept
            const imported = importKey(bytes);
            imported.catch(() => {}); // Reported when used
            this.#keys = async (identity) => identity === remoteIdentity ? imported : null;
        } else if (typeof keys === "function") {
            this.#keys = async (identity) => {
                const bytes = await keys(identity);
                if (bytes === null || bytes === undefined) return null;
                const content = Value.data(bytes).content;
                return content.length === 0 ? null : importKey(content);
            };
        } else {
            throw new TypeError("Provide a `key` and `remoteIdentity`, or a `keys` function");
        }
        this.#importKey = importKey;
    }

    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<string>} The identity of the remote side
     */
    async authenticate(handshake) {
        const nonce = randomBytes(NONCE_SIZE);
        await handshake.send({ [TYPE_FIELD]: "hello", identity: this.#identity, nonce });

        const hello = await handshake.receive("hello");
        const remoteIdentity = stringField(hello, "identity");
        const remoteNonce = dataField(hello, "nonce", { length: NONCE_SIZE });
        // A reflected hello would make the proofs of both sides identical
        if (bytesEqual(nonce, remoteNonce)) throw new SoilAuthenticationError("invalidMessage");
        const knownKey = await this.#keys(remoteIdentity);
        // Continue with a random key for unknown identities, which the remote side can't distinguish from a wrong key
        const key = knownKey ?? await this.#importKey(randomBytes(32));

        const local = [Value.string(this.#identity), Value.data(nonce)];
        const remote = [Value.string(remoteIdentity), Value.data(remoteNonce)];
        const signed = handshake.proofData(SHARED_KEY_LABEL, local[0], remote[0], local[1], remote[1]);
        const proof = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
        await handshake.send({ [TYPE_FIELD]: "proof", proof });

        const remoteProof = dataField(await handshake.receive("proof"), "proof");
        const expected = handshake.proofData(SHARED_KEY_LABEL, remote[0], local[0], remote[1], local[1]);
        // Verification is constant time
        const isValid = await crypto.subtle.verify("HMAC", key, remoteProof, expected);
        if (!isValid || !knownKey) throw new SoilAuthenticationError("invalidCredentials");
        return remoteIdentity;
    }
}

const SIGNATURE_LABEL = "SOIL-signature";

/**
 * Get the Web Crypto parameters to sign or verify with a key, matching the algorithms of soil-security-swift.
 * @param {CryptoKey} key
 */
function signatureAlgorithm(key) {
    const { name, namedCurve, hash } = key.algorithm;
    switch (name) {
        case "Ed25519": return { name };
        // Web Crypto uses the raw concatenation `r ‖ s`, as soil-security-swift does
        case "ECDSA":
            if (namedCurve !== "P-256") break;
            return { name, hash: "SHA-256" };
        case "HMAC":
            if (hash?.name !== "SHA-256") break;
            return { name };
    }
    throw new TypeError("Signature keys must be Ed25519, ECDSA P-256 or HMAC-SHA256 keys");
}

/** @param {*} key @param {string} usage */
function checkCryptoKey(key, usage) {
    if (typeof CryptoKey === "undefined" || !(key instanceof CryptoKey) || !key.usages.includes(usage)) {
        throw new TypeError(`The key must be a CryptoKey that can be used to ${usage}`);
    }
    signatureAlgorithm(key);
    return key;
}

/** A key to check signatures of unknown identities, so that they take a similar time as wrong signatures */
let substituteKey = null;
function unknownIdentityKey() {
    substituteKey ??= crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])
        .then((pair) => pair.publicKey, () => null);
    return substituteKey;
}

/**
 * Authentication with signatures, compatible with `SignatureAuthentication` of soil-security-swift.
 *
 * Each side can prove its identity with a private key, verify the remote side with public keys, or both:
 *
 * 1. Each side: `type = "hello"`, with `identity` (string) if it proves its identity,
 *    and `nonce` (data, 32 random bytes) if it requires a proof of the remote side.
 * 2. Each side which received a nonce: `type = "proof"`, `signature` (data), over the canonical encoding of
 *    the label `SOIL-signature`, the identity of the sender, the identity of the receiver (or null),
 *    the nonce of the receiver, the nonce of the sender (or null), and the channel binding (only if provided).
 * 3. Both sides confirm the result (`accepted`, or `rejected` and the connection is closed).
 *
 * Keys are `CryptoKey`s of the Web Crypto API: Ed25519, ECDSA with the curve P-256 (and SHA-256), or HMAC with SHA-256.
 * P-256 is deprecated, and only supported for existing deployments: use Ed25519 for new ones.
 * Fails with `invalidCredentials` if the remote side has an unknown identity, or its signature is invalid,
 * which is reported to it with `type = "rejected"`.
 * Requires the Web Crypto API, which browsers only provide in secure contexts (`https://` or `localhost`).
 * @implements {AuthenticationMethod}
 */
export class SignatureAuthentication {

    /** @type {{identity: string, key: CryptoKey}|null} */
    #signer;
    /** @type {((remoteIdentity: string) => Promise<CryptoKey|null|undefined>)|null} */
    #remoteKeys;

    /**
     * Prove the identity of this side, verify the remote side, or both:
     *
     * ```js
     * // Prove the identity of the client, and verify the server
     * new SignatureAuthentication({ identity: "sensor", key: privateKey, remoteKeys: (id) => id === "server" ? serverKey : null });
     * // Only verify the server
     * new SignatureAuthentication({ remoteKeys: (id) => id === "server" ? serverKey : null });
     * ```
     * @param {Object} options
     * @param {string} [options.identity] The identity of this side, required with a `key`
     * @param {CryptoKey} [options.key] The private key to prove the identity of this side
     * @param {(remoteIdentity: string) => (CryptoKey|null|undefined|Promise<CryptoKey|null|undefined>)} [options.remoteKeys]
     *   Returns the public key of a remote identity, or nothing for unknown identities, if the remote side must be authenticated
     */
    constructor({ identity, key, remoteKeys } = {}) {
        subtleCrypto();
        if (key !== undefined) {
            this.#signer = { identity: checkIdentity(identity, "identity"), key: checkCryptoKey(key, "sign") };
        } else if (identity !== undefined) {
            throw new TypeError("An identity requires a key");
        } else {
            this.#signer = null;
        }
        if (remoteKeys !== undefined && typeof remoteKeys !== "function") throw new TypeError("The remote keys must be a function");
        if (!this.#signer && !remoteKeys) throw new TypeError("Provide a `key`, `remoteKeys`, or both");
        this.#remoteKeys = remoteKeys ?? null;
    }

    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<string|null>} The identity of the remote side, if it is verified
     */
    async authenticate(handshake) {
        // A nonce is only sent if a proof is required
        const nonce = this.#remoteKeys ? randomBytes(NONCE_SIZE) : null;
        const fields = { [TYPE_FIELD]: "hello" };
        if (this.#signer) fields.identity = this.#signer.identity;
        if (nonce) fields.nonce = nonce;
        await handshake.send(fields);

        const hello = await handshake.receive("hello");
        const remoteIdentity = stringField(hello, "identity", { optional: true });
        const remoteNonce = dataField(hello, "nonce", { length: NONCE_SIZE, optional: true });
        // A reflected hello would make the signed data of both sides identical
        if (nonce && remoteNonce && bytesEqual(nonce, remoteNonce)) throw new SoilAuthenticationError("invalidMessage");
        if (this.#remoteKeys && remoteIdentity === null) throw new SoilAuthenticationError("invalidCredentials");

        const optional = (value, create) => value === null ? Value.null : create(value);
        const local = { identity: optional(this.#signer?.identity ?? null, Value.string), nonce: optional(nonce, Value.data) };
        const remote = { identity: optional(remoteIdentity, Value.string), nonce: optional(remoteNonce, Value.data) };

        // Without a key, no proof is sent, and the remote side rejects this side
        if (remoteNonce && this.#signer) {
            const { key } = this.#signer;
            const signed = handshake.proofData(SIGNATURE_LABEL, local.identity, remote.identity, remote.nonce, local.nonce);
            const signature = new Uint8Array(await crypto.subtle.sign(signatureAlgorithm(key), key, signed));
            await handshake.send({ [TYPE_FIELD]: "proof", signature });
        }

        if (!this.#remoteKeys || remoteIdentity === null || !nonce) return null;
        const signature = dataField(await handshake.receive("proof"), "signature");
        // Looked up after receiving the proof, so that unknown identities behave like wrong keys
        const key = (await this.#remoteKeys(remoteIdentity)) ?? null;
        if (key !== null) checkCryptoKey(key, "verify");
        const signed = handshake.proofData(SIGNATURE_LABEL, remote.identity, local.identity, local.nonce, remote.nonce);
        // Also verify for unknown identities, so that they can't be distinguished by timing
        const verifier = key ?? await unknownIdentityKey();
        let isValid = false;
        try {
            isValid = verifier !== null && await crypto.subtle.verify(signatureAlgorithm(verifier), verifier, signature, signed);
        } catch {
            // E.g. a signature of the wrong length
        }
        if (key === null || !isValid) throw new SoilAuthenticationError("invalidCredentials");
        return remoteIdentity;
    }
}
