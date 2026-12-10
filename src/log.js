import { Value } from "./value.js";
import { SampleTree } from "./sample-tree.js";
import { checkPath } from "./path.js";
import { now } from "./time.js";

/**
 * The levels of log messages, ordered by priority.
 *
 * The names are also used as the last path component of log messages written to a receiver or storage.
 * @enum {string}
 */
export const LogLevel = Object.freeze({
    trace: "trace",
    debug: "debug",
    info: "info",
    warning: "warning",
    error: "error",
});

const PRIORITIES = new Map(Object.values(LogLevel).map((level, index) => [level, index]));

/** The level used by loggers without an explicit level */
export const DEFAULT_LOG_LEVEL = LogLevel.warning;

/**
 * Check if a value is a valid log level.
 * @param {*} level
 * @returns {level is LogLevel}
 */
export function isLogLevel(level) {
    return PRIORITIES.has(level);
}

/**
 * Compare the priority of two log levels.
 * @param {LogLevel} a
 * @param {LogLevel} b
 * @returns {number} A negative number if `a` has a lower priority than `b`, zero if equal, a positive number otherwise
 */
export function compareLogLevels(a, b) {
    return checkLevel(a, PRIORITIES.get(a)) - checkLevel(b, PRIORITIES.get(b));
}

function checkLevel(level, priority = PRIORITIES.get(level)) {
    if (priority === undefined) throw new TypeError(`Invalid log level ${String(level)}`);
    return priority;
}

/**
 * Check if a message of a level passes the filter level of a logger.
 * @param {LogLevel} level The level of the message
 * @param {LogLevel} threshold The level of the logger
 */
function passes(level, threshold) {
    return checkLevel(level) >= checkLevel(threshold);
}

/**
 * The base class of loggers, which receive messages with different priority levels.
 *
 * The parts of a message are joined with spaces. Parts can be functions,
 * which are only called if the message passes the level of the logger, to avoid expensive formatting:
 *
 * ```js
 * logger.debug("Received", () => tree.describe());
 * logger.error("Failed to save", error);
 * ```
 *
 * All functions return promises, which resolve once the message was processed, and never reject.
 * Subclasses implement `logLevel()`, `setLevel()`, `write()` and `makeChild()`.
 * @abstract
 */
export class Logger {

    /**
     * Get the level of this logger. Messages with a lower priority are ignored.
     * @returns {Promise<LogLevel>}
     * @abstract
     */
    async logLevel() {
        throw new Error("Not implemented");
    }

    /**
     * Set the level of this logger.
     * @param {LogLevel|null} level The new level, or `null` to use the default level (or the level of a parent)
     * @returns {Promise<void>}
     * @abstract
     */
    async setLevel(level) {
        throw new Error("Not implemented");
    }

    /**
     * Write a message which passed the level filter.
     * @param {LogLevel} level
     * @param {Array<*>} parts The parts of the message, with functions already evaluated
     * @returns {void|Promise<void>}
     * @protected
     * @abstract
     */
    write(level, parts) {
        throw new Error("Not implemented");
    }

    /**
     * Create a child logger.
     * @param {string} component
     * @returns {Logger}
     * @protected
     * @abstract
     */
    makeChild(component) {
        throw new Error("Not implemented");
    }

    /**
     * Log a message at a level. Messages below the level of the logger are ignored.
     * @param {LogLevel} level
     * @param {...*} parts The parts of the message, joined with spaces. Functions are called to get the part.
     * @returns {Promise<void>}
     */
    async log(level, ...parts) {
        checkLevel(level);
        try {
            if (!passes(level, await this.logLevel())) return;
            await this.write(level, parts.map((part) => typeof part === "function" ? part() : part));
        } catch (error) {
            // Logging should never interrupt the caller
            console.error("SOIL: Failed to log a message", error);
        }
    }

    /** Log a trace message. @param {...*} parts @returns {Promise<void>} */
    trace(...parts) {
        return this.log(LogLevel.trace, ...parts);
    }

    /** Log a debug message. @param {...*} parts @returns {Promise<void>} */
    debug(...parts) {
        return this.log(LogLevel.debug, ...parts);
    }

    /** Log an info message. @param {...*} parts @returns {Promise<void>} */
    info(...parts) {
        return this.log(LogLevel.info, ...parts);
    }

    /** Log a warning message. @param {...*} parts @returns {Promise<void>} */
    warning(...parts) {
        return this.log(LogLevel.warning, ...parts);
    }

    /** Log an error message. @param {...*} parts @returns {Promise<void>} */
    error(...parts) {
        return this.log(LogLevel.error, ...parts);
    }

