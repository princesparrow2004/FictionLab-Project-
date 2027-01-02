import test from "node:test";
import assert from "node:assert/strict";
import {
    resolveConversationMemoryIdentity, ensureMessageProvenance, collectConversationSources,
    createEmptyConversationMemory, validateConversationMemory, reconcileConversationMemory,
    eraseMemoryClaims, applyMemoryErasureLedger, buildMemorySummaryText, validateGroundedMemoryClaims
} from "../conversation-memory.js";
import { MEMORY_MODEL_VERSION, validateStructuredMemoryClaims } from "../conversation-memory-structured.js";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryRuntime } from "../conversation-memory-runtime.js";
import { createMemoryProfileAdapter } from "../conversation-memory-profile.js";
import { createEmptyKnowledgePlane, validateProposedKnowledgeRecords } from "../conversation-memory-knowledge.js";
import { sha256Hex } from "../runtime-contract.js";
import { buildConversationMemoryView, createConversationMemoryController, renderConversationMemoryMarkup } from "../conversation-memory-ui.js";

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
    createIndex(name, keyPath) { this.indexNames.add(name); this.indexKeyPaths ||= new Map(); this.indexKeyPaths.set(name, keyPath); }
    index(name, transaction) { return new FakeIndex(this, this.indexKeyPaths?.get(name), transaction); }
    delete(key, transaction) {
        const request = new FakeRequest();
        this.values.delete(key);
        queueMicrotask(() => transaction?.complete());
        return request;
    }
    get(key, transaction) {
        const request = new FakeRequest();
        queueMicrotask(() => {
            request.result = this.values.get(key);
            request.onsuccess?.();
            queueMicrotask(() => transaction?.complete());
        });
        return request;
    }
    put(value, key, transaction) {
        const request = new FakeRequest();
        const actualKey = this.keyPath ? value[this.keyPath] : key;
        this.values.set(actualKey, structuredClone(value));
        queueMicrotask(() => transaction?.complete());
        return request;
    }
}
class FakeIndex {
    constructor(store, keyPath, transaction) { this.store = store; this.keyPath = keyPath; this.transaction = transaction; }
    getAll(value) {
        const request = new FakeRequest();
        queueMicrotask(() => {
            request.result = [...this.store.values.values()].filter(item => item[this.keyPath] === value);
            request.onsuccess?.();
            queueMicrotask(() => this.transaction?.complete());
        });
        return request;
    }
}
class FakeTransaction {
    constructor(db, names) { this.db = db; this.names = names; this.aborted = false; db.activeTransaction = this; }
    objectStore(name) {
        if (!this.names.includes(name)) throw new Error("Store not in transaction: " + name);
        const store = this.db.stores.get(name);
        const transaction = this;
        return {
            indexNames: store.indexNames,
            createIndex: store.createIndex.bind(store),
            get: key => store.get(key, transaction),
            put: (value, key) => store.put(value, key, transaction),
            delete: key => store.delete(key, transaction),
            index: indexName => store.index(indexName, transaction)
        };
    }
    complete() { if (this.aborted || this.completed) return; this.completed = true; this.oncomplete?.(); }
    abort(error = new Error("Transaction aborted")) { if (this.aborted || this.completed) return; this.aborted = true; this.error = error; this.onabort?.(); }
}
class FakeDatabase {
    constructor(version = 2) { this.version = version; this.stores = new Map(); this.objectStoreNames = new Names(); }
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
            if (version < this.db.version) { request.error = new Error("VersionError"); request.onerror?.(); return; }
            if (version > this.db.version) {
                const oldVersion = this.db.version;
                this.db.version = version;
                request.result = this.db;
                request.transaction = new FakeTransaction(this.db, [...this.db.stores.keys()]);
                request.onupgradeneeded?.({ oldVersion, newVersion: version });
            }
            request.result = this.db;
            request.onsuccess?.();
        });
        return request;
    }
}
const context = (chatId, integrity = "branch-a") => ({
    chatId, characterId: 0, characters: [{ avatar: "hero.png" }],
    chatMetadata: { integrity }
});
const sourceRef = (messageId, sourceHash, identity) => ({
    messageId, sourceHash, chatId: identity.chatId, branchId: identity.branchId
});

test("memory identity isolates chat, scope, group and branch integrity", () => {
    const a = resolveConversationMemoryIdentity(context("chat-a", "branch-a"));
    const b = resolveConversationMemoryIdentity(context("chat-b", "branch-a"));
    const branch = resolveConversationMemoryIdentity(context("chat-a", "branch-b"));
    const group = resolveConversationMemoryIdentity({ chatId: "chat-a", groupId: "group-a", chatMetadata: { integrity: "branch-a" } });
    assert.equal(a.valid, true);
    assert.notEqual(a.storageKey, b.storageKey);
    assert.notEqual(a.storageKey, branch.storageKey);
    assert.notEqual(a.storageKey, group.storageKey);
    assert.equal(resolveConversationMemoryIdentity({ chatId: "x", characterId: 0, characters: [] }).valid, false);
});

test("message provenance IDs survive array reordering and are copied to swipe metadata", () => {
    const chat = [
        { mes: "hello", is_user: true, swipes: ["hello", "hello again"], swipe_id: 0,
            swipe_info: [{ extra: {} }, { extra: {} }] },
        { mes: "reply", name: "Hero" }
    ];
    let n = 0;
    const first = ensureMessageProvenance(chat, { createId: () => "message-" + (++n) });
    assert.equal(first.changed, true);
    assert.equal(chat[0].extra.fictionlabMemorySourceId, "message-1");
    assert.equal(chat[0].swipe_info[1].extra.fictionlabMemorySourceId, "message-1");
    const ids = chat.map(message => message.extra.fictionlabMemorySourceId);
    chat.reverse();
    const second = ensureMessageProvenance(chat, { createId: () => "unexpected-" + (++n) });
    assert.equal(second.changed, false);
    assert.deepEqual(chat.map(message => message.extra.fictionlabMemorySourceId), ids.reverse());
});

test("duplicate copied message IDs are repaired instead of aliasing two source messages", () => {
    const chat = [
        { mes: "first", extra: { fictionlabMemorySourceId: "copied-id" } },
        { mes: "duplicate", extra: { fictionlabMemorySourceId: "copied-id" } }
    ];
    let next = 0;
    const result = ensureMessageProvenance(chat, { createId: () => "new-id-" + (++next) });
    assert.equal(result.changed, true);
    assert.notEqual(chat[0].extra.fictionlabMemorySourceId, chat[1].extra.fictionlabMemorySourceId);
    assert.equal(chat[0].extra.fictionlabMemorySourceId, "copied-id");
    assert.equal(chat[1].extra.fictionlabMemorySourceId, "new-id-1");
});

test("source revisions change on edit while stable message provenance remains", async () => {
    const identity = resolveConversationMemoryIdentity(context("source-edit"));
    const chat = [{ mes: "A promise was made.", is_user: true }];
    ensureMessageProvenance(chat, { createId: () => "stable-message" });
    const first = await collectConversationSources(chat, identity);
    chat[0].mes = "The promise was withdrawn.";
    const second = await collectConversationSources(chat, identity);
    assert.equal(first.sources[0].messageId, second.sources[0].messageId);
    assert.notEqual(first.sources[0].sourceHash, second.sources[0].sourceHash);
    assert.notEqual(first.sourceFingerprint, second.sourceFingerprint);
});

test("opening greeting extraction setting controls eligibility, prompt text and source revision", async () => {
    const identity = resolveConversationMemoryIdentity(context("greeting-setting"));
    const chat = [
        { mes: "The heir's identity is a closely guarded secret.", name: "Hero" },
        { mes: "I will keep your secret.", is_user: true },
        { mes: "Nobody else knows.", name: "Hero" }
    ];
    const disabledContext = {
        ...context("greeting-setting"),
        extensionSettings: { fictionlab: { memoryExtractGreeting: false } }
    };
    const enabledContext = {
        ...context("greeting-setting"),
        extensionSettings: { fictionlab: { memoryExtractGreeting: true } }
    };

    const disabled = await collectConversationSources(chat, identity, disabledContext);
    const enabled = await collectConversationSources(chat, identity, enabledContext);

    assert.equal(disabled.sources[0].sourceKind, "greeting");
    assert.equal(disabled.sources[0].extractionEligible, false);
    assert.equal(disabled.sources[0].text, "The heir's identity is a closely guarded secret.",
        "canonical transcript text must remain available to dialogue and evidence subsystems");
    assert.equal(enabled.sources[0].sourceKind, "greeting");
    assert.equal(enabled.sources[0].extractionEligible, true);
    assert.equal(enabled.sources[0].text, "The heir's identity is a closely guarded secret.");
    assert.notEqual(disabled.sources[0].sourceHash, enabled.sources[0].sourceHash,
        "toggling greeting extraction must invalidate prior greeting evidence");
    assert.notEqual(disabled.sourceFingerprint, enabled.sourceFingerprint,
        "toggling greeting extraction must enqueue a new extraction generation");
    assert.equal(disabled.sources[1].sourceHash, enabled.sources[1].sourceHash,
        "the setting must not invalidate unrelated transcript messages");
    assert.equal(disabled.sources[2].sourceHash, enabled.sources[2].sourceHash,
        "the setting must not invalidate unrelated transcript messages");
});

