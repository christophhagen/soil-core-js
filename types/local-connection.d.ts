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
export declare class LocalConnection {
    #private;
    /** @private Use `LocalConnection.pair()` */
    private constructor();
    /**
     * Create the two ends of a connection, which are not opened yet.
     * @param {Object} [options]
     * @param {{encode: Function, decode: Function}|null} [options.encoding] Encode and decode all messages (default: messages are passed as they are)
     * @param {import("./log.js").Logger} [options.logger] The logger for messages that can't be decoded (default: the default logger)
     * @returns {[LocalConnection, LocalConnection]}
     */
    static pair({ encoding, logger }?: {
        encoding?: {
            encode: Function;
            decode: Function;
        } | null;
        logger?: import("./log.js").Logger;
    }): [LocalConnection, LocalConnection];
    /** Indicate that messages can be sent */
    get isOpen(): boolean;
    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver: import("./websocket-connection.js").ConnectionReceiver): void;
    /** Open both ends of the connection */
    open(): void;
    /**
     * Interrupt the connection, e.g. to test reconnecting. Both ends are notified, and can be opened again.
     * @param {Object} [options]
     * @param {boolean} [options.willReconnect] Indicate that the connection will be opened again (default: `true`)
     */
    interrupt({ willReconnect }?: {
        willReconnect?: boolean;
    }): void;
    /** Close both ends of the connection permanently */
    close(): void;
    /**
     * Send a message to the other end.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the connection is not open
     */
    send(message: import("./message.js").Message): void;
}
