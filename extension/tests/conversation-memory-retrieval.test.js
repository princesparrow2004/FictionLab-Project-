import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { IDBFactory } from "fake-indexeddb";
import { resolveConversationMemoryIdentity, createEmptyConversationMemory, eraseMemoryClaims } from "../conversation-memory.js";
import { retrieveConversationMemory } from "../conversation-memory-retrieval.js";
import { createConversationMemoryStore } from "../conversation-memory-store.js";

const fingerprint = "a".repeat(64);
const identity = resolveConversationMemoryIdentity({ chatId: "retrieval-test-chat", characterAvatar: "retrieval-test.png" });
const memory = { ...createEmptyConversationMemory(identity), sourceFingerprint: fingerprint };
const ledger = {
    storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
    scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
    schemaVersion: 1, revision: 0, tombstones: [], updatedAt: null
};
// The production accessor reads the platform global. fake-indexeddb stands
// in for the browser-owned global in this isolated Node test process.
globalThis.indexedDB = new IDBFactory();
const options = { identity, sourceFingerprint: fingerprint, erasureLedger: ledger };

test("retrieval rejects absent, empty, malformed, and mismatched current fingerprints", async () => {
    for (const value of [undefined, "", "not-a-hash", "b".repeat(64)]) {
        const result = await retrieveConversationMemory(memory, {}, { ...options, sourceFingerprint: value });
        assert.equal(result.status, value === undefined || value === "" || value === "not-a-hash"
            ? "invalid-request" : "invalid-snapshot");
        assert.deepEqual(result.claims, []);
    }
});

test("retrieval requires a structurally valid identity-bound erasure ledger", async () => {
    for (const value of [undefined, null, {}, { ...ledger, revision: -1 },
        { ...ledger, tombstones: [null] },
        { ...ledger, tombstones: [{ claimHash: "x", sourceHashes: [] }] },
        { ...ledger, tombstones: [{ claimHash: "x", sourceHashes: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] }] },
        { ...ledger, storageKey: "another-chat" }]) {
        const result = await retrieveConversationMemory(memory, {}, { identity, sourceFingerprint: fingerprint, erasureLedger: value });
        assert.equal(result.status, "erasure-ledger-unavailable");
        assert.deepEqual(result.claims, []);
    }
});

test("retrieval validates query collections and option structures without coercion", async () => {
    for (const query of [
        { claimIds: "claim-1" }, { threadIds: {} }, { entityIds: [1] },
        { activeEntityIds: "entity-1" }, { activeCharacterIds: [null] },
        { references: "claim-1" }, { references: { claimIds: "claim-1" } },
        { terms: [false] }, { recentChapterKeys: "chapter-1" }, { arcKeys: {} },
        { volumeKeys: [null] }, { phrase: 42 }, { text: {} }
    ]) {
        const result = await retrieveConversationMemory(memory, query, options);
        assert.equal(result.status, "invalid-request", JSON.stringify(query));
    }
    assert.equal((await retrieveConversationMemory(memory, {}, { ...options, budget: "10" })).status, "invalid-request");
    assert.equal((await retrieveConversationMemory(memory, {}, { ...options, countTokens: "bad" })).status, "invalid-request");
});

test("token budgets fail closed when no tokenizer is supplied", async () => {
    const result = await retrieveConversationMemory(memory, {}, {
        ...options, budget: { maxTokens: 0 }
    });
    assert.equal(result.status, "budget-unavailable");
    assert.equal(result.budget.unit, "unavailable");
    assert.deepEqual(result.claims, []);
});

test("valid empty retrieval applies the mandatory ledger and preserves world-only boundary", async () => {
    const result = await retrieveConversationMemory(memory, {}, options);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims, []);
    assert.deepEqual(result.summaries, []);
    assert.equal(result.budget.tokenCountExact, false);
    const pov = await retrieveConversationMemory(memory, { mode: "character" }, options);
    assert.equal(pov.status, "blocked");
});


test("retrieval allow-lists only the exact world mode before selection", async () => {
    for (const mode of ["character", "group", "CHARACTER", "World", "world-only", "pov", "", null, 7, {}]) {
        const result = await retrieveConversationMemory(memory, { mode }, options);
        assert.ok(["blocked", "invalid-request"].includes(result.status), String(mode));
        assert.deepEqual(result.claims, []);
    }
    assert.equal((await retrieveConversationMemory(memory, { mode: "world" }, options)).status, "ok");
    const characterScoped = await retrieveConversationMemory(memory, { activeCharacterIds: ["character-1"] }, options);
    assert.equal(characterScoped.status, "blocked");
    assert.deepEqual(characterScoped.claims, []);
});

