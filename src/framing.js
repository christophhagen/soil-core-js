import { getDefaultLogger } from "./log.js";
import { BinaryEncoding } from "./binary-encoding.js";
import { SoilConnectionError, SoilEncodingError } from "./errors.js";

/**
 * A ring buffer for the bytes of a binary stream.
 */
export class ByteRingBuffer {

    #buffer;
    /** The index of the first byte */
    #head = 0;
    /** The index where the next byte is inserted */
    #tail = 0;
    #count = 0;

    /**
     * @param {number} capacity The size of the buffer, in bytes
     * @param {Object} [options]
     * @param {boolean} [options.overwriteWhenFull] Overwrite the oldest bytes if the buffer is full, otherwise new bytes are discarded (default: `true`)
     */
    constructor(capacity, { overwriteWhenFull = true } = {}) {
        if (!Number.isSafeInteger(capacity) || capacity <= 0) throw new RangeError("The capacity must be a positive integer");
        this.#buffer = new Uint8Array(capacity);
        this.overwriteWhenFull = overwriteWhenFull;
    }

    /** The number of bytes in the buffer */
    get count() {
        return this.#count;
    }

    /** The size of the buffer */
    get capacity() {
        return this.#buffer.length;
    }

    /** The number of bytes that can be written before the buffer is full */
    get freeCapacity() {
        return this.capacity - this.#count;
    }

    /**
     * Insert bytes into the buffer.
     * @param {Iterable<number>|Uint8Array} bytes
     */
    write(bytes) {
        const capacity = this.capacity;
        for (const byte of bytes) {
            if (this.#count === capacity) {
                if (!this.overwriteWhenFull) return;
                // Overwrite the oldest byte
                this.#head = (this.#head + 1) % capacity;
                this.#count -= 1;
            }
            this.#buffer[this.#tail] = byte;
            this.#tail = (this.#tail + 1) % capacity;
            this.#count += 1;
        }
    }

