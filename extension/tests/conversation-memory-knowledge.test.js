import test from "node:test";
import assert from "node:assert/strict";
import {
    createEmptyKnowledgePlane,
    validateProposedKnowledgeRecords,
    validateKnowledgePlane,
    reconcileKnowledgePlane,
    eraseKnowledgeRecords,
    applyKnowledgeErasureLedger
} from "../conversation-memory-knowledge.js";

const identity = {
    valid: true, scopeKind: "character", scopeId: "mira-avatar.png",
    chatId: "knowledge-audit-chat", branchId: "knowledge-audit-branch"
};
const registry = [
    { id: "character:mira.png", name: "Mira", aliases: ["Mira"] },
    { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] }
];
function source(messageId, text, sourceOrdinal, extra = {}) {
    return {
        messageId, text, sourceOrdinal, sourceHash: "sha256:" + messageId,
        chatId: identity.chatId, branchId: identity.branchId,
        role: "assistant", speaker: "Mira", speakerId: "character:mira.png",
        speakerStatus: "unique-host-name", recipientId: null,
        characterRegistry: registry, characterRegistryTrusted: true, ...extra
    };
}
function ref(src, start = 0, end = src.text.length) {
    return {
        messageId: src.messageId, sourceHash: src.sourceHash,
        chatId: src.chatId, branchId: src.branchId,
        start, end, evidenceQuote: src.text.slice(start, end)
    };
}
function owned(src, start = 0, end = src.text.length) {
    return { messageId: src.messageId, sourceHash: src.sourceHash,
        chatId: src.chatId, branchId: src.branchId, start, end };
}
function claim(id, groups) {
    return { id, kind: "event", supportGroups: groups };
}
function observation(claimId, src, mode = "saw", supportGroups = [[ref(src)]]) {
    return { claimId, characterCandidate: "Mira", mode,
        scope: "Mira opened the vault", limitations: [], supportGroups };
}
function planeWith(identityValue = identity) {
    return createEmptyKnowledgePlane(identityValue);
}

test("new knowledge plane is identity-scoped and legacy-compatible shape is explicit", () => {
    const plane = planeWith();
    assert.equal(plane.schemaVersion, 1);
    assert.equal(plane.revision, 0);
    assert.deepEqual(plane.identity, {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        chatId: identity.chatId, branchId: identity.branchId
    });
    assert.deepEqual(plane.observations, []);
    assert.deepEqual(plane.disclosures, []);
    assert.deepEqual(plane.transitions, []);
});

test("observation evidence cannot weaken an AND claim group into OR alternatives", async () => {
    const first = source("m-1", "Mira opened the vault.", 0);
    const second = source("m-2", "Mira carried the key inside.", 1);
    const acceptedClaim = claim("event-vault-0001", [[ref(first), ref(second)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [[ref(first)], [ref(second)]])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second], [owned(first), owned(second)]);
    assert.equal(result.accepted.observations.length, 0,
        "a conjunctive claim support group must not be split into alternative evidence groups");
    assert.equal(result.rejected.length, 1);
});

test("ambiguous character aliases fail closed instead of selecting an identity", async () => {
    const ambiguousRegistry = [
        { id: "character:one.png", aliases: ["Mira"] },
        { id: "character:two.png", aliases: ["Mira"] }
    ];
    const src = source("m-ambiguous", "Mira opened the vault.", 0, {
        characterRegistry: ambiguousRegistry
    });
    const acceptedClaim = claim("event-vault-0002", [[ref(src)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, src)],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.observations.length, 0);
    assert.match(result.rejected[0].reason, /identity-unresolved/);
});

test("review-required observations cannot be promoted into knows transitions", async () => {
    const src = source("m-3", "Mira opened the vault.", 0);
    const later = source("m-3-later", "Mira now believes the vault is safe.", 1);
    const acceptedClaim = claim("event-vault-0003", [[ref(src)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, src)],
        disclosures: [],
        knowledgeTransitions: [{
            claimId: acceptedClaim.id, state: "knows",
            acquisition: { kind: "observation", recordIndex: 0 },
            supportGroups: [[ref(later)]], characterCandidate: "Mira"
        }]
    }, [acceptedClaim], identity, [src, later], [owned(src), owned(later)]);
    assert.equal(result.accepted.observations.length, 1);
    assert.equal(result.accepted.observations[0].admissionStatus, "source-grounded-review-required");
    assert.equal(result.accepted.transitions.length, 0);
    assert.ok(result.rejected.some(item => item.reason === "knows-requires-deterministic-acquisition"));
});

