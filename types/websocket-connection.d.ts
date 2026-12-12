export type ConnectionReceiver = {
    /**
     * A message was received
     */
    didReceive?: (message: import("./message.js").Message) => void;
    /**
     * The connection was established (and authenticated)
     */
    didOpen?: () => void;
    /**
     * The connection was lost, or could not be established.
     * `error` is the reason: a `SoilAuthenticationError` if the authentication failed, or a `SoilConnectionError` with the close code
     * of the websocket. It's `null` if the connection was closed by calling `close()`.
     */
    didClose?: (willReconnect: boolean, error: Error | null) => void;
};
/**
 * Handles events of a connection. All functions are optional.
 * @typedef {Object} ConnectionReceiver
 * @property {(message: import("./message.js").Message) => void} [didReceive] A message was received
 * @property {() => void} [didOpen] The connection was established (and authenticated)
 * @property {(willReconnect: boolean, error: Error|null) => void} [didClose] The connection was lost, or could not be established.
 *   `error` is the reason: a `SoilAuthenticationError` if the authentication failed, or a `SoilConnectionError` with the close code
 *   of the websocket. It's `null` if the connection was closed by calling `close()`.
 */
/**
 * Exchanges messages with a remote component over a websocket, and reconnects automatically.
 *
 * Each message is transmitted as a single websocket message, as expected by soil-websocket-swift.
 * Secure websockets are used for `wss://` URLs.
 *
 * With an `authentication` method, each connection is authenticated with a handshake
 * before it's reported as open, as expected by soil-security-swift: The method is performed,
 * and then both sides confirm the result with `type = "accepted"`.
 * Without one, a client that receives a handshake message from the server (e.g. the `hello` of the shared key method)
 * closes the connection permanently with a `SoilAuthenticationError` with the reason `authenticationRequired`.
 */
export declare class WebSocketConnection {
    #private;
    /**
     * Create a connection, without connecting. Call `open()` after setting a receiver.
     * @param {string|URL} url The websocket URL of the server, e.g. `ws://localhost:8080/soil` or `wss://example.com/soil`
     * @param {Object} [options]
     * @param {{encode: Function, decode: Function}} [options.encoding] The message encoding (default: `JsonEncoding`)
     * @param {import("./authentication.js").AuthenticationMethod} [options.authentication]
     *   Authenticate each connection, e.g. with `TokenAuthentication`, `SharedKeyAuthentication` or `SignatureAuthentication`
     * @param {number} [options.authenticationTimeout] The maximum duration of the handshake, in seconds (default: 10)
     * @param {string|string[]} [options.protocols] The websocket subprotocols
     * @param {boolean} [options.reconnect] Reconnect automatically (default: `true`)
     * @param {number} [options.minReconnectDelay] The delay before the first reconnection attempt, in seconds (default: 0.5)
     * @param {number} [options.maxReconnectDelay] The longest delay between attempts, in seconds (default: 10)
     * @param {import("./log.js").Logger} [options.logger] The logger for invalid messages (default: the default logger)
     * @param {typeof WebSocket} [options.WebSocket] The websocket implementation (default: the global `WebSocket`)
     */
    constructor(url: string | URL, options?: {
        encoding?: {
            encode: Function;
            decode: Function;
        };
        authentication?: import("./authentication.js").AuthenticationMethod;
        authenticationTimeout?: number;
        protocols?: string | string[];
        reconnect?: boolean;
        minReconnectDelay?: number;
        maxReconnectDelay?: number;
        logger?: import("./log.js").Logger;
        WebSocket?: typeof WebSocket;
    });
    /** Indicate that messages can be sent, which requires a successful authentication if configured */
    get isOpen(): boolean;
    /**
     * The identity of the server, as determined by the authentication method of the current connection.
     * `null` if the method doesn't authenticate the server (e.g. `TokenAuthentication`), or the connection is not open.
     */
    get remoteIdentity(): string;
    /** The number of consecutive connection attempts that failed, reset when a connection is established */
    get failedAttempts(): number;
    /**
     * Set the object handling the events of the connection.
     * @param {ConnectionReceiver} receiver
     */
    setReceiver(receiver: ConnectionReceiver): void;
    /** Establish the connection */
    open(): void;
    /** Close the connection, without reconnecting */
    close(): void;
    /**
     * Connect immediately, instead of waiting for the next attempt after a failure.
     * Does nothing while a connection is established or being established, or after closing.
     */
    retry(): void;
    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the connection is not open (or not yet authenticated)
     * @throws {import("./errors.js").SoilEncodingError} if the message can't be encoded
     */
    send(message: import("./message.js").Message): void;
}
/**
 * Indicate that a websocket URL is encrypted, or connects to the local machine.
 * @param {string|URL} url
 */
export declare function isSecure(url: string | URL): any;