test("retrieval rejects injected and duck-typed ledger stores as production authority", async () => {
    const injectedStore = createConversationMemoryStore({ indexedDB: new IDBFactory() });
    const duckTypedStore = { readLedger: async () => ({ status: "valid", record: ledger }) };
    for (const store of [injectedStore, duckTypedStore]) {
        const result = await retrieveConversationMemory(memory, {}, { ...options, erasureLedgerStore: store });
        assert.equal(result.status, "erasure-ledger-unavailable");
        assert.deepEqual(result.claims, []);
    }
});

test("retrieval rejects a caller ledger that differs from the current canonical ledger", async () => {
    const stale = { ...ledger, revision: 2, tombstones: [{ claimHash: "b".repeat(64), sourceHashes: [], evidenceHashes: [] }] };
    const result = await retrieveConversationMemory(memory, {}, { ...options, erasureLedger: stale });
    assert.equal(result.status, "erasure-ledger-unavailable");
    assert.deepEqual(result.claims, []);
});


test("retrieval module receives an explicit CI syntax check", () => {
    const modulePath = fileURLToPath(new URL("../conversation-memory-retrieval.js", import.meta.url));
    execFileSync(process.execPath, ["--check", modulePath], { stdio: "pipe" });
});


function retrievalClaim(id, identity, text = "The sealed archive contains the map.") {
    return {
        id, kind: "fact", text, modelVersion: 2, certainty: "explicit", polarity: "affirmative",
        sceneKey: "scene-1", chapterKey: "chapter-1", attribution: { sourceSpeakers: [] },
        subject: null, relation: { type: "none" }, firstSourceOrdinal: 0, firstSourceOffset: 0,
        groundingStatus: "manual",
        supportGroups: [[{
            messageId: "message-" + id, sourceHash: "c".repeat(64),
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: text.length, sourceOrdinal: 0, sourceRole: "user", sourceSpeaker: ""
        }]]
    };
}

function retrievalLedger(identity, revision = 0, tombstones = []) {
    return {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
        scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
        schemaVersion: 1, revision, tombstones, updatedAt: revision ? "2026-12-30T00:00:00.000Z" : null
    };
}

async function persistRetrievalLedger(record) {
    const store = createConversationMemoryStore();
    const db = await store.openDatabase();
    await new Promise((resolve, reject) => {
        const tx = db.transaction("memoryErasureLedger", "readwrite");
        tx.objectStore("memoryErasureLedger").put(record);
        tx.oncomplete = resolve;
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("Test ledger write failed."));
    });
}

test("non-empty world retrieval returns eligible claims from the authoritative empty ledger", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-positive-chat", characterAvatar: "retrieval-positive.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-positive", localIdentity));
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-positive"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint,
        erasureLedger: retrievalLedger(localIdentity), budget: { maxItems: 4 }
    });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(item => item.claimId), ["claim-positive"]);
});

test("a persisted claim tombstone removes a real non-empty retrieval candidate", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-tombstone-chat", characterAvatar: "retrieval-tombstone.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-erased", localIdentity));
    const erased = await eraseMemoryClaims(localMemory, ["claim-erased"]);
    const currentLedger = retrievalLedger(localIdentity, 1, erased.tombstones);
    await persistRetrievalLedger(currentLedger);
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-erased"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: currentLedger
    });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims, []);
});

test("an erasure committed during token-budget construction invalidates the retrieval result", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-race-chat", characterAvatar: "retrieval-race.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-raced", localIdentity));
    const initialLedger = retrievalLedger(localIdentity);
    const erased = await eraseMemoryClaims(localMemory, ["claim-raced"]);
    const advancedLedger = retrievalLedger(localIdentity, 1, erased.tombstones);
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-raced"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: initialLedger,
        budget: { maxTokens: 10 },
        countTokens: async () => {
            await persistRetrievalLedger(advancedLedger);
            return 1;
        }
    });
    assert.equal(result.status, "erasure-ledger-changed");
    assert.deepEqual(result.claims, []);
    assert.deepEqual(result.summaries, []);
});


