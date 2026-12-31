import test from "node:test";
import { indexedDB } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import assert from "node:assert/strict";
import { createConversationMemoryRuntime } from "../conversation-memory-runtime.js";
import { createEmptyDialoguePlane, classifyDialogueUnit } from "../conversation-memory-dialogue.js";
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
    characters: options.characters || [{ avatar: "hero.png" }],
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


test("production lifecycle automatically classifies, persists, reclassifies callbacks, excludes routine turns and is idempotent", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: '[Mara]: "You can use the blue door."', name: "Host author is not Mara", is_user: false,
            extra: { fictionlabMemorySourceId: "dialogue-source-1" } },
        { mes: "Okay.", name: "Host author", is_user: true,
            extra: { fictionlabMemorySourceId: "routine-source" } },
        { mes: '"Okay."', name: "Host author", is_user: true,
            extra: { fictionlabMemorySourceId: "quoted-routine-source" } }
    ];
    const context = makeContext("runtime-dialogue-integration", chat, {
        eventSource: hub,
        characters: [
            { avatar: "mara.png", name: "Mara", aliases: ["M"] },
            { avatar: "tobin.png", name: "Tobin", aliases: ["T"] }
        ]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB, maxBackups: 2,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    let saved = await store.read(identity);
    assert.equal(saved.status, "valid");
    let entries = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.equal(entries.length, 1, "routine turn is excluded");
    assert.equal(entries[0].source.speakerLabel, "Mara");
    assert.equal(entries[0].source.speakerIdentityStatus, "known");
    assert.equal(entries[0].source.speakerCharacterId, "character:mara.png");
    assert.equal(entries[0].tier, "contextual");

    chat.push({
        mes: "Remember when you said 'You can use the blue door,' Mara asked.",
        name: "Different host author", is_user: false,
        extra: { fictionlabMemorySourceId: "dialogue-callback-1" }
    });
    hub.emit("MESSAGE_RECEIVED");
    await runtime.flush();
    saved = await store.read(identity);
    entries = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    const original = entries.find(item => item.source.messageId === "dialogue-source-1");
    assert.equal(original.tier, "high", "later candidate-specific callback is automatically reclassified");
    assert.ok(original.classification.matchedRuleIds.includes("high.later-callback"));
    assert.equal(original.source.speakerCharacterId, "character:mara.png");

    const revision = saved.record.revision;
    hub.emit("MESSAGE_UPDATED");
    hub.emit("MESSAGE_RECEIVED");
    await runtime.flush();
    saved = await store.read(identity);
    assert.equal(saved.record.revision, revision, "duplicate lifecycle events are idempotent");

    chat.pop();
    hub.emit("MESSAGE_DELETED"); await runtime.flush();
    saved = await store.read(identity);
    entries = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    const afterCallbackRemoval = entries.find(item => item.source.messageId === "dialogue-source-1");
    assert.equal(afterCallbackRemoval.tier, "contextual", "deleting callback source removes its promotion");
    assert.equal(afterCallbackRemoval.classification.matchedRuleIds.includes("high.later-callback"), false);
    const revisionAfterDelete = saved.record.revision;
    runtime.stop();

    const restartedStore = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const restartedRuntime = createConversationMemoryRuntime({ getContext: () => context, store: restartedStore });
    restartedRuntime.start(); await restartedRuntime.flush();
    const reloaded = await restartedStore.read(identity);
    assert.equal(reloaded.record.revision, revisionAfterDelete, "restart reload is idempotent and durable");
    restartedRuntime.stop();
});


