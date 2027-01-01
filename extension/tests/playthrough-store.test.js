import test from "node:test";
import assert from "node:assert/strict";
import { createPlaythroughState } from "../playthrough-state.js";
import { createPlaythroughStateStore, resolvePlaythroughIdentity } from "../playthrough-store.js";
import {
    loadChatState, buildDynamicPlaythroughPromptSource, createChatSnapshot,
    resetChatState, restoreChatSnapshot, persistChatState, readChatState,
    getPlaythroughSessionStatus
} from "../playthrough-runtime.js";
import { createBlueprintStorage } from "../runtime-contract.js";
import { assemblePrompt } from "../prompt-assembler.js";

class Names {
    constructor(values = []) { this.values = new Set(values); }
    contains(value) { return this.values.has(value); }
    add(value) { this.values.add(value); }
    [Symbol.iterator]() { return this.values[Symbol.iterator](); }
}
class FakeRequest {}
class FakeStore {
    constructor(db, name, keyPath = null) {
        this.db = db; this.name = name; this.keyPath = keyPath;
        this.values = new Map(); this.indexNames = new Names();
    }
    createIndex(name) { this.indexNames.add(name); }
    get(key) {
        const request = new FakeRequest();
        queueMicrotask(() => {
            if (this.db.activeTransaction?.aborted) return;
            request.result = this.values.get(key);
            request.onsuccess?.();
            queueMicrotask(() => this.db.activeTransaction?.complete());
        });
        return request;
    }
    put(value, key) {
        const request = new FakeRequest();
        if (this.db.failNextWrite) {
            this.db.failNextWrite = false;
            queueMicrotask(() => this.db.activeTransaction?.abort(Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" })));
            return request;
        }
        const actualKey = this.keyPath ? value[this.keyPath] : key;
        this.values.set(actualKey, structuredClone(value));
        queueMicrotask(() => this.db.activeTransaction?.complete());
        return request;
    }
    delete(key) { this.values.delete(key); }
}
class FakeTransaction {
    constructor(db, names) {
        this.db = db; this.names = names; this.aborted = false;
        db.activeTransaction = this;
    }
    objectStore(name) {
        if (!this.names.includes(name)) throw new Error("Store not in transaction: " + name);
        return this.db.stores.get(name);
    }
    complete() {
        if (this.aborted || this.completed) return;
        this.completed = true;
        this.oncomplete?.();
    }
    abort(error = new Error("Transaction aborted")) {
        if (this.aborted || this.completed) return;
        this.aborted = true; this.error = error;
        this.onabort?.();
    }
}
class FakeDatabase {
    constructor(version = 1) {
        this.version = version; this.stores = new Map(); this.objectStoreNames = new Names();
        this.failNextWrite = false;
    }
    createObjectStore(name, options = {}) {
        const store = new FakeStore(this, name, options.keyPath || null);
        this.stores.set(name, store); this.objectStoreNames.add(name); return store;
    }
    transaction(names) { return new FakeTransaction(this, Array.isArray(names) ? names : [names]); }
    close() {}
}
class FakeIndexedDB {
    constructor(db = new FakeDatabase()) { this.db = db; }
    open(name, version) {
        const request = new FakeRequest();
        queueMicrotask(() => {
            if (version < this.db.version) {
                request.error = new Error("VersionError"); request.onerror?.(); return;
            }
            if (version > this.db.version) {
                this.db.version = version;
                request.result = this.db;
                request.transaction = new FakeTransaction(this.db, [...this.db.stores.keys()]);
                request.onupgradeneeded?.({ oldVersion: version - 1, newVersion: version });
            }
            request.result = this.db;
            request.onsuccess?.();
        });
        return request;
    }
}

const blueprint = () => ({
    id: "shared-blueprint", sourceFingerprint: "sha256:shared",
    lorePieces: [{ id: "secret", type: "secret" }, { id: "hero", type: "character", title: "Hero", content: "A current party member." }, { id: "variant-1", type: "intimacy" }, { id: "hidden-hero", type: "character", title: "Hidden Hero", content: "Secret character.", hidden: true }]
});
const makeState = (chatId, currentScene) => {
    const state = createPlaythroughState(blueprint(), chatId);
    state.currentScene = currentScene;
    return state;
};
const characterContext = (chatId, avatar = "char-a.png") => ({
    chatId, characterId: 0, characters: [{ avatar }], chatMetadata: {}
});

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function createControlledRuntimeStore() {
    const indexedDB = new FakeIndexedDB();
    const durableStore = createPlaythroughStateStore({ indexedDB });
    const gates = new Map();
    const controlledStore = {
        read: (...args) => durableStore.read(...args),
        write(identity, proposal) {
            const gate = gates.get(identity.storageKey);
            if (!gate) return durableStore.write(identity, proposal);
            gates.delete(identity.storageKey);
            gate.started.resolve();
            return gate.release.promise.then(() => {
                if (proposal.signal?.aborted) {
                    throw proposal.signal.reason instanceof Error ? proposal.signal.reason
                        : Object.assign(new Error("Controlled playthrough write cancelled."), { name: "AbortError" });
                }
                return durableStore.write(identity, proposal);
            });
        }
    };
    return {
        indexedDB, durableStore, store: controlledStore,
        delayNext(identity) {
            const gate = { started: deferred(), release: deferred() };
            gates.set(identity.storageKey, gate);
            return gate;
        }
    };
}

test("database v1 to v6 upgrade preserves existing stores and creates memory stores", async () => {
    const db = new FakeDatabase(1);
    const blueprints = db.createObjectStore("blueprints");
    blueprints.put("original-blueprint", "scenario-key");
    const indexedDB = new FakeIndexedDB(db);
    const store = createPlaythroughStateStore({ indexedDB });
    await store.openDatabase();
    assert.equal(db.version, 7);
    assert.equal(db.objectStoreNames.contains("blueprints"), true);
    assert.equal(db.objectStoreNames.contains("playthroughStates"), true);
    assert.equal(db.stores.get("blueprints").values.get("scenario-key"), "original-blueprint");
    for (const index of ["byScope", "byBlueprint", "byUpdatedAt"]) {
        assert.equal(db.stores.get("playthroughStates").indexNames.contains(index), true);
    }
    for (const name of ["conversationMemories", "memoryErasureLedger", "conversationMemoryBackups"]) assert.equal(db.objectStoreNames.contains(name), true);
    await store.openDatabase();
    assert.equal(db.stores.get("blueprints").values.get("scenario-key"), "original-blueprint");
});

test("storage identity includes scope kind, stable owner and chat ID", () => {
    const a = resolvePlaythroughIdentity(characterContext("chat-a"));
    const b = resolvePlaythroughIdentity(characterContext("chat-b"));
    const group = resolvePlaythroughIdentity({ chatId: "chat-a", groupId: "group-1" });
    assert.equal(a.valid, true);
    assert.notEqual(a.storageKey, b.storageKey);
    assert.notEqual(a.storageKey, group.storageKey);
    assert.match(a.storageKey, /^ptstate:v1:character:/);
    assert.match(group.storageKey, /^ptstate:v1:group:/);
    assert.equal(resolvePlaythroughIdentity({ characterId: 0, characters: [] }).valid, false);
});

test("per-chat write queue serializes revisions and rejects stale writes", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createPlaythroughStateStore({ indexedDB, now: () => "2026-12-29T00:00:00.000Z" });
    const identity = resolvePlaythroughIdentity(characterContext("chat-queue"));
    const firstState = makeState(identity.chatId, "first");
    const secondState = makeState(identity.chatId, "second");
    const first = store.write(identity, { blueprintId: "shared-blueprint", state: firstState, expectedRevision: 0, expectedGeneration: 0 });
    const second = store.write(identity, { blueprintId: "shared-blueprint", state: secondState, expectedRevision: 1, expectedGeneration: 0 });
    const [one, two] = await Promise.all([first, second]);
    assert.equal(one.revision, 1);
    assert.equal(two.revision, 2);
    assert.deepEqual((await store.read(identity)).record.state, secondState);
    await assert.rejects(
        store.write(identity, { blueprintId: "shared-blueprint", state: firstState, expectedRevision: 1, expectedGeneration: 0 }),
        error => error.code === "revision-conflict"
    );
});

test("state-store abort signal cancels a write transaction before its durable put", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createPlaythroughStateStore({ indexedDB });
    await store.openDatabase();
    const identity = resolvePlaythroughIdentity(characterContext("chat-aborted-write"));
    const controller = new AbortController();
    const transaction = indexedDB.db.transaction.bind(indexedDB.db);
    indexedDB.db.transaction = (...args) => {
        const tx = transaction(...args);
        queueMicrotask(() => controller.abort(new Error("generation timed out during IndexedDB write")));
        return tx;
    };
    await assert.rejects(store.write(identity, {
        blueprintId: "shared-blueprint",
        state: makeState(identity.chatId, "must-not-commit"),
        expectedRevision: 0,
        expectedGeneration: 0,
        signal: controller.signal
    }), /generation timed out during IndexedDB write/);
    assert.equal(indexedDB.db.stores.get("playthroughStates").values.has(identity.storageKey), false);
});

