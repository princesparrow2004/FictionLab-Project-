import test from "node:test";
import { sha256Hex } from "../runtime-contract.js";
import assert from "node:assert/strict";
import {
    createEmptyKnowledgePlane,
    validateProposedKnowledgeRecords,
    validateKnowledgePlane,
    validateKnowledgeChunkRecords,
    reconcileKnowledgePlane,
    eraseKnowledgeRecords,
    applyKnowledgeErasureLedger,
    resolveKnowledgeAcquisitionReferences
} from "../conversation-memory-knowledge.js";
import { validateStructuredMemoryClaims } from "../conversation-memory-structured.js";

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
function proposalGroups(groups) {
    return groups.map(group => group.map(item => ({
        messageId: item.messageId, evidenceQuote: item.evidenceQuote
    })));
}
function observation(claimId, src, mode = "saw", supportGroups = [[ref(src)]]) {
    return { claimId, characterCandidate: "Mira", mode,
        scope: "Mira opened the vault", limitations: [], supportGroups: proposalGroups(supportGroups) };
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

test("ambiguous character aliases without prior mentions are skipped instead of selecting an identity", async () => {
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
    assert.equal(result.rejected.length, 0);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].kind, "observation");
    assert.equal(result.skipped[0].disambiguation, "ambiguous-no-prior-mention");
    assert.match(result.skipped[0].reason, /identity-unresolved/);
});

test("review-required observations cannot be promoted into knows transitions", async () => {
    const acquired = source("m-3", "Mira opened the vault.", 0);
    const later = source("m-3-later", "Mira now believes the vault is safe.", 1);
    const claimId = "event-vault-0003";
    const earlierClaim = claim(claimId, [[ref(acquired)]]);
    const laterClaim = claim(claimId, [[ref(later)]]);
    const earlierResult = await validateProposedKnowledgeRecords({
        observations: [observation(claimId, acquired)],
        disclosures: [], knowledgeTransitions: []
    }, [earlierClaim], identity, [acquired, later], [owned(acquired)]);
    assert.equal(earlierResult.accepted.observations.length, 1);
    assert.equal(earlierResult.accepted.observations[0].admissionStatus, "source-grounded-review-required");

    const transitionInput = {
        claimId, state: "believes",
        acquisition: {
            kind: "observation", characterCandidate: "Mira",
            supportGroups: proposalGroups([[ref(acquired)]])
        },
        supportGroups: proposalGroups([[ref(later)]]), characterCandidate: "Mira"
    };
    const reviewRequiredPromotion = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [],
        knowledgeTransitions: [{ ...transitionInput, state: "knows" }]
    }, [laterClaim], identity, [acquired, later], [owned(later)]);
    assert.equal(reviewRequiredPromotion.accepted.transitions.length, 0);
    assert.ok(reviewRequiredPromotion.rejected.some(item =>
        item.reason === "knows-requires-trusted-deterministic-acquisition"));

    const reviewRequiredBelief = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [], knowledgeTransitions: [transitionInput]
    }, [laterClaim], identity, [acquired, later], [owned(later)]);
    assert.equal(reviewRequiredBelief.accepted.transitions.length, 1);
    const resolution = resolveKnowledgeAcquisitionReferences(
        earlierResult.accepted.observations, [], reviewRequiredBelief.accepted.transitions);
    assert.equal(resolution.valid, true);

    const mergedClaim = claim(claimId, [[ref(acquired)], [ref(later)]]);
    const forgedKnowsPlane = {
        ...planeWith(),
        observations: earlierResult.accepted.observations,
        transitions: [{
            ...resolution.transitions[0],
            state: "knows",
            admissionStatus: "deterministically-established",
            reasonCode: "validated-observation"
        }]
    };
    const persisted = validateKnowledgePlane(forgedKnowsPlane, [mergedClaim], identity,
        [acquired, later], [owned(acquired), owned(later)]);
    assert.equal(persisted.valid, false);
    assert.ok(persisted.errors.some(error => error.includes("without deterministic acquisition")),
        "persisted validation must reject a knows transition backed by a review-required observation");
});

