import { SoilConnectionError } from "./errors.js";
import { getDefaultLogger } from "./log.js";

/**
 * One end of a connection between two components in the same process, e.g. to host a storage locally, or for testing.
 *
 * Messages are delivered asynchronously and in order, as over a network.
 * With an `encoding`, each message is encoded and decoded, so that only the information of the wire format is transferred.
 *
 * ```js
 * const [client, server] = LocalConnection.pair();
 * new HostedObservableStorage(new ObservingStorage(new InMemoryStorage()), server);
 * const storage = new RemoteObservableStorage(client);
 * client.open();
 * ```
 */
export class LocalConnection {

    /** @type {LocalConnection|null} */
    #other = null;
    #encoding;
    #logger;
    /** @type {import("./websocket-connection.js").ConnectionReceiver} */
    #receiver = {};
    #isOpen = false;
    #isClosed = false;

    /** @private Use `LocalConnection.pair()` */
    constructor(encoding, logger) {
        this.#encoding = encoding;
        this.#logger = logger;
    }

    /**
     * Create the two ends of a connection, which are not opened yet.
     * @param {Object} [options]
     * @param {{encode: Function, decode: Function}|null} [options.encoding] Encode and decode all messages (default: messages are passed as they are)
     * @param {import("./log.js").Logger} [options.logger] The logger for messages that can't be decoded (default: the default logger)
     * @returns {[LocalConnection, LocalConnection]}
     */
    static pair({ encoding = null, logger = null } = {}) {
        const first = new LocalConnection(encoding, logger);
        const second = new LocalConnection(encoding, logger);
        first.#other = second;
        second.#other = first;
        return [first, second];
    }

    /** Indicate that messages can be sent */
    get isOpen() {
        return this.#isOpen;
    }

    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver) {
        this.#receiver = receiver;
    }

    /** Open both ends of the connection */
    open() {
        for (const end of [this, this.#other]) {
            if (end.#isOpen || end.#isClosed) continue;
            end.#isOpen = true;
            end.#receiver.didOpen?.();
        }
    }

    /**
     * Interrupt the connection, e.g. to test reconnecting. Both ends are notified, and can be opened again.
     * @param {Object} [options]
     * @param {boolean} [options.willReconnect] Indicate that the connection will be opened again (default: `true`)
     */
    interrupt({ willReconnect = true } = {}) {
        for (const end of [this, this.#other]) {
            if (!end.#isOpen) continue;
            end.#isOpen = false;
            if (!willReconnect) end.#isClosed = true;
            end.#receiver.didClose?.(willReconnect, null);
        }
    }

    /** Close both ends of the connection permanently */
    close() {
        this.interrupt({ willReconnect: false });
        this.#isClosed = true;
        this.#other.#isClosed = true;
    }

    /**
     * Send a message to the other end.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the connection is not open
     */
    send(message) {
        if (!this.#isOpen) throw new SoilConnectionError("The connection is not open");
        const transferred = this.#encoding ? this.#encoding.encode(message) : message;
        const other = this.#other;
        queueMicrotask(() => {
            if (!other.#isOpen) return;
            let received;
            try {
                received = this.#encoding ? this.#encoding.decode(transferred) : transferred;
            } catch (error) {
                (other.#logger ?? getDefaultLogger()).error("Ignored invalid message", error);
                return;
            }
            other.#receiver.didReceive?.(received);
        });
    }
}