test("production lifecycle atomically publishes a supported multi-speaker dialogue group", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: '[Mara]: "I promise I will protect the witness."', is_user: false,
            extra: { fictionlabMemorySourceId: "group-mara" } },
        { mes: '[Tobin]: "I will return the key."', is_user: false,
            extra: { fictionlabMemorySourceId: "group-tobin" } }
    ];
    const context = makeContext("runtime-dialogue-group", chat, {
        eventSource: hub,
        characters: [
            { avatar: "mara-group.png", name: "Mara" },
            { avatar: "tobin-group.png", name: "Tobin" }
        ]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    const saved = await store.read(identity);
    assert.equal(saved.status, "valid");
    const entries = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.equal(entries.length, 2);
    assert.equal(new Set(entries.map(item => item.group?.groupId)).size, 1);
    assert.ok(entries.every(item => item.group?.memberCount === 2));
    assert.deepEqual(entries.map(item => item.source.speakerCharacterId).sort(), [
        "character:mara-group.png", "character:tobin-group.png"
    ].sort());

    chat.push({
        mes: "Remember when you said 'I will return the key,' Tobin asked.",
        is_user: false, extra: { fictionlabMemorySourceId: "group-callback" }
    });
    hub.emit("MESSAGE_RECEIVED");
    await runtime.flush();
    const afterCallback = await store.read(identity);
    const grouped = [...afterCallback.record.memory.dialoguePlane.candidates, ...afterCallback.record.memory.dialoguePlane.archive]
        .filter(item => item.group?.groupId === entries[0].group.groupId);
    assert.equal(grouped.length, 2, "group remains complete after callback reclassification");
    const tobin = grouped.find(item => item.source.messageId === "group-tobin");
    assert.equal(tobin.tier, "high", "grouped candidate callback is reclassified automatically");

    chat.pop();
    hub.emit("MESSAGE_DELETED"); await runtime.flush();
    const afterRemoval = await store.read(identity);
    const remainingGroup = [...afterRemoval.record.memory.dialoguePlane.candidates, ...afterRemoval.record.memory.dialoguePlane.archive]
        .filter(item => item.group?.groupId === entries[0].group.groupId);
    assert.equal(remainingGroup.length, 2, "group remains atomic after callback evidence is deleted");
    assert.equal(remainingGroup.find(item => item.source.messageId === "group-tobin").tier, "contextual");
    runtime.stop();
});