test("merged cross-chunk claims preserve canonical earlier observation evidence without weakening chunk admission", async () => {
    const earlier = source("m-merged-observation", "Mira opened the vault.", 0);
    const companion = source("m-merged-observation-companion", "Mira also saw the silver key.", 1);
    const later = source("m-merged-transition", "Mira believes the vault is safe.", 2);
    const earlierGroup = [ref(earlier), ref(companion)];
    const localClaim = claim("event-merged-observation", [earlierGroup]);
    const admitted = await validateProposedKnowledgeRecords({
        observations: [observation(localClaim.id, earlier, "saw", [earlierGroup])],
        disclosures: [], knowledgeTransitions: []
    }, [localClaim], identity, [earlier, companion, later], [owned(earlier), owned(companion)]);
    assert.equal(admitted.accepted.observations.length, 1);

    const mergedClaim = claim(localClaim.id, [[
        { ...ref(earlier), ownerChunkId: "chunk-earlier" },
        { ...ref(companion), ownerChunkId: "chunk-earlier" },
        { ...ref(later), ownerChunkId: "chunk-later" }
    ]]);
    const persistedPlane = {
        ...planeWith(),
        observations: admitted.accepted.observations
    };
    const finalValidation = validateKnowledgePlane(persistedPlane, [mergedClaim], identity,
        [earlier, companion, later], [owned(earlier), owned(companion), owned(later)]);
    assert.equal(finalValidation.valid, true, JSON.stringify(finalValidation.errors));

    const partialPlane = {
        ...persistedPlane,
        observations: [{
            ...admitted.accepted.observations[0],
            supportGroups: [[ref(earlier)]],
            chronology: {
                firstSourceOrdinal: 0, firstSourceOffset: 0,
                lastSourceOrdinal: 0, lastSourceOffset: earlier.text.length
            }
        }]
    };
    const partialValidation = validateKnowledgePlane(partialPlane, [mergedClaim], identity,
        [earlier, companion, later], [owned(earlier), owned(companion), owned(later)]);
    assert.equal(partialValidation.valid, false,
        "a proper subset of one owner's original conjunctive support group must be rejected");

    const unrelated = source("m-unrelated-observation", "Mira opened the vault.", 3);
    const forgedPlane = {
        ...persistedPlane,
        observations: [{
            ...admitted.accepted.observations[0],
            supportGroups: [[ref(unrelated)]],
            chronology: {
                firstSourceOrdinal: 3, firstSourceOffset: 0,
                lastSourceOrdinal: 3, lastSourceOffset: unrelated.text.length
            }
        }]
    };
    const forgedValidation = validateKnowledgePlane(forgedPlane, [mergedClaim], identity,
        [earlier, companion, later, unrelated], [owned(earlier), owned(companion), owned(later), owned(unrelated)]);
    assert.equal(forgedValidation.valid, false,
        "evidence outside every merged claim support group must remain rejected");

    const durableChunkValidation = validateKnowledgeChunkRecords({
        observations: admitted.accepted.observations, disclosures: [], transitions: []
    }, [mergedClaim], identity, [earlier, companion, later], [owned(earlier), owned(companion), owned(later)]);
    assert.equal(durableChunkValidation.valid, false,
        "the durable chunk boundary must still require exact chunk-local claim support");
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
    const earlierClaim = claim("event-vault-0005", [[ref(first)]]);
    const laterClaim = claim("event-vault-0005", [[ref(later)]]);
    const earlierResult = await validateProposedKnowledgeRecords({
        observations: [observation(earlierClaim.id, first)],
        disclosures: [], knowledgeTransitions: []
    }, [earlierClaim], identity, [first], [owned(first)]);
    const laterResult = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [],
        knowledgeTransitions: [{
            claimId: laterClaim.id, state: "believes",
            acquisition: {
                kind: "observation", characterCandidate: "Mira",
                supportGroups: proposalGroups([[ref(first)]])
            },
            supportGroups: proposalGroups([[ref(later)]]), characterCandidate: "Mira"
        }]
    }, [laterClaim], identity, [first, later], [owned(later)]);
    assert.equal(earlierResult.accepted.observations.length, 1);
    assert.equal(laterResult.accepted.transitions.length, 1);
    const resolution = resolveKnowledgeAcquisitionReferences(
        earlierResult.accepted.observations, [], laterResult.accepted.transitions
    );
    assert.equal(resolution.valid, true);
    const plane = {
        ...planeWith(),
        observations: earlierResult.accepted.observations,
        transitions: resolution.transitions
    };
    // The acquisition source disappears, but the later transition's own source
    // remains byte-for-byte identical at its original ordinal.
    const replacement = source("m-5-replacement", "An unrelated replacement source.", 0);
    const currentSources = [replacement, later];
    const laterSupport = resolution.transitions[0].supportGroups[0][0];
    assert.equal(currentSources[1].sourceOrdinal, laterSupport.sourceOrdinal);
    assert.equal(currentSources[1].sourceHash, laterSupport.sourceHash);
    assert.equal(currentSources[1].text.slice(laterSupport.start, laterSupport.end), laterSupport.evidenceQuote);
    const mergedClaim = claim(earlierClaim.id, [[ref(first)], [ref(later)]]);
    const reconciled = reconcileKnowledgePlane(plane, [mergedClaim], currentSources, identity);
    assert.equal(reconciled.invalid, false);
    assert.equal(reconciled.plane.observations.length, 0);
    assert.equal(reconciled.plane.transitions.length, 0);
    assert.deepEqual(reconciled.removedObservationIds, [earlierResult.accepted.observations[0].id]);
    assert.deepEqual(reconciled.removedTransitionIds, [resolution.transitions[0].id]);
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