test("failed quota write leaves the last committed state intact", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createPlaythroughStateStore({ indexedDB });
    const identity = resolvePlaythroughIdentity(characterContext("chat-quota"));
    await store.write(identity, { blueprintId: "shared-blueprint", state: makeState(identity.chatId, "committed"), expectedRevision: 0, expectedGeneration: 0 });
    indexedDB.db.failNextWrite = true;
    await assert.rejects(store.write(identity, {
        blueprintId: "shared-blueprint", state: makeState(identity.chatId, "uncommitted"), expectedRevision: 1, expectedGeneration: 0
    }));
    const read = await store.read(identity);
    assert.equal(read.record.revision, 1);
    assert.equal(read.record.state.currentScene, "committed");
});

test("two chats sharing one blueprint persist independent state records", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createPlaythroughStateStore({ indexedDB });
    const a = resolvePlaythroughIdentity(characterContext("chat-one"));
    const b = resolvePlaythroughIdentity(characterContext("chat-two"));
    await store.write(a, { blueprintId: "shared-blueprint", state: makeState(a.chatId, "A"), expectedRevision: 0, expectedGeneration: 0 });
    await store.write(b, { blueprintId: "shared-blueprint", state: makeState(b.chatId, "B"), expectedRevision: 0, expectedGeneration: 0 });
    assert.equal((await store.read(a)).record.state.currentScene, "A");
    assert.equal((await store.read(b)).record.state.currentScene, "B");
});