test("sole-source deletion removes a claim and its dependent summary reference", () => {
    const identity = resolveConversationMemoryIdentity(context("delete-source"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-a", kind: "fact", text: "The key is hidden.", supportGroups: [[sourceRef("m1", "h1", identity)]] });
    memory.summaries.push({ id: "scene-a", kind: "scene", claimIds: ["claim-a"] });
    const result = reconcileConversationMemory(memory, [], { identity, sourceFingerprint: "empty" });
    assert.deepEqual(result.removedClaimIds, ["claim-a"]);
    assert.deepEqual(result.memory.claims, []);
    assert.deepEqual(result.memory.summaries, []);
    assert.equal(result.needsRegeneration, true);
});

test("alternate surviving source group retains a claim after partial deletion", () => {
    const identity = resolveConversationMemoryIdentity(context("partial-delete"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({
        id: "claim-a", kind: "decision", text: "They agreed to meet.",
        supportGroups: [[sourceRef("m1", "h1", identity)], [sourceRef("m2", "h2", identity)]]
    });
    const result = reconcileConversationMemory(memory, [{ messageId: "m2", sourceHash: "h2", chatId: identity.chatId, branchId: identity.branchId, sourceOrdinal: 0, text: "" }], { identity });
    assert.equal(result.memory.claims.length, 1);
    assert.deepEqual(result.memory.claims[0].supportGroups, [[sourceRef("m2", "h2", identity)]]);
    assert.deepEqual(result.removedClaimIds, []);
});

test("preserve-memory retains deleted-source claims but never preserves edited-source claims", () => {
    const identity = resolveConversationMemoryIdentity(context("preserve"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "deleted", kind: "fact", text: "Retain on opt-in.", supportGroups: [[sourceRef("m1", "h1", identity)]] },
        { id: "edited", kind: "fact", text: "Do not retain edited source.", supportGroups: [[sourceRef("m2", "h2", identity)]] }
    );
    const result = reconcileConversationMemory(memory, [
        { messageId: "m2", sourceHash: "changed", chatId: identity.chatId, branchId: identity.branchId, sourceOrdinal: 0, text: "" }
    ], { identity, preserveDeleted: true });
    assert.deepEqual(result.memory.claims.map(claim => claim.id), ["deleted"]);
    assert.equal(result.memory.claims[0].preserved, true);
    assert.deepEqual(result.removedClaimIds, ["edited"]);
});

test("erasure removes claim from summary projections and restore filters tombstoned content", async () => {
    const identity = resolveConversationMemoryIdentity(context("erase"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "erase-me", kind: "fact", text: "Private fact.", groundingStatus: "manual", supportGroups: [[sourceRef("m1", "h1", identity)]] },
        { id: "keep-me", kind: "event", text: "Public event.", groundingStatus: "manual", supportGroups: [[sourceRef("m2", "h2", identity)]] }
    );
    memory.summaries.push({ id: "chapter-a", kind: "chapter", claimIds: ["erase-me", "keep-me"] });
    const erased = await eraseMemoryClaims(memory, ["erase-me"]);
    assert.equal(buildMemorySummaryText(erased.memory, "chapter-a"), "Public event.");
    assert.equal(JSON.stringify(erased.tombstones).includes("Private fact."), false);
    const restored = await applyMemoryErasureLedger(memory, { tombstones: erased.tombstones });
    assert.deepEqual(restored.claims.map(claim => claim.id), ["keep-me"]);
    assert.equal(buildMemorySummaryText(restored, "chapter-a"), "Public event.");
});

test("a changed source fingerprint schedules extraction even when no old claim is invalidated", () => {
    const identity = resolveConversationMemoryIdentity(context("new-messages"));
    const memory = createEmptyConversationMemory(identity);
    const result = reconcileConversationMemory(memory, [], { identity, sourceFingerprint: "new-source-set" });
    assert.equal(result.sourceChanged, true);
    assert.equal(result.needsRegeneration, true);
});

test("erasure tombstones normalize whitespace and case to block regenerated duplicates", async () => {
    const identity = resolveConversationMemoryIdentity(context("erase-normalize"));
    const original = createEmptyConversationMemory(identity);
    original.claims.push({ id: "old", kind: "fact", text: "  Secret   Detail ", supportGroups: [[sourceRef("m1", "hash-1", identity)]] });
    const erased = await eraseMemoryClaims(original, ["old"]);
    const regenerated = createEmptyConversationMemory(identity);
    regenerated.claims.push({ id: "new-id", kind: "fact", text: "secret detail", supportGroups: [[sourceRef("m2", "hash-2", identity)]] });
    const filtered = await applyMemoryErasureLedger(regenerated, { tombstones: erased.tombstones });
    assert.deepEqual(filtered.claims, []);
});

test("grounding validator accepts exact current evidence and rejects unsupported or stale claims", async () => {
    const identity = resolveConversationMemoryIdentity(context("grounding"));
    const chat = [{ mes: "We will meet tomorrow at the old station.", is_user: true }];
    const collected = await collectConversationSources(chat, identity);
    const source = collected.sources[0];
    const baseClaim = {
        id: "claim-1", kind: "promise", text: "They agreed to meet tomorrow.",
        supportGroups: [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: "We will meet tomorrow"
        }]]
    };
    const accepted = await validateGroundedMemoryClaims([baseClaim], collected.sources, identity);
    assert.equal(accepted.accepted.length, 1);
    assert.equal(accepted.accepted[0].groundingStatus, "verified");
    assert.equal(accepted.accepted[0].supportGroups[0][0].evidenceHash.length, 64);
    const unsupported = structuredClone(baseClaim);
    unsupported.id = "claim-2";
    unsupported.supportGroups[0][0].evidenceQuote = "We will meet in another city";
    const stale = structuredClone(baseClaim);
    stale.id = "claim-3";
    stale.supportGroups[0][0].sourceHash = "stale-hash";
    const rejected = await validateGroundedMemoryClaims([unsupported, stale], collected.sources, identity);
    assert.equal(rejected.accepted.length, 0);
    assert.equal(rejected.rejected.length, 2);
});

test("evidence-span tombstones suppress paraphrased claims that reuse erased source evidence", async () => {
    const identity = resolveConversationMemoryIdentity(context("erase-evidence"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({
        id: "original", kind: "promise", text: "They agreed to meet tomorrow.",
        supportGroups: [[{
            ...sourceRef("m1", "hash-1", identity),
            evidenceQuote: "We will meet tomorrow", evidenceHash: "placeholder"
        }]]
    });
    const erased = await eraseMemoryClaims(memory, ["original"]);
    assert.equal(erased.tombstones[0].evidenceHashes.length, 1);
    const regenerated = createEmptyConversationMemory(identity);
    regenerated.claims.push({
        id: "paraphrase", kind: "event", text: "A meeting was arranged for the following day.",
        supportGroups: [[{
            ...sourceRef("m2", "hash-2", identity),
            evidenceQuote: "We will meet tomorrow"
        }]]
    });
    const filtered = await applyMemoryErasureLedger(regenerated, { tombstones: erased.tombstones });
    assert.deepEqual(filtered.claims, []);
});

test("summary projection includes source-backed legacy entries without manual approval", () => {
    const identity = resolveConversationMemoryIdentity(context("review-status"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "legacy", kind: "fact", text: "Unverified legacy text.", supportGroups: [[sourceRef("m1", "h1", identity)]] },
        { id: "manual", kind: "fact", text: "Reviewed manually.", groundingStatus: "manual", supportGroups: [[sourceRef("m2", "h2", identity)]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["legacy", "manual"] });
    assert.equal(buildMemorySummaryText(memory, "scene"), "Unverified legacy text.\nReviewed manually.");
});

test("verified claims must retain an exact evidence span in the current source revision", async () => {
    const identity = resolveConversationMemoryIdentity(context("verified-structure"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({
        id: "bad-verified", kind: "fact", text: "Claim without a quote.",
        groundingStatus: "verified",
        supportGroups: [[sourceRef("m1", "h1", identity)]]
    });
    assert.equal(validateConversationMemory(memory, identity).valid, false);
    const chat = [{ mes: "A precise source quote.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } }];
    const collected = await collectConversationSources(chat, identity);
    const valid = await validateGroundedMemoryClaims([{
        id: "good-verified", kind: "fact", text: "A grounded claim.",
        supportGroups: [[{
            messageId: "m1", sourceHash: collected.sources[0].sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            evidenceQuote: "precise source quote"
        }]]
    }], collected.sources, identity);
    const goodMemory = createEmptyConversationMemory(identity);
    goodMemory.claims.push(valid.accepted[0]);
    assert.equal(validateConversationMemory(goodMemory, identity).valid, true);
});

test("memory schema rejects foreign chat provenance and dangling summary references", () => {
    const identity = resolveConversationMemoryIdentity(context("validate"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-a", kind: "fact", text: "x", supportGroups: [[
        { messageId: "m1", sourceHash: "h1", chatId: "other-chat", branchId: identity.branchId }
    ]] });
    memory.summaries.push({ id: "summary-a", kind: "scene", claimIds: ["missing"] });
    assert.equal(validateConversationMemory(memory, identity).valid, false);
});

test("database v2 to v7 upgrade preserves existing stores and creates memory job and chunk storage", async () => {
    const db = new FakeDatabase(2);
    const blueprints = db.createObjectStore("blueprints");
    blueprints.values.set("scenario-key", "original-blueprint");
    const states = db.createObjectStore("playthroughStates", { keyPath: "storageKey" });
    states.values.set("ptstate-key", { storageKey: "ptstate-key", revision: 7 });
    const indexedDB = new FakeIndexedDB(db);
    const store = createConversationMemoryStore({ indexedDB });
    await store.openDatabase();
    assert.equal(db.version, 7);
    assert.equal(db.stores.get("blueprints").values.get("scenario-key"), "original-blueprint");
    assert.equal(db.stores.get("playthroughStates").values.get("ptstate-key").revision, 7);
    for (const name of ["conversationMemories", "memoryErasureLedger", "conversationMemoryBackups", "conversationMemoryJobs", "conversationMemoryGenerations", "conversationMemoryChunks"]) {
        assert.equal(db.objectStoreNames.contains(name), true);
    }
});

test("memory store persists isolated chat records and enforces revision compare-and-swap", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB, now: () => "2026-12-29T00:00:00.000Z" });
    const a = resolveConversationMemoryIdentity(context("store-a"));
    const b = resolveConversationMemoryIdentity(context("store-b"));
    const memoryA = createEmptyConversationMemory(a);
    const memoryB = createEmptyConversationMemory(b);
    const first = await store.write(a, memoryA, 0);
    const second = await store.write(b, memoryB, 0);
    assert.equal(first.revision, 1);
    assert.equal(second.revision, 1);
    assert.equal((await store.read(a)).record.memory.identity.chatId, "store-a");
    assert.equal((await store.read(b)).record.memory.identity.chatId, "store-b");
    await assert.rejects(store.write(a, memoryA, 0), error => error.code === "revision-conflict");
});

test("erasure atomically scrubs the current memory, hash ledger, and every stored backup", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB, now: () => "2026-12-29T00:00:00.000Z" });
    const identity = resolveConversationMemoryIdentity(context("erase-persisted"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "secret-claim", kind: "fact", text: "Secret detail must be erased.", supportGroups: [[sourceRef("m1", "source-hash-1", identity)]] },
        { id: "safe-claim", kind: "event", text: "This event remains.", supportGroups: [[sourceRef("m2", "source-hash-2", identity)]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["secret-claim", "safe-claim"] });
    await store.write(identity, memory, 0);
    const backup = await store.createBackup(identity);
    assert.ok(backup.backupId);
    const erased = await store.eraseClaims(identity, ["secret-claim"]);
    assert.equal(erased.status, "erased");
    assert.equal(erased.backupsScrubbed, 1);
    const current = await store.read(identity);
    assert.deepEqual(current.record.memory.claims.map(claim => claim.id), ["safe-claim"]);
    assert.deepEqual(current.record.memory.summaries[0].claimIds, ["safe-claim"]);
    const ledger = await store.readLedger(identity);
    assert.equal(ledger.status, "valid");
    assert.equal(ledger.record.tombstones.length, 1);
    assert.equal(JSON.stringify(ledger.record).includes("Secret detail must be erased."), false);
    const backups = await store.listBackups(identity);
    assert.equal(backups.backups.length, 1);
    assert.deepEqual(backups.backups[0].memory.claims.map(claim => claim.id), ["safe-claim"]);
    assert.equal(JSON.stringify(backups.backups[0]).includes("Secret detail must be erased."), false);
});

test("restoring a pre-erasure backup cannot resurrect a tombstoned claim", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("restore-erased"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "erase", kind: "promise", text: "Never restore this promise.", supportGroups: [[sourceRef("m1", "hash-1", identity)]] });
    memory.summaries.push({ id: "chapter", kind: "chapter", claimIds: ["erase"] });
    await store.write(identity, memory, 0);
    const backup = await store.createBackup(identity);
    await store.eraseClaims(identity, ["erase"]);
    const restored = await store.restoreBackup(identity, backup.backupId);
    assert.equal(restored.status, "restored");
    const current = await store.read(identity);
    assert.deepEqual(current.record.memory.claims, []);
    assert.deepEqual(current.record.memory.summaries, []);
    assert.equal((await store.readLedger(identity)).record.tombstones.length, 1);
});