test("duplicate references inside one conjunctive support group are rejected", async () => {
    const src = source("m-duplicate-ref", "Mira opened the vault.", 0);
    const acceptedClaim = claim("event-vault-duplicate-ref", [[ref(src)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [observation(acceptedClaim.id, src, "saw", [[ref(src), ref(src)]])],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.observations.length, 0);
    assert.equal(result.rejected.length, 1);
});

async function makeSharedEvidencePlane(src, secondSrc = src) {
    const groups = src === secondSrc ? [[ref(src)]] : [[ref(src)], [ref(secondSrc)]];
    const acceptedClaim = claim("event-vault-erasure-" + src.messageId, groups);
    const result = await validateProposedKnowledgeRecords({
        observations: [
            observation(acceptedClaim.id, src, "saw"),
            observation(acceptedClaim.id, secondSrc, "heard")
        ],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, src === secondSrc ? [src] : [src, secondSrc],
    src === secondSrc ? [owned(src)] : [owned(src), owned(secondSrc)]);
    assert.equal(result.accepted.observations.length, 2);
    return { ...planeWith(), observations: result.accepted.observations };
}

test("explicit source-wide erasure tombstones erase every record citing that source", async () => {
    const src = source("m-source-wide", "Mira opened the vault.", 0);
    const plane = await makeSharedEvidencePlane(src);
    const { tombstones } = await eraseKnowledgeRecords(plane, { sourceHashes: [src.sourceHash] });
    assert.equal(tombstones.filter(item => item.knowledgeScope === "source").length, 1);
    const restored = await applyKnowledgeErasureLedger(plane, { tombstones });
    assert.equal(restored.observations.length, 0);
});

test("explicit evidence-wide erasure tombstones erase matching quotes across sources", async () => {
    const first = source("m-evidence-wide-a", "Mira opened the vault.", 0);
    const second = source("m-evidence-wide-b", "Mira opened the vault.", 1);
    const plane = await makeSharedEvidencePlane(first, second);
    const evidenceHash = await sha256Hex("Mira opened the vault.".normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase());
    const { tombstones } = await eraseKnowledgeRecords(plane, { evidenceHashes: [evidenceHash] });
    assert.equal(tombstones.filter(item => item.knowledgeScope === "evidence").length, 1);
    const restored = await applyKnowledgeErasureLedger(plane, { tombstones });
    assert.equal(restored.observations.length, 0);
});

test("legacy typed source and evidence tombstones without scope markers remain effective only for verified hashes", async () => {
    const src = source("m-legacy-tombstone", "Mira opened the vault.", 0);
    const plane = await makeSharedEvidencePlane(src);
    const sourceTombstone = {
        claimHash: "knowledge-source:" + await sha256Hex(src.sourceHash),
        sourceHashes: [src.sourceHash], evidenceHashes: []
    };
    const evidenceHash = await sha256Hex("mira opened the vault.");
    const evidenceTombstone = {
        claimHash: "knowledge-evidence:" + await sha256Hex(evidenceHash),
        sourceHashes: [], evidenceHashes: [evidenceHash]
    };
    const sourceResult = await applyKnowledgeErasureLedger(plane, { tombstones: [sourceTombstone] });
    const evidenceResult = await applyKnowledgeErasureLedger(plane, { tombstones: [evidenceTombstone] });
    assert.equal(sourceResult.observations.length, 0);
    assert.equal(evidenceResult.observations.length, 0);
    const forged = await applyKnowledgeErasureLedger(plane, { tombstones: [{
        ...sourceTombstone, claimHash: "knowledge-source:" + "0".repeat(64)
    }] });
    assert.equal(forged.observations.length, 2,
        "a typed legacy prefix with a mismatched digest must not erase evidence");
});

test("record tombstones and unscoped historical arrays never become broad erasure instructions", async () => {
    const src = source("m-unscoped-tombstone", "Mira opened the vault.", 0);
    const plane = await makeSharedEvidencePlane(src);
    const unrelatedRecordTombstone = {
        claimHash: "knowledge-record:" + await sha256Hex("unrelated-record"),
        sourceHashes: [src.sourceHash],
        evidenceHashes: [await sha256Hex("Mira opened the vault.")]
    };
    const restored = await applyKnowledgeErasureLedger(plane, { tombstones: [unrelatedRecordTombstone] });
    assert.equal(restored.observations.length, 2);
});


test("explicitly scoped tombstones must bind their scope to the matching content hash", async () => {
    const src = source("m-scoped-hash-binding", "Mira opened the vault.", 0);
    const plane = await makeSharedEvidencePlane(src);
    const wrongSourceHash = await applyKnowledgeErasureLedger(plane, { tombstones: [{
        claimHash: "knowledge-source:" + "0".repeat(64),
        knowledgeScope: "source",
        sourceHashes: [src.sourceHash],
        evidenceHashes: []
    }] });
    const wrongEvidenceHash = await applyKnowledgeErasureLedger(plane, { tombstones: [{
        claimHash: "knowledge-evidence:" + "0".repeat(64),
        knowledgeScope: "evidence",
        sourceHashes: [],
        evidenceHashes: [await sha256Hex("Mira opened the vault.")]
    }] });
    assert.equal(wrongSourceHash.observations.length, 2,
        "a source scope marker cannot authorize erasure when its digest does not bind the source hash");
    assert.equal(wrongEvidenceHash.observations.length, 2,
        "an evidence scope marker cannot authorize erasure when its digest does not bind the evidence hash");
});


test("explicit evidence scope marker cannot erase when its digest does not bind the evidence hash", async () => {
    const src = source("m-evidence-scope-hash-binding", "Mira opened the vault.", 0);
    const plane = await makeSharedEvidencePlane(src);
    const evidenceHash = await sha256Hex("mira opened the vault.");
    const restored = await applyKnowledgeErasureLedger(plane, { tombstones: [{
        claimHash: "knowledge-evidence:" + "0".repeat(64),
        knowledgeScope: "evidence",
        sourceHashes: [],
        evidenceHashes: [evidenceHash]
    }] });
    assert.equal(restored.observations.length, 2,
        "an evidence scope marker cannot authorize erasure when its digest does not bind the evidence hash");
});


test("disclosures bind one explicit host recipient and addressed-only delivery cannot grant knows", async () => {
    const disclosed = source("m-disclosure", "Mira told Celeste the vault is open.", 0, {
        recipientId: "character:celeste.png"
    });
    const later = source("m-disclosure-later", "Mira says Celeste believes the vault is open.", 1);
    const ownedRanges = [owned(disclosed), owned(later)];
    const extracted = await validateStructuredMemoryClaims([{
        id: "provider-disclosure-claim", kind: "event", text: "Celeste believes the vault is open.",
        reportedSpeaker: "Mira",
        certainty: "reported", polarity: "affirmative",
        eventTime: null, temporalQualifier: null,
        sceneKey: "scene-disclosure", chapterKey: "chapter-disclosure",
        relation: { type: "none", targetClaimId: null },
        supportGroups: [
            [{ messageId: disclosed.messageId, evidenceQuote: disclosed.text }],
            [{ messageId: later.messageId, evidenceQuote: later.text }]
        ]
    }], [disclosed, later], identity, ownedRanges);
    assert.equal(extracted.rejected.length, 0, JSON.stringify(extracted.rejected));
    const acceptedClaim = extracted.accepted[0];
    assert.equal(acceptedClaim.reportedSpeakerCharacterId, "character:mira.png");
    const disclosureProposal = {
        claimId: acceptedClaim.id, providerCandidate: "Mira",
        recipientCandidates: ["Celeste"], channel: "spoken",
        supportGroups: proposalGroups([[ref(disclosed)]])
    };
    const transitionProposal = {
        claimId: acceptedClaim.id, characterCandidate: "Celeste", state: "believes",
        acquisition: {
            kind: "disclosure", characterCandidate: "Celeste",
            supportGroups: proposalGroups([[ref(disclosed)]])
        },
        supportGroups: proposalGroups([[ref(later)]])
    };
    const admitted = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [disclosureProposal],
        knowledgeTransitions: [transitionProposal]
    }, [acceptedClaim], identity, [disclosed, later], ownedRanges);
    assert.equal(admitted.rejected.length, 0, JSON.stringify(admitted.rejected));
    assert.equal(admitted.accepted.disclosures.length, 1);
    assert.equal(admitted.accepted.disclosures[0].providerCharacterId, "character:mira.png");
    assert.deepEqual(admitted.accepted.disclosures[0].recipientCharacterIds, ["character:celeste.png"]);
    assert.equal(admitted.accepted.disclosures[0].deliveryStatus, "addressed-only");
    assert.equal(admitted.accepted.transitions.length, 1);
    const resolved = resolveKnowledgeAcquisitionReferences([], admitted.accepted.disclosures, admitted.accepted.transitions);
    assert.equal(resolved.valid, true);
    const plane = {
        ...planeWith(), disclosures: admitted.accepted.disclosures,
        transitions: resolved.transitions
    };
    const persisted = validateKnowledgePlane(plane, [acceptedClaim], identity, [disclosed, later], ownedRanges);
    assert.equal(persisted.valid, true, JSON.stringify(persisted.errors));

    const forgedKnows = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [disclosureProposal],
        knowledgeTransitions: [{ ...transitionProposal, state: "knows" }]
    }, [acceptedClaim], identity, [disclosed, later], ownedRanges);
    assert.equal(forgedKnows.accepted.transitions.length, 0);
    assert.ok(forgedKnows.rejected.some(item =>
        item.reason === "knows-requires-trusted-deterministic-acquisition"));

    const ambiguousBroadcast = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            ...disclosureProposal, recipientCandidates: ["Celeste", "Mira"]
        }], knowledgeTransitions: []
    }, [acceptedClaim], identity, [disclosed, later], ownedRanges);
    assert.equal(ambiguousBroadcast.accepted.disclosures.length, 0,
        "one host addressee must not be expanded into a group disclosure");
});