test("production lifecycle rejects a callback attributed to a different trusted character", async () => {
    const hub = new EventHub();
    const chat = [{
        mes: '[Mara]: "You can use the blue door."', is_user: false,
        extra: { fictionlabMemorySourceId: "wrong-speaker-source" }
    }];
    const context = makeContext("runtime-dialogue-wrong-speaker", chat, {
        eventSource: hub,
        characters: [
            { avatar: "mara.png", name: "Mara" },
            { avatar: "tobin.png", name: "Tobin" }
        ]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    chat.push({
        mes: "Remember when you said 'You can use the blue door,' Tobin asked.",
        is_user: false, extra: { fictionlabMemorySourceId: "wrong-speaker-callback" }
    });
    hub.emit("MESSAGE_RECEIVED");
    await runtime.flush();
    const saved = await store.read(identity);
    const original = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive]
        .find(item => item.source.messageId === "wrong-speaker-source");
    assert.equal(original.tier, "contextual");
    assert.equal(original.classification.matchedRuleIds.includes("high.later-callback"), false);
    runtime.stop();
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


test("dialogue candidate matching remains location-specific when identical wording appears twice", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: '[Mara]: "You can use the blue door."', is_user: false, extra: { fictionlabMemorySourceId: "same-mara" } },
        { mes: "Okay.", is_user: true, extra: { fictionlabMemorySourceId: "same-gap-1" } },
        { mes: '[Tobin]: "You can use the blue door."', is_user: false, extra: { fictionlabMemorySourceId: "same-tobin" } },
        { mes: "Okay.", is_user: true, extra: { fictionlabMemorySourceId: "same-gap-2" } }
    ];
    const context = makeContext("runtime-dialogue-identical-phrases", chat, {
        eventSource: hub,
        characters: [{ avatar: "mara-same.png", name: "Mara" }, { avatar: "tobin-same.png", name: "Tobin" }]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    chat.push({
        mes: "Remember when you said 'You can use the blue door,' Mara asked.",
        is_user: false, extra: { fictionlabMemorySourceId: "same-callback" }
    });
    hub.emit("MESSAGE_RECEIVED"); await runtime.flush();
    const saved = await store.read(identity);
    const entries = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    const mara = entries.find(item => item.source.messageId === "same-mara");
    const tobin = entries.find(item => item.source.messageId === "same-tobin");
    assert.equal(mara.tier, "high");
    assert.equal(tobin.tier, "contextual");
    assert.notEqual(mara.entryId, tobin.entryId);
    runtime.stop();
});

test("dialogue reconciliation invalidates edited, truncated, deleted and reordered source evidence", async () => {
    const hub = new EventHub();
    const chat = [
        { mes: '"I promise I will protect the witness."', is_user: false, extra: { fictionlabMemorySourceId: "mutable-one" } },
        { mes: '"Keep this between us."', is_user: false, extra: { fictionlabMemorySourceId: "mutable-two" } }
    ];
    const context = makeContext("runtime-dialogue-mutations", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    let saved = await store.read(identity);
    const initial = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    const oldIds = new Set(initial.map(item => item.entryId));
    chat.reverse();
    hub.emit("MESSAGE_UPDATED"); await runtime.flush();
    saved = await store.read(identity);
    let current = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.equal(current.length, 2);
    assert.ok(current.every(item => item.source.sourceOrdinal === chat.findIndex(message => message.extra.fictionlabMemorySourceId === item.source.messageId)));
    assert.ok(current.every(item => !oldIds.has(item.entryId)), "reordering changes candidate provenance identity");

    chat[1].mes = '"I promise I will protect the evidence."';
    hub.emit("MESSAGE_EDITED"); await runtime.flush();
    saved = await store.read(identity);
    current = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.ok(current.every(item => item.source.messageId !== "mutable-one" || item.verbatimText === '"I promise I will protect the evidence."'));

    chat.splice(0, 1);
    hub.emit("MESSAGE_DELETED"); await runtime.flush();
    saved = await store.read(identity);
    current = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.ok(current.every(item => item.source.messageId !== "mutable-two"));
    runtime.stop();
});

test("dialogue publication fails closed when canonical host sources are unavailable", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '"I promise I will protect the witness."', is_user: false,
        extra: { fictionlabMemorySourceId: "unavailable-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-source-unavailable", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const errors = [];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => null });
    const runtime = createConversationMemoryRuntime({
        getContext: () => context, store,
        onError: error => errors.push(error?.code)
    });
    runtime.start(); await runtime.flush();
    const saved = await store.read(identity);
    assert.equal(saved.status, "missing");
    assert.ok(errors.includes("dialogue-source-unavailable"));
    runtime.stop();
});

test("dialogue erasure survives backup restore and later automatic reprocessing", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '"I promise I will protect the witness."', is_user: false,
        extra: { fictionlabMemorySourceId: "erased-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-erasure", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const before = await store.read(identity);
    const candidate = [...before.record.memory.dialoguePlane.candidates, ...before.record.memory.dialoguePlane.archive][0];
    assert.ok(candidate);
    const backup = await store.createBackup(identity);
    assert.ok(backup.backupId);
    const erased = await store.eraseClaims(identity, ["dialogue:" + candidate.entryId]);
    assert.equal(erased.status, "erased");
    const restored = await store.restoreBackup(identity, backup.backupId);
    assert.equal(restored.status, "restored");
    hub.emit("MESSAGE_UPDATED"); await runtime.flush();
    const after = await store.read(identity);
    const entries = [...after.record.memory.dialoguePlane.candidates, ...after.record.memory.dialoguePlane.archive];
    assert.equal(entries.length, 0, "erasure ledger prevents restore or runtime from resurrecting the entry");
    runtime.stop();
});

test("two concurrent production runtimes converge through store CAS and durable reload", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '"I promise I will protect the witness."', is_user: false,
        extra: { fictionlabMemorySourceId: "concurrent-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-concurrent", chat, { eventSource: hub });
    const identity = resolveConversationMemoryIdentity(context);
    const canonical = async requested => {
        const live = resolveConversationMemoryIdentity(context);
        if (!live.valid || live.storageKey !== requested.storageKey) return null;
        return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
    };
    const storeA = createConversationMemoryStore({ indexedDB, getCanonicalSources: canonical });
    const storeB = createConversationMemoryStore({ indexedDB, getCanonicalSources: canonical });
    const runtimeA = createConversationMemoryRuntime({ getContext: () => context, store: storeA });
    const runtimeB = createConversationMemoryRuntime({ getContext: () => context, store: storeB });
    runtimeA.start(); runtimeB.start();
    await Promise.all([runtimeA.flush(), runtimeB.flush()]);
    const reloaded = await createConversationMemoryStore({ indexedDB, getCanonicalSources: canonical }).read(identity);
    assert.equal(reloaded.status, "valid");
    const entries = [...reloaded.record.memory.dialoguePlane.candidates, ...reloaded.record.memory.dialoguePlane.archive];
    assert.equal(entries.length, 1);
    assert.equal(entries[0].source.messageId, "concurrent-dialogue-source");
    runtimeA.stop(); runtimeB.stop();
});

