import { SampleTree } from "./sample-tree.js";

/** The types of messages, with the names used in JSON messages */
export const MessageType = Object.freeze({
    /** Contains samples, e.g. written data, subscription updates, or the response to a request */
    data: "data",
    /** Request data */
    request: "read",
    /** Delete data */
    deletion: "delete",
    /** Include a path in the subscription */
    include: "include",
    /** Exclude a path from the subscription */
    exclude: "exclude",
    /** Delete subscription rules */
    deleteRules: "clear",
});

/** A message exchanged between components */
export class Message {

    /** @type {string} See `MessageType` */
    type;
    /** @type {import("./path.js").Path} */
    path;
    /** @type {SampleTree} */
    data;
    /**
     * @type {number|null} Data: The total number of messages of the response to the request with the `id`.
     * Request: The maximum number of samples per node (`0`: only the nodes). Deletion: The maximum number of samples to delete per node.
     */
    count;
    /** @type {number|null} The depth of a request, deletion or subscription rule */
    depth;
    /** @type {number|null} The start of the interval of a request or deletion, or the time of a data message itself */
    time;
    /** @type {number|null} The end of the interval of a request or deletion */
    end;
    /** @type {number|null} The id of a request, or of the request to which a data message responds. Only responses and requests have an id. */
    id;

    constructor({ type = MessageType.data, path = [], data = new SampleTree(), count = null, depth = null, time = null, end = null, id = null }) {
        this.type = type;
        this.path = path;
        this.data = data;
        this.count = count;
        this.depth = depth;
        this.time = time;
        this.end = end;
        this.id = id;
    }

    /** Send data, or respond to the request with the `id` */
    static tree(data, path, { id = null, count = null } = {}) {
        return new Message({ path, data, id, count });
    }

    /** Request data */
    static request(path, { from = null, to = null, depth = null, limit = null, id = null } = {}) {
        return new Message({ type: MessageType.request, path, time: from, end: to, depth, count: limit, id });
    }

    /** Request the deletion of data. Deletions have no response. */
    static delete(path, { from = null, to = null, depth = null, limit = null } = {}) {
        return new Message({ type: MessageType.deletion, path, time: from, end: to, depth, count: limit });
    }

    /** Include a path in the subscription */
    static include(path, depth = null) {
        return new Message({ type: MessageType.include, path, depth });
    }

    /** Exclude a path from the subscription */
    static exclude(path, depth = null) {
        return new Message({ type: MessageType.exclude, path, depth });
    }

    /** Delete subscription rules at a path, and at a number of levels below it */
    static deleteRules(path, depth = null) {
        return new Message({ type: MessageType.deleteRules, path, depth });
    }
}