test("observation with concise scope and exact evidenceQuote passes validation (concise scope, no verbatim copy required)", async () => {
    const src = source("m-scope", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true
    });
    const acceptedClaim = claim("event-scope", [[ref(src)]]);
    // The scope is a concise model summary and is NOT character-for-character
    // present in the evidenceQuote; the exact evidenceQuote still matches source.
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Julian Cross", mode: "overheard",
            scope: "Julian asking how much and handing over papers",
            limitations: [], supportGroups: proposalGroups([[ref(src)]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.observations.length, 1,
        "concise scope with verified evidenceQuote must pass: " + JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.equal(result.skipped.length, 0);
});

test("disclosure with unnamed background NPC recipient is skipped, valid core claims still commit (issue 2)", async () => {
    const src = source("m-attendant", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true, recipientId: null
    });
    const acceptedClaim = claim("event-attendant", [[ref(src)]]);
    acceptedClaim.reportedSpeakerCharacterId = "character:julian.png";
    acceptedClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    // providerCandidate "Julian Cross" resolves to a known character matching the
    // claim's reported speaker; recipientCandidate "Attendant" is an unnamed NPC
    // with no registered character ID and must be skipped, not fail the chunk.
    const result = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            claimId: acceptedClaim.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["Attendant"], channel: "spoken",
            supportGroups: proposalGroups([[ref(src)]])
        }], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.disclosures.length, 0,
        "unresolved NPC disclosure must be skipped: " + JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0,
        "no hard rejection when only an unnamed NPC is unresolved: " + JSON.stringify(result.rejected));
    assert.equal(result.skipped.length, 1,
        "the unresolved NPC disclosure must be recorded as a skipped warning: " + JSON.stringify(result.skipped));
    assert.equal(result.skipped[0].kind, "disclosure");
    assert.match(result.skipped[0].reason, /identity-unresolved/);
});

