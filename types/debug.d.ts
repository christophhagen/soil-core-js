export type PathFormatter = (path: import("./path.js").Path) => string;
/**
 * A function converting a path into a string for display.
 * @typedef {(path: import("./path.js").Path) => string} PathFormatter
 */
/**
 * Create a path formatter which joins the components with a separator.
 * @param {string} [separator] The separator between the components (default: `.`)
 * @returns {PathFormatter}
 */
export declare function separatedPathFormatter(separator?: string): PathFormatter;
/**
 * The date formatter used by `PrintReceiver`, which prints date and time in the short style of the current locale.
 * @param {Date} date
 * @returns {string}
 */
export declare function shortDateFormatter(date: Date): string;
/**
 * A receiver which prints all received samples, e.g. to inspect the data of an observable:
 *
 * ```js
 * storage.setReceiver(new PrintReceiver({ prefix: "[storage] " }));
 * ```
 *
 * Each sample is printed as `<prefix><path>: <value> (<time>)`, with `now` for samples without timestamp.
 */
export declare class PrintReceiver {
    #private;
    /**
     * @param {Object} [options]
     * @param {PathFormatter} [options.pathFormatter] The conversion of paths (default: components separated by `.`)
     * @param {(date: Date) => string} [options.dateFormatter] The conversion of timestamps (default: short date and time)
     * @param {string} [options.prefix] A text printed before each sample (default: none)
     * @param {(line: string) => void} [options.print] The output of the lines (default: `console.log`)
     */
    constructor({ pathFormatter, dateFormatter, prefix, print, }?: {
        pathFormatter?: PathFormatter;
        dateFormatter?: (date: Date) => string;
        prefix?: string;
        print?: (line: string) => void;
    });
    /**
     * Print all samples of a tree.
     * @param {import("./sample-tree.js").SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>}
     */
    accept(tree: import("./sample-tree.js").SampleTree, path?: import("./path.js").Path): Promise<void>;
}
/**
 * Wrap a connection to print all sent and received messages, and changes of the connection state.
 *
 * ```js
 * const storage = new RemoteObservableStorage(new PrintingMessageConnection(new WebSocketConnection(url)));
 * ```
 *
 * Lines are `Out: <message>` for sent messages, `In: <message>` for received messages,
 * and `Opened` or `Closed` for changes of the state.
 */
export declare class PrintingMessageConnection {
    #private;
    /** The wrapped connection */
    connection: any;
    /**
     * @param {import("./remote.js").MessageConnection} connection The connection to wrap, which should not be used directly
     * @param {Object} [options]
     * @param {string} [options.prefix] A text printed before each line (default: none)
     * @param {(line: string) => void} [options.print] The output of the lines (default: `console.log`)
     */
    constructor(connection: import("./remote.js").MessageConnection, { prefix, print }?: {
        prefix?: string;
        print?: (line: string) => void;
    });
    /** Indicate that messages can be sent */
    get isOpen(): any;
    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver: import("./websocket-connection.js").ConnectionReceiver): void;
    /** Open the wrapped connection, if it provides `open()` */
    open(): void;
    close(): void;
    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     */
    send(message: import("./message.js").Message): any;
}