    /**
     * Create a logger for a part of the application, which writes its messages below the path of this logger.
     * @param {string} component The name of the part, used as a path component
     * @param {LogLevel} [level] The level of the child (default: the child may use the level of this logger)
     * @returns {Logger}
     */
    child(component, level) {
        if (typeof component !== "string") throw new TypeError("The component of a logger must be a string");
        if (level !== undefined && level !== null) checkLevel(level);
        const child = this.makeChild(component);
        if (level !== undefined && level !== null) child.setLevel(level);
        return child;
    }
}

/**
 * Join the parts of a message into a single string.
 * @param {Array<*>} parts
 * @returns {string}
 */
export function formatLogMessage(parts) {
    return parts.map(formatPart).join(" ");
}

function formatPart(part) {
    if (typeof part === "string") return part;
    if (part instanceof Error) return String(part);
    if (part !== null && typeof part === "object" && part.toString === Object.prototype.toString) {
        try {
            return JSON.stringify(part);
        } catch {
            // e.g. circular objects
        }
    }
    return String(part);
}

/**
 * A logger which ignores all messages, e.g. to silence a component.
 *
 * The level can be set and read, but has no effect.
 */
export class NoLogger extends Logger {

    #level = DEFAULT_LOG_LEVEL;

    async logLevel() {
        return this.#level;
    }

    async setLevel(level) {
        if (level !== null) checkLevel(level);
        this.#level = level ?? DEFAULT_LOG_LEVEL;
    }

    async log(level) {
        checkLevel(level);
    }

    write() { }

    makeChild() {
        return new NoLogger();
    }
}

/**
 * A logger which writes messages to the console, which is the default logger of the library.
 *
 * Messages are prefixed with the path of the logger, e.g. `SOIL.remote: Failed to decode`.
 * Children without an explicit level use the current level of their parent.
 */
export class ConsoleLogger extends Logger {

    /** The path of the logger, used as the prefix of messages */
    path;

    #parent;
    /** @type {LogLevel|null} */
    #level;
    #console;

    /**
     * @param {Object} [options]
     * @param {import("./path.js").Path} [options.path] The path of the logger (default: `["SOIL"]`)
     * @param {LogLevel|null} [options.level] The level (default: the level of the parent, or `warning`)
     * @param {ConsoleLogger|null} [options.parent] The logger from which the level is used
     * @param {Pick<Console, "debug"|"info"|"warn"|"error">} [options.console] The output (default: the global `console`)
     */
    constructor({ path = ["SOIL"], level = null, parent = null, console: output = globalThis.console } = {}) {
        super();
        if (level !== null) checkLevel(level);
        this.path = checkPath(path);
        this.#level = level;
        this.#parent = parent;
        this.#console = output;
    }

    /** The level of the logger, also inherited from the parent */
    get level() {
        return this.#level ?? this.#parent?.level ?? DEFAULT_LOG_LEVEL;
    }

    async logLevel() {
        return this.level;
    }

    async setLevel(level) {
        if (level !== null) checkLevel(level);
        this.#level = level;
    }

    async log(level, ...parts) {
        // Checked synchronously, so that messages keep their order
        checkLevel(level);
        if (!passes(level, this.level)) return;
        try {
            this.write(level, parts.map((part) => typeof part === "function" ? part() : part));
        } catch (error) {
            console.error("SOIL: Failed to log a message", error);
        }
    }

    write(level, parts) {
        const prefix = this.path.length > 0 ? `${this.path.join(".")}:` : null;
        const args = prefix === null ? parts : [prefix, ...parts];
        switch (level) {
            case LogLevel.trace:
            case LogLevel.debug:
                this.#console.debug(...args);
                break;
            case LogLevel.info:
                this.#console.info(...args);
                break;
            case LogLevel.warning:
                this.#console.warn(...args);
                break;
            default:
                this.#console.error(...args);
        }
    }

