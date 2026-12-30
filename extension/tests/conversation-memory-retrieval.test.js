import test from "node:test";
import assert from "node:assert/strict";
import { resolveConversationMemoryIdentity, createEmptyConversationMemory } from "../conversation-memory.js";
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
function createEmptyCanonicalLedgerStore() {
    const indexedDB = {
        open() {
            const request = {};
            queueMicrotask(() => {
                request.result = {
                    transaction() {
                        const tx = {};
                        tx.objectStore = () => ({
                            get() {
                                const read = {};
                                queueMicrotask(() => {
                                    read.result = undefined;
                                    read.onsuccess?.();
                                    tx.oncomplete?.();
                                });
                                return read;
                            }
                        });
                        return tx;
                    }
                };
                request.onsuccess?.();
            });
            return request;
        }
    };
    return createConversationMemoryStore({ indexedDB });
}
const erasureLedgerStore = createEmptyCanonicalLedgerStore();
const options = { identity, sourceFingerprint: fingerprint, erasureLedger: ledger, erasureLedgerStore };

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
        identity, sourceFingerprint: fingerprint, erasureLedger: ledger, budget: { maxTokens: 0 }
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

test("retrieval never falls back to a supplied ledger when the current store read fails", async () => {
    const staleStore = { readLedger: async () => ({ status: "unavailable", record: null }) };
    const result = await retrieveConversationMemory(memory, {}, { ...options, erasureLedgerStore: staleStore });
    assert.equal(result.status, "erasure-ledger-unavailable");
    assert.deepEqual(result.claims, []);
});

test("retrieval rejects a caller ledger that differs from the current canonical ledger", async () => {
    const stale = { ...ledger, revision: 2, tombstones: [{ claimHash: "b".repeat(64), sourceHashes: [], evidenceHashes: [] }] };
    const result = await retrieveConversationMemory(memory, {}, { ...options, erasureLedger: stale });
    assert.equal(result.status, "erasure-ledger-unavailable");
    assert.deepEqual(result.claims, []);
});
