import { checkPath } from "./path.js";

/** Indent the following lines of a multi-line description */
function indented(object) {
    return String(object).replaceAll("\n", "\n    ");
}

/**
 * A function converting a path into a string for display.
 * @typedef {(path: import("./path.js").Path) => string} PathFormatter
 */

/**
 * Create a path formatter which joins the components with a separator.
 * @param {string} [separator] The separator between the components (default: `.`)
 * @returns {PathFormatter}
 */
export function separatedPathFormatter(separator = ".") {
    return (path) => path.join(separator);
}

/**
 * The date formatter used by `PrintReceiver`, which prints date and time in the short style of the current locale.
 * @param {Date} date
 * @returns {string}
 */
export function shortDateFormatter(date) {
    return shortFormat.format(date);
}

const shortFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });

/**
 * A receiver which prints all received samples, e.g. to inspect the data of an observable:
 *
 * ```js
 * storage.setReceiver(new PrintReceiver({ prefix: "[storage] " }));
 * ```
 *
 * Each sample is printed as `<prefix><path>: <value> (<time>)`, with `now` for samples without timestamp.
 */
export class PrintReceiver {

    #pathFormatter;
    #dateFormatter;
    #prefix;
    #print;

    /**
     * @param {Object} [options]
     * @param {PathFormatter} [options.pathFormatter] The conversion of paths (default: components separated by `.`)
     * @param {(date: Date) => string} [options.dateFormatter] The conversion of timestamps (default: short date and time)
     * @param {string} [options.prefix] A text printed before each sample (default: none)
     * @param {(line: string) => void} [options.print] The output of the lines (default: `console.log`)
     */
    constructor({
        pathFormatter = separatedPathFormatter(),
        dateFormatter = shortDateFormatter,
        prefix = "",
        print = (line) => console.log(line),
    } = {}) {
        this.#pathFormatter = pathFormatter;
        this.#dateFormatter = dateFormatter;
        this.#prefix = prefix;
        this.#print = print;
    }

    /**
     * Print all samples of a tree.
     * @param {import("./sample-tree.js").SampleTree} tree
     * @param {import("./path.js").Path} [path]
     * @returns {Promise<void>}
     */
    async accept(tree, path = []) {
        this.#printTree(tree, checkPath(path));
    }

    #printTree(tree, path) {
        const pathString = this.#pathFormatter(path);
        for (const sample of tree.samples) {
            this.#print(`${this.#prefix}${pathString}: ${sample.value} (${this.#timeString(sample.time)})`);
        }
        for (const [name, child] of tree.children) {
            this.#printTree(child, [...path, name]);
        }
    }

    #timeString(time) {
        if (time === null) return "now";
        return this.#dateFormatter(new Date(time * 1000));
    }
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
export class PrintingMessageConnection {

    /** The wrapped connection */
    connection;

    #prefix;
    #print;

    /**
     * @param {import("./remote.js").MessageConnection} connection The connection to wrap, which should not be used directly
     * @param {Object} [options]
     * @param {string} [options.prefix] A text printed before each line (default: none)
     * @param {(line: string) => void} [options.print] The output of the lines (default: `console.log`)
     */
    constructor(connection, { prefix = "", print = (line) => console.log(line) } = {}) {
        this.connection = connection;
        this.#prefix = prefix;
        this.#print = print;
    }

    /** Indicate that messages can be sent */
    get isOpen() {
        return this.connection.isOpen;
    }

    /** @param {import("./websocket-connection.js").ConnectionReceiver} receiver */
    setReceiver(receiver) {
        this.connection.setReceiver({
            didOpen: () => {
                this.#print(`${this.#prefix}Opened`);
                receiver.didOpen?.();
            },
            didClose: (willReconnect, error) => {
                const reason = error ? `: ${error.message ?? error}` : "";
                this.#print(`${this.#prefix}Closed${willReconnect ? " (reconnecting)" : ""}${reason}`);
                receiver.didClose?.(willReconnect, error);
            },
            didReceive: (message) => {
                this.#print(`${this.#prefix}In: ${indented(message)}`);
                receiver.didReceive?.(message);
            },
        });
    }

    /** Open the wrapped connection, if it provides `open()` */
    open() {
        this.connection.open?.();
    }

    close() {
        this.connection.close();
    }

    /**
     * Send a message.
     * @param {import("./message.js").Message} message
     */
    send(message) {
        this.#print(`${this.#prefix}Out: ${indented(message)}`);
        return this.connection.send(message);
    }
}