test("authoritative IndexedDB record wins over stale compatibility metadata", async () => {
    const context = characterContext("chat-authority");
    const current = createPlaythroughState(blueprint(), "chat-authority");
    current.currentScene = "IndexedDB current";
    const identity = resolvePlaythroughIdentity(context);
    const fakeStore = {
        async read() {
            return { status: "valid", record: {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
                scopeId: identity.scopeId, chatId: identity.chatId, blueprintId: current.blueprintId,
                revision: 4, generation: 2, state: current, rawRecovery: []
            } };
        }
    };
    context.chatMetadata.functionlabPlaythroughState = { ...createPlaythroughState(blueprint(), "chat-authority"), currentScene: "stale metadata" };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "loaded");
    assert.equal(loaded.state.currentScene, "IndexedDB current");
    assert.equal(context.chatMetadata.functionlabPlaythroughState.currentScene, "IndexedDB current");
});

test("generation bump prevents an older pending revision from restoring pre-reset state", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createPlaythroughStateStore({ indexedDB });
    const identity = resolvePlaythroughIdentity(characterContext("chat-generation"));
    await store.write(identity, { blueprintId: "shared-blueprint", state: makeState(identity.chatId, "before"), expectedRevision: 0, expectedGeneration: 0 });
    const reset = await store.write(identity, {
        blueprintId: "shared-blueprint", state: makeState(identity.chatId, "reset"),
        expectedRevision: 1, expectedGeneration: 0, incrementGeneration: true
    });
    assert.equal(reset.generation, 1);
    await assert.rejects(store.write(identity, {
        blueprintId: "shared-blueprint", state: makeState(identity.chatId, "stale"),
        expectedRevision: 1, expectedGeneration: 0
    }), error => error.code === "revision-conflict");
    assert.equal((await store.read(identity)).record.state.currentScene, "reset");
});