test("ordinary memory writes are filtered through the persistent erasure ledger", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("write-after-erase"));
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "erase", kind: "fact", text: "Tombstoned fact.", supportGroups: [[sourceRef("m1", "hash-1", identity)]] });
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["erase"] });
    await store.write(identity, memory, 0);
    await store.eraseClaims(identity, ["erase"]);
    const restoredCandidate = structuredClone(memory);
    restoredCandidate.claims.push({ id: "new-safe", kind: "event", text: "New event.", supportGroups: [[sourceRef("m2", "hash-2", identity)]] });
    restoredCandidate.summaries[0].claimIds.push("new-safe");
    const current = await store.read(identity);
    await store.write(identity, restoredCandidate, current.record.revision);
    const after = await store.read(identity);
    assert.deepEqual(after.record.memory.claims.map(claim => claim.id), ["new-safe"]);
    assert.deepEqual(after.record.memory.summaries[0].claimIds, ["new-safe"]);
});

test("backup retention is bounded and restore rejects backups from another chat", async () => {
    const indexedDB = new FakeIndexedDB();
    let tick = 0;
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2, now: () => String(++tick).padStart(4, "0") });
    const identity = resolveConversationMemoryIdentity(context("backup-retention"));
    await store.write(identity, createEmptyConversationMemory(identity), 0);
    const first = await store.createBackup(identity);
    await store.createBackup(identity);
    await store.createBackup(identity);
    const backups = await store.listBackups(identity);
    assert.equal(backups.backups.length, 2);
    assert.equal(backups.backups.some(item => item.backupId === first.backupId), false);
    const other = resolveConversationMemoryIdentity(context("other-chat"));
    await assert.rejects(store.restoreBackup(other, backups.backups[0].backupId), error => error.code === "invalid-backup");
});

test("memory store refuses to overwrite a corrupt persisted record", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("store-corrupt"));
    await store.openDatabase();
    indexedDB.db.stores.get("conversationMemories").values.set(identity.storageKey, {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
        scopeId: identity.scopeId, chatId: identity.chatId, branchId: "foreign",
        schemaVersion: 1, revision: 1, memory: {}, updatedAt: "now"
    });
    const result = await store.read(identity);
    assert.equal(result.status, "corrupt");
    await assert.rejects(store.write(identity, createEmptyConversationMemory(identity), 1), error => error.code === "corrupt-record");
});

test("manual memory UI renders empty/populated states, grounding labels, summaries and escaped claim text", () => {
    const identity = resolveConversationMemoryIdentity(context("ui-render"));
    const empty = createEmptyConversationMemory(identity);
    assert.match(renderConversationMemoryMarkup({ status: "ready", identity, memory: empty, sources: [] }), /No facts saved/);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "verified", kind: "fact", text: "<img src=x onerror=alert(1)>", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m1", "h1", identity), evidenceQuote: "safe quote", evidenceHash: "hash" }]] },
        { id: "manual", kind: "event", text: "Manually checked.", groundingStatus: "manual", supportGroups: [[sourceRef("m2", "h2", identity)]] },
        { id: "unknown", kind: "promise", text: "Not verified.", groundingStatus: "legacy-unverified", supportGroups: [[sourceRef("m3", "h3", identity)]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["verified", "manual", "unknown"] });
    const html = renderConversationMemoryMarkup({ status: "ready", identity, memory, sources: [] });
    assert.doesNotMatch(html, /Verified evidence span|Manually reviewed|Unverified/); assert.match(html, /Source evidence unavailable/);
    assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img src=x/); assert.match(html, /SCENE 1/); assert.doesNotMatch(html, /Scene · scene/);
    assert.match(html, /public but undocumented ConnectionManagerRequestService/);
    const view = buildConversationMemoryView(memory, identity, []);
    assert.equal(view.groups.fact[0].sourceLabel, "Source deleted — memory entry no longer linked");
    assert.equal(view.summaries[0].text, "");
});