test("disclosure with unresolved NPC recipient alongside valid core claim commits in the profile boundary", async () => {
    const src = source("m-attendant-claim", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true, recipientId: null
    });
    const acceptedClaim = claim("event-attendant-claim", [[ref(src)]]);
    acceptedClaim.reportedSpeakerCharacterId = "character:julian.png";
    acceptedClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    // A valid disclosure with a registered recipient still commits normally.
    const validSrc = source("m-attendant-valid", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true, recipientId: "character:julian.png"
    });
    const validClaim = claim("event-attendant-valid", [[ref(validSrc)]]);
    validClaim.reportedSpeakerCharacterId = "character:julian.png";
    validClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    const valid = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            claimId: validClaim.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["Julian Cross"], channel: "spoken",
            supportGroups: proposalGroups([[ref(validSrc)]])
        }], knowledgeTransitions: []
    }, [validClaim], identity, [validSrc], [owned(validSrc)]);
    assert.equal(valid.accepted.disclosures.length, 1, "valid disclosure must commit: " + JSON.stringify(valid.rejected));
    assert.equal(valid.rejected.length, 0);
    assert.equal(valid.skipped.length, 0);

    // The same claim with an unresolved NPC recipient is skipped instead of rejected.
    const skipped = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            claimId: acceptedClaim.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["Attendant"], channel: "spoken",
            supportGroups: proposalGroups([[ref(src)]])
        }], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(skipped.accepted.disclosures.length, 0);
    assert.equal(skipped.rejected.length, 0);
    assert.equal(skipped.skipped.length, 1);
});

test("fabricated known-character disclosure still fails closed (issue 2c)", async () => {
    const src = source("m-fabricated", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true, recipientId: null
    });
    // The claim's reported speaker is a different known character, so claiming
    // "Julian Cross" as the provider is a false known-character assertion.
    const acceptedClaim = claim("event-fabricated", [[ref(src)]]);
    acceptedClaim.reportedSpeakerCharacterId = "character:celeste.png";
    acceptedClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    const result = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            claimId: acceptedClaim.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["Celeste"], channel: "spoken",
            supportGroups: proposalGroups([[ref(src)]])
        }], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.disclosures.length, 0);
    assert.equal(result.skipped.length, 0,
        "a falsely claimed known character ID must not be skipped: " + JSON.stringify(result.skipped));
    assert.ok(result.rejected.length > 0, "fabricated known-character disclosure must fail closed: " + JSON.stringify(result.rejected));
    assert.ok(result.rejected.some(item => item.reason === "provider-or-recipient-identity-mismatch"));
});

test("corrupted structural knowledge record still fails closed (issue 2c)", async () => {
    const src = source("m-corrupt", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true, recipientId: null
    });
    const acceptedClaim = claim("event-corrupt", [[ref(src)]], {
        reportedSpeaker: "Julian Cross",
        reportedSpeakerCharacterId: "character:julian.png",
        reportedSpeakerStatus: "resolved-from-host-registry"
    });
    // evidenceQuote that does not match any source slice → structural failure.
    const result = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [{
            claimId: acceptedClaim.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["Julian Cross"], channel: "spoken",
            supportGroups: proposalGroups([[{ messageId: src.messageId, evidenceQuote: "never happened in this source." }]])
        }], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.accepted.disclosures.length, 0);
    assert.equal(result.skipped.length, 0,
        "a structurally corrupted record must not be skipped: " + JSON.stringify(result.skipped));
    assert.ok(result.rejected.length > 0, "corrupted structural record must fail closed: " + JSON.stringify(result.rejected));
});

const dualMiraRegistry = [
    { id: "character:mira-vance", name: "Mira Vance", aliases: ["Mira", "Mira Vance", "Dr. Vance"] },
    { id: "character:mira-chen", name: "Mira Chen", aliases: ["Mira", "Mira Chen", "Agent Chen"] }
];

function buildAmbiguousHistory(totalTurns, mentionsByOrdinal, currentText, extraCurrent = {}) {
    const sources = [];
    for (let i = 0; i < totalTurns; i++) {
        const isLast = i === totalTurns - 1;
        const text = isLast ? currentText : (mentionsByOrdinal[i] || `Quiet corridor turn ${i}.`);
        sources.push(source("m-hist-" + i, text, i, {
            characterRegistry: dualMiraRegistry,
            characterRegistryTrusted: true,
            speaker: isLast ? "Mira" : "Narrator",
            speakerId: null,
            speakerStatus: "unresolved-host-identity",
            ...(isLast ? extraCurrent : {})
        }));
    }
    return sources;
}

