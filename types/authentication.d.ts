import { SoilAuthenticationError } from "./errors.js";
import { Message } from "./message.js";
import { Value } from "./value.js";
export type AuthenticationMethod = {
    /**
     *   Perform this side of the handshake. Throw a `SoilAuthenticationError` if it fails:
     *   With the reason `invalidCredentials` if the remote side failed to authenticate, which is reported to it with `type = "rejected"`.
     */
    authenticate: (handshake: AuthenticationHandshake) => Promise<string | null | undefined | void>;
};
/** The final message of a side which completed its method */
export declare const ACCEPTED = "accepted";
/** The final message of a side which rejects the remote side */
export declare const REJECTED = "rejected";
/**
 * Exchanges handshake messages with the remote side, before the connection is used for other messages.
 *
 * Each handshake message is a data message with an empty path and a set of named fields:
 * The data tree has no samples at the root, and each field is a child node with exactly one sample without a timestamp.
 * The `type` field (a string) identifies the step of the handshake.
 *
 * Handshakes are created by `WebSocketConnection` for each connection attempt.
 */
export declare class AuthenticationHandshake {
    #private;
    /** The maximum number of fields in a received handshake message, including the `type` */
    static maxFieldCount: number;
    /** The default maximum size of the received messages queued during the handshake (4 MiB) */
    static defaultMaxQueuedBytes: number;
    /**
     * Indicate that the connection is encrypted, or to the local machine.
     * @type {boolean}
     */
    isSecure: boolean;
    /**
     * A secret value which is unique to an underlying encrypted connection, and identical on both sides, or `null`.
     * Methods include it in their proofs (see `proofData()`), so that they are only valid on this connection.
     * @type {Uint8Array|null}
     */
    channelBinding: Uint8Array | null;
    /**
     * @param {(message: Message) => void} send Send a message over the connection
     * @param {Object} [options]
     * @param {boolean} [options.isSecure] Indicate that the connection is encrypted, or to the local machine
     * @param {ArrayBuffer|ArrayBufferView|null} [options.channelBinding] The channel binding of an underlying encrypted connection
     * @param {number} [options.maxQueuedBytes] The maximum size of the queued messages, more fail the handshake with `invalidMessage`
     */
    constructor(send: (message: Message) => void, { isSecure, channelBinding, maxQueuedBytes }?: {
        isSecure?: boolean;
        channelBinding?: ArrayBuffer | ArrayBufferView | null;
        maxQueuedBytes?: number;
    });
    /**
     * Send a handshake message to the remote side.
     *
     * Sending after the connection was closed has no effect, so that the next `receive()`
     * still reports a rejection which the remote side sent before closing.
     * @param {Object<string, *>|Map<string, *>} fields The fields of the message, converted using `Value.from()`
     * @throws {SoilAuthenticationError} if the handshake already ended, e.g. after a timeout
     */
    send(fields: Record<string, any> | Map<string, any>): Promise<void>;
    /**
     * Wait for the next handshake message from the remote side.
     * @param {string} [type] The expected value of the `type` field.
     *   If set, a message with `type = "rejected"` throws a `SoilAuthenticationError` with the reason `rejected`,
     *   and other types throw with the reason `invalidMessage`.
     * @returns {Promise<Map<string, Value>>} The fields of the message, including the `type`
     * @throws {SoilAuthenticationError} if the message is not a valid handshake message, or no message arrives
     */
    receive(type?: string): Promise<Map<string, Value>>;
    /**
     * Get the data covered by a proof (e.g. a signature or authentication code), bound to the channel of this handshake.
     *
     * It's the canonical encoding of a list with the label, the values and the `channelBinding` (if present),
     * as `AuthenticationHandshake.proofData()` of soil-security-swift computes it.
     * @param {string} label The purpose of the proof, unique to the method and step
     * @param {...Value} values The values bound to the proof, e.g. the identities and nonces of both sides
     * @returns {Uint8Array}
     */
    proofData(label: string, ...values: Value[]): Uint8Array;
    /**
     * Add a message received from the remote side. Used by the connection.
     * @param {Message} message
     * @param {number} [size] The size of the encoded message in bytes, to limit the queued messages
     */
    push(message: Message, size?: number): void;
    /**
     * Stop waiting for messages. Used by the connection.
     *
     * When the connection is closed, already received messages can still be consumed,
     * e.g. the rejection which the remote side sends right before closing. Otherwise they are discarded.
     * @param {SoilAuthenticationError} error The reason, only the first one is kept
     */
    finish(error: SoilAuthenticationError): void;
    /**
     * End the handshake, and get the messages received after it. Used by the connection.
     * @returns {Message[]}
     */
    complete(): Message[];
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
export declare function isHandshakeMessage(message: Message): boolean;
/**
 * Get a string field of a handshake message.
 * @param {Map<string, Value>} fields
 * @param {string} name
 * @param {Object} [options]
 * @param {boolean} [options.optional] Return `null` if the field is missing
 * @returns {string|null}
 * @throws {SoilAuthenticationError} `invalidMessage` if the field is missing (unless optional), or not a string
 */
export declare function stringField(fields: Map<string, Value>, name: string, { optional }?: {
    optional?: boolean;
}): string | null;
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
export declare function dataField(fields: Map<string, Value>, name: string, { length, optional }?: {
    length?: number;
    optional?: boolean;
}): Uint8Array | null;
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
export declare function canonicalEncoding(value: Value): Uint8Array;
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
export declare class TokenAuthentication implements AuthenticationMethod {
    #private;
    /**
     * @param {string} token The token sent to the server
     * @param {Object} [options]
     * @param {boolean} [options.allowInsecure] Also send the token over unencrypted connections to other machines (default: `false`)
     */
    constructor(token: string, { allowInsecure }?: {
        allowInsecure?: boolean;
    });
    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<null>} The method doesn't authenticate the remote side
     */
    authenticate(handshake: AuthenticationHandshake): Promise<null>;
}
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
export declare class SharedKeyAuthentication implements AuthenticationMethod {
    #private;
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
    constructor({ identity, key, remoteIdentity, keys }?: {
        identity: string;
        key?: ArrayBuffer | ArrayBufferView;
        remoteIdentity?: string;
        keys?: (remoteIdentity: string) => (ArrayBuffer | ArrayBufferView | null | undefined | Promise<ArrayBuffer | ArrayBufferView | null | undefined>);
    });
    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<string>} The identity of the remote side
     */
    authenticate(handshake: AuthenticationHandshake): Promise<string>;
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
export declare class SignatureAuthentication implements AuthenticationMethod {
    #private;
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
    constructor({ identity, key, remoteKeys }?: {
        identity?: string;
        key?: CryptoKey;
        remoteKeys?: (remoteIdentity: string) => (CryptoKey | null | undefined | Promise<CryptoKey | null | undefined>);
    });
    /**
     * @param {AuthenticationHandshake} handshake
     * @returns {Promise<string|null>} The identity of the remote side, if it is verified
     */
    authenticate(handshake: AuthenticationHandshake): Promise<string | null>;
}