test("record-only erasure does not erase an independent record sharing the same source evidence", async () => {
    const src = source("m-4", "Mira opened the vault.", 0);
    const acceptedClaim = claim("event-vault-0004", [[ref(src)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [
            observation(acceptedClaim.id, src, "saw"),
            observation(acceptedClaim.id, src, "heard")
        ],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.observations.length, 2);
    const plane = { ...planeWith(), observations: result.accepted.observations };
    const erased = await eraseKnowledgeRecords(plane, { recordIds: [plane.observations[0].id] });
    assert.equal(erased.plane.observations.length, 1);
    const restored = await applyKnowledgeErasureLedger(plane, { tombstones: erased.tombstones });
    assert.equal(restored.observations.length, 1,
        "a record-ID tombstone must not become a source-wide or quote-wide tombstone");
    assert.equal(restored.observations[0].id, plane.observations[1].id);
});

test("reconciliation removes transitions when their acquisition evidence disappears", async () => {
    const first = source("m-5", "Mira opened the vault.", 0);
    const later = source("m-6", "Mira believes the vault is safe.", 1);
    const acceptedClaim = claim("event-vault-0005", [[ref(first)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first)],
        disclosures: [],
        knowledgeTransitions: [{
            claimId: acceptedClaim.id, state: "believes",
            acquisition: { kind: "observation", recordIndex: 0 },
            supportGroups: [[ref(later)]], characterCandidate: "Mira"
        }]
    }, [acceptedClaim], identity, [first, later], [owned(first), owned(later)]);
    assert.equal(result.accepted.observations.length, 1);
    assert.equal(result.accepted.transitions.length, 1);
    const plane = {
        ...planeWith(),
        observations: result.accepted.observations,
        transitions: result.accepted.transitions
    };
    const reconciled = reconcileKnowledgePlane(plane, [acceptedClaim], [{ ...later, sourceOrdinal: 0 }], identity);
    assert.equal(reconciled.invalid, false);
    assert.equal(reconciled.plane.observations.length, 0);
    assert.equal(reconciled.plane.transitions.length, 0);
});

test("malformed persisted knowledge planes fail closed rather than becoming empty", () => {
    const invalid = validateKnowledgePlane({
        schemaVersion: 1, revision: 0,
        identity: { scopeKind: identity.scopeKind, scopeId: identity.scopeId,
            chatId: identity.chatId, branchId: identity.branchId },
        observations: [{ id: "bad" }], disclosures: [], transitions: []
    }, [], identity);
    assert.equal(invalid.valid, false);
    assert.ok(invalid.errors.length > 0);
});


test("malformed alternative support groups are rejected rather than silently dropped", async () => {
    const first = source("m-malformed-a", "Mira opened the vault.", 0);
    const second = source("m-malformed-b", "Mira carried the key inside.", 1);
    const acceptedClaim = claim("event-vault-malformed", [[ref(first)], [ref(second)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [
            [ref(first)],
            [{ ...ref(second), evidenceQuote: "not the canonical source slice" }]
        ])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second], [owned(first), owned(second)]);
    assert.equal(result.accepted.observations.length, 0,
        "a malformed alternative must reject the record instead of being silently discarded");
    assert.equal(result.rejected.length, 1);
});

test("complete support groups may be reordered but cannot be duplicated", async () => {
    const first = source("m-order-a", "Mira opened the vault.", 0);
    const second = source("m-order-b", "Mira carried the key inside.", 1);
    const acceptedClaim = claim("event-vault-order", [[ref(first), ref(second)], [ref(first, 0, 4)]]);
    const reordered = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [[ref(second), ref(first)]])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second], [owned(first), owned(second)]);
    assert.equal(reordered.accepted.observations.length, 1);
    const duplicated = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [
            [ref(first), ref(second)], [ref(second), ref(first)]
        ])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second], [owned(first), owned(second)]);
    assert.equal(duplicated.accepted.observations.length, 0,
        "duplicate alternatives must not be treated as distinct support groups");
});

test("strict subsets and merged alternatives cannot satisfy accepted claim support", async () => {
    const first = source("m-subset-a", "Mira opened the vault.", 0);
    const second = source("m-subset-b", "Mira carried the key inside.", 1);
    const third = source("m-subset-c", "Mira locked the door.", 2);
    const acceptedClaim = claim("event-vault-subset", [[ref(first), ref(second)], [ref(third)]]);
    const subset = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [[ref(first)]])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second, third], [owned(first), owned(second), owned(third)]);
    assert.equal(subset.accepted.observations.length, 0);
    const merged = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, first, "saw", [[ref(first), ref(second), ref(third)]])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [first, second, third], [owned(first), owned(second), owned(third)]);
    assert.equal(merged.accepted.observations.length, 0);
});