test("malformed first metadata wrapper does not hide a valid later wrapper and raw values survive migration", async () => {
    const context = characterContext("chat-metadata-migrate");
    const good = createPlaythroughState(blueprint(), "chat-metadata-migrate");
    good.currentScene = "valid later wrapper";
    const malformed = { schemaVersion: 1, chatId: "some-other-chat", discoveredIds: ["raw-preserved"] };
    context.chatMetadata.functionlabPlaythroughState = malformed;
    context.chatMetadata.playthroughState = good;
    let written;
    const identity = resolvePlaythroughIdentity(context);
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, proposal) {
            written = proposal;
            return {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
                scopeId: identity.scopeId, chatId: identity.chatId, blueprintId: proposal.blueprintId,
                revision: 1, generation: 0, state: structuredClone(proposal.state), rawRecovery: proposal.rawRecovery
            };
        }
    };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "migrated");
    assert.equal(loaded.state.currentScene, "valid later wrapper");
    assert.equal(written.rawRecovery.length, 2);
    assert.deepEqual(written.rawRecovery[0].raw, malformed);
    assert.deepEqual(context.chatMetadata.playthroughState, good);
});

test("conflicting equal-rank metadata candidates require recovery instead of first-wrapper wins", async () => {
    const context = characterContext("chat-metadata-conflict");
    const first = createPlaythroughState(blueprint(), "chat-metadata-conflict");
    const second = structuredClone(first);
    first.currentScene = "first";
    second.currentScene = "second";
    context.chatMetadata.functionlabPlaythroughState = first;
    context.chatMetadata.playthroughState = second;
    const fakeStore = { async read() { return { status: "missing", record: null }; } };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "metadata-conflict");
    assert.equal(loaded.state, null);
    assert.equal(loaded.recoverableRaw.length, 2);
});

test("new/duplicated chat with foreign chat metadata starts clean without copying state", async () => {
    const context = characterContext("chat-copy-target");
    context.chatMetadata.functionlabPlaythroughState = {
        chatId: "chat-original", revision: 1,
        state: { ...createPlaythroughState(blueprint(), "chat-original"), currentScene: "must not copy" }
    };
    let writeProposal;
    const identity = resolvePlaythroughIdentity(context);
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, proposal) {
            writeProposal = proposal;
            return {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
                scopeId: identity.scopeId, chatId: identity.chatId, blueprintId: proposal.blueprintId,
                revision: 1, generation: 0, state: structuredClone(proposal.state), rawRecovery: proposal.rawRecovery
            };
        }
    };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "initialized");
    assert.equal(loaded.state.currentScene, null);
    assert.equal(writeProposal.rawRecovery.length, 1);
    assert.equal(writeProposal.rawRecovery[0].raw.state.currentScene, "must not copy");
});

test("dynamic prompt source uses validated current-chat state and leaves blueprint immutable", () => {
    const source = blueprint();
    const before = structuredClone(source);
    const state = createPlaythroughState(source, "chat-prompt");
    state.currentScene = "The observatory";
    state.currentLocation = "North tower";
    state.activeCharacterIds = ["hero", "hidden-hero"];
    state.discoveredIds = ["secret"];
    const promptSource = buildDynamicPlaythroughPromptSource(source, state);
    assert.deepEqual(source, before);
    assert.equal(promptSource.activeCharacters.length, 1);
    assert.equal(promptSource.activeCharacters[0].id, "hero");
    assert.equal(JSON.stringify(promptSource.playthroughState).includes("hidden-hero"), false);
    assert.equal(promptSource.playthroughState.length, 1);
    const assembled = assemblePrompt(promptSource, {});
    const stateSection = assembled.sections.find(section => section.key === "playthroughState");
    const characterSection = assembled.sections.find(section => section.key === "activeCharacters");
    assert.match(stateSection.content, /The observatory/);
    assert.match(stateSection.content, /North tower/);
    assert.match(characterSection.content, /Hero/);
});

test("blueprint adapter opens the upgraded schema without omitting the playthrough store", async () => {
    const db = new FakeDatabase(1);
    const indexedDB = new FakeIndexedDB(db);
    const blueprints = createBlueprintStorage({ indexedDB });
    await blueprints.setItem("existing-blueprint", "preserve-me");
    assert.equal(db.version, 7);
    assert.equal(db.stores.get("blueprints").values.get("existing-blueprint"), "preserve-me");
    assert.equal(db.objectStoreNames.contains("playthroughStates"), true);
    assert.equal(db.stores.get("playthroughStates").indexNames.contains("byScope"), true);
});

