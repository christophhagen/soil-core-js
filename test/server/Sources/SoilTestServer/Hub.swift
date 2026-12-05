import Soil

/**
 Shares a single storage between multiple clients.

 An `ObservingStorage` only supports one receiver, so each client needs its own subscriptions.
 All data is stored once, and then distributed to the clients that subscribed to it.
 */
actor Hub {

    nonisolated let storage: any Storage

    private var clients: [ObjectIdentifier : ClientStorage] = [:]

    init(storage: any Storage) {
        self.storage = storage
    }

    func add(_ client: ClientStorage) {
        clients[ObjectIdentifier(client)] = client
    }

    func remove(_ client: ClientStorage) {
        clients[ObjectIdentifier(client)] = nil
    }

    func store(_ tree: any SampleTree, for path: Path) async {
        await storage.accept(tree, for: path).wait()
        for client in clients.values {
            await client.distribute(tree, for: path)
        }
    }
}

/// The view of a single client on the shared storage
final class ClientStorage: ObservableStorage {

    private let hub: Hub

    /// Only used to track subscriptions
    private let subscriptions: ObservingStorage

    init(hub: Hub) {
        self.hub = hub
        self.subscriptions = ObservingStorage(wrapping: hub.storage)
    }

    func distribute(_ tree: any SampleTree, for path: Path) async {
        guard let receiver = await subscriptions.getReceiver(),
              let reduced = await subscriptions.reduce(tree, at: path) else {
            return
        }
        await receiver.accept(reduced, for: path).wait()
    }

    // MARK: Storage

    func accept(_ tree: any SampleTree, for path: Path) -> any Request {
        AsyncRequest { [hub] in await hub.store(tree, for: path) }
    }

    func tree(for path: Path, from start: Timestamp?, to end: Timestamp?, depth: Int?, limitPerNode: Int?) async -> any SampleTree {
        await hub.storage.tree(for: path, from: start, to: end, depth: depth, limitPerNode: limitPerNode)
    }

    func delete(path: Path, from start: Timestamp?, to end: Timestamp?, depth: Int?) -> any Request {
        hub.storage.delete(path: path, from: start, to: end, depth: depth)
    }

    // MARK: Observable

    func setReceiver(_ receiver: (any Receiver)?) -> any Request {
        subscriptions.setReceiver(receiver)
    }

    func getReceiver() async -> (any Receiver)? {
        await subscriptions.getReceiver()
    }

    func include(_ path: Path, depth: Int?) -> any Request {
        subscriptions.include(path, depth: depth)
    }

    func exclude(_ path: Path, depth: Int?) -> any Request {
        subscriptions.exclude(path, depth: depth)
    }

    func deleteRules(at path: Path, depth: Int?) -> any Request {
        subscriptions.deleteRules(at: path, depth: depth)
    }

    func isSubscribed(to path: Path) async -> Bool {
        await subscriptions.isSubscribed(to: path)
    }

    func reduce(_ tree: any SampleTree, at path: Path) async -> (any SampleTree)? {
        await subscriptions.reduce(tree, at: path)
    }
}
