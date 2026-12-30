import test from "node:test";
import assert from "node:assert/strict";
import { createConversationMemoryRuntime } from "../conversation-memory-runtime.js";
import {
    resolveConversationMemoryIdentity, createEmptyConversationMemory, collectConversationSources
} from "../conversation-memory.js";

class EventHub {
    constructor() { this.listeners = new Map(); }
    on(name, handler) {
        const list = this.listeners.get(name) || [];
        list.push(handler); this.listeners.set(name, list);
    }
    off(name, handler) {
        this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== handler));
    }
    emit(name, ...args) {
        for (const handler of [...(this.listeners.get(name) || [])]) handler(...args);
    }
}

function createMemoryStore() {
    const records = new Map();
    let writes = 0;
    return {
        get writes() { return writes; },
        async read(identity) {
            const record = records.get(identity.storageKey);
            return record ? { status: "valid", record: structuredClone(record) } : { status: "missing", record: null };
        },
        async write(identity, memory, expectedRevision) {
            const current = records.get(identity.storageKey);
            const revision = current?.revision || 0;
            if (revision !== expectedRevision) throw Object.assign(new Error("revision conflict"), { code: "revision-conflict" });
            const record = {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey,
                scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                chatId: identity.chatId, branchId: identity.branchId,
                schemaVersion: 1, revision: revision + 1,
                memory: structuredClone(memory), updatedAt: "2026-12-29T00:00:00.000Z"
            };
            records.set(identity.storageKey, record); writes++;
            return structuredClone(record);
        },
        seed(identity, memory) {
            records.set(identity.storageKey, {
                storageKey: identity.storageKey, scopeKey: identity.scopeKey,
                scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                chatId: identity.chatId, branchId: identity.branchId,
                schemaVersion: 1, revision: 1, memory: structuredClone(memory), updatedAt: "seed"
            });
        },
        records
    };
}

const makeContext = (chatId, chat, options = {}) => ({
    chatId, characterId: 0, characters: [{ avatar: "hero.png" }],
    chatMetadata: { integrity: options.integrity || "branch-" + chatId },
    chat, eventSource: options.eventSource || new EventHub(), event_types: options.eventTypes || {}, eventTypes: options.eventTypes || {},
    saveCount: 0,
    async saveChat() {
        this.saveCount++;
        if (options.failSave) throw new Error("save failed");
    }
});
const ref = (messageId, sourceHash, identity) => ({
    messageId, sourceHash, chatId: identity.chatId, branchId: identity.branchId
});

test("startup assigns provenance, persists it through host saveChat, and records pending source generation", async () => {
    const chat = [{ mes: "A promise was made.", is_user: true }];
    const context = makeContext("runtime-start", chat);
    const store = createMemoryStore();
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, now: () => "now" });
    assert.equal(runtime.start().status, "started");
    await runtime.flush();
    const id = chat[0].extra.fictionlabMemorySourceId;
    assert.ok(id);
    assert.equal(context.saveCount, 1);
    const identity = resolveConversationMemoryIdentity(context);
    const record = store.records.get(identity.storageKey);
    assert.equal(record.revision, 1);
    assert.equal(record.memory.pendingGeneration.status, "pending");
    assert.equal(record.memory.sourceFingerprint.length, 64);
});

test("runtime subscribes through SillyTavern's event_types mapping", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Mapped event.", is_user: true }];
    const eventTypes = { MESSAGE_SENT: "st-message-sent" };
    const context = makeContext("runtime-event-map", chat, { eventSource: hub, eventTypes });
    const store = createMemoryStore();
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    const before = store.writes;
    chat.push({ mes: "Second message.", is_user: true });
    hub.emit("st-message-sent");
    await runtime.flush();
    assert.equal(store.writes, before + 1);
    assert.ok(chat[1].extra.fictionlabMemorySourceId);
});

test("duplicate lifecycle events do not create duplicate memory writes for unchanged sources", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "A new event.", is_user: true }];
    const context = makeContext("runtime-dedupe", chat, { eventSource: hub });
    const store = createMemoryStore();
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    const writes = store.writes;
    hub.emit("MESSAGE_SENT", 0);
    hub.emit("MESSAGE_UPDATED", 0);
    hub.emit("MESSAGE_RECEIVED", 0);
    await runtime.flush();
    assert.equal(store.writes, writes);
    assert.equal(context.saveCount, 1);
});