test("blocked, unavailable and corrupt storage return explicit failure states", async () => {
    const identity = resolvePlaythroughIdentity(characterContext("chat-failure-states"));
    const unavailable = createPlaythroughStateStore({ indexedDB: null });
    assert.equal((await unavailable.read(identity)).status, "unavailable");
    const blockedDb = {
        open() {
            const request = new FakeRequest();
            queueMicrotask(() => request.onblocked?.());
            return request;
        }
    };
    const blocked = createPlaythroughStateStore({ indexedDB: blockedDb });
    assert.equal((await blocked.read(identity)).status, "blocked");
    const corruptDb = new FakeDatabase(2);
    corruptDb.createObjectStore("blueprints");
    corruptDb.createObjectStore("playthroughStates", { keyPath: "storageKey" });
    const corruptStore = createPlaythroughStateStore({ indexedDB: new FakeIndexedDB(corruptDb) });
    corruptDb.stores.get("playthroughStates").values.set(identity.storageKey, {
        storageKey: identity.storageKey, scopeKey: "character:wrong", scopeKind: "character",
        scopeId: "wrong", chatId: identity.chatId, blueprintId: "shared-blueprint", state: {}
    });
    const corrupt = await corruptStore.read(identity);
    assert.equal(corrupt.status, "corrupt");
    await assert.rejects(corruptStore.write(identity, {
        blueprintId: "shared-blueprint", state: createPlaythroughState(blueprint(), identity.chatId),
        expectedRevision: 0, expectedGeneration: 0
    }), error => error.code === "corrupt-record");
    assert.equal((await corruptStore.read(identity)).status, "corrupt");
});

test("runtime snapshot, reset and restore increment generation and preserve recovery", async () => {
    const context = characterContext("chat-reset-restore");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    let record = null;
    const fakeStore = {
        async read() { return record ? { status: "valid", record: structuredClone(record) } : { status: "missing", record: null }; },
        async write(_identity, proposal) {
            record = {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
                scopeId: identity.scopeId, chatId: identity.chatId, blueprintId: proposal.blueprintId,
                revision: (record?.revision || 0) + 1,
                generation: proposal.incrementGeneration ? (record?.generation || 0) + 1 : (record?.generation || 0),
                state: structuredClone(proposal.state), rawRecovery: structuredClone(proposal.rawRecovery || [])
            };
            return structuredClone(record);
        }
    };
    await loadChatState(context, source, { store: fakeStore });
    const state = (await import("../playthrough-runtime.js")).readChatState(context);
    state.currentStoryDate = "2042-04-05";
    const snapshot = await createChatSnapshot(context, "before reset", "2042-04-05T00:00:00.000Z", { store: fakeStore });
    assert.equal(record.generation, 0);
    const reset = await resetChatState(context, { confirm: true, store: fakeStore });
    assert.equal(reset.state.currentStoryDate, null);
    assert.equal(record.generation, 1);
    const restored = await restoreChatSnapshot(context, snapshot.id, { store: fakeStore });
    assert.equal(restored.state.currentStoryDate, "2042-04-05");
    assert.equal(record.generation, 2);
    assert.ok(record.rawRecovery.length >= 3);
});

test("incomplete legacy schema-v1 metadata migrates while preserving its original raw value", async () => {
    const context = characterContext("chat-legacy-v1");
    const raw = {
        schemaVersion: 1, chatId: "chat-legacy-v1", blueprintId: "shared-blueprint",
        sourceFingerprint: "sha256:shared", storyDate: "2044-02-03", activeVariants: ["variant-1"],
        discoveredIds: ["secret"]
    };
    context.chatMetadata.functionlabPlaythroughState = raw;
    const identity = resolvePlaythroughIdentity(context);
    let proposal;
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, value) {
            proposal = value;
            return { ...identity, blueprintId: value.blueprintId, revision: 1, generation: 0,
                state: structuredClone(value.state), rawRecovery: value.rawRecovery };
        }
    };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "migrated");
    assert.equal(loaded.state.currentStoryDate, "2044-02-03");
    assert.deepEqual(loaded.state.stateOverlay.activeVariantIds, ["variant-1"]);
    assert.deepEqual(loaded.state.discoveredIds, ["secret"]);
    assert.equal(context.chatMetadata.functionlabPlaythroughState.currentStoryDate, "2044-02-03");
    assert.deepEqual(proposal.rawRecovery[0].raw, raw);
});

