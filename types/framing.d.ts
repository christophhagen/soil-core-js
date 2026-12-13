/**
 * A ring buffer for the bytes of a binary stream.
 */
export declare class ByteRingBuffer {
    #private;
    overwriteWhenFull: boolean;
    /**
     * @param {number} capacity The size of the buffer, in bytes
     * @param {Object} [options]
     * @param {boolean} [options.overwriteWhenFull] Overwrite the oldest bytes if the buffer is full, otherwise new bytes are discarded (default: `true`)
     */
    constructor(capacity: number, { overwriteWhenFull }?: {
        overwriteWhenFull?: boolean;
    });
    /** The number of bytes in the buffer */
    get count(): number;
    /** The size of the buffer */
    get capacity(): any;
    /** The number of bytes that can be written before the buffer is full */
    get freeCapacity(): number;
    /**
     * Insert bytes into the buffer.
     * @param {Iterable<number>|Uint8Array} bytes
     */
    write(bytes: Iterable<number> | Uint8Array): void;
    /**
     * Remove bytes from the start of the buffer.
     * @param {number} count The number of bytes, which must be available
     * @returns {Uint8Array}
     */
    read(count: number): Uint8Array;
    /**
     * Discard bytes from the start of the buffer.
     * @param {number} count The number of bytes, which must be available
     */
    discard(count: number): void;
    /** Remove all bytes */
    clear(): void;
    /**
     * Get a byte without removing it.
     * @param {number} offset The offset from the start of the buffer, which must be less than `count`
     */
    peek(offset: number): any;
    /**
     * Find the first occurrence of a byte sequence.
     * @param {ArrayLike<number>} sequence
     * @returns {number|null} The offset of the sequence, or `null` if it's not found
     */
    findSequence(sequence: ArrayLike<number>): number | null;
}
/**
 * Frames messages for binary streams (e.g. TCP sockets or serial ports) with sync bytes and a 2-byte length,
 * compatible with `SyncByteLengthFraming` of soil-core-swift.
 *
 * Each frame has the layout `SYNC | LENGTH | PAYLOAD`, where `LENGTH` is the number of payload bytes as a big endian 16 bit integer.
 * The receiver searches the stream for the sync bytes, and resynchronizes on the next sync bytes if a frame header is invalid.
 */
export declare class SyncByteLengthFraming {
    #private;
    /** @type {Uint8Array} */
    syncBytes: Uint8Array;
    maxPayloadLength: any;
    /**
     * @param {Object} [options]
     * @param {ArrayLike<number>} [options.syncBytes] The bytes at the start of each frame (default: `0xAA 0x55`)
     * @param {number} [options.maxPayloadLength] The maximum length of a message, at most 65535 (default)
     */
    constructor({ syncBytes, maxPayloadLength }?: {
        syncBytes?: ArrayLike<number>;
        maxPayloadLength?: number;
    });
    /** The number of received bytes that are not yet part of a complete frame */
    get bufferedBytes(): any;
    /** Discard the bytes of incomplete frames, e.g. when the stream was interrupted */
    reset(): void;
    /**
     * Add the sync bytes and the length to a message.
     * @param {Uint8Array} message
     * @returns {Uint8Array} The frame
     * @throws {RangeError} if the message is longer than `maxPayloadLength`
     */
    encodeForStream(message: Uint8Array): Uint8Array;
    /**
     * Extract the messages of complete frames from the bytes of a stream.
     *
     * The data can be provided in chunks of any size. Incomplete frames are kept until the remaining bytes arrive.
     * @param {Uint8Array} data
     * @returns {Uint8Array[]} The messages of the frames completed by the data
     */
    processStreamBytes(data: Uint8Array): Uint8Array[];
}
/**
 * Exchanges messages over a binary stream (e.g. a TCP socket, or a serial port with the Web Serial API),
 * using a framing and an encoding (`DecodedStream` and `DecodedConnection` of soil-core-swift).
 *
 * The stream is connected by providing a function to write bytes, and by passing received bytes to `receive()`.
 * Messages that can't be decoded are dropped.
 *
 * ```js
 * const socket = net.connect(4000, "localhost");
 * const connection = new StreamConnection({ write: (bytes) => socket.write(bytes), close: () => socket.end() });
 * socket.on("connect", () => connection.didOpen());
 * socket.on("data", (bytes) => connection.receive(bytes));
 * socket.on("close", () => connection.didClose());
 * const storage = new RemoteObservableStorage(connection);
 * ```
 */
export declare class StreamConnection {
    #private;
    /**
     * @param {Object} stream
     * @param {(bytes: Uint8Array) => (void|Promise<void>)} stream.write Write bytes to the stream
     * @param {() => void} [stream.close] Close the stream
     * @param {Object} [options]
     * @param {SyncByteLengthFraming} [options.framing] The framing (default: `SyncByteLengthFraming` with the default options).
     *   Incomplete frames are discarded (with `reset()`, if provided) when the stream is opened or closed.
     * @param {{encode: Function, decode: Function}} [options.encoding] The message encoding (default: `BinaryEncoding`)
     * @param {import("./log.js").Logger} [options.logger] The logger for invalid messages (default: the default logger)
     */
    constructor({ write, close }: {
        write: (bytes: Uint8Array) => (void | Promise<void>);
        close?: () => void;
    }, { framing, encoding, logger }?: {
        framing?: SyncByteLengthFraming;
        encoding?: {
            encode: Function;
            decode: Function;
        };
        logger?: import("./log.js").Logger;
    });
    /** Indicate that messages can be sent */
    get isOpen(): boolean;
    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver: import("./websocket-connection.js").ConnectionReceiver): void;
    /** Report that the stream is open */
    didOpen(): void;
    /**
     * Report that the stream was closed.
     *
     * Has no effect after the connection was closed permanently (by `close()`, or without `willReconnect`).
     * @param {Object} [options]
     * @param {boolean} [options.willReconnect] Indicate that the stream will be opened again (default: `false`)
     * @param {Error|null} [options.error] The reason for closing
     */
    didClose({ willReconnect, error }?: {
        willReconnect?: boolean;
        error?: Error | null;
    }): void;
    /**
     * Process bytes received from the stream.
     * @param {Uint8Array|ArrayBuffer} bytes
     */
    receive(bytes: Uint8Array | ArrayBuffer): void;
    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the stream is not open
     * @throws {SoilEncodingError} if the message can't be encoded, or is too large for a frame
     */
    send(message: import("./message.js").Message): Promise<void>;
    /** Close the stream. The receiver is notified once, also if the stream reports the closing with `didClose()`. */
    close(): void;
}