test("sole-source deletion invalidates its claim and dependent summary in persisted memory", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "A secret event.", is_user: true, extra: { fictionlabMemorySourceId: "source-1" } }];
    const context = makeContext("runtime-delete", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-1", kind: "event", text: "A secret event happened.", supportGroups: [[ref("source-1", before.sources[0].sourceHash, identity)]] });
    memory.summaries.push({ id: "scene-1", kind: "scene", claimIds: ["claim-1"] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat.splice(0, 1);
    hub.emit("MESSAGE_DELETED", 0);
    await runtime.flush();
    const saved = store.records.get(identity.storageKey);
    assert.deepEqual(saved.memory.claims, []);
    assert.deepEqual(saved.memory.summaries, []);
    assert.equal(saved.memory.pendingGeneration, null);
});

test("alternate surviving evidence keeps a claim after one supporting source is deleted", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: "Evidence one.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } },
        { mes: "Evidence two.", is_user: true, extra: { fictionlabMemorySourceId: "m2" } }
    ];
    const context = makeContext("runtime-partial", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const collected = await collectConversationSources(chat, identity, context);
    const hashes = new Map(collected.sources.map(source => [source.messageId, source.sourceHash]));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim", kind: "decision", text: "They agreed.", supportGroups: [[ref("m1", hashes.get("m1"), identity)], [ref("m2", hashes.get("m2"), identity)]] });
    memory.summaries.push({ id: "chapter", kind: "chapter", claimIds: ["claim"] });
    memory.sourceFingerprint = collected.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat.splice(0, 1);
    hub.emit("MESSAGE_DELETED", 1);
    await runtime.flush();
    const saved = store.records.get(identity.storageKey);
    assert.equal(saved.memory.claims.length, 1);
    assert.deepEqual(saved.memory.claims[0].supportGroups, [[ref("m2", hashes.get("m2"), identity)]]);
});

test("message editing changes source revision and invalidates unsupported claim", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "We will travel.", is_user: true, extra: { fictionlabMemorySourceId: "edit-id" } }];
    const context = makeContext("runtime-edit", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "travel", kind: "promise", text: "They promised to travel.", supportGroups: [[ref("edit-id", before.sources[0].sourceHash, identity)]] });
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["travel"] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat[0].mes = "We will stay home.";
    hub.emit("MESSAGE_EDITED", 0);
    await runtime.flush();
    assert.deepEqual(store.records.get(identity.storageKey).memory.claims, []);
});

test("opt-in preserve-memory policy retains deleted-source claim with preserved marker", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Keep this memory.", is_user: true, extra: { fictionlabMemorySourceId: "keep-id" } }];
    const context = makeContext("runtime-preserve", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "keep", kind: "fact", text: "Retained memory.", supportGroups: [[ref("keep-id", before.sources[0].sourceHash, identity)]] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({
        getContext: () => context, store, getPreserveDeleted: () => true
    });
    runtime.start();
    await runtime.flush();
    chat.splice(0, 1);
    hub.emit("MESSAGE_DELETED", 0);
    await runtime.flush();
    const saved = store.records.get(identity.storageKey);
    assert.equal(saved.memory.claims[0].preserved, true);
});

test("chat switch prevents a queued reconciliation from writing into the next chat", async () => {
    const hub = new EventHub();
    const first = makeContext("runtime-a", [{ mes: "A" }], { eventSource: hub });
    const second = makeContext("runtime-b", [{ mes: "B" }], { eventSource: hub });
    let active = first;
    const store = createMemoryStore();
    const runtime = createConversationMemoryRuntime({ getContext: () => active, store });
    runtime.start();
    active = second;
    hub.emit("CHAT_CHANGED");
    await runtime.flush();
    const a = resolveConversationMemoryIdentity(first);
    const b = resolveConversationMemoryIdentity(second);
    assert.equal(store.records.has(a.storageKey), false);
    assert.equal(store.records.has(b.storageKey), true);
});

test("same-chat truncation is reconciled on CHAT_CHANGED without relying on message indexes", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: "Surviving.", is_user: true, extra: { fictionlabMemorySourceId: "survive" } },
        { mes: "Truncated.", is_user: true, extra: { fictionlabMemorySourceId: "truncate" } }
    ];
    const context = makeContext("runtime-truncate", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const second = before.sources.find(source => source.messageId === "truncate");
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "truncated-claim", kind: "event", text: "This event is removed by truncation.", supportGroups: [[ref("truncate", second.sourceHash, identity)]] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat.splice(1, 1);
    hub.emit("CHAT_CHANGED");
    await runtime.flush();
    assert.deepEqual(store.records.get(identity.storageKey).memory.claims, []);
});

