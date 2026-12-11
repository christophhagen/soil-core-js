import { Sample, SampleTree } from "./sample-tree.js";
/** The types of messages, with the names used in JSON messages */
export declare const MessageType: Readonly<{
    /** Contains samples, e.g. written data, subscription updates, or the response to a request */
    data: "data";
    /** Request data */
    request: "read";
    /** Delete data */
    deletion: "delete";
    /** Include a path in the subscription */
    include: "include";
    /** Exclude a path from the subscription */
    exclude: "exclude";
    /** Delete subscription rules */
    deleteRules: "clear";
}>;
/** A message exchanged between components */
export declare class Message {
    /** @type {string} See `MessageType` */
    type: string;
    /** @type {import("./path.js").Path} */
    path: import("./path.js").Path;
    /** @type {SampleTree} */
    data: SampleTree;
    /**
     * @type {number|null} Data: The total number of messages of the response to the request with the `id`.
     * Request: The maximum number of samples per node (`0`: only the nodes). Deletion: The maximum number of samples to delete per node.
     */
    count: number | null;
    /** @type {number|null} The depth of a request, deletion or subscription rule */
    depth: number | null;
    /** @type {number|null} The start of the interval of a request or deletion, or the time of a data message itself */
    time: number | null;
    /** @type {number|null} The end of the interval of a request or deletion */
    end: number | null;
    /** @type {number|null} The id of a request, or of the request to which a data message responds. Only responses and requests have an id. */
    id: number | null;
    constructor({ type, path, data, count, depth, time, end, id }: {
        count?: any;
        data?: SampleTree;
        depth?: any;
        end?: any;
        id?: any;
        path?: any[];
        time?: any;
        type?: "data";
    });
    /** Send data, or respond to the request with the `id` */
    static tree(data: any, path: any, { id, count }?: {
        count?: any;
        id?: any;
    }): Message;
    /**
     * Send a single value.
     * @param {*} value The value, converted using `Value.from()`
     * @param {import("./path.js").Path} path
     * @param {Object} [options]
     * @param {number|null} [options.time] The timestamp of the value
     * @param {number|null} [options.id] The id of the request, if the message is a response
     * @param {number|null} [options.count] The total number of messages of the response
     */
    static value(value: any, path: import("./path.js").Path, { time, id, count }?: {
        time?: number | null;
        id?: number | null;
        count?: number | null;
    }): Message;
    /**
     * Send several samples for a single path.
     * @param {Iterable<Sample>} samples
     * @param {import("./path.js").Path} path
     * @param {Object} [options] The options `id` and `count`, see `value()`
     */
    static samples(samples: Iterable<Sample>, path: import("./path.js").Path, { id, count }?: any): Message;
    /** Request data */
    static request(path: any, { from, to, depth, limit, id }?: {
        depth?: any;
        from?: any;
        id?: any;
        limit?: any;
        to?: any;
    }): Message;
    /** Request the deletion of data. Deletions have no response. */
    static delete(path: any, { from, to, depth, limit }?: {
        depth?: any;
        from?: any;
        limit?: any;
        to?: any;
    }): Message;
    /** Include a path in the subscription */
    static include(path: any, depth?: any): Message;
    /** Exclude a path from the subscription */
    static exclude(path: any, depth?: any): Message;
    /** Delete subscription rules at a path, and at a number of levels below it */
    static deleteRules(path: any, depth?: any): Message;
    /**
     * Compare two messages, including their data.
     * @param {Message} other
     * @param {Object} [options]
     * @param {number} [options.timeTolerance] The maximum difference of all timestamps, in seconds (default: 0)
     */
    equals(other: Message, { timeTolerance }?: {
        timeTolerance?: number;
    }): boolean;
    /** A multi-line description for display */
    toString(): string;
}