test("ledger rollback and same-revision state mutation invalidate retrieval", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-ledger-state-chat", characterAvatar: "retrieval-ledger-state.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-ledger-state", localIdentity));
    const initialLedger = retrievalLedger(localIdentity, 2);
    const rollbackLedger = retrievalLedger(localIdentity, 1);
    const mutatedLedger = retrievalLedger(localIdentity, 2, [{
        claimHash: "e".repeat(64), sourceHashes: [], evidenceHashes: []
    }]);
    const runAgainstMutation = async nextLedger => {
        await persistRetrievalLedger(initialLedger);
        const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-ledger-state"] }, {
            identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: initialLedger,
            budget: { maxTokens: 10 },
            countTokens: async () => {
                await persistRetrievalLedger(nextLedger);
                return 1;
            }
        });
        assert.equal(result.status, "erasure-ledger-changed");
        assert.deepEqual(result.claims, []);
    };
    await runAgainstMutation(rollbackLedger);
    await runAgainstMutation(mutatedLedger);
});

test("erasing a relation target removes transitive dependants but preserves unrelated claims", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-transitive-chat", characterAvatar: "retrieval-transitive.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    const root = retrievalClaim("claim-root", localIdentity, "The root claim is erased.");
    const middle = { ...retrievalClaim("claim-middle", localIdentity, "The middle claim depends on root."), relation: { type: "update", targetClaimId: "claim-root" } };
    const leaf = { ...retrievalClaim("claim-leaf", localIdentity, "The leaf claim depends on middle."), relation: { type: "correction", targetClaimId: "claim-middle" } };
    const unrelated = retrievalClaim("claim-unrelated", localIdentity, "The unrelated claim survives.");
    localMemory.claims.push(root, middle, leaf, unrelated);
    const erased = await eraseMemoryClaims(localMemory, ["claim-root"]);
    const currentLedger = retrievalLedger(localIdentity, 1, erased.tombstones);
    await persistRetrievalLedger(currentLedger);
    const result = await retrieveConversationMemory(localMemory, {
        claimIds: ["claim-root", "claim-middle", "claim-leaf", "claim-unrelated"]
    }, { identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: currentLedger });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(item => item.claimId), ["claim-unrelated"]);
});

test("a missing summary parent removes its child without removing an unrelated sibling", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-hierarchy-chat", characterAvatar: "retrieval-hierarchy.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(
        retrievalClaim("claim-parent", localIdentity, "The parent claim is erased."),
        retrievalClaim("claim-child", localIdentity, "The child claim remains."),
        retrievalClaim("claim-sibling", localIdentity, "The sibling claim remains.")
    );
    localMemory.summaries.push(
        { id: "summary-parent", kind: "chapter", claimIds: ["claim-parent"] },
        { id: "summary-child", kind: "scene", parentId: "summary-parent", claimIds: ["claim-child"] },
        { id: "summary-sibling", kind: "scene", claimIds: ["claim-sibling"] }
    );
    const erased = await eraseMemoryClaims(localMemory, ["claim-parent"]);
    const currentLedger = retrievalLedger(localIdentity, 1, erased.tombstones);
    await persistRetrievalLedger(currentLedger);
    const result = await retrieveConversationMemory(localMemory, {
        claimIds: ["claim-child", "claim-sibling"]
    }, { identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: currentLedger });
    assert.equal(result.status, "ok");
    assert.equal(result.summaries.some(item => item.id === "summary-child"), false);
    assert.equal(result.summaries.some(item => item.id === "summary-sibling"), true);
});