test("valid metadata remains read-only when IndexedDB is unavailable", async () => {
    const context = characterContext("chat-readonly");
    const raw = createPlaythroughState(blueprint(), "chat-readonly");
    raw.currentScene = "metadata fallback";
    context.chatMetadata.functionlabPlaythroughState = raw;
    const loaded = await loadChatState(context, blueprint(), {
        store: { async read() { return { status: "unavailable", error: "IndexedDB disabled" }; } }
    });
    assert.equal(loaded.status, "storage-unavailable-readonly");
    assert.equal(loaded.state.currentScene, "metadata fallback");
});

test("higher generation metadata supersedes a stale wrapper with a larger revision", async () => {
    const context = characterContext("chat-generation-priority");
    const older = createPlaythroughState(blueprint(), "chat-generation-priority");
    older.currentScene = "pre-reset";
    older.revision = 10;
    older.generation = 0;
    const newer = createPlaythroughState(blueprint(), "chat-generation-priority");
    newer.currentScene = "post-reset";
    const identity = resolvePlaythroughIdentity(context);
    let written;
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, proposal) {
            written = proposal;
            return { ...identity, schemaVersion: 1, blueprintId: proposal.blueprintId,
                revision: 1, generation: 1, state: structuredClone(proposal.state),
                rawRecovery: proposal.rawRecovery, updatedAt: "now" };
        }
    };
    context.chatMetadata.functionlabPlaythroughState = older;
    context.chatMetadata.playthroughState = { revision: 2, generation: 1, state: newer };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.state.currentScene, "post-reset");
    assert.equal(written.state.currentScene, "post-reset");
});

test("null metadata wrapper is retained while a later valid wrapper is migrated", async () => {
    const context = characterContext("chat-null-wrapper");
    const valid = createPlaythroughState(blueprint(), "chat-null-wrapper");
    valid.currentScene = "surviving wrapper";
    context.chatMetadata.functionlabPlaythroughState = null;
    context.chatMetadata.playthroughState = valid;
    const identity = resolvePlaythroughIdentity(context);
    let proposal;
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, value) {
            proposal = value;
            return { ...identity, schemaVersion: 1, blueprintId: value.blueprintId, revision: 1, generation: 0,
                state: structuredClone(value.state), rawRecovery: value.rawRecovery, updatedAt: "now" };
        }
    };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.state.currentScene, "surviving wrapper");
    assert.equal(proposal.rawRecovery.length, 2);
    assert.equal(proposal.rawRecovery[0].raw, null);
});

test("a null-only legacy wrapper is treated as empty state but retained for recovery", async () => {
    const context = characterContext("chat-null-only");
    context.chatMetadata.functionlabPlaythroughState = null;
    const identity = resolvePlaythroughIdentity(context);
    let proposal;
    const fakeStore = {
        async read() { return { status: "missing", record: null }; },
        async write(_identity, value) {
            proposal = value;
            return { ...identity, schemaVersion: 1, blueprintId: value.blueprintId, revision: 1, generation: 0,
                state: structuredClone(value.state), rawRecovery: value.rawRecovery, updatedAt: "now" };
        }
    };
    const loaded = await loadChatState(context, blueprint(), { store: fakeStore });
    assert.equal(loaded.status, "initialized");
    assert.equal(loaded.state.currentScene, null);
    assert.equal(proposal.rawRecovery[0].raw, null);
});


test("runtime aborts a pending generation-owned playthrough save before durable publication", async () => {
    const context = characterContext("runtime-aborted-generation-save");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });
    const live = readChatState(context);
    live.currentScene = "uncommitted generation mutation";
    const gate = controlled.delayNext(identity);
    const controller = new AbortController();
    const pending = persistChatState(context, { store: controlled.store, signal: controller.signal });
    await gate.started.promise;
    controller.abort(new Error("generation invocation timed out"));
    gate.release.resolve();
    await assert.rejects(pending, /generation invocation timed out/);
    const stored = await controlled.durableStore.read(identity);
    assert.equal(stored.record.revision, 1);
    assert.notEqual(stored.record.state.currentScene, "uncommitted generation mutation");
    assert.notEqual(readChatState(context).currentScene, "uncommitted generation mutation");
});