test("chat and branch switches fence dialogue work to the active durable identity", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '"I promise I will protect the witness."', is_user: false,
        extra: { fictionlabMemorySourceId: "switch-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-switch-a", chat, { eventSource: hub, integrity: "branch-a" });
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const branchA = resolveConversationMemoryIdentity(context);
    assert.equal((await store.read(branchA)).status, "valid");

    context.chatMetadata.integrity = "branch-b";
    hub.emit("CHAT_CHANGED"); await runtime.flush();
    const branchB = resolveConversationMemoryIdentity(context);
    assert.notEqual(branchA.storageKey, branchB.storageKey);
    assert.equal((await store.read(branchB)).status, "valid");
    assert.equal((await store.read(branchA)).status, "valid");

    context.chatId = "runtime-dialogue-switch-b";
    context.chatMetadata.integrity = "branch-c";
    hub.emit("CHAT_CHANGED"); await runtime.flush();
    const chatB = resolveConversationMemoryIdentity(context);
    assert.notEqual(branchB.storageKey, chatB.storageKey);
    assert.equal((await store.read(chatB)).status, "valid");
    assert.equal((await store.read(branchA)).status, "valid");
    assert.equal((await store.read(branchB)).status, "valid");
    runtime.stop();
});

test("in-flight dialogue reconciliation is cancelled when the active chat changes", async () => {
    const hub = new EventHub();
    const first = makeContext("runtime-dialogue-inflight-a", [{
        mes: '"I promise I will protect the witness."', is_user: false,
        extra: { fictionlabMemorySourceId: "inflight-dialogue-a" }
    }], { eventSource: hub });
    const second = makeContext("runtime-dialogue-inflight-b", [{
        mes: '"Keep this between us."', is_user: false,
        extra: { fictionlabMemorySourceId: "inflight-dialogue-b" }
    }], { eventSource: hub });
    let active = first, releaseRead, startedRead;
    const readStarted = new Promise(resolve => { startedRead = resolve; });
    const readGate = new Promise(resolve => { releaseRead = resolve; });
    const baseStore = createMemoryStore();
    let delay = true;
    const store = {
        read: async identity => {
            if (delay) { delay = false; startedRead(); await readGate; }
            return baseStore.read(identity);
        },
        write: (...args) => baseStore.write(...args)
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => active, store });
    runtime.start();
    await readStarted;
    active = second;
    hub.emit("CHAT_CHANGED");
    releaseRead();
    await runtime.flush();
    const firstIdentity = resolveConversationMemoryIdentity(first);
    const secondIdentity = resolveConversationMemoryIdentity(second);
    assert.equal(baseStore.records.has(firstIdentity.storageKey), false);
    assert.equal(baseStore.records.has(secondIdentity.storageKey), true);
    runtime.stop();
});

