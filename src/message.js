import { SampleTree } from "./sample-tree.js";

/** The types of messages, with the names used in JSON messages */
export const MessageType = Object.freeze({
    /** Contains samples, or acknowledges a request */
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
    /** @type {number|null} Data: The total number of messages for a request. Request: The maximum samples per node */
    count;
    /** @type {number|null} The depth of a request or subscription rule */
    depth;
    /** @type {number|null} The start of the requested interval */
    time;
    /** @type {number|null} The end of the requested interval */
    end;
    /** @type {number|null} The id of the request */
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

    /** Send data */
    static tree(data, path, { id = null, count = null } = {}) {
        return new Message({ path, data, id, count });
    }

    /** Request data */
    static request(path, { from = null, to = null, depth = null, limit = null, id = null } = {}) {
        return new Message({ type: MessageType.request, path, time: from, end: to, depth, count: limit, id });
    }

    /** Request the deletion of data */
    static delete(path, { from = null, to = null, depth = null, id = null } = {}) {
        return new Message({ type: MessageType.deletion, path, time: from, end: to, depth, id });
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