test("summary rebuilding includes only current source-backed entries without manual-review exceptions", async () => {
    const indexedDB = new FakeIndexedDB(), store = createConversationMemoryStore({ indexedDB });
    const ctx = { ...context("rebuild-grounding"), chat: [
        { mes: "Current evidence.", is_user: true, extra: { fictionlabMemorySourceId: "m-current" } },
        { mes: "Edited evidence.", is_user: false, extra: { fictionlabMemorySourceId: "m-edited" } }
    ] };
    const identity = resolveConversationMemoryIdentity(ctx);
    const collected = await collectConversationSources(ctx.chat, identity, ctx);
    const sourceMap = new Map(collected.sources.map(source => [source.messageId, source]));
    const currentRef = {
        ...sourceRef("m-current", sourceMap.get("m-current").sourceHash, identity),
        evidenceQuote: "Current evidence.", evidenceHash: "e-current"
    };
    const editedRef = {
        ...sourceRef("m-edited", "old-source-revision", identity),
        evidenceQuote: "Old evidence.", evidenceHash: "e-edited"
    };
    const deletedRef = {
        ...sourceRef("m-deleted", "deleted-source-revision", identity),
        evidenceQuote: "Deleted evidence.", evidenceHash: "e-deleted"
    };
    const manualDeletedRef = {
        ...sourceRef("m-manual-deleted", "manual-deleted-revision", identity),
        evidenceQuote: "Manually reviewed evidence."
    };
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "current", kind: "fact", text: "Current claim.", groundingStatus: "verified", supportGroups: [[currentRef]] },
        { id: "edited", kind: "fact", text: "Edited-source claim.", groundingStatus: "verified", supportGroups: [[editedRef]] },
        { id: "deleted", kind: "event", text: "Deleted-source claim.", groundingStatus: "verified", supportGroups: [[deletedRef]] },
        { id: "manual", kind: "promise", text: "Manually reviewed claim.", groundingStatus: "manual", reviewedAt: "2026-12-30T00:00:00.000Z", supportGroups: [[manualDeletedRef]] },
        { id: "alternative", kind: "decision", text: "Alternative support claim.", groundingStatus: "verified", supportGroups: [[currentRef], [editedRef]] },
        { id: "conjunctive", kind: "relationship", text: "Conjunctive support claim.", groundingStatus: "verified", supportGroups: [[currentRef, editedRef]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: memory.claims.map(claim => claim.id) });
    await store.write(identity, memory, 0);

    const otherIdentity = resolveConversationMemoryIdentity(context("rebuild-other-chat"));
    const otherMemory = createEmptyConversationMemory(otherIdentity);
    otherMemory.claims.push({ id: "other-chat-claim", kind: "fact", text: "Other chat remains untouched.", supportGroups: [[sourceRef("other", "other-hash", otherIdentity)]] });
    otherMemory.summaries.push({ id: "other-scene", kind: "scene", claimIds: ["other-chat-claim"] });
    await store.write(otherIdentity, otherMemory, 0);

    const otherBranchIdentity = resolveConversationMemoryIdentity(context("rebuild-grounding", "branch-b"));
    const otherBranchMemory = createEmptyConversationMemory(otherBranchIdentity);
    otherBranchMemory.claims.push({ id: "other-branch-claim", kind: "fact", text: "Other branch remains untouched.", supportGroups: [[sourceRef("branch", "branch-hash", otherBranchIdentity)]] });
    otherBranchMemory.summaries.push({ id: "branch-scene", kind: "scene", claimIds: ["other-branch-claim"] });
    await store.write(otherBranchIdentity, otherBranchMemory, 0);

    const controller = createConversationMemoryController({ getContext: () => ctx, store });
    await controller.load();
    await controller.rebuildSummaries();

    const persisted = await store.read(identity);
    assert.equal(persisted.status, "valid");
    assert.deepEqual(persisted.record.memory.summaries[0].claimIds, ["current", "alternative"]);
    const persistedClaims = new Map(persisted.record.memory.claims.map(claim => [claim.id, claim]));
    assert.equal(persistedClaims.get("current").groundingStatus, "verified");
    assert.equal(persistedClaims.get("edited").text, "Edited-source claim.", "unrelated claim records are retained");
    assert.equal(persistedClaims.get("deleted").text, "Deleted-source claim.", "ordinary rebuilding does not erase claims");
    assert.equal(persistedClaims.get("manual").groundingStatus, "manual", "manual review status is preserved");
    assert.equal(persistedClaims.get("alternative").groundingStatus, "verified");
    assert.equal(persistedClaims.get("conjunctive").groundingStatus, "verified");
    const displayed = buildConversationMemoryView(persisted.record.memory, identity, collected.sources);
    assert.deepEqual(displayed.summaries[0].claimIds, ["current", "alternative"]);
    assert.equal(displayed.claims.find(claim => claim.id === "manual").effectiveGrounding, "source-unavailable");
    assert.equal(displayed.claims.find(claim => claim.id === "manual").sourceLabel, "Source deleted — memory entry no longer linked");
    assert.equal(displayed.claims.find(claim => claim.id === "edited").effectiveGrounding, "source-unavailable");
    assert.equal(displayed.claims.find(claim => claim.id === "deleted").effectiveGrounding, "source-unavailable");
    assert.equal((await store.readLedger(identity)).record.tombstones.length, 0);
    assert.deepEqual((await store.read(otherIdentity)).record.memory.summaries[0].claimIds, ["other-chat-claim"]);
    assert.deepEqual((await store.read(otherBranchIdentity)).record.memory.summaries[0].claimIds, ["other-branch-claim"]);
});

test("failed summary rebuild leaves the last committed persisted and displayed projection unchanged", async () => {
    const indexedDB = new FakeIndexedDB(), base = createConversationMemoryStore({ indexedDB });
    const ctx = { ...context("rebuild-failed-write"), chat: [
        { mes: "Still current.", is_user: true, extra: { fictionlabMemorySourceId: "m-current" } }
    ] };
    const identity = resolveConversationMemoryIdentity(ctx);
    const collected = await collectConversationSources(ctx.chat, identity, ctx);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "current", kind: "fact", text: "Current claim.", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m-current", collected.sources[0].sourceHash, identity), evidenceQuote: "Still current.", evidenceHash: "e1" }]] },
        { id: "stale", kind: "fact", text: "Stale claim.", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m-deleted", "missing-revision", identity), evidenceQuote: "Missing source.", evidenceHash: "e2" }]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["current", "stale"] });
    await base.write(identity, memory, 0);
    const failingStore = {
        ...base,
        read: identityArg => base.read(identityArg),
        write: async () => { throw new Error("controlled summary write failure"); }
    };
    const controller = createConversationMemoryController({ getContext: () => ctx, store: failingStore });
    await controller.load();
    const beforeRevision = (await base.read(identity)).record.revision;
    const beforeStateProjection = [...controller.getState().memory.summaries[0].claimIds];
    await assert.rejects(controller.rebuildSummaries(), /controlled summary write failure/);
    const after = await base.read(identity);
    assert.equal(after.record.revision, beforeRevision);
    assert.deepEqual(after.record.memory.summaries[0].claimIds, ["current", "stale"]);
    assert.deepEqual(controller.getState().memory.summaries[0].claimIds, beforeStateProjection);
    assert.match(controller.getState().error, /controlled summary write failure/);
});

test("memory UI edits, deletion and permanent erasure persist without manual approval", async () => {
    const indexedDB = new FakeIndexedDB(), store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("ui-persist"));
    const chat = [
        { mes: "Alice lives in Oslo.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } },
        { mes: "They met yesterday.", is_user: false, extra: { fictionlabMemorySourceId: "m2" } },
        { mes: "A promise was made.", is_user: false, extra: { fictionlabMemorySourceId: "m3" } }
    ];
    const ctx = { ...context("ui-persist"), chat }, sources = await collectConversationSources(chat, identity, ctx);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(
        { id: "edit", kind: "fact", text: "Alice lives in Oslo.", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m1", sources.sources[0].sourceHash, identity), evidenceQuote: "Alice lives in Oslo.", evidenceHash: "q1" }]] },
        { id: "delete", kind: "event", text: "They met yesterday.", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m2", sources.sources[1].sourceHash, identity), evidenceQuote: "They met yesterday.", evidenceHash: "q2" }]] },
        { id: "erase", kind: "promise", text: "A promise was made.", groundingStatus: "verified",
            supportGroups: [[{ ...sourceRef("m3", sources.sources[2].sourceHash, identity), evidenceQuote: "A promise was made.", evidenceHash: "q3" }]] }
    );
    memory.summaries.push({ id: "scene", kind: "scene", claimIds: ["edit", "delete", "erase"] });
    await store.write(identity, memory, 0); await store.createBackup(identity);
    const controller = createConversationMemoryController({ getContext: () => ctx, store });
    await controller.load(); await controller.editClaim("edit", "Alice moved to Oslo.", "relationship");
    let persisted = await store.read(identity);
    assert.equal(persisted.record.memory.claims.find(x => x.id === "edit").groundingStatus, "manual");
    assert.equal(persisted.record.memory.claims.find(x => x.id === "edit").kind, "relationship");
    assert.equal(controller.reviewClaim, undefined, "manual review is not part of the memory workflow");
    persisted = await store.read(identity);
    assert.equal(persisted.record.memory.claims.find(x => x.id === "edit").groundingStatus, "manual");
    await controller.deleteClaim("delete"); persisted = await store.read(identity);
    assert.deepEqual(persisted.record.memory.summaries[0].claimIds, ["edit", "erase"]);
    assert.equal((await store.readLedger(identity)).record.tombstones.length, 0);
    await assert.rejects(controller.eraseClaim("erase", false), /confirmation/);
    assert.equal((await controller.eraseClaim("erase", true)).status, "erased");
    persisted = await store.read(identity);
    assert.deepEqual(persisted.record.memory.claims.map(x => x.id), ["edit"]);
    assert.equal((await store.readLedger(identity)).record.tombstones.length, 1);
    assert.equal((await store.listBackups(identity)).backups[0].memory.claims.some(x => x.id === "erase"), false);
    assert.match(controller.getState().notice, /Permanent erasure committed/);
});

test("manual UI rejects cross-chat and stale-source edits without changing persisted claims", async () => {
    const indexedDB = new FakeIndexedDB(), store = createConversationMemoryStore({ indexedDB });
    const a = { ...context("ui-chat-a"), chat: [{ mes: "The original evidence.", is_user: true, extra: { fictionlabMemorySourceId: "m1" } }] };
    const b = { ...context("ui-chat-b"), chat: [] };
    const identity = resolveConversationMemoryIdentity(a), source = (await collectConversationSources(a.chat, identity, a)).sources[0];
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-a", kind: "fact", text: "Original evidence.", groundingStatus: "verified",
        supportGroups: [[{ ...sourceRef("m1", source.sourceHash, identity), evidenceQuote: "original evidence", evidenceHash: "e" }]] });
    await store.write(identity, memory, 0);
    let current = a; const controller = createConversationMemoryController({ getContext: () => current, store });
    await controller.load(); current = b;
    await assert.rejects(controller.editClaim("claim-a", "Foreign edit.", "fact"), /no longer exists/);
    assert.equal((await store.read(identity)).record.memory.claims[0].text, "Original evidence.");
    current = a; a.chat[0].mes = "Changed source content.";
    await assert.rejects(controller.editClaim("claim-a", "Changed claim.", "fact"), /edited|stale/i);
    assert.equal((await store.read(identity)).record.memory.claims[0].text, "Original evidence.");
});

test("manual UI displays corrupt persisted records instead of replacing them with empty memory", async () => {
    const indexedDB = new FakeIndexedDB(), store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("ui-corrupt"));
    await store.openDatabase();
    indexedDB.db.stores.get("conversationMemories").values.set(identity.storageKey, {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
        scopeId: identity.scopeId, chatId: identity.chatId, branchId: "foreign",
        schemaVersion: 1, revision: 9, memory: {}, updatedAt: "bad"
    });
    const controller = createConversationMemoryController({ getContext: () => ({ ...context("ui-corrupt"), chat: [] }), store });
    await controller.load();
    assert.equal(controller.getState().status, "corrupt");
    assert.match(renderConversationMemoryMarkup(controller.getState()), /corrupt|unavailable/i);
});