test("dialogue reclassification racing with erasure cannot resurrect a tombstoned candidate", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '[Mara]: "You can use the blue door."', is_user: false,
        extra: { fictionlabMemorySourceId: "race-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-erasure-race", chat, {
        eventSource: hub, characters: [{ avatar: "race-mara.png", name: "Mara" }]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const before = await store.read(identity);
    const candidate = [...before.record.memory.dialoguePlane.candidates, ...before.record.memory.dialoguePlane.archive][0];
    chat.push({
        mes: "Remember when you said 'You can use the blue door,' Mara asked.",
        is_user: false, extra: { fictionlabMemorySourceId: "race-dialogue-callback" }
    });
    const processing = runtime.schedule("callback-erasure-race");
    const erasing = store.eraseClaims(identity, ["dialogue:" + candidate.entryId]);
    await Promise.all([processing, erasing]);
    hub.emit("MESSAGE_UPDATED"); await runtime.flush();
    const after = await store.read(identity);
    const entries = [...after.record.memory.dialoguePlane.candidates, ...after.record.memory.dialoguePlane.archive];
    assert.ok(entries.every(item => item.entryId !== candidate.entryId));
    runtime.stop();
});

test("registry changes do not silently rewrite a persisted dialogue speaker identity", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '[Mara]: "You can use the blue door."', is_user: false,
        extra: { fictionlabMemorySourceId: "registry-stable-source" } }];
    const context = makeContext("runtime-dialogue-registry-stable", chat, {
        eventSource: hub, characters: [{ avatar: "mara-stable.png", name: "Mara" }]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const before = await store.read(identity);
    const original = [...before.record.memory.dialoguePlane.candidates, ...before.record.memory.dialoguePlane.archive][0];
    assert.equal(original.source.speakerCharacterId, "character:mara-stable.png");

    context.characters = [
        { avatar: "mara-stable.png", name: "Mara" },
        { avatar: "mara-duplicate.png", name: "Mara", aliases: ["Mara"] }
    ];
    hub.emit("MESSAGE_UPDATED"); await runtime.flush();
    const after = await store.read(identity);
    const entries = [...after.record.memory.dialoguePlane.candidates, ...after.record.memory.dialoguePlane.archive];
    assert.equal(entries.length, 1);
    assert.equal(entries[0].entryId, original.entryId);
    assert.equal(entries[0].source.speakerIdentityStatus, "known");
    assert.equal(entries[0].source.speakerCharacterId, "character:mara-stable.png");
    runtime.stop();
});

test("production callback reclassification rejects duplicate trusted aliases", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '[Mara]: "You can use the blue door."', is_user: false,
        extra: { fictionlabMemorySourceId: "ambiguous-dialogue-source" } }];
    const context = makeContext("runtime-dialogue-ambiguous", chat, {
        eventSource: hub,
        characters: [
            { avatar: "ambiguous-mara.png", name: "Mara", aliases: ["M"] },
            { avatar: "ambiguous-mina.png", name: "Mina", aliases: ["Mara"] }
        ]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    chat.push({
        mes: "Remember when you said 'You can use the blue door,' Mara asked.",
        is_user: false, extra: { fictionlabMemorySourceId: "ambiguous-dialogue-callback" }
    });
    hub.emit("MESSAGE_RECEIVED"); await runtime.flush();
    const saved = await store.read(identity);
    const original = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive]
        .find(item => item.source.messageId === "ambiguous-dialogue-source");
    assert.equal(original.source.speakerLabel, "Mara");
    assert.equal(original.source.speakerIdentityStatus, "unresolved");
    assert.equal(original.source.speakerCharacterId, null);
    assert.equal(original.tier, "contextual");
    assert.equal(original.classification.matchedRuleIds.includes("high.later-callback"), false);
    runtime.stop();
});

test("incomplete host character registry leaves parsed speaker labels unresolved", async () => {
    const hub = new EventHub();
    const chat = [{ mes: '[Mara]: "You can use the blue door."', is_user: false,
        extra: { fictionlabMemorySourceId: "incomplete-registry-source" } }];
    const context = makeContext("runtime-dialogue-incomplete-registry", chat, {
        eventSource: hub, characters: [{ avatar: "mara-incomplete.png" }]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const saved = await store.read(identity);
    const candidate = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive][0];
    assert.equal(candidate.source.speakerLabel, "Mara");
    assert.equal(candidate.source.speakerIdentityStatus, "unresolved");
    assert.equal(candidate.source.speakerCharacterId, null);
    runtime.stop();
});

test("host author and active character metadata never supply narrative dialogue identity", async () => {
    const hub = new EventHub();
    const chat = [{
        mes: '"You can use the blue door."', name: "Mara", is_user: false,
        extra: { fictionlabMemorySourceId: "host-metadata-not-narrative" }
    }];
    const context = makeContext("runtime-dialogue-host-metadata", chat, {
        eventSource: hub, characters: [{ avatar: "host-mara.png", name: "Mara" }]
    });
    const identity = resolveConversationMemoryIdentity(context);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async requested => {
            const live = resolveConversationMemoryIdentity(context);
            if (!live.valid || live.storageKey !== requested.storageKey) return null;
            return (await collectConversationSources(structuredClone(context.chat), live, context)).sources;
        }
    });
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start(); await runtime.flush();
    const saved = await store.read(identity);
    const candidate = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive][0];
    assert.equal(candidate.source.speakerLabel, null);
    assert.equal(candidate.source.speakerIdentityStatus, "unknown");
    assert.equal(candidate.source.speakerCharacterId, null);
    runtime.stop();
});

