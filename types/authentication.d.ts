import { SoilAuthenticationError } from "./errors.js";
import { Message } from "./message.js";
import { Value } from "./value.js";
export type AuthenticationMethod = {
    /**
     *   Perform the client side of the handshake. Throw a `SoilAuthenticationError` if it fails.
     */
    authenticate: (handshake: AuthenticationHandshake) => Promise<void>;
};
/**
 * Exchanges handshake messages with the server, before the connection is used for other messages.
 *
 * Each handshake message is a data message with an empty path and a set of named fields:
 * The data tree has no samples at the root, and each field is a child node with exactly one sample without a timestamp.
 * The `type` field (a string) identifies the step of the handshake.
 *
 * Handshakes are created by `WebSocketConnection` for each connection attempt.
 */
export declare class AuthenticationHandshake {
    #private;
    /** The maximum number of fields in a received handshake message */
    static maxFieldCount: number;
    /**
     * Indicate that the connection is encrypted, or to the local machine.
     * @type {boolean}
     */
    isSecure: boolean;
    /**
     * @param {(message: Message) => void} send Send a message over the connection
     * @param {Object} [options]
     * @param {boolean} [options.isSecure] Indicate that the connection is encrypted, or to the local machine
     */
    constructor(send: (message: Message) => void, { isSecure }?: {
        isSecure?: boolean;
    });
    /**
     * Send a handshake message to the server.
     * @param {Object<string, *>|Map<string, *>} fields The fields of the message, converted using `Value.from()`
     * @throws {SoilAuthenticationError} if the handshake already ended
     */
    send(fields: Record<string, any> | Map<string, any>): Promise<void>;
    /**
     * Wait for the next handshake message from the server.
     * @param {string} [type] The expected value of the `type` field.
     *   If set, a message with `type = "rejected"` throws a `SoilAuthenticationError` with the reason `rejected`,
     *   and other types throw with the reason `invalidMessage`.
     * @returns {Promise<Map<string, Value>>} The fields of the message
     * @throws {SoilAuthenticationError} if the message is not a valid handshake message, or no message arrives
     */
    receive(type?: string): Promise<Map<string, Value>>;
    /**
     * Add a message received from the server. Used by the connection.
     * @param {Message} message
     */
    push(message: Message): void;
    /**
     * Stop waiting for messages. Used by the connection.
     *
     * When the connection is closed, already received messages can still be consumed,
     * e.g. the rejection which the server sends right before closing. Otherwise they are discarded.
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
 * Indicate that a message is the rejection of a server that requires authentication (`type = "rejected"`).
 *
 * Such a server sends it instead of processing the first message of a client that didn't authenticate, and closes the connection.
 * @param {Message} message
 */
export declare function isRejection(message: Message): boolean;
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
    /** @param {AuthenticationHandshake} handshake */
    authenticate(handshake: AuthenticationHandshake): Promise<void>;
}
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
export declare class ChallengeResponseAuthentication implements AuthenticationMethod {
    #private;
    /**
     * @param {ArrayBuffer|ArrayBufferView} key The key shared with the server, which should have at least 32 random bytes
     * @param {Object} [options]
     * @param {string} [options.identity] The identity of the client, which the server uses to select the key (default: empty)
     */
    constructor(key: ArrayBuffer | ArrayBufferView, { identity }?: {
        identity?: string;
    });
    /** @param {AuthenticationHandshake} handshake */
    authenticate(handshake: AuthenticationHandshake): Promise<void>;
}