test("a delayed memory load cannot publish Chat A after switching to Chat B", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const a = { ...context("load-a"), chat: [] }, b = { ...context("load-b"), chat: [] };
    const idA = resolveConversationMemoryIdentity(a), idB = resolveConversationMemoryIdentity(b);
    const memA = createEmptyConversationMemory(idA), memB = createEmptyConversationMemory(idB);
    memA.claims.push({ id: "a", kind: "fact", text: "Only A.", supportGroups: [[sourceRef("a1", "ha", idA)]] });
    memB.claims.push({ id: "b", kind: "fact", text: "Only B.", supportGroups: [[sourceRef("b1", "hb", idB)]] });
    await base.write(idA, memA, 0); await base.write(idB, memB, 0);
    let release, delayed = true;
    const gate = new Promise(resolve => { release = resolve; });
    const store = { ...base, read: async identity => {
        if (identity.storageKey === idA.storageKey && delayed) { delayed = false; await gate; }
        return base.read(identity);
    }};
    let current = a, resolveBReady;
    const bReady = new Promise(resolve => { resolveBReady = resolve; });
    const controller = createConversationMemoryController({
        getContext: () => current, store,
        onStatus: state => {
            if (state.status === "ready" && state.identity?.storageKey === idB.storageKey) resolveBReady();
        }
    });
    const staleLoad = controller.load();
    current = b; controller.onChatChange();
    await bReady;
    release(); await staleLoad;
    assert.equal(controller.getState().identity.storageKey, idB.storageKey);
    assert.deepEqual(controller.getState().memory.claims.map(claim => claim.text), ["Only B."]);
});

test("revision conflicts and failed writes preserve newer durable state and never report success", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("ui-conflict"), chat: [{ mes: "Committed source.", is_user: true, extra: { fictionlabMemorySourceId: "m" } }] };
    const identity = resolveConversationMemoryIdentity(ctx), source = (await collectConversationSources(ctx.chat, identity, ctx)).sources[0];
    const initial = createEmptyConversationMemory(identity);
    initial.claims.push({ id: "keep", kind: "fact", text: "Committed value.", supportGroups: [[sourceRef("m", source.sourceHash, identity)]] });
    await base.write(identity, initial, 0);
    let conflict = true;
    const conflictStore = {
        ...base,
        read: identityArg => base.read(identityArg),
        write: async (identityArg, proposed, expected) => {
            if (conflict) {
                conflict = false;
                const latest = await base.read(identityArg);
                const concurrent = structuredClone(latest.record.memory);
                concurrent.claims[0].text = "Newer external commit.";
                await base.write(identityArg, concurrent, latest.record.revision);
            }
            return base.write(identityArg, proposed, expected);
        }
    };
    const controller = createConversationMemoryController({ getContext: () => ctx, store: conflictStore });
    await controller.load();
    await assert.rejects(controller.editClaim("keep", "Stale UI edit.", "fact"), error => error.code === "revision-conflict");
    assert.equal((await base.read(identity)).record.memory.claims[0].text, "Newer external commit.");
    assert.match(controller.getState().error, /revision conflict/i);
    const failingStore = { ...base, read: identityArg => base.read(identityArg), write: async () => { throw new Error("quota exceeded"); } };
    const failing = createConversationMemoryController({ getContext: () => ctx, store: failingStore });
    await failing.load();
    await assert.rejects(failing.editClaim("keep", "Not committed.", "fact"), /quota exceeded/);
    assert.equal((await base.read(identity)).record.memory.claims[0].text, "Newer external commit.");
    assert.match(failing.getState().error, /quota exceeded/);
});

test("duplicate pending UI mutations are serialized and cannot overwrite one another", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("ui-busy"), chat: [{ mes: "Initial source.", is_user: true, extra: { fictionlabMemorySourceId: "m" } }] };
    const identity = resolveConversationMemoryIdentity(ctx), source = (await collectConversationSources(ctx.chat, identity, ctx)).sources[0];
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim", kind: "fact", text: "Initial.", supportGroups: [[sourceRef("m", source.sourceHash, identity)]] });
    await base.write(identity, memory, 0);
    let release, entered;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const store = { ...base, read: identityArg => base.read(identityArg), write: async (...args) => {
        entered(); await gate; return base.write(...args);
    }};
    const controller = createConversationMemoryController({ getContext: () => ctx, store });
    await controller.load();
    const first = controller.editClaim("claim", "First edit.", "fact");
    await enteredPromise;
    await assert.rejects(controller.deleteClaim("claim"), /already in progress/);
    release(); await first;
    assert.equal((await base.read(identity)).record.memory.claims[0].text, "First edit.");
});

test("switching chats during a pending permanent erasure cannot affect the newly active chat", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const a = { ...context("erase-chat-a"), chat: [] }, b = { ...context("erase-chat-b"), chat: [] };
    const idA = resolveConversationMemoryIdentity(a), idB = resolveConversationMemoryIdentity(b);
    const memoryA = createEmptyConversationMemory(idA), memoryB = createEmptyConversationMemory(idB);
    memoryA.claims.push({ id: "erase-a", kind: "fact", text: "A private fact.", supportGroups: [[sourceRef("a", "ha", idA)]] });
    memoryB.claims.push({ id: "keep-b", kind: "fact", text: "B stays intact.", supportGroups: [[sourceRef("b", "hb", idB)]] });
    await base.write(idA, memoryA, 0); await base.write(idB, memoryB, 0);
    let release, entered;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const store = { ...base, read: identity => base.read(identity), eraseClaims: async (...args) => {
        entered(); await gate; return base.eraseClaims(...args);
    }};
    let current = a; const controller = createConversationMemoryController({ getContext: () => current, store });
    await controller.load();
    const pendingErase = controller.eraseClaim("erase-a", true);
    await enteredPromise;
    current = b; controller.onChatChange();
    await new Promise(resolve => setImmediate(resolve));
    release();
    assert.equal((await pendingErase).status, "stale-chat");
    assert.deepEqual((await base.read(idA)).record.memory.claims, []);
    assert.equal((await base.readLedger(idA)).record.tombstones.length, 1);
    assert.deepEqual((await base.read(idB)).record.memory.claims.map(claim => claim.text), ["B stays intact."]);
    assert.equal(controller.getState().identity.storageKey, idB.storageKey);
});


async function seedVerifiedSummary(store, ctx, label = "source") {
    const identity = resolveConversationMemoryIdentity(ctx);
    const collected = await collectConversationSources(ctx.chat, identity, ctx);
    const source = collected.sources[0];
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "claim-" + label, kind: "fact", text: "Claim " + label,
        groundingStatus: "verified", supportGroups: [[{
            ...sourceRef(source.messageId, source.sourceHash, identity),
            evidenceQuote: source.text, evidenceHash: "evidence-" + label
        }]] });
    memory.summaries.push({ id: "summary-" + label, kind: "scene", claimIds: ["claim-" + label] });
    memory.sourceFingerprint = collected.sourceFingerprint;
    await store.write(identity, memory, 0);
    return identity;
}

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

test("summary rebuild revalidates a source edited while the first persistence write is pending", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("rebuild-edit-during-write"), chat: [
        { mes: "Original source text.", is_user: true, extra: { fictionlabMemorySourceId: "edit-source" } }
    ], saveChat: async () => {} };
    const identity = await seedVerifiedSummary(base, ctx, "edit");
    const entered = deferred(), release = deferred();
    let blocked = false;
    const store = { ...base, write: async (...args) => {
        if (!blocked) { blocked = true; entered.resolve(); await release.promise; }
        return base.write(...args);
    }};
    const controller = createConversationMemoryController({ getContext: () => ctx, store });
    await controller.load();
    const pending = controller.rebuildSummaries();
    await entered.promise;
    ctx.chat[0].mes = "Edited source text.";
    release.resolve();
    await pending;
    const persisted = await base.read(identity);
    assert.deepEqual(persisted.record.memory.summaries, []);
    assert.equal(persisted.record.memory.claims.length, 1, "stale evidence must not silently erase the claim");
    assert.equal(persisted.record.memory.sourceFingerprint, (await collectConversationSources(ctx.chat, identity, ctx)).sourceFingerprint);
});

test("summary rebuild revalidates a source deleted while the first persistence write is pending", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("rebuild-delete-during-write"), chat: [
        { mes: "Source to delete.", is_user: true, extra: { fictionlabMemorySourceId: "delete-source" } }
    ], saveChat: async () => {} };
    const identity = await seedVerifiedSummary(base, ctx, "delete");
    const entered = deferred(), release = deferred();
    let blocked = false;
    const store = { ...base, write: async (...args) => {
        if (!blocked) { blocked = true; entered.resolve(); await release.promise; }
        return base.write(...args);
    }};
    const controller = createConversationMemoryController({ getContext: () => ctx, store });
    await controller.load();
    const pending = controller.rebuildSummaries();
    await entered.promise;
    ctx.chat.splice(0, 1);
    release.resolve();
    await pending;
    const persisted = await base.read(identity);
    assert.deepEqual(persisted.record.memory.summaries, []);
    assert.equal(persisted.record.memory.claims.length, 1);
    assert.equal((await base.readLedger(identity)).record.tombstones.length, 0);
});