test("runtime returns and durably saves dialogue capacity-review diagnostics", async () => {
    const chat = Array.from({ length: 501 }, (_, index) => ({
        mes: "I promise I will return.", is_user: false,
        extra: { fictionlabMemorySourceId: "runtime-capacity-" + index }
    }));
    const context = makeContext("runtime-dialogue-capacity", chat);
    const identity = resolveConversationMemoryIdentity(context);
    const collected = await collectConversationSources(chat, identity, context);
    const first = collected.sources[0];
    const base = await classifyDialogueUnit({ identity, source: first, startOffset: 0, endOffset: first.text.length });
    assert.equal(base.status, "classified");
    const archive = collected.sources.slice(0, 500).map((source, index) => {
        const candidate = structuredClone(base.candidate);
        candidate.entryId = "runtime-capacity-entry-" + index;
        candidate.source.messageId = source.messageId;
        candidate.source.sourceHash = source.dialogueSourceHash || source.sourceHash;
        candidate.source.sourceOrdinal = source.sourceOrdinal;
        candidate.source.sourceLength = source.text.length;
        candidate.source.startOffset = 0;
        candidate.source.endOffset = source.text.length;
        candidate.verbatimText = source.text;
        return candidate;
    });
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.dialoguePlane = { ...createEmptyDialoguePlane(identity), archive };
    const store = createMemoryStore();
    store.seed(identity, memory);
    const write = store.write.bind(store);
    let injectConflict = true;
    store.write = async (...args) => {
        if (injectConflict) {
            injectConflict = false;
            throw Object.assign(new Error("concurrent memory revision"), { code: "revision-conflict" });
        }
        return write(...args);
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    runtime.start();
    await runtime.flush();
    const outcome = await runtime.schedule("capacity-regression");
    assert.equal(outcome.status, "capacity-review-required");
    assert.equal(outcome.dialogueStatus, "capacity-review-required");
    assert.equal(outcome.dialogueDiagnostics.capacityReviewRequired, true);
    assert.equal(outcome.dialogueDiagnostics.omittedCount, 1);
    assert.equal(outcome.dialogueDiagnostics.reviewItems[0].messageId, collected.sources[500].messageId);
    const saved = await store.read(identity);
    assert.equal(saved.status, "valid");
    assert.equal(saved.record.memory.dialoguePlane.reviewItems.length, 1);
    assert.equal(saved.record.memory.dialoguePlane.archive.length, 500);
    runtime.stop();
});

test("forceGenerate requires a valid chat and branch identity", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-force-identity", [{ mes: "Hello." }], { eventSource: hub });
    const store = createMemoryStore();
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { return { status: "queued", job: {} }; }
    };
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    const result = await runtime.forceGenerate("manual");
    assert.equal(result.status, "queued");
    assert.equal(result.sourceFingerprint.length, 64);
    assert.equal(result.sourceCount, 1);
    runtime.stop();
});

