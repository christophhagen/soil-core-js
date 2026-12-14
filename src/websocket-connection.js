import { ACCEPTED, AuthenticationHandshake, isHandshakeMessage, REJECTED } from "./authentication.js";
import { getDefaultLogger } from "./log.js";
import { SoilAuthenticationError, SoilConnectionError } from "./errors.js";
import { JsonEncoding } from "./json-encoding.js";
import { Message } from "./message.js";
import { SampleTree } from "./sample-tree.js";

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
export class WebSocketConnection {

    #url;
    #options;
    /** @type {ConnectionReceiver} */
    #receiver = {};
    /** @type {WebSocket|null} */
    #socket = null;
    /** The handshake in progress, which receives all messages. @type {AuthenticationHandshake|null} */
    #handshake = null;
    /** Indicate that the socket is open, and authenticated if required */
    #isReady = false;
    #reconnectTimer = null;
    #failedAttempts = 0;
    /** Indicate that the current socket was opened (and authenticated if required) */
    #wasOpen = false;
    /** Indicate that the current socket received a message after it was opened */
    #hasReceived = false;
    /** Indicate if the connection should be established */
    #active = false;
    /** @type {string|null} */
    #remoteIdentity = null;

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
    constructor(url, options = {}) {
        this.#url = url;
        this.#options = {
            encoding: new JsonEncoding(),
            authentication: null,
            authenticationTimeout: 10,
            reconnect: true,
            minReconnectDelay: 0.5,
            maxReconnectDelay: 10,
            WebSocket: globalThis.WebSocket,
            logger: null,
            ...options,
        };
        if (!this.#options.WebSocket) {
            throw new TypeError("No WebSocket implementation available, provide one using the `WebSocket` option");
        }
        const { authentication } = this.#options;
        if (authentication && typeof authentication.authenticate !== "function") {
            throw new TypeError("The authentication method must provide an `authenticate(handshake)` function");
        }
    }

    /** Indicate that messages can be sent, which requires a successful authentication if configured */
    get isOpen() {
        return this.#isReady && this.#socket?.readyState === 1;
    }

    /**
     * The identity of the server, as determined by the authentication method of the current connection.
     * `null` if the method doesn't authenticate the server (e.g. `TokenAuthentication`), or the connection is not open.
     */
    get remoteIdentity() {
        return this.#remoteIdentity;
    }

    /** The number of consecutive connection attempts that failed, reset when a connection is established */
    get failedAttempts() {
        return this.#failedAttempts;
    }

    /**
     * Set the object handling the events of the connection.
     * @param {ConnectionReceiver} receiver
     */
    setReceiver(receiver) {
        this.#receiver = receiver;
    }

    /** Establish the connection */
    open() {
        if (this.#active) return;
        this.#active = true;
        this.#failedAttempts = 0;
        try {
            this.#connect();
        } catch (error) {
            // Invalid URL or protocols
            this.#active = false;
            throw error;
        }
    }

    /** Close the connection, without reconnecting */
    close() {
        if (this.#active) this.#stop(null);
    }

    /**
     * Connect immediately, instead of waiting for the next attempt after a failure.
     * Does nothing while a connection is established or being established, or after closing.
     */
    retry() {
        if (!this.#active || this.#socket) return;
        clearTimeout(this.#reconnectTimer);
        this.#reconnectTimer = null;
        this.#connect();
    }

    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the connection is not open (or not yet authenticated)
     * @throws {import("./errors.js").SoilEncodingError} if the message can't be encoded
     */
    send(message) {
        if (!this.isOpen) throw new SoilConnectionError("The connection is not open");
        this.#socket.send(this.#options.encoding.encode(message));
    }

    #connect() {
        const { WebSocket, protocols } = this.#options;
        const socket = protocols === undefined ? new WebSocket(this.#url) : new WebSocket(this.#url, protocols);
        this.#socket = socket;
        this.#wasOpen = false;
        this.#hasReceived = false;
        socket.binaryType = "arraybuffer";
        socket.onopen = () => {
            if (socket !== this.#socket) return;
            if (this.#options.authentication) {
                this.#authenticate(socket);
            } else {
                this.#didOpen();
            }
        };
        socket.onmessage = (event) => {
            if (socket === this.#socket) this.#didReceive(event.data);
        };
        socket.onclose = (event) => {
            if (socket !== this.#socket) return;
            if (this.#handshake) {
                // The handshake may still process the rejection sent before closing, and then handles the closing
                this.#handshake.finish(new SoilAuthenticationError("connectionClosed"));
            } else {
                this.#didClose(this.#closeError(event));
            }
        };
        // Errors should be followed by a close event, but some implementations don't send one
        // (e.g. Node.js 22 when the connection can't be established), so the socket is treated as closed abnormally.
        socket.onerror = () => {
            setTimeout(() => {
                if (socket !== this.#socket) return;
                try {
                    socket.onclose = null;
                    socket.close();
                } catch {
                    // Already closed
                }
                if (this.#handshake) {
                    this.#handshake.finish(new SoilAuthenticationError("connectionClosed"));
                } else {
                    this.#didClose(this.#closeError({ code: 1006 }));
                }
            }, 0);
        };
    }

    #didOpen() {
        this.#failedAttempts = 0;
        this.#wasOpen = true;
        this.#isReady = true;
        this.#receiver.didOpen?.();
    }

    /** Perform the authentication handshake, before the connection is used for other messages */
    async #authenticate(socket) {
        const { authentication, authenticationTimeout, encoding } = this.#options;
        const handshake = new AuthenticationHandshake(
            (message) => socket.send(encoding.encode(message)),
            { isSecure: isSecure(socket.url ?? this.#url) },
        );
        this.#handshake = handshake;
        const steps = (async () => {
            const identity = (await authentication.authenticate(handshake)) ?? null;
            if (identity !== null && typeof identity !== "string") {
                throw new TypeError("An authentication method must return the identity of the remote side as a string, or nothing");
            }
            // Both sides confirm the result, before sending other messages
            await handshake.send({ type: ACCEPTED });
            await handshake.receive(ACCEPTED);
            return identity;
        })();
        steps.catch(() => {}); // Fails after a timeout as well
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const error = new SoilAuthenticationError("timedOut");
                handshake.finish(error);
                reject(error);
            }, authenticationTimeout * 1000);
        });
        let identity;
        try {
            identity = await Promise.race([steps, timeout]);
        } catch (error) {
            // The connection may have been closed in the meantime, which is handled separately
            if (socket === this.#socket) this.#authenticationFailed(socket, error);
            return;
        } finally {
            clearTimeout(timer);
        }
        if (socket !== this.#socket) return;
        this.#handshake = null;
        if (socket.readyState !== 1) {
            // Closed right after the acceptance
            this.#didClose(this.#closeError({}));
            return;
        }
        const received = handshake.complete();
        this.#remoteIdentity = identity;
        this.#didOpen();
        for (const message of received) {
            // A receiver may close the connection
            if (socket !== this.#socket) return;
            this.#receiver.didReceive?.(message);
        }
    }

    #authenticationFailed(socket, error) {
        // Notify the server if it failed to authenticate, otherwise only close the connection
        if (error instanceof SoilAuthenticationError && (error.reason === "invalidCredentials" || error.reason === "rateLimited")) {
            try {
                socket.send(this.#options.encoding.encode(rejection));
            } catch {
                // Already closed
            }
        }
        this.#handshake?.finish(error);
        if (error instanceof SoilAuthenticationError && error.isTemporary) {
            this.#socket = null; // Ignore all further events
            socket.close(1000);
            this.#didClose(error);
        } else {
            // Rejected credentials or other errors are not resolved by connecting again
            this.#stop(error);
        }
    }

    #didReceive(data) {
        let message;
        try {
            message = this.#options.encoding.decode(data);
        } catch (error) {
            (this.#options.logger ?? getDefaultLogger()).error("Ignored invalid message", error);
            return;
        }
        if (this.#handshake) {
            this.#handshake.push(message, data.byteLength ?? data.length ?? 0);
            return;
        }
        const isFirst = !this.#hasReceived;
        this.#hasReceived = true;
        if (isFirst && !this.#options.authentication && isHandshakeMessage(message)) {
            // The server requires authentication. Connecting again without it would fail again.
            this.#stop(new SoilAuthenticationError("authenticationRequired"));
            return;
        }
        this.#receiver.didReceive?.(message);
    }

    /**
     * Describe why the current socket was closed.
     * @param {{code?: number, reason?: string}} event The close event of the websocket
     */
    #closeError({ code = null, reason = "" }) {
        const wasOpen = this.#wasOpen;
        const detail = [code !== null && `code ${code}`, reason].filter(Boolean).join(": ");
        const message = wasOpen
            ? `The connection was lost${detail ? ` (${detail})` : ""}`
            : `Unable to connect to ${this.#url}${detail ? ` (${detail})` : ""}`;
        // The attempt is counted when the reconnection is scheduled
        return new SoilConnectionError(message, { code, closeReason: reason, attempts: this.#failedAttempts + 1, wasOpen });
    }

    /** Close the connection permanently */
    #stop(error) {
        this.#active = false;
        clearTimeout(this.#reconnectTimer);
        const socket = this.#socket;
        this.#reset();
        socket?.close(1000);
        this.#receiver.didClose?.(false, error);
    }

    /** The socket was closed, or the handshake failed temporarily */
    #didClose(error) {
        this.#reset();
        const { reconnect, minReconnectDelay, maxReconnectDelay } = this.#options;
        if (!reconnect) {
            this.#active = false;
            this.#receiver.didClose?.(false, error);
            return;
        }
        const delay = Math.min(maxReconnectDelay, minReconnectDelay * 2 ** this.#failedAttempts);
        this.#failedAttempts += 1;
        // Add a random component, so that clients don't all reconnect at once when a server restarts
        this.#reconnectTimer = setTimeout(() => this.#connect(), delay * (0.5 + Math.random() / 2) * 1000);
        this.#receiver.didClose?.(true, error);
    }

    /** Forget the current socket, and ignore all its further events */
    #reset() {
        this.#socket = null;
        this.#remoteIdentity = null;
        this.#isReady = false;
        this.#wasOpen = false;
        this.#handshake?.finish(new SoilAuthenticationError("connectionClosed"));
        this.#handshake = null;
    }
}

/** The message of a side which rejects the remote side */
const rejection = new Message({ data: new SampleTree([], new Map([["type", SampleTree.value(REJECTED)]])) });

/**
 * Indicate that a websocket URL is encrypted, or connects to the local machine.
 * @param {string|URL} url
 */
export function isSecure(url) {
    let parsed;
    try {
        parsed = new URL(url, globalThis.location?.href);
    } catch {
        return false;
    }
    if (parsed.protocol === "wss:" || parsed.protocol === "https:") return true;
    const host = parsed.hostname;
    return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
}