test("retrieval includes the complete summary ancestor chain for a selected descendant", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-ancestor-chain-chat", characterAvatar: "retrieval-ancestor-chain.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(
        retrievalClaim("claim-grandparent-chain", localIdentity, "The root chapter claim."),
        retrievalClaim("claim-parent-chain", localIdentity, "The parent section claim."),
        retrievalClaim("claim-child-chain", localIdentity, "The selected child scene claim."),
        retrievalClaim("claim-sibling-chain", localIdentity, "An unrelated sibling scene claim.")
    );
    localMemory.summaries.push(
        { id: "summary-grandparent-chain", kind: "chapter", claimIds: ["claim-grandparent-chain"] },
        { id: "summary-parent-chain", kind: "chapter", parentId: "summary-grandparent-chain", claimIds: ["claim-parent-chain"] },
        { id: "summary-child-chain", kind: "scene", parentId: "summary-parent-chain", claimIds: ["claim-child-chain"] },
        { id: "summary-sibling-chain", kind: "scene", parentId: "summary-parent-chain", claimIds: ["claim-sibling-chain"] }
    );
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-child-chain"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: retrievalLedger(localIdentity)
    });
    assert.equal(result.status, "ok");
    const returnedSummaryIds = new Set(result.summaries.map(item => item.id));
    for (const summary of result.summaries) {
        if (summary.parentId) {
            assert.ok(returnedSummaryIds.has(summary.parentId),
                "returned summary " + summary.id + " must include its parent " + summary.parentId);
        }
    }
    const selectedChild = result.summaries.find(item => item.id === "summary-child-chain");
    assert.ok(selectedChild);
    assert.ok(returnedSummaryIds.has(selectedChild.parentId));
    const selectedParent = result.summaries.find(item => item.id === "summary-parent-chain");
    assert.ok(selectedParent);
    assert.ok(returnedSummaryIds.has(selectedParent.parentId));
    assert.ok(!returnedSummaryIds.has("summary-sibling-chain"),
        "ancestor closure must not include an unrelated sibling summary");
});

test("retrieval never resurrects an erased ancestor to complete a summary chain", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-erased-ancestor-chat", characterAvatar: "retrieval-erased-ancestor.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(
        retrievalClaim("claim-erased-ancestor", localIdentity, "The erased root claim."),
        retrievalClaim("claim-retained-descendant", localIdentity, "The retained child claim.")
    );
    localMemory.summaries.push(
        { id: "summary-erased-ancestor", kind: "chapter", claimIds: ["claim-erased-ancestor"] },
        { id: "summary-retained-descendant", kind: "scene", parentId: "summary-erased-ancestor",
            claimIds: ["claim-retained-descendant"] }
    );
    const erased = await eraseMemoryClaims(localMemory, ["claim-erased-ancestor"]);
    const currentLedger = retrievalLedger(localIdentity, 1, erased.tombstones);
    await persistRetrievalLedger(currentLedger);
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-retained-descendant"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: currentLedger
    });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(item => item.claimId), ["claim-retained-descendant"]);
    const returnedSummaryIds = new Set(result.summaries.map(item => item.id));
    assert.ok(!returnedSummaryIds.has("summary-erased-ancestor"));
    assert.ok(!returnedSummaryIds.has("summary-retained-descendant"),
        "the stale descendant node must not survive after its parent is erased");
    for (const summary of result.summaries) {
        assert.ok(!summary.claimIds.includes("claim-erased-ancestor"));
        if (summary.parentId) assert.ok(returnedSummaryIds.has(summary.parentId));
    }
    assert.ok(result.summaries.some(item => item.claimIds.includes("claim-retained-descendant")),
        "a fresh summary for retained evidence may be rebuilt without the erased ancestor");
});

test("conflict groups are excluded atomically when the complete group exceeds the item budget", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-atomic-budget-chat", characterAvatar: "retrieval-atomic-budget.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    const target = retrievalClaim("claim-target", localIdentity);
    const related = {
        ...retrievalClaim("claim-related", localIdentity),
        relation: { type: "correction", targetClaimId: "claim-target" }
    };
    localMemory.claims.push(target, related);
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-related"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint,
        erasureLedger: retrievalLedger(localIdentity), budget: { maxItems: 1 }
    });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims, []);
    assert.deepEqual(result.excluded.map(item => item.claimId).sort(), ["claim-related", "claim-target"]);
});

test("ranking is stable across equivalent claim insertion orders", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-ranking-determinism-chat", characterAvatar: "retrieval-ranking-determinism.png"
    });
    const ranked = ["claim-rank-z", "claim-rank-a", "claim-rank-b"].map(id =>
        retrievalClaim(id, localIdentity, "The archive contains the same relevant fact."));
    const run = async claims => {
        const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
        localMemory.claims.push(...claims);
        const result = await retrieveConversationMemory(localMemory, { terms: "archive" }, {
            identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: retrievalLedger(localIdentity)
        });
        assert.equal(result.status, "ok");
        return result.claims.map(item => item.claimId);
    };
    const forward = await run(ranked);
    const reverse = await run([...ranked].reverse());
    assert.deepEqual(forward, ["claim-rank-a", "claim-rank-b", "claim-rank-z"]);
    assert.deepEqual(reverse, forward);
});