test("forceGenerate enqueues a forced extraction job even when the source fingerprint is unchanged", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "A stable memory source.", is_user: true }];
    const context = makeContext("runtime-force-unchanged", chat, { eventSource: hub });
    const store = createMemoryStore();
    let forced = false;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue(_identity, job) {
            assert.equal(job.force, true, "forced regeneration must set force=true");
            assert.equal(job.kind, "extract");
            assert.equal(job.sourceFingerprint.length, 64);
            forced = true;
            return { status: "queued", job };
        }
    };
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    await runtime.forceGenerate("manual");
    assert.ok(forced, "forceGenerate must enqueue a job");
    runtime.stop();
});

test("forceGenerate captures a fresh source snapshot and fingerprint", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "First message.", is_user: true }];
    const context = makeContext("runtime-force-snapshot", chat, { eventSource: hub });
    const store = createMemoryStore();
    let capturedFingerprint;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue(_identity, job) {
            capturedFingerprint = job.sourceFingerprint;
            return { status: "queued", job };
        }
    };
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    const result = await runtime.forceGenerate("manual");
    assert.equal(result.sourceFingerprint, capturedFingerprint);
    assert.equal(result.sourceFingerprint.length, 64);
    runtime.stop();
});

test("forceGenerate does not duplicate an already active job for the same fingerprint", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Dedup test.", is_user: true }];
    const context = makeContext("runtime-force-dedup", chat, { eventSource: hub });
    const store = createMemoryStore();
    let enqueueCount = 0;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() {
            enqueueCount++;
            return { status: "deduplicated", job: { status: "running" } };
        }
    };
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    await runtime.forceGenerate("manual");
    await runtime.forceGenerate("manual");
    assert.ok(enqueueCount >= 2, "forceGenerate calls enqueue for each manual request");
    runtime.stop();
});

test("automatic generation is enabled by default and preserves reconciliation", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Auto default.", is_user: true }];
    const context = makeContext("runtime-auto-default", chat, { eventSource: hub });
    const store = createMemoryStore();
    let enqueued = false;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { enqueued = true; return { status: "queued", job: {} }; }
    };
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker });
    runtime.start();
    await runtime.flush();
    assert.equal(runtime.isAutomaticGenerationEnabled(), true);
    assert.ok(enqueued, "automatic generation enabled by default enqueues extraction jobs");
    runtime.stop();
});

test("disabling automatic generation stops new extraction jobs but reconciliation still runs", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Auto disabled.", is_user: true }];
    const context = makeContext("runtime-auto-off", chat, { eventSource: hub });
    const store = createMemoryStore();
    let enqueued = false;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { enqueued = true; return { status: "queued", job: {} }; }
    };
    let autoEnabled = true;
    const worker = { wake: async () => {} };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker,
        getAutomaticGeneration: () => autoEnabled,
        setAutomaticGeneration: (enabled) => { autoEnabled = enabled === true; } });
    runtime.start();
    await runtime.flush();
    enqueued = false;
    runtime.setAutomaticGenerationSetting(false);
    assert.equal(runtime.isAutomaticGenerationEnabled(), false);
    // A new schedule event should reconcile but not enqueue.
    const outcome = await runtime.schedule("event-after-disable");
    assert.equal(outcome.status, "unchanged");
    assert.equal(enqueued, false, "no new extraction jobs when automatic generation is disabled");
    runtime.stop();
});

test("re-enabling automatic generation resumes eligible work", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Auto re-enabled.", is_user: true }];
    const context = makeContext("runtime-auto-on", chat, { eventSource: hub });
    const store = createMemoryStore();
    let enqueued = false;
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { enqueued = true; return { status: "queued", job: {} }; }
    };
    let autoEnabled = true;
    const worker = { wake: async () => { woken = true; } };
    let woken = false;
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker,
        getAutomaticGeneration: () => autoEnabled,
        setAutomaticGeneration: (enabled) => { autoEnabled = enabled === true; } });
    runtime.start();
    await runtime.flush();
    runtime.setAutomaticGenerationSetting(false);
    runtime.setAutomaticGenerationSetting(true);
    assert.equal(runtime.isAutomaticGenerationEnabled(), true);
    const outcome = await runtime.schedule("event-after-re-enable");
    assert.ok(enqueued || outcome.status === "saved" || outcome.status === "capacity-review-required",
        "re-enabling automatic generation permits extraction jobs again");
    runtime.stop();
});