test("lifecycle reconciliation racing with UI summary rebuild wins by revision CAS without stale references", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("rebuild-lifecycle-race"), chat: [
        { mes: "Lifecycle source.", is_user: true, extra: { fictionlabMemorySourceId: "lifecycle-source" } }
    ], saveChat: async () => {} };
    const identity = await seedVerifiedSummary(base, ctx, "lifecycle");
    const entered = deferred(), release = deferred();
    const uiStore = { ...base, write: async (...args) => { entered.resolve(); await release.promise; return base.write(...args); } };
    const controller = createConversationMemoryController({ getContext: () => ctx, store: uiStore });
    await controller.load();
    const pendingUi = controller.rebuildSummaries();
    await entered.promise;
    ctx.chat.splice(0, 1);
    const runtime = createConversationMemoryRuntime({ getContext: () => ctx, store: base });
    const lifecycle = runtime.schedule("MESSAGE_DELETED");
    await lifecycle;
    release.resolve();
    await assert.rejects(pendingUi, error => error.code === "revision-conflict");
    const persisted = await base.read(identity);
    assert.deepEqual(persisted.record.memory.claims, []);
    assert.deepEqual(persisted.record.memory.summaries, []);
    assert.deepEqual(controller.getState().memory.claims, [], "UI state must reload the lifecycle writer's committed record");
});

test("concurrent memory revision during a delayed summary rebuild is never overwritten", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("rebuild-revision-race"), chat: [
        { mes: "Stable source.", is_user: true, extra: { fictionlabMemorySourceId: "stable-source" } }
    ] };
    const identity = await seedVerifiedSummary(base, ctx, "revision");
    const entered = deferred(), release = deferred();
    const uiStore = { ...base, write: async (...args) => { entered.resolve(); await release.promise; return base.write(...args); } };
    const controller = createConversationMemoryController({ getContext: () => ctx, store: uiStore });
    await controller.load();
    const pending = controller.rebuildSummaries();
    await entered.promise;
    const latest = await base.read(identity);
    const concurrent = structuredClone(latest.record.memory);
    concurrent.claims.push({ id: "concurrent-claim", kind: "decision", text: "Concurrent committed claim.",
        supportGroups: [[sourceRef("other-source", "other-hash", identity)]] });
    await base.write(identity, concurrent, latest.record.revision);
    release.resolve();
    await assert.rejects(pending, error => error.code === "revision-conflict");
    const persisted = await base.read(identity);
    assert.ok(persisted.record.memory.claims.some(claim => claim.id === "concurrent-claim"));
    assert.ok(persisted.record.memory.claims.some(claim => claim.id === "claim-revision"));
});

test("failed delayed summary write cannot replace a newer committed record", async () => {
    const base = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("rebuild-failed-delayed"), chat: [
        { mes: "Stable source.", is_user: true, extra: { fictionlabMemorySourceId: "stable-source" } }
    ] };
    const identity = await seedVerifiedSummary(base, ctx, "failed");
    const entered = deferred(), release = deferred();
    const failingStore = { ...base, write: async () => { entered.resolve(); await release.promise; throw new Error("controlled delayed failure"); } };
    const controller = createConversationMemoryController({ getContext: () => ctx, store: failingStore });
    await controller.load();
    const pending = controller.rebuildSummaries();
    await entered.promise;
    const latest = await base.read(identity);
    const concurrent = structuredClone(latest.record.memory);
    concurrent.claims.push({ id: "newer-claim", kind: "fact", text: "Newer committed state.",
        supportGroups: [[sourceRef("newer-source", "newer-hash", identity)]] });
    await base.write(identity, concurrent, latest.record.revision);
    release.resolve();
    await assert.rejects(pending, /controlled delayed failure/);
    const persisted = await base.read(identity);
    assert.ok(persisted.record.memory.claims.some(claim => claim.id === "newer-claim"));
    assert.ok(controller.getState().memory.claims.some(claim => claim.id === "newer-claim"), "UI state must reload the latest committed record after write failure");
    assert.equal(persisted.record.revision, latest.record.revision + 1);
});


test("invalid profile-adapter output leaves the last valid persisted memory record unchanged", async () => {
    const store = createConversationMemoryStore({ indexedDB: new FakeIndexedDB() });
    const ctx = { ...context("adapter-preserve"), chat: [
        { mes: "Alice lives in Oslo.", is_user: true, extra: { fictionlabMemorySourceId: "adapter-source" } }
    ] };
    const identity = resolveConversationMemoryIdentity(ctx);
    const collected = await collectConversationSources(ctx.chat, identity);
    const memory = createEmptyConversationMemory(identity);
    memory.claims.push({ id: "last-valid", kind: "fact", text: "Alice lives in Oslo.", groundingStatus: "verified",
        supportGroups: [[{ ...sourceRef("adapter-source", collected.sources[0].sourceHash, identity),
            evidenceQuote: "Alice lives in Oslo.", evidenceHash: "valid-evidence" }]] });
    memory.summaries.push({ id: "last-summary", kind: "scene", claimIds: ["last-valid"] });
    await store.write(identity, memory, 0);
    const before = await store.read(identity);
    const profile = { id: "memory-profile", name: "Memory", api: "openai", model: "gpt-4.1-mini",
        apiMap: { selected: "openai", source: "openai" } };
    ctx.extensionSettings = { disabledExtensions: [], connectionManager: { selectedProfile: "chat-profile", profiles: [profile] }, fictionlab: {} };
    const adapter = createMemoryProfileAdapter({ getContext: () => ctx, loadService: async () => ({
        ConnectionManagerRequestService: {
            getSupportedProfiles: () => [profile],
            getProfile: () => profile,
            validateProfile: value => value.apiMap,
            sendRequest: async () => ({ content: "not valid JSON" })
        }
    }) });
    await adapter.selectProfile("memory-profile");
    const result = await adapter.requestMemory({ prompt: "extract", identity, sources: collected.sources,
        sourceFingerprint: collected.sourceFingerprint });
    assert.equal(result.status, "invalid-response");
    const after = await store.read(identity);
    assert.equal(after.record.revision, before.record.revision);
    assert.deepEqual(after.record.memory, before.record.memory);
});


test("store.read preserves model-generated hierarchy summaries with no matching tombstones", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("preserve-hierarchy"));
    const chat = [{ mes: "Mira entered the archive.", is_user: true,
        extra: { fictionlabMemorySourceId: "preserve-source" } }];
    const collected = await collectConversationSources(chat, identity, chat);
    const source = collected.sources[0];
    const grounded = await validateStructuredMemoryClaims([{
        id: "claim-1", kind: "event", text: "Mira entered the archive.",
        subject: null, reportedSpeaker: null,
        certainty: "explicit", polarity: "affirmative", sceneKey: "scene-1", chapterKey: "chapter-1",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: source.messageId, evidenceQuote: source.text }]]
    }], collected.sources, identity, collected.sources.map(s => ({
        messageId: s.messageId, sourceHash: s.sourceHash, chatId: s.chatId,
        branchId: s.branchId, start: 0, end: s.text.length
    })));
    assert.equal(grounded.rejected.length, 0, JSON.stringify(grounded.rejected));
    const claim = { ...grounded.accepted[0], groundingStatus: "verified" };
    const claimId = claim.id;
    for (const group of claim.supportGroups) for (const ref of group) {
        ref.ownerChunkId = "preserve-chunk";
        ref.evidenceHash = await sha256Hex(ref.evidenceQuote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase());
    }
    const sourceRange = {
        messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: identity.chatId, branchId: identity.branchId,
        start: 0, end: source.text.length, sourceOrdinal: 0
    };
    const summary = {
        id: "memory-summary:scene:" + claimId, kind: "scene", claimIds: [claimId],
        text: "Mira enters the archive.", sourceRanges: [sourceRange],
        sourceFingerprint: collected.sourceFingerprint, modelVersion: MEMORY_MODEL_VERSION, schemaVersion: 1,
        contentHash: JSON.stringify({ text: "Mira enters the archive.", sourceRanges: [sourceRange], parentId: null }),
        revision: 1, createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z",
        key: undefined, partIndex: undefined
    };
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.claims = [claim];
    memory.summaries = [summary];
    await store.write(identity, memory, 0);
    const read = await store.read(identity);
    assert.equal(read.status, "valid");
    assert.equal(read.record.memory.summaries.length, 1, "model-generated summary must be preserved with no matching tombstones");
    assert.deepEqual(read.record.memory.summaries[0].claimIds, [claimId]);
    assert.equal(read.record.memory.summaries[0].id, "memory-summary:scene:" + claimId);
    assert.equal(read.record.memory.summaries[0].revision, 1);
    assert.equal(read.record.memory.summaries[0].createdAt, "2026-12-30T00:00:00.000Z");
    assert.equal(read.record.memory.summaries[0].updatedAt, "2026-12-30T00:00:00.000Z");
    assert.equal(read.record.memory.summaries[0].text, "Mira enters the archive.");
    assert.equal(read.record.memory.summaries[0].contentHash, summary.contentHash);
});