test("character and token budgets exclude an oversized conflict group atomically", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-atomic-multi-budget-chat", characterAvatar: "retrieval-atomic-multi-budget.png"
    });
    const first = retrievalClaim("claim-budget-first", localIdentity, "First competing claim.");
    const second = {
        ...retrievalClaim("claim-budget-second", localIdentity, "Second competing claim."),
        relation: { type: "correction", targetClaimId: "claim-budget-first" }
    };
    const run = async (budget, countTokens) => {
        const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
        localMemory.claims.push(first, second);
        const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-budget-first"] }, {
            identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: retrievalLedger(localIdentity),
            budget, ...(countTokens ? { countTokens } : {})
        });
        assert.equal(result.status, "ok");
        assert.deepEqual(result.claims, []);
        assert.deepEqual(result.excluded.map(item => item.claimId).sort(),
            ["claim-budget-first", "claim-budget-second"]);
    };
    await run({ maxCharacters: 30 });
    await run({ maxTokens: 5 }, async text => text.trim().split(/\s+/).length);
});

test("tokenizer exceptions fail closed for non-empty retrieval", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-tokenizer-error-chat", characterAvatar: "retrieval-tokenizer-error.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-tokenizer", localIdentity));
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-tokenizer"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: retrievalLedger(localIdentity),
        budget: { maxTokens: 10 }, countTokens: async () => { throw new Error("tokenizer unavailable"); }
    });
    assert.equal(result.status, "budget-unavailable");
    assert.deepEqual(result.claims, []);
});

test("retrieval never invokes an own knowledgePlane getter", async () => {
    let getterCalls = 0;
    const hostileMemory = { ...memory };
    Object.defineProperty(hostileMemory, "knowledgePlane", {
        enumerable: true,
        configurable: false,
        get() {
            getterCalls++;
            throw new Error("knowledgePlane must not be accessed during retrieval");
        }
    });
    const result = await retrieveConversationMemory(hostileMemory, {}, options);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims, []);
    assert.equal(getterCalls, 0);
});

test("retrieval never invokes an inherited knowledgePlane getter", async () => {
    let getterCalls = 0;
    const prototype = Object.create(Object.prototype);
    Object.defineProperty(prototype, "knowledgePlane", {
        enumerable: true,
        get() {
            getterCalls++;
            throw new Error("inherited knowledgePlane must not be accessed");
        }
    });
    const hostileMemory = Object.create(prototype);
    Object.defineProperties(hostileMemory, Object.getOwnPropertyDescriptors(memory));
    const result = await retrieveConversationMemory(hostileMemory, {}, options);
    // Custom prototypes are rejected by the existing plain-object boundary;
    // the inherited accessor must remain untouched even on this failure path.
    assert.equal(result.status, "invalid-snapshot");
    assert.deepEqual(result.claims, []);
    assert.equal(getterCalls, 0);
});

test("malformed and inaccessible own knowledgePlane values cannot affect retrieval", async () => {
    const inaccessible = new Proxy({}, {
        get() { throw new Error("knowledgePlane nested getter accessed"); },
        ownKeys() { throw new Error("knowledgePlane enumerated"); },
        getOwnPropertyDescriptor() { throw new Error("knowledgePlane descriptors inspected"); },
        getPrototypeOf() { throw new Error("knowledgePlane prototype inspected"); }
    });
    for (const [index, value] of [null, "malformed", 17, inaccessible].entries()) {
        const hostileMemory = { ...memory, knowledgePlane: value };
        const result = await retrieveConversationMemory(hostileMemory, {}, options);
        assert.equal(result.status, "ok", "knowledgePlane fixture " + index);
        assert.deepEqual(result.claims, []);
    }
});

test("retrieval does not resolve knowledgePlane through the ordinary prototype chain", async () => {
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, "knowledgePlane");
    assert.equal(prior, undefined, "test requires an uncontaminated Object.prototype");
    let getterCalls = 0;
    Object.defineProperty(Object.prototype, "knowledgePlane", {
        configurable: true,
        get() {
            getterCalls++;
            throw new Error("prototype-chain knowledgePlane access is forbidden");
        }
    });
    try {
        const result = await retrieveConversationMemory(memory, {}, options);
        assert.equal(result.status, "ok");
        assert.deepEqual(result.claims, []);
        assert.equal(getterCalls, 0);
    } finally {
        delete Object.prototype.knowledgePlane;
    }
});