    makeChild(component) {
        return new ConsoleLogger({ path: [...this.path, component], parent: this, console: this.#console });
    }
}

/**
 * A logger which sends messages to a receiver (e.g. a storage or a remote component), with a level that is not stored.
 *
 * Each message is a string value at the path of the logger and its level, e.g. `["app", "error"]`.
 * Children are created with the current level of the parent.
 */
export class SimpleLogger extends Logger {

    /** The path of the log messages */
    path;

    /** The receiver of the log messages */
    receiver;

    #level;

    /**
     * @param {import("./path.js").Path} path The path of the log messages
     * @param {import("./components.js").Receiver} receiver The receiver of the log messages
     * @param {Object} [options]
     * @param {LogLevel|null} [options.level] The level for filtering messages (default: `warning`)
     */
    constructor(path, receiver, { level = null } = {}) {
        super();
        if (typeof receiver?.accept !== "function") throw new TypeError("The receiver must provide an `accept(tree, path)` function");
        if (level !== null) checkLevel(level);
        this.path = checkPath(path);
        this.receiver = receiver;
        this.#level = level ?? DEFAULT_LOG_LEVEL;
    }

    /** The current level */
    get level() {
        return this.#level;
    }

    async logLevel() {
        return this.#level;
    }

    async setLevel(level) {
        if (level !== null) checkLevel(level);
        this.#level = level ?? DEFAULT_LOG_LEVEL;
    }

    write(level, parts) {
        return this.receiver.accept(SampleTree.value(Value.string(formatLogMessage(parts)), messageTime()), [...this.path, level]);
    }

    makeChild(component) {
        return new SimpleLogger([...this.path, component], this.receiver, { level: this.#level });
    }
}

/**
 * A logger which writes messages to a storage, and also stores its level there,
 * so that the level can be changed remotely, e.g. to debug a device.
 *
 * Each message is a string value at the path of the logger and its level, e.g. `["app", "error"]`.
 * The level is a string value at the path of the logger and `level`, e.g. `["app", "level"]`.
 * Loggers without a stored level use the level of their parent, or `warning`,
 * which allows changing the level of a whole tree of loggers at once.
 *
 * The level is read from the storage for each message.
 */
export class HierarchicalLogger extends Logger {

    /** The storage of the log messages and the level */
    storage;

    /** The path of the log messages */
    path;

    #parent;

    /**
     * @param {import("./components.js").Storage} storage The storage of the log messages and the level
     * @param {import("./path.js").Path} [path] The path of the logger (default: the root)
     * @param {Object} [options]
     * @param {Logger|null} [options.parent] The logger from which the level is used if no level is stored
     */
    constructor(storage, path = [], { parent = null } = {}) {
        super();
        if (typeof storage?.accept !== "function" || typeof storage?.tree !== "function") {
            throw new TypeError("The storage must provide `accept(tree, path)` and `tree(path, options)` functions");
        }
        this.storage = storage;
        this.path = checkPath(path);
        this.#parent = parent;
    }

    /** The path at which the level is stored */
    get levelPath() {
        return [...this.path, "level"];
    }

    /**
     * Set the level of this logger.
     * @param {LogLevel|null} level The level, or `null` to use the level of the parent
     */
    async setLevel(level) {
        if (level !== null) checkLevel(level);
        const value = level === null ? Value.null : Value.string(level);
        await this.storage.accept(SampleTree.value(value, now()), this.levelPath);
    }

    /**
     * The stored level of this logger, or else the level of the parent, or `warning`.
     * @returns {Promise<LogLevel>}
     */
    async logLevel() {
        const tree = await this.storage.tree(this.levelPath, { depth: 0, limit: 1 });
        const stored = tree.newestSample?.value.stringValue;
        if (isLogLevel(stored)) return stored;
        return this.#parent ? this.#parent.logLevel() : DEFAULT_LOG_LEVEL;
    }

    write(level, parts) {
        return this.storage.accept(SampleTree.value(Value.string(formatLogMessage(parts)), messageTime()), [...this.path, level]);
    }

    makeChild(component) {
        return new HierarchicalLogger(this.storage, [...this.path, component], { parent: this });
    }
}

let lastTime = 0;

/**
 * The current time, increased slightly if needed, so that messages logged within the same millisecond
 * are stored as separate samples (storages keep a single sample per timestamp).
 */
function messageTime() {
    const time = now();
    lastTime = time > lastTime ? time : lastTime + 1e-6;
    return lastTime;
}

let defaultLogger = new ConsoleLogger();

/**
 * The logger used by components of the library, unless a `logger` is passed as an option.
 * @returns {Logger}
 */
export function getDefaultLogger() {
    return defaultLogger;
}

/**
 * Set the logger used by components of the library, unless a `logger` is passed as an option.
 *
 * Components use the default logger at the time of logging, so this also affects existing components.
 * @param {Logger|null} logger The logger, or `null` to restore the `ConsoleLogger`
 */
export function setDefaultLogger(logger) {
    if (logger !== null && !(logger instanceof Logger)) throw new TypeError("The default logger must be a `Logger`");
    defaultLogger = logger ?? new ConsoleLogger();
}