test("store.read prunes a model-generated summary whose backing claim is erased", async () => {
    const indexedDB = new FakeIndexedDB();
    const store = createConversationMemoryStore({ indexedDB });
    const identity = resolveConversationMemoryIdentity(context("prune-hierarchy"));
    const chat = [{ mes: "Mira entered the archive.", is_user: true,
        extra: { fictionlabMemorySourceId: "prune-source" } }];
    const collected = await collectConversationSources(chat, identity, chat);
    const source = collected.sources[0];
    const claim = {
        id: "claim-1", kind: "event", text: "Mira entered the archive.",
        groundingStatus: "verified", sourceContentStatus: "source-attested-truth-not-established",
        sceneKey: "scene-1", chapterKey: "chapter-1", arcKey: null, volumeKey: null,
        groupingStatus: "model-proposed", certainty: "explicit", polarity: "affirmative",
        relation: { type: "none", targetClaimId: null },
        subject: null, subjectCandidate: null, subjectCharacterId: null,
        subjectAttributionStatus: "unresolved", subjectAttributionEvidence: [],
        reportedSpeaker: null, reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null,
        reportedSpeakerStatus: "unresolved", reportedSpeakerAttributionEvidence: [],
        addresseeCharacterId: null, mentionedCharacterIds: [], participantCharacterIds: [],
        participantAttributionStatus: "unresolved", witnessCharacterIds: [],
        attribution: {
            schemaVersion: 2, sourceSpeakers: [], speakerCharacterIds: [], speakerIdentityStatuses: [],
            subject: null, subjectCharacterId: null, subjectStatus: "unresolved", subjectEvidence: [],
            reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved", reportedSpeakerEvidence: [],
            addresseeCharacterId: null, addresseeStatus: "unresolved", mentionedCharacterIds: [],
            participantCharacterIds: [], participantStatus: "unresolved", witnessCharacterIds: []
        },
        eventTime: null, temporalQualifier: null,
        firstSourceOrdinal: 0, firstSourceOffset: 0,
        supportGroups: [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: source.text.length, sourceOrdinal: 0,
            sourceRole: source.role, sourceSpeaker: source.speaker || "",
            sourceSpeakerId: source.speakerId ?? null,
            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
            recipientId: source.recipientId ?? null, evidenceQuote: source.text,
            ownerChunkId: "prune-chunk",
            evidenceHash: await sha256Hex(source.text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase())
        }]]
    };
    const sourceRange = {
        messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: identity.chatId, branchId: identity.branchId,
        start: 0, end: source.text.length, sourceOrdinal: 0
    };
    const summary = {
        id: "memory-summary:scene:pruned", kind: "scene", claimIds: ["claim-1"],
        text: "Mira enters the archive.", sourceRanges: [sourceRange],
        sourceFingerprint: collected.sourceFingerprint, modelVersion: MEMORY_MODEL_VERSION, schemaVersion: 1,
        contentHash: JSON.stringify({ text: "Mira enters the archive.", sourceRanges: [sourceRange], parentId: null }),
        revision: 1, createdAt: "2026-12-30T00:00:00.000Z", updatedAt: "2026-12-30T00:00:00.000Z",
        key: undefined, partIndex: undefined
    };
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = collected.sourceFingerprint;
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.claims = [claim];
    memory.summaries = [summary];
    await store.write(identity, memory, 0);
    await store.eraseClaims(identity, ["claim-1"]);
    const read = await store.read(identity);
    assert.equal(read.status, "valid");
    assert.deepEqual(read.record.memory.claims, []);
    assert.deepEqual(read.record.memory.summaries, []);
});

function memoryJobIdentity(chatId = "memory-job-chat") {
    return resolveConversationMemoryIdentity(context(chatId, "memory-job-branch"));
}

test("durable memory jobs enqueue idempotently without persisting prompts or provider data", async () => {
    const indexedDB = new FakeIndexedDB();
    const jobs = createConversationMemoryJobStore({ indexedDB, now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity();
    const input = { kind: "extract", sourceFingerprint: "source-sha-1", pipelineVersion: "extract-v1" };
    const first = await jobs.enqueue(identity, input);
    const duplicate = await jobs.enqueue(identity, input);
    assert.equal(first.status, "queued");
    assert.equal(duplicate.status, "deduplicated");
    assert.equal(duplicate.job.jobId, first.job.jobId);
    assert.equal(first.job.status, "pending");
    assert.equal(first.job.attempts, 0);
    assert.equal(Object.hasOwn(first.job, "prompt"), false);
    assert.equal(Object.hasOwn(first.job, "providerResponse"), false);
    assert.equal(Object.hasOwn(first.job, "apiKey"), false);
    assert.equal((await jobs.list(identity)).jobs.length, 1);
});

test("memory job claims are leased and a second worker cannot claim an active job", async () => {
    const indexedDB = new FakeIndexedDB();
    const jobs = createConversationMemoryJobStore({ indexedDB, now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity("memory-job-lease");
    await jobs.enqueue(identity, { sourceFingerprint: "source-lease", pipelineVersion: "v1" });
    const first = await jobs.claimNext(identity, { owner: "tab-a", leaseMs: 5000 });
    const second = await jobs.claimNext(identity, { owner: "tab-b", leaseMs: 5000 });
    assert.equal(first.status, "claimed");
    assert.equal(first.job.leaseOwner, "tab-a");
    assert.equal(first.job.attempts, 1);
    assert.equal(second.status, "empty");
});

test("transient memory job failures use bounded exponential retry with deterministic jitter", async () => {
    let clock = "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => clock });
    const identity = memoryJobIdentity("memory-job-retry");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "retry-source", pipelineVersion: "v1", maxAttempts: 3 });
    const claimed = await jobs.claimNext(identity);
    const failed = await jobs.fail(identity, queued.job.jobId, claimed.job.leaseToken, "rate-limited", {
        baseDelayMs: 1000, maxDelayMs: 5000, jitterRatio: 0.1
    });
    assert.equal(failed.job.status, "retry_wait");
    assert.equal(failed.job.lastErrorCode, "rate-limited");
    const delay = Date.parse(failed.job.nextRunAt) - Date.parse(clock);
    assert.ok(delay >= 900 && delay <= 1100);
    assert.equal(failed.job.lastErrorMessage, null, "jobs without diagnostics persist an explicit null, not an absent field");
    assert.equal((await jobs.claimNext(identity)).status, "empty");
    clock = failed.job.nextRunAt;
    const retry = await jobs.claimNext(identity);
    assert.equal(retry.status, "claimed");
    assert.equal(retry.job.attempts, 2);
});

test("permanent failures and exhausted retries become terminal without exposing raw provider errors", async () => {
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity("memory-job-terminal");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "terminal-source", pipelineVersion: "v1", maxAttempts: 1 });
    const claimed = await jobs.claimNext(identity);
    const failed = await jobs.fail(identity, queued.job.jobId, claimed.job.leaseToken,
        "provider-error: https://user:secret@example.invalid/key?token=abc", { retryable: false });
    assert.equal(failed.job.status, "failed");
    assert.equal(failed.job.lastErrorCode, "unknown");
    assert.equal(JSON.stringify(failed.job).includes("secret"), false);
    assert.equal((await jobs.claimNext(identity)).status, "empty");
});

test("cancellation invalidates an in-flight lease so a late worker cannot complete", async () => {
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity("memory-job-cancel");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "cancel-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity);
    const cancelled = await jobs.cancel(identity, queued.job.jobId);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.job.leaseToken, null);
    assert.equal((await jobs.complete(identity, queued.job.jobId, claimed.job.leaseToken)).status, "missing-or-stale");
});

test("expired running jobs recover and stale lease tokens cannot publish after reclamation", async () => {
    let clock = "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => clock });
    const identity = memoryJobIdentity("memory-job-recovery");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "recovery-source", pipelineVersion: "v1" });
    const first = await jobs.claimNext(identity, { owner: "crashed-tab", leaseMs: 1000 });
    clock = "2026-12-30T00:00:02.000Z";
    assert.equal((await jobs.recoverExpired(identity)).recovered, 1);
    const second = await jobs.claimNext(identity, { owner: "recovery-tab", leaseMs: 1000 });
    assert.equal(second.status, "claimed");
    assert.notEqual(second.job.leaseToken, first.job.leaseToken);
    assert.equal((await jobs.complete(identity, queued.job.jobId, first.job.leaseToken)).status, "missing-or-stale");
    assert.equal((await jobs.complete(identity, queued.job.jobId, second.job.leaseToken)).job.status, "completed");
});

test("source fingerprint changes stale active jobs and revoke their worker leases", async () => {
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity("memory-job-invalidate");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "old-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity);
    const result = await jobs.invalidate(identity, "new-source");
    assert.equal(result.invalidated, 1);
    const stored = (await jobs.list(identity)).jobs[0];
    assert.equal(stored.status, "stale");
    assert.equal(stored.leaseToken, null);
    assert.equal((await jobs.complete(identity, queued.job.jobId, claimed.job.leaseToken)).status, "missing-or-stale");
});

test("memory jobs remain isolated by chat and branch identity", async () => {
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => "2026-12-30T00:00:00.000Z" });
    const a = memoryJobIdentity("memory-job-isolation");
    const b = resolveConversationMemoryIdentity({ ...context("memory-job-isolation", "branch-b") });
    await jobs.enqueue(a, { sourceFingerprint: "same-source", pipelineVersion: "v1" });
    await jobs.enqueue(b, { sourceFingerprint: "same-source", pipelineVersion: "v1" });
    assert.equal((await jobs.list(a)).jobs.length, 1);
    assert.equal((await jobs.list(b)).jobs.length, 1);
    assert.notEqual((await jobs.list(a)).jobs[0].jobId, (await jobs.list(b)).jobs[0].jobId);
});


test("explicit retry requeues only failed or cancelled jobs and resets retry counters", async () => {
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => "2026-12-30T00:00:00.000Z" });
    const identity = memoryJobIdentity("memory-job-requeue");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "requeue-source", pipelineVersion: "v1", maxAttempts: 1 });
    const claimed = await jobs.claimNext(identity);
    await jobs.fail(identity, queued.job.jobId, claimed.job.leaseToken, "provider-error", { retryable: false });
    const requeued = await jobs.requeue(identity, queued.job.jobId);
    assert.equal(requeued.status, "requeued");
    assert.equal(requeued.job.status, "pending");
    assert.equal(requeued.job.attempts, 0);
    assert.equal((await jobs.requeue(identity, queued.job.jobId)).status, "not-retryable");
});