test("runtime getStatus returns identity-unavailable when no valid identity", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-status-noid", [], { eventSource: hub });
    // chatId is empty so identity is invalid
    context.chatId = "";
    const store = createMemoryStore();
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store });
    const status = await runtime.getStatus();
    assert.equal(status.state, "identity-unavailable");
});

test("runtime getStatus reports automatic generation setting", async () => {
    const hub = new EventHub();
    const chat = [{ mes: "Status test.", is_user: true }];
    const context = makeContext("runtime-status-auto", chat, { eventSource: hub });
    const store = createMemoryStore();
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { return { status: "queued", job: {} }; }
    };
    let autoEnabled = true;
    const worker = { wake: async () => {}, getStatus: () => ({ state: "idle", progress: null, error: null }) };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker,
        getAutomaticGeneration: () => autoEnabled,
        setAutomaticGeneration: (enabled) => { autoEnabled = enabled === true; } });
    runtime.start();
    await runtime.flush();
    let status = await runtime.getStatus();
    assert.equal(status.automaticGeneration, true);
    runtime.setAutomaticGenerationSetting(false);
    status = await runtime.getStatus();
    assert.equal(status.automaticGeneration, false);
    runtime.stop();
});

test("runtime getStatus awaits an asynchronous worker.getStatus and reports the actual state", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-status-async", [{ mes: "Async status.", is_user: true }], { eventSource: hub });
    const store = createMemoryStore();
    const worker = {
        wake: async () => {},
        getStatus: async () => ({ state: "extracting-chunks", progress: { completed: 2, total: 4, running: 2, waiting: 0, failed: 0, planned: 0 }, error: null })
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, worker });
    const status = await runtime.getStatus();
    assert.equal(status.state, "extracting-chunks");
    assert.equal(status.progress.completed, 2);
    assert.equal(status.progress.total, 4);
    assert.equal(status.storageKey, resolveConversationMemoryIdentity(context).storageKey);
    runtime.stop();
});

test("runtime getStatus handles a synchronous worker.getStatus without treating its return as idle", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-status-sync", [{ mes: "Sync status.", is_user: true }], { eventSource: hub });
    const store = createMemoryStore();
    // Synchronous (non-Promise) worker implementation.
    const worker = {
        wake: async () => {},
        getStatus: () => ({ state: "queued", progress: null, error: null })
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, worker });
    const status = await runtime.getStatus();
    assert.equal(status.state, "queued");
    assert.equal(status.progress, null);
    runtime.stop();
});

test("runtime getStatus reports a failed terminal state from an asynchronous worker", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-status-fail", [{ mes: "Failed status.", is_user: true }], { eventSource: hub });
    const store = createMemoryStore();
    const errors = [];
    const worker = {
        wake: async () => {},
        getStatus: async () => ({ state: "failed", progress: null, error: "one or more chunks failed" })
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, worker, onError: error => errors.push(error) });
    const status = await runtime.getStatus();
    assert.equal(status.state, "failed");
    assert.equal(status.error, "one or more chunks failed");
    runtime.stop();
});

test("runtime forceGenerate reports wake failure without failing the enqueued job", async () => {
    const hub = new EventHub();
    const context = makeContext("runtime-wake-fail", [{ mes: "Wake failure.", is_user: true }], { eventSource: hub });
    const store = createMemoryStore();
    const errors = [];
    const jobs = {
        async invalidate() { return { status: "invalidated", invalidated: 0 }; },
        async enqueue() { return { status: "queued", job: { jobId: "job-1", status: "pending" } }; }
    };
    const worker = {
        wake: async () => { throw new Error("worker wakeup rejected"); }
    };
    const runtime = createConversationMemoryRuntime({ getContext: () => context, store, jobs, worker, onError: error => errors.push(error) });
    const result = await runtime.forceGenerate("manual");
    assert.equal(result.status, "queued", "enqueue succeeds even when wake fails");
    assert.ok(result.job);
    // The wake rejection is reported but does not fail forceGenerate.
    assert.ok(errors.some(error => error && /wakeup rejected/.test(error?.message || String(error))), "wake failure is reported");
});