test("ranking follows the documented relevance tiers before chronology and stable ID tie-breaks", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-ranking-tiers-chat", characterAvatar: "retrieval-ranking-tiers.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    const explicit = retrievalClaim("claim-explicit-tier", localIdentity, "Explicit reference.");
    const entity = {
        ...retrievalClaim("claim-entity-tier", localIdentity, "Entity reference."),
        subjectCharacterId: "character-entity-tier"
    };
    const termOlder = {
        ...retrievalClaim("claim-term-z", localIdentity, "The needle is archived."),
        firstSourceOrdinal: 4, firstSourceOffset: 8
    };
    const termNewerZ = {
        ...retrievalClaim("claim-term-z-newer", localIdentity, "The needle is recorded."),
        firstSourceOrdinal: 9, firstSourceOffset: 2
    };
    const termNewerA = {
        ...retrievalClaim("claim-term-a-newer", localIdentity, "The needle is preserved."),
        firstSourceOrdinal: 9, firstSourceOffset: 2
    };
    const chapter = {
        ...retrievalClaim("claim-chapter-tier", localIdentity, "Chapter-only reference."),
        chapterKey: "chapter-current-tier"
    };
    const arc = {
        ...retrievalClaim("claim-arc-tier", localIdentity, "Arc-only reference."),
        arcKey: "arc-current-tier"
    };
    const volume = {
        ...retrievalClaim("claim-volume-tier", localIdentity, "Volume-only reference."),
        arcKey: "arc-volume-tier", volumeKey: "volume-current-tier"
    };
    localMemory.claims.push(explicit, entity, termOlder, termNewerZ, termNewerA, chapter, arc, volume);
    const result = await retrieveConversationMemory(localMemory, {
        claimIds: ["claim-explicit-tier"],
        entityIds: ["character-entity-tier"],
        terms: "needle",
        currentChapterKey: "chapter-current-tier",
        arcKeys: ["arc-current-tier"],
        volumeKeys: ["volume-current-tier"]
    }, {
        identity: localIdentity, sourceFingerprint: fingerprint, erasureLedger: retrievalLedger(localIdentity)
    });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.claims.map(item => item.claimId), [
        "claim-explicit-tier",
        "claim-entity-tier",
        "claim-term-a-newer",
        "claim-term-z-newer",
        "claim-term-z",
        "claim-chapter-tier",
        "claim-arc-tier",
        "claim-volume-tier"
    ]);
});

test("corrupt authoritative IndexedDB erasure ledger fails closed without returning claims", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-corrupt-authoritative-ledger-chat",
        characterAvatar: "retrieval-corrupt-authoritative-ledger.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-corrupt-ledger", localIdentity));
    await persistRetrievalLedger({
        ...retrievalLedger(localIdentity, 1),
        tombstones: [null]
    });
    const result = await retrieveConversationMemory(localMemory, { claimIds: ["claim-corrupt-ledger"] }, {
        identity: localIdentity, sourceFingerprint: fingerprint
    });
    assert.equal(result.status, "erasure-ledger-unavailable");
    assert.deepEqual(result.claims, []);
    assert.deepEqual(result.summaries, []);
});


test("invalid tokenizer counts fail closed instead of using character estimates", async () => {
    const localIdentity = resolveConversationMemoryIdentity({
        chatId: "retrieval-invalid-token-count-chat",
        characterAvatar: "retrieval-invalid-token-count.png"
    });
    const localMemory = { ...createEmptyConversationMemory(localIdentity), sourceFingerprint: fingerprint };
    localMemory.claims.push(retrievalClaim("claim-invalid-token-count", localIdentity));
    for (const invalidCount of [NaN, Infinity, -1, "1", null]) {
        const result = await retrieveConversationMemory(localMemory, {
            claimIds: ["claim-invalid-token-count"]
        }, {
            identity: localIdentity, sourceFingerprint: fingerprint,
            erasureLedger: retrievalLedger(localIdentity),
            budget: { maxTokens: 10 },
            countTokens: async () => invalidCount
        });
        assert.equal(result.status, "budget-unavailable", String(invalidCount));
        assert.deepEqual(result.claims, []);
        assert.deepEqual(result.summaries, []);
    }
});

test("non-empty POV character identifiers are blocked even when world mode is requested", async () => {
    const result = await retrieveConversationMemory(memory, {
        mode: "world", povCharacterIds: ["character-pov"]
    }, options);
    assert.equal(result.status, "blocked");
    assert.deepEqual(result.claims, []);
    assert.deepEqual(result.summaries, []);
});