test("runtime serializes concurrent state captures and rebases each commit revision", async () => {
    const context = characterContext("runtime-concurrent-updates");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    const live = readChatState(context);
    live.currentScene = "first mutation";
    const gate = controlled.delayNext(identity);
    const first = persistChatState(context, { store: controlled.store });
    await gate.started.promise;

    live.currentScene = "second mutation";
    live.currentLocation = "North tower";
    const second = persistChatState(context, { store: controlled.store });
    gate.release.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    const stored = await controlled.durableStore.read(identity);
    assert.equal(firstResult.revision, 2);
    assert.equal(secondResult.revision, 3);
    assert.equal(stored.record.revision, 3);
    assert.equal(stored.record.generation, 0);
    assert.equal(stored.record.state.currentScene, "second mutation");
    assert.equal(stored.record.state.currentLocation, "North tower");
    assert.equal(readChatState(context).currentScene, "second mutation");
    assert.equal(getPlaythroughSessionStatus(context).revision, 3);
});

test("runtime reset supersedes a pending ordinary save and commits a newer generation", async () => {
    const context = characterContext("runtime-reset-pending");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    const live = readChatState(context);
    live.currentScene = "pending ordinary mutation";
    const gate = controlled.delayNext(identity);
    const pendingSave = persistChatState(context, { store: controlled.store });
    await gate.started.promise;

    live.currentScene = "queued stale mutation";
    const queuedSave = persistChatState(context, { store: controlled.store });
    const resetPromise = resetChatState(context, { confirm: true, store: controlled.store });
    gate.release.resolve();
    const [saveResult, queuedResult, resetResult] = await Promise.all([pendingSave, queuedSave, resetPromise]);

    const stored = await controlled.durableStore.read(identity);
    assert.equal(saveResult.revision, 2);
    assert.equal(queuedResult.superseded, true);
    assert.equal(resetResult.revision, 3);
    assert.equal(resetResult.generation, 1);
    assert.equal(stored.record.revision, 3);
    assert.equal(stored.record.generation, 1);
    assert.equal(stored.record.state.currentScene, null);
    assert.equal(stored.record.state.snapshots.length, 1);
    assert.equal(readChatState(context).currentScene, null);
    assert.equal(getPlaythroughSessionStatus(context).revision, 3);
    assert.equal(getPlaythroughSessionStatus(context).generation, 1);
});

test("runtime restore supersedes a pending save and restores the selected snapshot", async () => {
    const context = characterContext("runtime-restore-pending");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    const live = readChatState(context);
    live.currentStoryDate = "2042-04-05";
    const snapshot = await createChatSnapshot(context, "restore target", "2042-04-05T00:00:00.000Z", { store: controlled.store });
    assert.equal(getPlaythroughSessionStatus(context).revision, 2);
    assert.equal(getPlaythroughSessionStatus(context).generation, 0);

    live.currentStoryDate = "2043-09-10";
    live.currentScene = "uncommitted before restore";
    const gate = controlled.delayNext(identity);
    const pendingSave = persistChatState(context, { store: controlled.store });
    await gate.started.promise;

    const restorePromise = restoreChatSnapshot(context, snapshot.id, { store: controlled.store });
    gate.release.resolve();
    const [saveResult, restored] = await Promise.all([pendingSave, restorePromise]);

    const stored = await controlled.durableStore.read(identity);
    assert.equal(saveResult.revision, 3);
    assert.equal(restored.revision, 4);
    assert.equal(restored.generation, 1);
    assert.equal(stored.record.revision, 4);
    assert.equal(stored.record.generation, 1);
    assert.equal(stored.record.state.currentStoryDate, "2042-04-05");
    assert.equal(stored.record.state.currentScene, null);
    assert.equal(readChatState(context).currentStoryDate, "2042-04-05");
    assert.equal(readChatState(context).currentScene, null);
});