test("swiping to a changed variant invalidates claims attached to the previous message revision", async () => {
    const hub = new EventHub();
    const chat = [{
        mes: "Original swipe.", is_user: false, name: "Hero", swipe_id: 0,
        swipes: ["Original swipe.", "Changed swipe."],
        swipe_info: [{ extra: { fictionlabMemorySourceId: "swipe-source" } }, { extra: { fictionlabMemorySourceId: "swipe-source" } }],
        extra: { fictionlabMemorySourceId: "swipe-source" }
    }];
    const context = makeContext("runtime-swipe", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "old-swipe", kind: "fact", text: "The old swipe is no longer active.", supportGroups: [[ref("swipe-source", before.sources[0].sourceHash, identity)]] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat[0].swipe_id = 1;
    chat[0].mes = "Changed swipe.";
    hub.emit("MESSAGE_SWIPED", 0);
    await runtime.flush();
    assert.deepEqual(store.records.get(identity.storageKey).memory.claims, []);
});

test("failed source-message save leaves the last committed memory untouched", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Durable event.", is_user: true, extra: { fictionlabMemorySourceId: "durable-id" } }];
    const context = makeContext("runtime-delete-save-fail", chat, { eventSource: hub, failSave: true });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const before = await collectConversationSources(chat, identity, context);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "durable-claim", kind: "event", text: "This remains until deletion is saved.", supportGroups: [[ref("durable-id", before.sources[0].sourceHash, identity)]] });
    memory.sourceFingerprint = before.sourceFingerprint;
    store.seed(identity, memory);
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    const committed = structuredClone(store.records.get(identity.storageKey));
    chat.splice(0, 1);
    hub.emit("MESSAGE_DELETED", 0);
    await runtime.flush();
    assert.deepEqual(store.records.get(identity.storageKey), committed);
});

test("failed host chat save prevents memory provenance from being committed", async () => {
    const context = makeContext("runtime-save-fail", [{ mes: "No durable source ID." }], { failSave: true });
    const store = createMemoryStore();
    const errors = [];
    const runtime = createConversationMemoryRuntime({
        getContext: () => context, store, onError: error => errors.push(error)
    });
    runtime.start();
    await runtime.flush();
    const identity = resolveConversationMemoryIdentity(context);
    assert.equal(store.records.has(identity.storageKey), false);
    assert.equal(errors.length, 1);
});

test("lifecycle persists source provenance before durable extraction enqueue and deduplicates event storms", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "A durable promise was made.", is_user: true }];
    const context = makeContext("runtime-job-schedule", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createMemoryStore();
    const queued = new Map();
    const recoveryCalls = [];
    const jobs = {
        async invalidate(_identity, fingerprint) {
            for (const [key, job] of queued) if (job.sourceFingerprint !== fingerprint) queued.delete(key);
            return { status: "invalidated", invalidated: 0 };
        },
        async enqueue(_identity, job) {
            assert.equal(context.saveCount, 1, "source provenance must be saved before enqueue");
            assert.ok(chat[0].extra.fictionlabMemorySourceId, "stable message provenance must exist before enqueue");
            const committed = store.records.get(identity.storageKey);
            assert.ok(committed, "memory reconciliation must be durably written before enqueue");
            assert.equal(committed.memory.sourceFingerprint, job.sourceFingerprint);
            const key = JSON.stringify([identity.storageKey, job.kind, job.pipelineVersion, job.sourceFingerprint]);
            if (queued.has(key)) return { status: "deduplicated", job: queued.get(key) };
            const record = { ...job, status: "pending" };
            queued.set(key, record);
            return { status: "queued", job: record };
        }
    };
    const worker = {
        activate: current => { recoveryCalls.push(current.storageKey); },
        cancelObsolete() {},
        wake: current => { recoveryCalls.push("wake:" + current.storageKey); }
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    assert.equal(queued.size, 1);
    assert.equal([...queued.values()][0].status, "pending");
    hub.emit("MESSAGE_SENT");
    hub.emit("MESSAGE_UPDATED");
    hub.emit("MESSAGE_RECEIVED");
    await runtime.flush();
    assert.equal(queued.size, 1, "repeated lifecycle events must deduplicate the durable job");
    assert.ok(recoveryCalls.some(value => value === "wake:" + identity.storageKey));
});


test("lifecycle reconciliation does not await a stalled extraction worker", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-worker-independent", [{ mes: "A durable promise was made.", is_user: true }], { eventSource: hub });
    const store = createMemoryStore();
    const worker = {
        activate: () => new Promise(() => {}),
        wake: () => new Promise(() => {}),
        cancelObsolete() {}
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, worker });
    runtime.start();
    await Promise.race([
        runtime.flush(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("lifecycle waited for worker")), 250))
    ]);
    assert.equal(store.records.size, 1);
});