test("full-history backward disambiguation resolves ambiguous alias beyond 50 turns via canonical name, unique surname, and unique alias", async () => {
    const cases = [
        { label: "canonical name", mention: "Mira Vance entered the chamber.", expectedId: "character:mira-vance" },
        { label: "unique surname", mention: "Chen checked the perimeter.", expectedId: "character:mira-chen" },
        { label: "unique alias", mention: "Dr. Vance unlocked the desk.", expectedId: "character:mira-vance" }
    ];
    for (const testCase of cases) {
        const sources = buildAmbiguousHistory(65, { 0: testCase.mention }, "Mira opened the vault.");
        const current = sources[sources.length - 1];
        const acceptedClaim = claim("event-backward-" + testCase.label.replace(/\s+/g, "-"), [[ref(current)]]);
        const result = await validateProposedKnowledgeRecords({
            observations: [{
                claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "saw",
                scope: "Mira opening the vault", limitations: [],
                supportGroups: proposalGroups([[ref(current)]])
            }],
            disclosures: [], knowledgeTransitions: []
        }, [acceptedClaim], identity, sources, [owned(current)]);
        assert.equal(result.rejected.length, 0, testCase.label + ": " + JSON.stringify(result.rejected));
        assert.equal(result.skipped.length, 0, testCase.label + ": " + JSON.stringify(result.skipped));
        assert.equal(result.accepted.observations.length, 1, testCase.label);
        assert.equal(result.accepted.observations[0].characterId, testCase.expectedId, testCase.label);
    }
});

test("full-history backward disambiguation picks the most recent unambiguous turn and ignores future turns", async () => {
    const sources = buildAmbiguousHistory(72, {
        5: "Mira Vance signed the pass.",
        62: "Agent Chen locked the hatch.",
        71: "Mira Vance walked in later."
    }, "Mira opened the vault.");
    // Insert a future turn after the current turn (ordinal 70) to confirm we
    // never look forward beyond the current chunk's turn index.
    const current = sources[70];
    sources[70] = source("m-hist-70", "Mira opened the vault.", 70, {
        characterRegistry: dualMiraRegistry,
        characterRegistryTrusted: true,
        speaker: "Mira",
        speakerId: null,
        speakerStatus: "unresolved-host-identity"
    });
    const acceptedClaim = claim("event-recency-tiebreak", [[ref(sources[70])]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "saw",
            scope: "Mira opening the vault", limitations: [],
            supportGroups: proposalGroups([[ref(sources[70])]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, sources, [owned(sources[70])]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.skipped.length, 0, JSON.stringify(result.skipped));
    assert.equal(result.accepted.observations.length, 1);
    assert.equal(result.accepted.observations[0].characterId, "character:mira-chen");
    assert.ok(current);
});

test("same-turn unambiguous tie skips only the ambiguous record and preserves valid sibling records", async () => {
    const sources = buildAmbiguousHistory(58, {
        4: "Mira Vance signed the ledger.",
        52: "Vance and Chen argued over the ledger."
    }, "Mira checked the lock.");
    const sibling = source("m-hist-sibling", "Celeste checked the door.", 58, {
        characterRegistry: [
            ...dualMiraRegistry,
            { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] }
        ],
        characterRegistryTrusted: true,
        speaker: "Celeste",
        speakerId: "character:celeste.png",
        speakerStatus: "unique-host-name"
    });
    const allSources = [...sources, sibling];
    const current = sources[sources.length - 1];
    const ambiguousClaim = claim("event-same-turn-tie", [[ref(current)]]);
    const validClaim = claim("event-valid-sibling", [[ref(sibling)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [
            {
                claimId: ambiguousClaim.id, characterCandidate: "Mira", mode: "saw",
                scope: "Mira checking the lock", limitations: [],
                supportGroups: proposalGroups([[ref(current)]])
            },
            {
                claimId: validClaim.id, characterCandidate: "Celeste", mode: "saw",
                scope: "Celeste checking the door", limitations: [],
                supportGroups: proposalGroups([[ref(sibling)]])
            }
        ],
        disclosures: [], knowledgeTransitions: []
    }, [ambiguousClaim, validClaim], identity, allSources, [owned(current), owned(sibling)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.observations.length, 1, "valid sibling observation must survive");
    assert.equal(result.accepted.observations[0].characterId, "character:celeste.png");
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].kind, "observation");
    assert.equal(result.skipped[0].index, 0);
    assert.equal(result.skipped[0].candidate, "Mira");
    assert.equal(result.skipped[0].disambiguation, "ambiguous-same-turn-tie");
    assert.equal(result.skipped[0].matchedAtOrdinal, 52);
    assert.deepEqual(result.skipped[0].matchedCandidates, ["character:mira-chen", "character:mira-vance"]);
});

test("disclosure backward disambiguation resolves matching speaker and rejects falsely claimed mismatched speaker ID", async () => {
    const disclosureRegistry = [
        ...dualMiraRegistry,
        { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] }
    ];
    const sources = buildAmbiguousHistory(
        55,
        { 0: "Mira Vance held the cipher." },
        "Mira told Celeste the code.",
        { characterRegistry: disclosureRegistry, recipientId: "character:celeste.png" }
    );
    const current = sources[sources.length - 1];
    const matchingClaim = claim("event-disclosure-match", [[ref(current)]]);
    matchingClaim.reportedSpeakerCharacterId = "character:mira-vance";
    matchingClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    const resolved = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [{
            claimId: matchingClaim.id, providerCandidate: "Mira",
            recipientCandidates: ["Celeste"], channel: "spoken",
            supportGroups: proposalGroups([[ref(current)]])
        }],
        knowledgeTransitions: []
    }, [matchingClaim], identity, sources, [owned(current)]);
    assert.equal(resolved.rejected.length, 0, JSON.stringify(resolved.rejected));
    assert.equal(resolved.skipped.length, 0, JSON.stringify(resolved.skipped));
    assert.equal(resolved.accepted.disclosures.length, 1);
    assert.equal(resolved.accepted.disclosures[0].providerCharacterId, "character:mira-vance");
    assert.deepEqual(resolved.accepted.disclosures[0].recipientCharacterIds, ["character:celeste.png"]);

    const mismatchedClaim = claim("event-disclosure-mismatch", [[ref(current)]]);
    mismatchedClaim.reportedSpeakerCharacterId = "character:mira-chen";
    mismatchedClaim.reportedSpeakerStatus = "resolved-from-host-registry";
    const rejected = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [{
            claimId: mismatchedClaim.id, providerCandidate: "Mira",
            recipientCandidates: ["Celeste"], channel: "spoken",
            supportGroups: proposalGroups([[ref(current)]])
        }],
        knowledgeTransitions: []
    }, [mismatchedClaim], identity, sources, [owned(current)]);
    assert.equal(rejected.accepted.disclosures.length, 0);
    assert.equal(rejected.skipped.length, 0);
    assert.equal(rejected.rejected.length, 1);
    assert.equal(rejected.rejected[0].reason, "provider-or-recipient-identity-mismatch");

    const unresolvedClaimSpeaker = claim("event-disclosure-null-speaker", [[ref(current)]]);
    unresolvedClaimSpeaker.reportedSpeakerCharacterId = null;
    unresolvedClaimSpeaker.reportedSpeakerStatus = "unresolved-host-identity";
    const skipped = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [{
            claimId: unresolvedClaimSpeaker.id, providerCandidate: "Mira",
            recipientCandidates: ["Celeste"], channel: "spoken",
            supportGroups: proposalGroups([[ref(current)]])
        }],
        knowledgeTransitions: []
    }, [unresolvedClaimSpeaker], identity, sources, [owned(current)]);
    assert.equal(skipped.accepted.disclosures.length, 0);
    assert.equal(skipped.rejected.length, 0);
    assert.equal(skipped.skipped.length, 1);
    assert.equal(skipped.skipped[0].disambiguation, "disambiguated-claim-speaker-unresolved");
});

