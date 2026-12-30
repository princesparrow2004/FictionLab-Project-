import test from "node:test";
import assert from "node:assert/strict";
import { resolveConversationMemoryIdentity, createEmptyConversationMemory } from "../conversation-memory.js";
import { retrieveConversationMemory } from "../conversation-memory-retrieval.js";
import { validateStructuredMemoryClaims } from "../conversation-memory-structured.js";

const fingerprint = "a".repeat(64);
const identity = resolveConversationMemoryIdentity({ chatId: "retrieval-test-chat", characterAvatar: "retrieval-test.png" });
const memory = { ...createEmptyConversationMemory(identity), sourceFingerprint: fingerprint };
const ledger = {
    storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
    scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
    schemaVersion: 1, revision: 0, tombstones: [], updatedAt: null
};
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

test("tokenizer failures and invalid counts fail closed; exact and overflowing budgets remain atomic", async () => {
    const text = "The silver key is on the table.";
    const sourceHash = "c".repeat(64);
    const registry = [
        { id: "character:mira.png", name: "Mira", aliases: ["Mira"] },
        { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] }
    ];
    const source = {
        messageId: "retrieval-source-1", text, sourceOrdinal: 0, sourceHash,
        chatId: identity.chatId, branchId: identity.branchId, role: "assistant",
        speaker: "Mira", speakerId: "character:mira.png", speakerStatus: "unique-host-name",
        recipientId: null, characterRegistry: registry
    };
    const proposal = {
        id: "retrieval-claim-1", kind: "fact", text, subject: "Mira",
        certainty: "explicit", polarity: "affirmative", eventTime: null,
        temporalQualifier: null, sceneKey: "scene-one", chapterKey: "chapter-one",
        relation: { type: "none", targetClaimId: null }, reportedSpeaker: undefined,
        supportGroups: [[{
            messageId: source.messageId, sourceHash, chatId: identity.chatId,
            branchId: identity.branchId, evidenceQuote: text, start: 0, end: text.length
        }]]
    };
    const owned = [{ messageId: source.messageId, sourceHash, chatId: identity.chatId,
        branchId: identity.branchId, start: 0, end: text.length }];
    const grounded = await validateStructuredMemoryClaims([proposal], [source], identity, [owned]);
    assert.equal(grounded.accepted.length, 1, JSON.stringify(grounded.rejected));
    const withClaim = { ...memory, claims: grounded.accepted };
    const retrieve = (budget, countTokens) => retrieveConversationMemory(withClaim, { claimIds: [proposal.id] }, {
        ...options, budget, ...(countTokens ? { countTokens } : {})
    });

    assert.equal((await retrieve({ maxTokens: 10 }, () => { throw new Error("tokenizer unavailable"); })).status, "budget-unavailable");
    for (const invalid of [NaN, Infinity, -1, "1", null]) {
        const result = await retrieve({ maxTokens: 10 }, () => invalid);
        assert.equal(result.status, "budget-unavailable");
        assert.deepEqual(result.claims, []);
    }
    const exact = await retrieve({ maxCharacters: text.length }, () => text.length);
    assert.equal(exact.status, "ok");
    assert.equal(exact.claims.length, 1);
    const overflow = await retrieve({ maxCharacters: text.length - 1 }, () => 1);
    assert.equal(overflow.status, "ok");
    assert.deepEqual(overflow.claims, []);
    assert.equal(overflow.excluded.length, 1);
    assert.deepEqual((await retrieve({ maxItems: 0 }, () => 1)).claims, []);
    assert.deepEqual((await retrieve({ maxCharacters: 0 }, () => 1)).claims, []);
    assert.deepEqual((await retrieve({ maxTokens: 0 }, () => 1)).claims, []);
    assert.equal((await retrieve({ maxTokens: 0 }, () => 0)).claims.length, 1);
});