test("runtime queues are independent across chats sharing one blueprint", async () => {
    const source = blueprint();
    const aContext = characterContext("runtime-independent-a");
    const bContext = characterContext("runtime-independent-b");
    const aIdentity = resolvePlaythroughIdentity(aContext);
    const bIdentity = resolvePlaythroughIdentity(bContext);
    const controlled = createControlledRuntimeStore();
    await loadChatState(aContext, source, { store: controlled.store });
    await loadChatState(bContext, source, { store: controlled.store });

    readChatState(aContext).currentScene = "chat A pending";
    const gateA = controlled.delayNext(aIdentity);
    const pendingA = persistChatState(aContext, { store: controlled.store });
    await gateA.started.promise;

    readChatState(bContext).currentScene = "chat B independent";
    const resultB = await persistChatState(bContext, { store: controlled.store });
    const storedBWhileAIsPending = await controlled.durableStore.read(bIdentity);
    assert.equal(resultB.revision, 2);
    assert.equal(storedBWhileAIsPending.record.revision, 2);
    assert.equal(storedBWhileAIsPending.record.state.currentScene, "chat B independent");

    gateA.release.resolve();
    const resultA = await pendingA;
    const storedA = await controlled.durableStore.read(aIdentity);
    assert.equal(resultA.revision, 2);
    assert.equal(storedA.record.revision, 2);
    assert.equal(storedA.record.state.currentScene, "chat A pending");
    assert.equal((await controlled.durableStore.read(bIdentity)).record.state.currentScene, "chat B independent");
});

test("failed runtime persistence restores only the last committed state", async () => {
    const context = characterContext("runtime-failed-save");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    readChatState(context).currentScene = "committed scene";
    await persistChatState(context, { store: controlled.store });
    const committed = await controlled.durableStore.read(identity);
    assert.equal(committed.record.revision, 2);

    readChatState(context).currentScene = "must not survive failure";
    const gate = controlled.delayNext(identity);
    const failed = persistChatState(context, { store: controlled.store });
    await gate.started.promise;
    gate.release.reject(Object.assign(new Error("controlled quota failure"), { name: "QuotaExceededError" }));
    await assert.rejects(failed, /controlled quota failure/);

    const after = await controlled.durableStore.read(identity);
    assert.equal(after.record.revision, 2);
    assert.equal(after.record.generation, 0);
    assert.equal(after.record.state.currentScene, "committed scene");
    assert.equal(readChatState(context).currentScene, "committed scene");
    assert.equal(getPlaythroughSessionStatus(context).revision, 2);
});

test("a failed earlier save cannot roll back a newer queued runtime mutation", async () => {
    const context = characterContext("runtime-failed-before-newer");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    const live = readChatState(context);
    live.currentScene = "first failing mutation";
    const gate = controlled.delayNext(identity);
    const first = persistChatState(context, { store: controlled.store });
    await gate.started.promise;

    live.currentScene = "newer queued mutation";
    const second = persistChatState(context, { store: controlled.store });
    gate.release.reject(new Error("controlled first-write failure"));
    await assert.rejects(first, /controlled first-write failure/);
    const secondResult = await second;

    const stored = await controlled.durableStore.read(identity);
    assert.equal(secondResult.revision, 2);
    assert.equal(stored.record.revision, 2);
    assert.equal(stored.record.generation, 0);
    assert.equal(stored.record.state.currentScene, "newer queued mutation");
    assert.equal(readChatState(context).currentScene, "newer queued mutation");
});

test("failed runtime reset retains the last committed state and generation", async () => {
    const context = characterContext("runtime-failed-reset");
    const source = blueprint();
    const identity = resolvePlaythroughIdentity(context);
    const controlled = createControlledRuntimeStore();
    await loadChatState(context, source, { store: controlled.store });

    readChatState(context).currentScene = "last committed scene";
    await persistChatState(context, { store: controlled.store });
    const before = await controlled.durableStore.read(identity);
    assert.equal(before.record.revision, 2);
    assert.equal(before.record.generation, 0);

    readChatState(context).currentScene = "uncommitted edit before reset";
    const gate = controlled.delayNext(identity);
    const failedReset = resetChatState(context, { confirm: true, store: controlled.store });
    await gate.started.promise;
    gate.release.reject(new Error("controlled reset write failure"));
    await assert.rejects(failedReset, /controlled reset write failure/);

    const after = await controlled.durableStore.read(identity);
    assert.equal(after.record.revision, 2);
    assert.equal(after.record.generation, 0);
    assert.equal(after.record.state.currentScene, "last committed scene");
    assert.equal(readChatState(context).currentScene, "last committed scene");
    assert.equal(getPlaythroughSessionStatus(context).revision, 2);
    assert.equal(getPlaythroughSessionStatus(context).generation, 0);
});