test("validateKnowledgePlane accepts concise summarized observation scope at durable storage boundary", async () => {
    const src = source("m-scope-durable", "\"How much?\" Julian Cross asked, while pulling out his papers and handed them to the attendant.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true
    });
    const acceptedClaim = claim("event-scope-durable", [[ref(src)]]);
    const admitted = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Julian Cross", mode: "overheard",
            scope: "Julian asking how much and handing over papers",
            limitations: [], supportGroups: proposalGroups([[ref(src)]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(admitted.accepted.observations.length, 1);
    const durable = validateKnowledgeChunkRecords({
        observations: admitted.accepted.observations, disclosures: [], transitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(durable.valid, true, JSON.stringify(durable.errors));
});

test("disclosure with unnamed incidental providerCandidate 'Attendant' is skipped while sibling observation and claims remain valid", async () => {
    const m1 = source("65ca5043-c0e2-45b6-a245-84b2c23f1742", "Name: Julian Cross\nAge: 18\nTaking a standard war scholarship to Lunmere, he arrives on the island with 40 crowns saved from odd jobs.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross", "Julian"] }],
        characterRegistryTrusted: true
    });
    const m2 = source("30f77b2e-cf2b-49dc-a908-ae476a331ddf", "A porter seized his single trunk before he could object and hefted it toward the funicular steps", 1, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross", "Julian"] }],
        characterRegistryTrusted: true
    });
    const m3 = source("ddf1a951-6c3f-4294-83a7-41e206b0cbc2", "\"How much?\" Julian asked, while pulling out his papers and handed them to the attendant.", 2, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross", "Julian"] }],
        characterRegistryTrusted: true
    });
    const m4 = source("28eb0953-fddb-4745-8510-57908dff91bc", "[Attendant] (Bored, squinting at the page): \"Two bits the head, one bit a trunk. Scholarship letters ride same as anyone else.\"", 3, {
        speaker: "Attendant", speakerId: null, speakerStatus: "unresolved-host-identity",
        recipientId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross", "Julian"] }],
        characterRegistryTrusted: true
    });
    const sources = [m1, m2, m3, m4];
    const ownedRanges = sources.map(src => owned(src));
    const c1End = "Name: Julian Cross\nAge: 18".length;
    const c2Start = m1.text.indexOf("Taking a standard");
    const claim1 = { ...claim("claim_1", [[ref(m1, 0, c1End)]]), kind: "fact" };
    const claim2 = claim("claim_2", [[ref(m1, c2Start, m1.text.length)]]);
    const claim3 = claim("claim_3", [[ref(m2)]]);
    const claim4 = claim("claim_4", [[ref(m3)]]);
    const claim5 = { ...claim("claim_5", [[ref(m4)]]), kind: "fact", reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved-host-identity" };

    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: "claim_4",
            characterCandidate: "Julian",
            mode: "participated",
            scope: "Julian hands his papers to the attendant and speaks to him.",
            limitations: [],
            supportGroups: proposalGroups([[ref(m3)]])
        }],
        disclosures: [{
            claimId: "claim_5",
            providerCandidate: "Attendant",
            recipientCandidates: ["Julian Cross"],
            channel: "spoken",
            supportGroups: proposalGroups([[ref(m4)]])
        }],
        knowledgeTransitions: []
    }, [claim1, claim2, claim3, claim4, claim5], identity, sources, ownedRanges);

    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.observations.length, 1);
    assert.equal(result.accepted.observations[0].claimId, "claim_4");
    assert.equal(result.accepted.observations[0].characterId, "character:julian.png");
    assert.equal(result.accepted.disclosures.length, 0);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].kind, "disclosure");
    assert.equal(result.skipped[0].candidate, "Attendant");
    assert.equal(result.skipped[0].diagnosticReason, "unresolved_character_candidate");
    assert.match(result.skipped[0].reason, /identity-unresolved/);
});