    /**
     * Remove bytes from the start of the buffer.
     * @param {number} count The number of bytes, which must be available
     * @returns {Uint8Array}
     */
    read(count) {
        if (count > this.#count) throw new RangeError("Not enough data");
        const result = new Uint8Array(count);
        // Copy the bytes in at most two segments, if the data wraps around the end of the storage
        const first = Math.min(count, this.capacity - this.#head);
        result.set(this.#buffer.subarray(this.#head, this.#head + first));
        result.set(this.#buffer.subarray(0, count - first), first);
        this.discard(count);
        return result;
    }

    /**
     * Discard bytes from the start of the buffer.
     * @param {number} count The number of bytes, which must be available
     */
    discard(count) {
        if (count > this.#count) throw new RangeError("Not enough data");
        this.#head = (this.#head + count) % this.capacity;
        this.#count -= count;
    }

    /** Remove all bytes */
    clear() {
        this.#head = 0;
        this.#tail = 0;
        this.#count = 0;
    }

    /**
     * Get a byte without removing it.
     * @param {number} offset The offset from the start of the buffer, which must be less than `count`
     */
    peek(offset) {
        if (offset >= this.#count) throw new RangeError("Offset out of range");
        return this.#buffer[(this.#head + offset) % this.capacity];
    }

    /**
     * Find the first occurrence of a byte sequence.
     * @param {ArrayLike<number>} sequence
     * @returns {number|null} The offset of the sequence, or `null` if it's not found
     */
    findSequence(sequence) {
        if (sequence.length === 0 || this.#count < sequence.length) return null;
        outer: for (let start = 0; start <= this.#count - sequence.length; start += 1) {
            for (let index = 0; index < sequence.length; index += 1) {
                if (this.peek(start + index) !== sequence[index]) continue outer;
            }
            return start;
        }
        return null;
    }
}

/**
 * Frames messages for binary streams (e.g. TCP sockets or serial ports) with sync bytes and a 2-byte length,
 * compatible with `SyncByteLengthFraming` of soil-core-swift.
 *
 * Each frame has the layout `SYNC | LENGTH | PAYLOAD`, where `LENGTH` is the number of payload bytes as a big endian 16 bit integer.
 * The receiver searches the stream for the sync bytes, and resynchronizes on the next sync bytes if a frame header is invalid.
 */
export class SyncByteLengthFraming {

    /** @type {Uint8Array} */
    syncBytes;
    maxPayloadLength;
    #ring;
    #headerSize;

    /**
     * @param {Object} [options]
     * @param {ArrayLike<number>} [options.syncBytes] The bytes at the start of each frame (default: `0xAA 0x55`)
     * @param {number} [options.maxPayloadLength] The maximum length of a message, at most 65535 (default)
     */
    constructor({ syncBytes = [0xaa, 0x55], maxPayloadLength = 65_535 } = {}) {
        if (syncBytes.length === 0) throw new RangeError("The sync bytes must not be empty");
        if (!Number.isSafeInteger(maxPayloadLength) || maxPayloadLength <= 0 || maxPayloadLength > 65_535) {
            throw new RangeError("The maximum payload length must be between 1 and 65535");
        }
        this.syncBytes = Uint8Array.from(syncBytes);
        this.maxPayloadLength = maxPayloadLength;
        this.#headerSize = this.syncBytes.length + 2;
        // The buffer can hold two complete frames
        this.#ring = new ByteRingBuffer((maxPayloadLength + this.#headerSize) * 2 + 1, { overwriteWhenFull: false });
    }

    /** The number of received bytes that are not yet part of a complete frame */
    get bufferedBytes() {
        return this.#ring.count;
    }

    /** Discard the bytes of incomplete frames, e.g. when the stream was interrupted */
    reset() {
        this.#ring.clear();
    }

    /**
     * Add the sync bytes and the length to a message.
     * @param {Uint8Array} message
     * @returns {Uint8Array} The frame
     * @throws {RangeError} if the message is longer than `maxPayloadLength`
     */
    encodeForStream(message) {
        if (message.length > this.maxPayloadLength) throw new RangeError("The payload is too large for a frame");
        const frame = new Uint8Array(this.#headerSize + message.length);
        frame.set(this.syncBytes);
        frame[this.syncBytes.length] = message.length >> 8;
        frame[this.syncBytes.length + 1] = message.length & 0xff;
        frame.set(message, this.#headerSize);
        return frame;
    }

    /**
     * Extract the messages of complete frames from the bytes of a stream.
     *
     * The data can be provided in chunks of any size. Incomplete frames are kept until the remaining bytes arrive.
     * @param {Uint8Array} data
     * @returns {Uint8Array[]} The messages of the frames completed by the data
     */
    processStreamBytes(data) {
        const messages = [];
        let offset = 0;
        while (offset < data.length) {
            // Only insert as many bytes as fit into the buffer, so that no bytes of incomplete frames are overwritten.
            // After all complete frames are extracted, the buffer contains less than one frame.
            const chunk = data.subarray(offset, offset + this.#ring.freeCapacity);
            this.#ring.write(chunk);
            offset += chunk.length;
            this.#extractFrames(messages);
        }
        return messages;
    }

    #extractFrames(messages) {
        const ring = this.#ring;
        const sync = this.syncBytes;
        for (;;) {
            const syncOffset = ring.findSequence(sync);
            if (syncOffset === null) {
                // Keep only the end that could be the start of the sync bytes in the next chunk
                ring.discard(ring.count - this.#partialSyncLength());
                return;
            }
            ring.discard(syncOffset);
            if (ring.count < this.#headerSize) return;
            const length = ring.peek(sync.length) << 8 | ring.peek(sync.length + 1);
            if (length > this.maxPayloadLength) {
                // Not a valid frame, so search for the next sync bytes after the first byte
                ring.discard(1);
                continue;
            }
            if (ring.count < this.#headerSize + length) return;
            ring.discard(this.#headerSize);
            messages.push(ring.read(length));
        }
    }

    /** The length of the longest end of the buffer that matches the start of the sync bytes */
    #partialSyncLength() {
        const ring = this.#ring;
        const sync = this.syncBytes;
        for (let length = Math.min(ring.count, sync.length - 1); length > 0; length -= 1) {
            const start = ring.count - length;
            let matches = true;
            for (let index = 0; index < length && matches; index += 1) {
                matches = ring.peek(start + index) === sync[index];
            }
            if (matches) return length;
        }
        return 0;
    }
}

const UTF8 = new TextEncoder();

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
export class StreamConnection {

    #logger;

    #write;
    #close;
    #framing;
    #encoding;
    /** @type {import("./websocket-connection.js").ConnectionReceiver} */
    #receiver = {};
    #isOpen = false;
    /** Indicate that the closing was reported to the receiver, so that it's only reported once */
    #isClosed = false;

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
    constructor({ write, close }, { framing = new SyncByteLengthFraming(), encoding = new BinaryEncoding(), logger = null } = {}) {
        if (typeof write !== "function") throw new TypeError("The stream must provide a `write(bytes)` function");
        this.#write = write;
        this.#close = close;
        this.#framing = framing;
        this.#encoding = encoding;
        this.#logger = logger;
    }

    /** Indicate that messages can be sent */
    get isOpen() {
        return this.#isOpen;
    }

    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver) {
        this.#receiver = receiver;
    }

    /** Report that the stream is open */
    didOpen() {
        if (this.#isOpen) return;
        // Bytes of the previous stream can't be completed by the new one
        this.#framing.reset?.();
        this.#isOpen = true;
        this.#isClosed = false;
        this.#receiver.didOpen?.();
    }

    /**
     * Report that the stream was closed.
     *
     * Has no effect after the connection was closed permanently (by `close()`, or without `willReconnect`).
     * @param {Object} [options]
     * @param {boolean} [options.willReconnect] Indicate that the stream will be opened again (default: `false`)
     * @param {Error|null} [options.error] The reason for closing
     */
    didClose({ willReconnect = false, error = null } = {}) {
        this.#isOpen = false;
        this.#framing.reset?.();
        if (this.#isClosed) return;
        if (!willReconnect) this.#isClosed = true;
        this.#receiver.didClose?.(willReconnect, error);
    }

    /**
     * Process bytes received from the stream.
     * @param {Uint8Array|ArrayBuffer} bytes
     */
    receive(bytes) {
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        for (const frame of this.#framing.processStreamBytes(data)) {
            let message;
            try {
                message = this.#encoding.decode(frame);
            } catch (error) {
                (this.#logger ?? getDefaultLogger()).error("Ignored invalid message", error);
                continue;
            }
            this.#receiver.didReceive?.(message);
        }
    }

    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     * @throws {SoilConnectionError} if the stream is not open
     * @throws {SoilEncodingError} if the message can't be encoded, or is too large for a frame
     */
    async send(message) {
        if (!this.#isOpen) throw new SoilConnectionError("The connection is not open");
        const encoded = this.#encoding.encode(message);
        const payload = typeof encoded === "string" ? UTF8.encode(encoded) : encoded;
        let frame;
        try {
            frame = this.#framing.encodeForStream(payload);
        } catch (error) {
            throw new SoilEncodingError(`Failed to frame message: ${error.message}`, { cause: error });
        }
        await this.#write(frame);
    }

    /** Close the stream. The receiver is notified once, also if the stream reports the closing with `didClose()`. */
    close() {
        const wasClosed = this.#isClosed;
        this.#isOpen = false;
        this.#isClosed = true;
        this.#framing.reset?.();
        this.#close?.();
        if (!wasClosed) this.#receiver.didClose?.(false, null);
    }
}