test("an expired lease cannot complete even before another worker reclaims it", async () => {
    let clock = "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB: new FakeIndexedDB(), now: () => clock });
    const identity = memoryJobIdentity("memory-job-expired-fence");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "expired-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity, { leaseMs: 1000 });
    clock = "2026-12-30T00:00:02.000Z";
    assert.equal((await jobs.complete(identity, queued.job.jobId, claimed.job.leaseToken)).status, "missing-or-stale");
    assert.equal((await jobs.list(identity)).jobs[0].status, "running");
});


test("memory publication and job completion commit atomically under the active lease", async () => {
    const indexedDB = new FakeIndexedDB();
    const now = () => "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const memoryStore = createConversationMemoryStore({ indexedDB, now });
    const identity = memoryJobIdentity("memory-job-atomic-commit");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "atomic-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity);
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = "atomic-source";
    const saved = await memoryStore.writeFromJob(identity, memory, 0, {
        jobId: queued.job.jobId, leaseToken: claimed.job.leaseToken, sourceFingerprint: "atomic-source"
    });
    assert.equal(saved.revision, 1);
    assert.equal((await memoryStore.read(identity)).record.memory.sourceFingerprint, "atomic-source");
    const job = (await jobs.list(identity)).jobs[0];
    assert.equal(job.status, "completed");
    assert.equal(job.leaseToken, null);
});

test("cancelled generation jobs cannot publish memory through the atomic write path", async () => {
    const indexedDB = new FakeIndexedDB();
    const now = () => "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const memoryStore = createConversationMemoryStore({ indexedDB, now });
    const identity = memoryJobIdentity("memory-job-cancelled-commit");
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "cancelled-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity);
    await jobs.cancel(identity, queued.job.jobId);
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = "cancelled-source";
    await assert.rejects(memoryStore.writeFromJob(identity, memory, 0, {
        jobId: queued.job.jobId, leaseToken: claimed.job.leaseToken, sourceFingerprint: "cancelled-source"
    }), error => error.code === "stale-job-lease");
    assert.equal((await memoryStore.read(identity)).status, "missing");
    assert.equal((await jobs.list(identity)).jobs[0].status, "cancelled");
});

test("memory revision conflicts do not complete the associated generation job", async () => {
    const indexedDB = new FakeIndexedDB();
    const now = () => "2026-12-30T00:00:00.000Z";
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const memoryStore = createConversationMemoryStore({ indexedDB, now });
    const identity = memoryJobIdentity("memory-job-cas");
    const initial = createEmptyConversationMemory(identity);
    initial.sourceFingerprint = "cas-source";
    await memoryStore.write(identity, initial, 0);
    const queued = await jobs.enqueue(identity, { sourceFingerprint: "cas-source", pipelineVersion: "v1" });
    const claimed = await jobs.claimNext(identity);
    await assert.rejects(memoryStore.writeFromJob(identity, initial, 0, {
        jobId: queued.job.jobId, leaseToken: claimed.job.leaseToken, sourceFingerprint: "cas-source"
    }), error => error.code === "revision-conflict");
    assert.equal((await jobs.list(identity)).jobs[0].status, "running");
});


test("restoring a backup with stale knowledge acquisition evidence fails without changing live memory", async () => {
    const indexedDB = new FakeIndexedDB();
    const text = "Mira opened the vault.";
    const ctx = {
        ...context("restore-stale-knowledge", "restore-knowledge-branch"),
        characters: [{ avatar: "mira.png", name: "Mira" }],
        chat: [{
            name: "Mira", mes: text, is_user: false,
            extra: { fictionlabMemorySourceId: "restore-knowledge-source" }
        }]
    };
    const identity = resolveConversationMemoryIdentity(ctx);
    const capture = async () => collectConversationSources(ctx.chat, identity, ctx);
    const store = createConversationMemoryStore({
        indexedDB,
        getCanonicalSources: async () => (await capture()).sources
    });
    const collected = await capture();
    const source = collected.sources[0];
    const ownedRanges = [{
        messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: identity.chatId, branchId: identity.branchId, start: 0, end: text.length
    }];
    const extracted = await validateStructuredMemoryClaims([{
        id: "restore-knowledge-claim", kind: "event", text,
        subject: "Mira", certainty: "explicit", polarity: "affirmative",
        eventTime: null, temporalQualifier: null,
        sceneKey: "restore-scene", chapterKey: "restore-chapter",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [[{ messageId: source.messageId, evidenceQuote: text }]]
    }], collected.sources, identity, ownedRanges);
    assert.equal(extracted.rejected.length, 0, JSON.stringify(extracted.rejected));
    const claim = {
        ...extracted.accepted[0], groundingStatus: "verified",
        supportGroups: await Promise.all(extracted.accepted[0].supportGroups.map(async group => Promise.all(group.map(async ref => ({
            ...ref,
            evidenceHash: await sha256Hex(ref.evidenceQuote.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()),
            ownerChunkId: "restore-test-chunk"
        })))))
    };
    const checked = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: claim.id, characterCandidate: "Mira", mode: "saw",
            scope: "Mira opened the vault", limitations: [],
            supportGroups: [[{ messageId: source.messageId, evidenceQuote: text }]]
        }],
        disclosures: [], knowledgeTransitions: []
    }, [claim], identity, collected.sources, ownedRanges);
    assert.equal(checked.rejected.length, 0, JSON.stringify(checked.rejected));
    assert.equal(checked.accepted.observations.length, 1);

    const memory = createEmptyConversationMemory(identity);
    memory.claims.push(claim);
    memory.knowledgePlane = {
        ...createEmptyKnowledgePlane(identity),
        observations: checked.accepted.observations
    };
    await store.write(identity, memory, 0);
    const backup = await store.createBackup(identity);
    const before = await store.read(identity);
    assert.equal(before.status, "valid");
    assert.equal(before.record.memory.knowledgePlane.observations.length, 1);

    // The backup still has structurally valid evidence, but its source hash no
    // longer matches the live canonical transcript after this edit.
    ctx.chat[0].mes = "Mira never opened the vault.";
    await assert.rejects(
        store.restoreBackup(identity, backup.backupId),
        error => error.code === "knowledge-source-unverified"
    );

    const after = await store.read(identity);
    assert.equal(after.status, "valid");
    assert.equal(after.record.revision, before.record.revision);
    assert.deepEqual(after.record.memory, before.record.memory,
        "failed knowledge restore must not partially replace the last valid memory");
    const backups = await store.listBackups(identity);
    assert.equal(backups.backups.length, 1);
    assert.equal(backups.backups[0].memory.knowledgePlane.observations.length, 1,
        "restore rejection must not mutate the source backup");
});


test("legacy memory without a knowledge plane remains readable without implicit migration", async () => {
    const indexedDB = new FakeIndexedDB();
    const ctx = context("legacy-knowledge-memory", "legacy-knowledge-branch");
    const identity = resolveConversationMemoryIdentity(ctx);
    const store = createConversationMemoryStore({ indexedDB });
    const legacy = createEmptyConversationMemory(identity);
    delete legacy.knowledgePlane;

    const validation = validateConversationMemory(legacy, identity);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    await store.write(identity, legacy, 0);

    const read = await store.read(identity);
    assert.equal(read.status, "valid");
    assert.equal(Object.hasOwn(read.record.memory, "knowledgePlane"), false,
        "reading a legacy memory document must not silently rewrite it into the new plane schema");
});


test("canonical Memory sources apply SillyTavern prompt regex cleaning and remove generic non-narrative blocks", async () => {
    const context = {
        chatId: "regex-cleaning-chat", characterId: 0, characters: [{ avatar: "regex-cleaning.png" }],
        chatMetadata: { integrity: "regex-cleaning-branch" },
        chat: [{ mes: 'The story begins.\\n<build>The city is still being built.</build>\\n<custom_thinking_panel>private payload</custom_thinking_panel><custom_thinking_panel><custom_thinking_panel>nested private payload</custom_thinking_panel>more private</custom_thinking_panel>\\n<!-- tracker comment -->\\n<scene_tracker>huge tracker payload</scene_tracker>\\n<fengine>engine reasoning payload</fengine><sola_easel>rendering panel payload</sola_easel>\\nThe door opens.',
            is_user: false, name: "Julian", extra: { fictionlabMemorySourceId: "regex-cleaning-source" } }]
    };
    const identity = resolveConversationMemoryIdentity(context);
    let call = null;
    const captured = await collectConversationSources(context.chat, identity, {
        ...context,
        getRegexedString(text, placement, options) {
            call = { placement, options };
            return text.replace("The story begins.", "The story opens.");
        }
    });
    assert.equal(call.placement, 2);
    assert.equal(call.options.isPrompt, true);
    assert.equal(captured.sources[0].text.includes("The story opens."), true);
    assert.equal(captured.sources[0].text.includes("The city is still being built."), true);
    assert.equal(captured.sources[0].text.includes("private payload"), false);
    assert.equal(captured.sources[0].text.includes("nested private payload"), false);
    assert.equal(captured.sources[0].text.includes("more private"), false);
    assert.equal(captured.sources[0].text.includes("tracker comment"), false);
    assert.equal(captured.sources[0].text.includes("huge tracker payload"), false);
    assert.equal(captured.sources[0].text.includes("engine reasoning payload"), false);
    assert.equal(captured.sources[0].text.includes("rendering panel payload"), false);
    assert.equal(captured.sources[0].text.includes("The door opens."), true);
    const withoutRegex = await collectConversationSources(context.chat, identity, context);
    assert.notEqual(captured.sources[0].sourceHash, withoutRegex.sources[0].sourceHash);
});