test("falsely claimed canonical char_* IDs fail closed instead of skipping", async () => {
    const src = source("m-fake-id", "char_fake_999 spoke to Julian Cross about the fare.", 0, {
        speaker: "Julian Cross", speakerId: "character:julian.png",
        recipientId: "character:julian.png",
        characterRegistry: [{ id: "character:julian.png", name: "Julian Cross", aliases: ["Julian Cross"] }],
        characterRegistryTrusted: true
    });
    const ev = claim("event-fake-id", [[ref(src)]]);
    ev.reportedSpeakerCharacterId = "character:julian.png";
    ev.reportedSpeakerStatus = "resolved-from-host-registry";

    const obs = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: ev.id, characterCandidate: "char_fake_999", mode: "saw",
            scope: "char_fake_999 spoke", limitations: [], supportGroups: proposalGroups([[ref(src)]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [ev], identity, [src], [owned(src)]);
    assert.equal(obs.skipped.length, 0);
    assert.equal(obs.rejected.length, 1);
    assert.equal(obs.rejected[0].reason, "observation-character-identity-mismatch");

    const prov = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [{
            claimId: ev.id, providerCandidate: "char_fake_999",
            recipientCandidates: ["Julian Cross"], channel: "spoken",
            supportGroups: proposalGroups([[ref(src)]])
        }],
        knowledgeTransitions: []
    }, [ev], identity, [src], [owned(src)]);
    assert.equal(prov.skipped.length, 0);
    assert.equal(prov.rejected.length, 1);
    assert.equal(prov.rejected[0].reason, "provider-or-recipient-identity-mismatch");

    const rec = await validateProposedKnowledgeRecords({
        observations: [],
        disclosures: [{
            claimId: ev.id, providerCandidate: "Julian Cross",
            recipientCandidates: ["char_fake_999"], channel: "spoken",
            supportGroups: proposalGroups([[ref(src)]])
        }],
        knowledgeTransitions: []
    }, [ev], identity, [src], [owned(src)]);
    assert.equal(rec.skipped.length, 0);
    assert.equal(rec.rejected.length, 1);
    assert.equal(rec.rejected[0].reason, "provider-or-recipient-identity-mismatch");
});


test("observation evidenceQuote with \\r\\n vs \\n line-ending difference is normalized and accepted", async () => {
    const src = source("m-nl", "Mira opened the vault.\nThen she entered the archive.", 0);
    // Provider evidenceQuote uses \\r\\n but source uses \\n
    const acceptedClaim = claim("event-vault-nl-0001", [[ref(src, 0, src.text.indexOf("\n"))]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "saw",
            scope: "Mira opened the vault", limitations: [],
            supportGroups: proposalGroups([[{ messageId: src.messageId,
                evidenceQuote: "Mira opened the vault.\r\n" }]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.observations.length, 1);
});

test("observation evidenceQuote with smart quotes is normalized and accepted", async () => {
    const src = source("m-smart", "Mira said \"Hello, world.\" and left.", 0);
    // Provider evidenceQuote uses curly quotes but source uses straight quotes
    const acceptedClaim = claim("event-smart-0001", [[ref(src, 0, src.text.length)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "heard",
            scope: "Mira greeted someone", limitations: [],
            supportGroups: proposalGroups([[{ messageId: src.messageId,
                evidenceQuote: "Mira said \u201cHello, world.\u201d and left." }]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.observations.length, 1);
});

test("observation evidenceQuote with extra whitespace is normalized and accepted", async () => {
    const src = source("m-ws", "Mira  opened   the   vault.", 0);
    // Provider evidenceQuote collapses multiple spaces to single spaces
    const acceptedClaim = claim("event-ws-0001", [[ref(src, 0, src.text.length)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "saw",
            scope: "Mira opened the vault", limitations: [],
            supportGroups: proposalGroups([[{ messageId: src.messageId,
                evidenceQuote: "Mira opened the vault." }]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.observations.length, 1);
});

test("observation ambiguous evidenceQuote after normalization is rejected", async () => {
    const src = source("m-amb", "Mira opened the vault. Mira opened the vault.", 0);
    // Same quote appears twice → ambiguous even after normalization
    const acceptedClaim = claim("event-amb-0001", [[ref(src, 0, src.text.length / 2)]]);
    const result = await validateProposedKnowledgeRecords({
        observations: [{
            claimId: acceptedClaim.id, characterCandidate: "Mira", mode: "saw",
            scope: "Mira opened the vault", limitations: [],
            supportGroups: proposalGroups([[{ messageId: src.messageId,
                evidenceQuote: "Mira opened the vault." }]])
        }],
        disclosures: [], knowledgeTransitions: []
    }, [acceptedClaim], identity, [src], [owned(src)]);
    assert.equal(result.rejected.length, 1);
    assert.ok(result.rejected[0].reason === "support-reference-ambiguous-exact-quote" ||
              result.rejected[0].reason === "support-reference-ambiguous-normalized-quote",
        "expected ambiguous quote error, got: " + result.rejected[0].reason);
});


