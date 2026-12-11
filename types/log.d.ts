/**
 * The levels of log messages, ordered by priority.
 *
 * The names are also used as the last path component of log messages written to a receiver or storage.
 * @enum {string}
 */
export declare const LogLevel: Readonly<{
    trace: "trace";
    debug: "debug";
    info: "info";
    warning: "warning";
    error: "error";
}>;
/** The level used by loggers without an explicit level */
export declare const DEFAULT_LOG_LEVEL: "warning";
/**
 * Check if a value is a valid log level.
 * @param {*} level
 * @returns {level is LogLevel}
 */
export declare function isLogLevel(level: any): level is LogLevel;
/**
 * Compare the priority of two log levels.
 * @param {LogLevel} a
 * @param {LogLevel} b
 * @returns {number} A negative number if `a` has a lower priority than `b`, zero if equal, a positive number otherwise
 */
export declare function compareLogLevels(a: LogLevel, b: LogLevel): number;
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
export declare class Logger {
    /**
     * Get the level of this logger. Messages with a lower priority are ignored.
     * @returns {Promise<LogLevel>}
     * @abstract
     */
    logLevel(): Promise<LogLevel>;
    /**
     * Set the level of this logger.
     * @param {LogLevel|null} level The new level, or `null` to use the default level (or the level of a parent)
     * @returns {Promise<void>}
     * @abstract
     */
    setLevel(level: LogLevel | null): Promise<void>;
    /**
     * Write a message which passed the level filter.
     * @param {LogLevel} level
     * @param {Array<*>} parts The parts of the message, with functions already evaluated
     * @returns {void|Promise<void>}
     * @protected
     * @abstract
     */
    protected write(level: LogLevel, parts: Array<any>): void | Promise<void>;
    /**
     * Create a child logger.
     * @param {string} component
     * @returns {Logger}
     * @protected
     * @abstract
     */
    protected makeChild(component: string): Logger;
    /**
     * Log a message at a level. Messages below the level of the logger are ignored.
     * @param {LogLevel} level
     * @param {...*} parts The parts of the message, joined with spaces. Functions are called to get the part.
     * @returns {Promise<void>}
     */
    log(level: LogLevel, ...parts: any[]): Promise<void>;
    /** Log a trace message. @param {...*} parts @returns {Promise<void>} */
    trace(...parts: any[]): Promise<void>;
    /** Log a debug message. @param {...*} parts @returns {Promise<void>} */
    debug(...parts: any[]): Promise<void>;
    /** Log an info message. @param {...*} parts @returns {Promise<void>} */
    info(...parts: any[]): Promise<void>;
    /** Log a warning message. @param {...*} parts @returns {Promise<void>} */
    warning(...parts: any[]): Promise<void>;
    /** Log an error message. @param {...*} parts @returns {Promise<void>} */
    error(...parts: any[]): Promise<void>;
    /**
     * Create a logger for a part of the application, which writes its messages below the path of this logger.
     * @param {string} component The name of the part, used as a path component
     * @param {LogLevel} [level] The level of the child (default: the child may use the level of this logger)
     * @returns {Logger}
     */
    child(component: string, level?: LogLevel): Logger;
}
/**
 * Join the parts of a message into a single string.
 * @param {Array<*>} parts
 * @returns {string}
 */
export declare function formatLogMessage(parts: Array<any>): string;
/**
 * A logger which ignores all messages, e.g. to silence a component.
 *
 * The level can be set and read, but has no effect.
 */
export declare class NoLogger extends Logger {
    #private;
    logLevel(): Promise<"warning">;
    setLevel(level: any): Promise<void>;
    log(level: any): Promise<void>;
    write(): void;
    makeChild(): NoLogger;
}
/**
 * A logger which writes messages to the console, which is the default logger of the library.
 *
 * Messages are prefixed with the path of the logger, e.g. `SOIL.remote: Failed to decode`.
 * Children without an explicit level use the current level of their parent.
 */
export declare class ConsoleLogger extends Logger {
    #private;
    /** The path of the logger, used as the prefix of messages */
    path: any;
    /**
     * @param {Object} [options]
     * @param {import("./path.js").Path} [options.path] The path of the logger (default: `["SOIL"]`)
     * @param {LogLevel|null} [options.level] The level (default: the level of the parent, or `warning`)
     * @param {ConsoleLogger|null} [options.parent] The logger from which the level is used
     * @param {Pick<Console, "debug"|"info"|"warn"|"error">} [options.console] The output (default: the global `console`)
     */
    constructor({ path, level, parent, console: output }?: {
        path?: import("./path.js").Path;
        level?: LogLevel | null;
        parent?: ConsoleLogger | null;
        console?: Pick<Console, "debug" | "info" | "warn" | "error">;
    });
    /** The level of the logger, also inherited from the parent */
    get level(): any;
    logLevel(): Promise<any>;
    setLevel(level: any): Promise<void>;
    log(level: any, ...parts: any[]): Promise<void>;
    write(level: any, parts: any): void;
    makeChild(component: any): ConsoleLogger;
}
/**
 * A logger which sends messages to a receiver (e.g. a storage or a remote component), with a level that is not stored.
 *
 * Each message is a string value at the path of the logger and its level, e.g. `["app", "error"]`.
 * Children are created with the current level of the parent.
 */
export declare class SimpleLogger extends Logger {
    #private;
    /** The path of the log messages */
    path: any;
    /** The receiver of the log messages */
    receiver: any;
    /**
     * @param {import("./path.js").Path} path The path of the log messages
     * @param {import("./components.js").Receiver} receiver The receiver of the log messages
     * @param {Object} [options]
     * @param {LogLevel|null} [options.level] The level for filtering messages (default: `warning`)
     */
    constructor(path: import("./path.js").Path, receiver: import("./components.js").Receiver, { level }?: {
        level?: LogLevel | null;
    });
    /** The current level */
    get level(): any;
    logLevel(): Promise<any>;
    setLevel(level: any): Promise<void>;
    write(level: any, parts: any): any;
    makeChild(component: any): SimpleLogger;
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
export declare class HierarchicalLogger extends Logger {
    #private;
    /** The storage of the log messages and the level */
    storage: any;
    /** The path of the log messages */
    path: any;
    /**
     * @param {import("./components.js").Storage} storage The storage of the log messages and the level
     * @param {import("./path.js").Path} [path] The path of the logger (default: the root)
     * @param {Object} [options]
     * @param {Logger|null} [options.parent] The logger from which the level is used if no level is stored
     */
    constructor(storage: import("./components.js").Storage, path?: import("./path.js").Path, { parent }?: {
        parent?: Logger | null;
    });
    /** The path at which the level is stored */
    get levelPath(): any[];
    /**
     * Set the level of this logger.
     * @param {LogLevel|null} level The level, or `null` to use the level of the parent
     */
    setLevel(level: LogLevel | null): Promise<void>;
    /**
     * The stored level of this logger, or else the level of the parent, or `warning`.
     * @returns {Promise<LogLevel>}
     */
    logLevel(): Promise<LogLevel>;
    write(level: any, parts: any): any;
    makeChild(component: any): HierarchicalLogger;
}
/**
 * The logger used by components of the library, unless a `logger` is passed as an option.
 * @returns {Logger}
 */
export declare function getDefaultLogger(): Logger;
/**
 * Set the logger used by components of the library, unless a `logger` is passed as an option.
 *
 * Components use the default logger at the time of logging, so this also affects existing components.
 * @param {Logger|null} logger The logger, or `null` to restore the `ConsoleLogger`
 */
export declare function setDefaultLogger(logger: Logger | null): void;
