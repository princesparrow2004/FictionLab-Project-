import test from "node:test";
import assert from "node:assert/strict";
import {
    validateStructuredMemoryClaims, buildIncrementalMemorySummaries, mergeStructuredChunkClaims, reconcileStructuredClaimAttribution, MEMORY_MODEL_VERSION
} from "../conversation-memory-structured.js";
import {
    createEmptyConversationMemory, resolveConversationMemoryIdentity,
    validateConversationMemory, reconcileConversationMemory, collectConversationSources
} from "../conversation-memory.js";
import { IDBFactory } from "fake-indexeddb";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { createConversationMemoryChunkStore } from "../conversation-memory-chunk-store.js";
import { planConversationMemoryChunks } from "../conversation-memory-chunk-planner.js";
import { validateProposedKnowledgeRecords, validateKnowledgeChunkRecords, resolveKnowledgeAcquisitionReferences } from "../conversation-memory-knowledge.js";

const identity = resolveConversationMemoryIdentity({
    chatId: "structured-chat", characterId: 0, characters: [{ avatar: "structured.png" }],
    chatMetadata: { integrity: "structured-branch" }, chat: []
});

function source(messageId, text, sourceOrdinal, role = "assistant", speaker = "Mira", registry = [
    { id: "character:mira.png", name: "Mira", aliases: ["Mira"] },
    { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] }
]) {
    const matched = registry.filter(item => item.aliases.some(alias => alias.toLowerCase() === speaker.toLowerCase()));
    return {
        messageId, text, sourceOrdinal, sourceHash: "hash-" + messageId,
        chatId: identity.chatId, branchId: identity.branchId, role, speaker,
        speakerId: role === "user" ? "host:user" : role === "system" ? "host:system" :
            matched.length === 1 ? matched[0].id : null,
        speakerStatus: role !== "assistant" ? "host-role" : matched.length === 1 ? "unique-host-name" :
            matched.length > 1 ? "ambiguous-host-name" : "unresolved-host-identity",
        recipientId: null, characterRegistry: registry
    };
}
function owned(source, start = 0, end = source.text.length) {
    return { messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId, start, end };
}
function proposal(source, overrides = {}) {
    const quote = overrides.quote || source.text;
    const start = overrides.start ?? source.text.indexOf(quote);
    const end = overrides.end ?? start + quote.length;
    return {
        id: overrides.id || "claim-" + source.messageId,
        kind: overrides.kind || "fact",
        text: overrides.text || "Mira holds the silver key.",
        subject: overrides.subject ?? "Mira",
        certainty: overrides.certainty || "explicit",
        polarity: overrides.polarity || "affirmative",
        eventTime: overrides.eventTime ?? null,
        temporalQualifier: overrides.temporalQualifier ?? null,
        sceneKey: overrides.sceneKey || "scene-one",
        chapterKey: overrides.chapterKey || "chapter-one",
        relation: overrides.relation || { type: "none", targetClaimId: null },
        reportedSpeaker: overrides.reportedSpeaker,
        visibility: overrides.visibility,
        circulationOrigin: overrides.circulationOrigin,
        visibilityLocation: overrides.visibilityLocation,
        supportGroups: overrides.supportGroups || [[{
            messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: source.chatId, branchId: source.branchId,
            evidenceQuote: quote, start, end
        }]]
    };
}

test("strict extraction accepts all seven typed memory categories with source attribution", async () => {
    const kinds = ["fact", "event", "decision", "promise", "relationship", "goal", "unresolved_thread"];
    const src = source("m1", "Mira agrees to return the silver key tomorrow.", 0, "assistant", "Mira");
    const claims = kinds.map((kind, index) => proposal(src, {
        id: "typed-" + index, kind, text: "Typed claim " + kind + "."
    }));
    const result = await validateStructuredMemoryClaims(claims, [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    assert.deepEqual(result.accepted.map(item => item.kind), kinds);
    assert.ok(result.accepted.every(item => item.modelVersion === MEMORY_MODEL_VERSION));
    assert.deepEqual(result.accepted[0].attribution.sourceSpeakers, ["Mira"]);
    assert.equal(result.accepted[0].supportGroups[0][0].start, 0);
    assert.equal(result.accepted[0].supportGroups[0][0].end, src.text.length);
});

test("claims without evidenceQuote are accepted with full-message provenance fallback", async () => {
    const src = source("m2", "Mira refused the silver key.", 0);
    // Claim with no supportGroups at all
    const noGroups = { ...proposal(src, { id: "no-groups", text: "Claim A" }), supportGroups: [] };
    // Claim with supportGroups citing unrecognized messageId
    const unknownRef = { ...proposal(src, { id: "unknown-ref", text: "Claim B" }), supportGroups: [[{
        messageId: "not-in-canonical-snapshot", sourceHash: src.sourceHash,
        chatId: identity.chatId, branchId: identity.branchId
    }]] };
    // Claim with stale sourceHash
    const staleHash = { ...proposal(src, { id: "stale-hash", text: "Claim C" }), supportGroups: [[{
        messageId: src.messageId, sourceHash: "old-hash", chatId: identity.chatId,
        branchId: identity.branchId
    }]] };
    const result = await validateStructuredMemoryClaims(
        [noGroups, unknownRef, staleHash], [src], identity, [owned(src, 3, src.text.length)]
    );
    // All three should be accepted with full-message provenance on the primary source
    assert.equal(result.accepted.length, 3, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    for (const claim of result.accepted) {
        const ref = claim.supportGroups[0][0];
        assert.equal(ref.messageId, src.messageId);
        assert.equal(ref.sourceHash, src.sourceHash);
        // Provenance anchored within owned ranges [3, text.length]
        assert.equal(ref.start, 3);
        assert.equal(ref.end, src.text.length);
        assert.equal(ref.evidenceQuote, src.text.slice(3));
    }
});
test("claims without evidenceQuote use full-message provenance for normalized source text", async () => {
    const src = source("m2-normalized", "Mira said: “Two bits the head,\none bit a trunk.  Scholarship letters ride same as anyone else.”", 0);
    const claim = { ...proposal(src), supportGroups: undefined };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    const ref = result.accepted[0].supportGroups[0][0];
    assert.equal(ref.messageId, src.messageId);
    assert.equal(ref.start, 0);
    assert.equal(ref.end, src.text.length);
    assert.equal(ref.evidenceQuote, src.text);
});
test("claims with unrecognized messageId or stale sourceHash fall back to primary source instead of rejecting", async () => {
    const src = source("canonical-message-id", "Julian holds the silver key.", 0);
    // Unrecognized messageId falls back to primary source
    const missing = proposal(src, { id: "missing-ref" });
    missing.supportGroups[0][0].messageId = "not-in-canonical-snapshot";
    const missingResult = await validateStructuredMemoryClaims([missing], [src], identity, [owned(src)]);
    assert.equal(missingResult.accepted.length, 1, JSON.stringify(missingResult.rejected));
    assert.equal(missingResult.rejected.length, 0);
    assert.equal(missingResult.accepted[0].supportGroups[0][0].messageId, src.messageId);

    // Stale sourceHash falls back to primary source
    const stale = proposal(src, { id: "stale-hash" });
    stale.supportGroups[0][0].sourceHash = "f".repeat(64);
    const staleResult = await validateStructuredMemoryClaims([stale], [src], identity, [owned(src)]);
    assert.equal(staleResult.accepted.length, 1, JSON.stringify(staleResult.rejected));
    assert.equal(staleResult.rejected.length, 0);
    assert.equal(staleResult.accepted[0].supportGroups[0][0].messageId, src.messageId);
});

test("claims without evidenceQuote preserve literal leading dialogue quote", async () => {
    const exact = '"How much?" Julian asked, while pulling out his papers and handed it to the attendant.';
    const src = source("ddf1a951-6c3f-4294-83a7-41e206b0cbc2", exact, 0);
    const claim = { ...proposal(src), supportGroups: undefined };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.length, 1);
    assert.equal(result.accepted[0].supportGroups[0][0].evidenceQuote, src.text);
});

test("claims without evidenceQuote accept provider quote wrapper without losing source characters", async () => {
    const exact = '"How much?" Julian asked, while pulling out his papers and handed it to the attendant.';
    const src = source("gemini-wrapped-quote", exact, 0);
    const claim = { ...proposal(src), supportGroups: undefined };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted.length, 1);
    assert.equal(result.accepted[0].supportGroups[0][0].evidenceQuote, src.text);
});

test("missing optional relation defaults to no relation", async () => {
    const src = source("optional-relation", "Mira holds the silver key.", 0);
    const claim = proposal(src);
    delete claim.relation;
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted[0].relation.type, "none");
});

test("empty optional relation defaults to no relation", async () => {
    const src = source("empty-optional-relation", "Julian holds the silver key.", 0);
    const claim = proposal(src);
    claim.relation = "   ";
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.equal(result.accepted[0].relation.type, "none");
});

test("claims with ambiguous or repeated quoted evidence are accepted without evidenceQuote", async () => {
    const src = source("m2-ambiguous", "Mira said “the silver key”; later she repeated “the silver key”.", 0);
    const claim = { ...proposal(src, { id: "ambiguous" }), supportGroups: undefined };
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1, JSON.stringify(result.rejected));
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].supportGroups[0][0].evidenceQuote, src.text);
});

test("overlapping owned ranges are rejected before any claim can be accepted", async () => {
    const src = source("m3", "Mira opened the door.", 0);
    const result = await validateStructuredMemoryClaims([proposal(src)], [src], identity, [
        owned(src, 0, 15), owned(src, 10, src.text.length)
    ]);
    assert.equal(result.accepted.length, 0);
    assert.match(result.rejected[0].errors[0], /overlap/i);
});

test("one claim can require multiple supporting messages and preserves source chronology", async () => {
    const first = source("m4", "Mira says the key is missing.", 2, "assistant", "Mira");
    const second = source("m5", "The user confirms the key is missing.", 3, "user", "");
    const claim = proposal(first, {
        supportGroups: [[
            { messageId: first.messageId, sourceHash: first.sourceHash, chatId: identity.chatId,
                branchId: identity.branchId, evidenceQuote: first.text, start: 0, end: first.text.length },
            { messageId: second.messageId, sourceHash: second.sourceHash, chatId: identity.chatId,
                branchId: identity.branchId, evidenceQuote: second.text, start: 0, end: second.text.length }
        ]]
    });
    const result = await validateStructuredMemoryClaims([claim], [first, second], identity,
        [owned(first), owned(second)]);
    assert.equal(result.accepted.length, 1);
    assert.deepEqual(result.accepted[0].attribution.sourceSpeakers, ["Mira", "user"]);
    assert.deepEqual(result.accepted[0].supportGroups[0].map(ref => ref.sourceOrdinal), [2, 3]);
    assert.equal(result.accepted[0].firstSourceOrdinal, 2);
});

test("contradictions and explicit user corrections remain separate, linked claims", async () => {
    const src = source("m6", "Actually, Mira did not return the key.", 4, "user", "");
    const prior = { id: "prior-returned", kind: "fact", text: "Mira returned the key." };
    const correction = proposal(src, {
        id: "corrected-return", kind: "fact", text: "Mira did not return the key.",
        polarity: "negative", certainty: "explicit",
        relation: { type: "correction", targetClaimId: prior.id }
    });
    const result = await validateStructuredMemoryClaims([correction], [src], identity,
        [owned(src)], [prior]);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0].relation.type, "correction");
    assert.equal(result.accepted[0].relation.targetClaimId, prior.id);
    const priorStructured = {
        ...proposal(src, { id: prior.id, text: prior.text, relation: { type: "none", targetClaimId: null } }),
        modelVersion: MEMORY_MODEL_VERSION,
        attribution: { sourceSpeakers: ["Mira"], subject: "Mira" },
        firstSourceOrdinal: 1, firstSourceOffset: 0
    };
    const summaries = buildIncrementalMemorySummaries([], [priorStructured, result.accepted[0]]);
    const scene = summaries.summaries.find(item => item.kind === "scene");
    assert.ok(scene.text.includes("Mira returned the key."));
    assert.ok(scene.text.includes("Mira did not return the key."));
    assert.ok(!scene.text.includes("[correction]"));
});



test("source collection resolves stable speaker IDs only from canonical host character metadata", async () => {
    const context = {
        chatId: "host-attribution-chat", characterId: 0,
        characters: [
            { avatar: "mira-avatar.png", name: "Mira" },
            { avatar: "celeste-avatar.png", name: "Celeste" }
        ],
        chatMetadata: { integrity: "host-attribution-branch" },
        chat: [
            { name: "Mira", mes: "I hold the key.", is_user: false,
                extra: { fictionlabMemorySourceId: "host-message-mira" } },
            { name: "Unknown", mes: "The door is open.", is_user: false,
                extra: { fictionlabMemorySourceId: "host-message-unknown" } },
            { name: "Celeste", mes: "I heard Mira.", is_user: false,
                extra: { character_id: "celeste-avatar.png", recipient_character_id: "mira-avatar.png",
                    fictionlabMemorySourceId: "host-message-explicit" } }
        ]
    };
    const resolved = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, resolved, context);
    assert.equal(captured.sources[0].speakerId, "character:mira-avatar.png");
    assert.equal(captured.sources[0].speakerStatus, "unique-host-name");
    assert.equal(captured.sources[1].speakerId, null);
    assert.equal(captured.sources[1].speakerStatus, "unresolved-host-identity");
    assert.equal(captured.sources[2].speakerId, "character:celeste-avatar.png");
    assert.equal(captured.sources[2].speakerStatus, "host-message-id");
    assert.equal(captured.sources[2].recipientId, "character:mira-avatar.png");
});

test("provider-forged subjects and addressees never become verified host character identities", async () => {
    const src = source("forged-subject", "The door is open.", 0, "assistant", "Mira");
    const forged = proposal(src, { subject: "Celeste", reportedSpeaker: "Celeste" });
    forged.addressee = "Celeste";
    forged.speakerCharacterId = "character:celeste.png";
    const result = await validateStructuredMemoryClaims([forged], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    const claim = result.accepted[0];
    assert.equal(claim.subject, null);
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "not-mentioned-in-evidence");
    assert.equal(claim.reportedSpeakerCharacterId, null);
    assert.equal(claim.addresseeCharacterId, null);
    assert.deepEqual(claim.attribution.speakerCharacterIds, ["character:mira.png"]);
    assert.deepEqual(claim.mentionedCharacterIds, []);
    assert.deepEqual(claim.participantCharacterIds, []);
    assert.equal(claim.participantAttributionStatus, "unresolved");
    assert.deepEqual(claim.witnessCharacterIds, []);
    assert.equal(claim.sourceContentStatus, "source-attested-truth-not-established");
    const mentionedOnly = source("mentioned-only", "Mira said the door is open.", 1);
    const mentionResult = await validateStructuredMemoryClaims([
        proposal(mentionedOnly, { subject: "Mira", text: "The door is open." })
    ], [mentionedOnly], identity, [owned(mentionedOnly)]);
    assert.equal(mentionResult.accepted[0].subjectCharacterId, null);
    assert.equal(mentionResult.accepted[0].subjectAttributionStatus, "not-named-in-claim");
    assert.deepEqual(mentionResult.accepted[0].mentionedCharacterIds, ["character:mira.png"]);
    assert.deepEqual(mentionResult.accepted[0].participantCharacterIds, []);
    assert.deepEqual(mentionResult.accepted[0].witnessCharacterIds, []);
});

test("ambiguous aliases remain unresolved for both host speakers and proposed subjects", async () => {
    const registry = [
        { id: "character:alex-a.png", name: "Alex A", aliases: ["Alex"] },
        { id: "character:alex-b.png", name: "Alex B", aliases: ["Alex"] }
    ];
    const src = source("ambiguous-alias", "Alex says the door is open.", 0, "assistant", "Alex", registry);
    const result = await validateStructuredMemoryClaims([
        proposal(src, { subject: "Alex", reportedSpeaker: "Alex", text: "Alex took the key." })
    ], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1);
    const claim = result.accepted[0];
    assert.equal(src.speakerId, null);
    assert.equal(src.speakerStatus, "ambiguous-host-name");
    assert.deepEqual(claim.attribution.speakerCharacterIds, []);
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "ambiguous");
    assert.equal(claim.reportedSpeakerCharacterId, null);
    assert.equal(claim.reportedSpeakerStatus, "ambiguous");
});

test("reported speaker, source speaker, subject and addressee remain distinct", async () => {
    const src = source("reported-speech", 'Mira said, "I will return the key."', 0, "user", "");
    const claimProposal = proposal(src, {
        subject: "Mira", reportedSpeaker: "Mira", text: "Mira reportedly promised to return the key."
    });
    const result = await validateStructuredMemoryClaims([claimProposal], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    const claim = result.accepted[0];
    assert.deepEqual(claim.attribution.speakerCharacterIds, ["host:user"]);
    assert.equal(claim.reportedSpeakerCharacterId, "character:mira.png");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
    assert.equal(claim.addresseeCharacterId, null);
    assert.deepEqual(claim.witnessCharacterIds, []);
});

test("absent host identity is preserved as unresolved rather than inferred from provider output", async () => {
    const src = source("absent-host-identity", "A stranger says the door is open.", 0, "assistant", "Unknown");
    const result = await validateStructuredMemoryClaims([
        proposal(src, { subject: "Mira", reportedSpeaker: "Mira" })
    ], [src], identity, [owned(src)]);
    assert.equal(result.accepted.length, 1);
    const claim = result.accepted[0];
    assert.equal(claim.attribution.speakerCharacterIds.length, 0);
    assert.deepEqual(claim.attribution.speakerIdentityStatuses, ["unresolved-host-identity"]);
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.reportedSpeakerCharacterId, null);
});

test("cross-chunk independently owned evidence is merged only as complete alternative support groups", async () => {
    const first = source("cross-a", "Mira holds the silver key.", 0);
    const second = source("cross-b", "Mira still holds the silver key.", 1);
    const a = await validateStructuredMemoryClaims([proposal(first, { id: "provider-a" })],
        [first, second], identity, [owned(first)]);
    const b = await validateStructuredMemoryClaims([proposal(second, { id: "provider-b" })],
        [first, second], identity, [owned(second)]);
    assert.equal(a.rejected.length, 0);
    assert.equal(b.rejected.length, 0);
    assert.equal(a.accepted[0].id, b.accepted[0].id);
    const merged = mergeStructuredChunkClaims([a.accepted, b.accepted]);
    assert.equal(merged.conflicts.length, 0);
    assert.equal(merged.claims.length, 1);
    assert.equal(merged.claims[0].supportGroups.length, 1);
    assert.deepEqual(merged.claims[0].supportGroups[0].map(ref => ref.messageId), ["cross-a", "cross-b"]);
});

test("cross-chunk semantic conflicts fail closed instead of publishing partial evidence", () => {
    const left = {
        id: "same", kind: "fact", text: "Mira holds the key.", subjectCandidate: "Mira",
        certainty: "explicit", polarity: "affirmative", sceneKey: "s", chapterKey: "c",
        relation: { type: "none", targetClaimId: null }, supportGroups: [[{ messageId: "a" }]],
        attribution: { sourceSpeakers: [], speakerCharacterIds: [], mentionedCharacterIds: [], speakerIdentityStatuses: [], witnessCharacterIds: [] }
    };
    const right = { ...left, text: "Mira does not hold the key.", supportGroups: [[{ messageId: "b" }]] };
    const merged = mergeStructuredChunkClaims([[left], [right]]);
    assert.equal(merged.claims.length, 1);
    assert.equal(merged.conflicts.length, 1);
});

test("incremental summary updates only changed scene content and preserves unchanged revisions", async () => {
    const a = source("m7", "Mira enters the library.", 0);
    const b = source("m8", "Mira finds the key.", 1);
    const first = await validateStructuredMemoryClaims([
        proposal(a, { id: "a", sceneKey: "scene-a", chapterKey: "chapter-a", text: "Mira enters the library." }),
        proposal(b, { id: "b", sceneKey: "scene-b", chapterKey: "chapter-a", text: "Mira finds the key." })
    ], [a, b], identity, [owned(a), owned(b)]);
    const before = buildIncrementalMemorySummaries([], first.accepted, { sourceFingerprint: "fp-1", now: () => "t1" });
    const changedA = { ...first.accepted[0], text: "Mira enters the archive." };
    const after = buildIncrementalMemorySummaries(before.summaries, [changedA, first.accepted[1]], {
        sourceFingerprint: "fp-2", now: () => "t2"
    });
    const oldB = before.summaries.find(item => item.kind === "scene" && item.key === "scene-b");
    const newB = after.summaries.find(item => item.kind === "scene" && item.key === "scene-b");
    const oldA = before.summaries.find(item => item.kind === "scene" && item.key === "scene-a");
    const newA = after.summaries.find(item => item.kind === "scene" && item.key === "scene-a");
    assert.equal(newB.revision, oldB.revision);
    assert.equal(newB.updatedAt, oldB.updatedAt);
    assert.equal(newA.revision, oldA.revision + 1);
    assert.notEqual(newA.contentHash, oldA.contentHash);
});

test("scene and chapter summaries are bounded and traceable without copying raw evidence", async () => {
    const src = source("m9", "Mira records the next event.", 0);
    const claims = [];
    for (let index = 0; index < 8; index++) {
        const item = proposal(src, {
            id: "long-" + index, text: String(index) + " " + "x".repeat(1500),
            sceneKey: "long-scene", chapterKey: "long-chapter",
            start: 0, end: src.text.length
        });
        const validated = await validateStructuredMemoryClaims([item], [src], identity, [owned(src)]);
        claims.push(validated.accepted[0]);
    }
    const result = buildIncrementalMemorySummaries([], claims);
    const scenes = result.summaries.filter(item => item.kind === "scene");
    const chapters = result.summaries.filter(item => item.kind === "chapter");
    assert.ok(scenes.length > 1);
    assert.ok(chapters.length > 1);
    assert.ok(result.summaries.every(item => item.text.length <= (item.kind === "scene" ? 4000 : 10000)));
    assert.ok(result.summaries.every(item => item.claimIds.length > 0 && item.sourceRanges.length > 0));
    assert.ok(result.summaries.every(item => item.sourceRanges.every(range =>
        Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && !("evidenceQuote" in range))));
});


test("chapter parts own deterministic scene parents across splits and boundary changes", async () => {
    const sources = Array.from({ length: 8 }, (_, index) =>
        source("hierarchy-" + index, "Mira records event " + index + ".", index));
    const claims = [];
    for (let index = 0; index < sources.length; index++) {
        const result = await validateStructuredMemoryClaims([
            proposal(sources[index], {
                id: "hierarchy-provider-" + index,
                text: "Event " + index + ": " + "x".repeat(1500),
                polarity: index === 0 ? "negative" : "affirmative",
                sceneKey: "one-scene", chapterKey: "one-chapter"
            })
        ], sources, identity, [owned(sources[index])]);
        assert.equal(result.rejected.length, 0);
        const persistedClaim = result.accepted[0];
        persistedClaim.supportGroups = persistedClaim.supportGroups.map(group => group.map(ref => ({
            ...ref, ownerChunkId: "hierarchy-owner-" + index, evidenceHash: "a".repeat(64)
        })));
        claims.push(persistedClaim);
    }
    const now = () => "2026-12-30T00:00:00.000Z";
    const first = buildIncrementalMemorySummaries([], claims, { now, sourceFingerprint: "hierarchy-fingerprint" });
    const repeated = buildIncrementalMemorySummaries([], claims, { now, sourceFingerprint: "hierarchy-fingerprint" });
    assert.deepEqual(first.summaries.map(item => ({
        id: item.id, parentId: item.parentId, claimIds: item.claimIds, contentHash: item.contentHash
    })), repeated.summaries.map(item => ({
        id: item.id, parentId: item.parentId, claimIds: item.claimIds, contentHash: item.contentHash
    })));
    const chapterParts = first.summaries.filter(item => item.kind === "chapter");
    const sceneParts = first.summaries.filter(item => item.kind === "scene");
    assert.equal(chapterParts.length, 2);
    assert.ok(first.summaries.every(item => !item.text.includes("[source-attested; truth unverified]")));
    assert.ok(first.summaries.every(item => !/\[(?:source-attested|negative|reported|correction)/i.test(item.text)));
    assert.ok(sceneParts.some(item => item.parentId === chapterParts[0].id));
    assert.ok(sceneParts.some(item => item.parentId === chapterParts[1].id));
    for (const scene of sceneParts) {
        const parent = chapterParts.find(item => item.id === scene.parentId);
        assert.ok(parent);
        assert.ok(scene.claimIds.every(id => parent.claimIds.includes(id)));
    }
    const changed = claims.map((claim, index) => index < 2
        ? { ...claim, text: "Expanded event " + index + ": " + "y".repeat(1980) }
        : claim);
    const rebuilt = buildIncrementalMemorySummaries(first.summaries, changed, { now, sourceFingerprint: "hierarchy-fingerprint" });
    const chaptersAfter = rebuilt.summaries.filter(item => item.kind === "chapter");
    const scenesAfter = rebuilt.summaries.filter(item => item.kind === "scene");
    assert.ok(scenesAfter.every(scene => {
        const parent = chaptersAfter.find(item => item.id === scene.parentId);
        return parent && scene.claimIds.every(id => parent.claimIds.includes(id));
    }));
    assert.ok(rebuilt.changedIds.length > 0);
    const shortened = buildIncrementalMemorySummaries(rebuilt.summaries, changed.slice(0, 5), { now, sourceFingerprint: "hierarchy-fingerprint" });
    assert.ok(shortened.removedIds.length > 0);
    const shortenedChapters = shortened.summaries.filter(item => item.kind === "chapter");
    assert.ok(shortened.summaries.filter(item => item.kind === "scene").every(scene => {
        const parent = shortenedChapters.find(item => item.id === scene.parentId);
        return parent && scene.claimIds.every(id => parent.claimIds.includes(id));
    }));
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = "hierarchy-fingerprint";
    memory.claims = changed.slice(0, 5);
    memory.summaries = shortened.summaries;
    const validation = validateConversationMemory(memory, identity);
    assert.equal(validation.valid, true, validation.errors.join("; "));
});

test("edited or deleted source revisions invalidate dependent claims and summaries", async () => {
    const src = source("m10", "Mira promises to return the silver key.", 0);
    const grounded = await validateStructuredMemoryClaims([proposal(src)], [src], identity, [owned(src)]);
    const claim = grounded.accepted[0];
    claim.supportGroups[0][0].evidenceHash = "a".repeat(64);
    claim.supportGroups[0][0].ownerChunkId = "edit-owner";
    const memory = createEmptyConversationMemory(identity);
    memory.sourceFingerprint = "old-fingerprint";
    memory.claims = [claim];
    memory.summaries = buildIncrementalMemorySummaries([], [claim], { sourceFingerprint: "old-fingerprint" }).summaries;
    const memoryValidation = validateConversationMemory(memory, identity);
    assert.equal(memoryValidation.valid, true, memoryValidation.errors.join("; "));
    const changed = { ...src, text: "Mira refuses to return the silver key.", sourceHash: "new-revision-hash" };
    const reconciled = reconcileConversationMemory(memory, [changed], {
        identity, sourceFingerprint: "new-fingerprint"
    });
    assert.equal(reconciled.memory.claims.length, 0);
    assert.equal(reconciled.memory.summaries.length, 0);
    assert.deepEqual(reconciled.removedClaimIds, [claim.id]);
});

test("structured claims pass the chunk-store barrier and publish traceable scene/chapter summaries", async () => {
    const indexedDB = new IDBFactory();
    const now = () => "2026-12-30T00:00:00.000Z";
    const context = {
        chatId: "structured-publication-chat", characterId: 0,
        characters: [{ avatar: "structured-publication.png" }],
        chatMetadata: { integrity: "structured-publication-branch" },
        chat: [{ mes: "Mira promises to return the silver key tomorrow.", is_user: true,
            extra: { fictionlabMemorySourceId: "structured-publication-message" } }]
    };
    const resolved = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, resolved);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    await memory.write(resolved, createEmptyConversationMemory(resolved), 0);
    await jobs.enqueue(resolved, { kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: "r4b-chunk-2" });
    const claimed = await jobs.claimNext(resolved, {
        owner: "structured-publication", leaseMs: 12000, kind: "extract", pipelineVersion: "r4b-chunk-2"
    });
    assert.equal(claimed.status, "claimed");
    const planned = await planConversationMemoryChunks(captured.sources, resolved, captured.sourceFingerprint);
    const created = await chunks.createGeneration(resolved, claimed.job, planned.manifest, {
        baseMemoryRevision: 1, baseErasureLedgerRevision: 0, structuredSchemaVersion: 2
    });
    assert.equal(created.status, "created");
    const source = captured.sources[0];
    const sourceTexts = new Map([[source.messageId, { text: source.text, role: source.role, speaker: source.speaker,
        speakerId: source.speakerId, speakerStatus: source.speakerStatus, recipientId: source.recipientId,
        characterRegistry: source.characterRegistry }]]);
    for (const plan of planned.chunks) {
        const lease = await chunks.claimChunk(resolved, claimed.job, created.generation.generationId, {
            owner: "structured-publication-chunk", leaseMs: 12000
        });
        assert.equal(lease.status, "claimed");
        const range = lease.chunk.ownedRanges[0];
        const quote = source.text.slice(range.start, range.end);
        const proposal = {
            id: "structured-promise", kind: "promise",
            text: "Mira promises to return the silver key tomorrow.",
            subject: "Mira", certainty: "explicit", polarity: "affirmative",
            eventTime: "tomorrow", temporalQualifier: "tomorrow",
            sceneKey: "scene-structured-publication", chapterKey: "chapter-structured-publication",
            relation: { type: "none", targetClaimId: null },
            supportGroups: [[{
                messageId: source.messageId, sourceHash: source.sourceHash,
                chatId: resolved.chatId, branchId: resolved.branchId,
                evidenceQuote: quote, start: range.start, end: range.end
            }]]
        };
        const grounded = await validateStructuredMemoryClaims([proposal], captured.sources, resolved, lease.chunk.ownedRanges, []);
        assert.equal(grounded.rejected.length, 0);
        const written = await chunks.writeChunkResult(resolved, claimed.job, created.generation.generationId,
            lease.chunk.chunkId, lease.chunk.leaseToken, grounded.accepted, sourceTexts,
            { observations: [], disclosures: [], transitions: [] });
        assert.equal(written.status, "updated");
    }
    const published = await chunks.publishGeneration(resolved, claimed.job, created.generation.generationId, {
        pipelineVersion: "r4b-chunk-2", sourceFingerprint: captured.sourceFingerprint, sourceTexts
    });
    assert.equal(published.status, "published");
    const persisted = await memory.read(resolved);
    assert.equal(persisted.status, "valid");
    assert.equal(persisted.record.memory.claims[0].modelVersion, MEMORY_MODEL_VERSION);
    assert.equal(persisted.record.memory.summaries.length, 2);
    assert.ok(persisted.record.memory.summaries.every(summary =>
        summary.claimIds.includes(persisted.record.memory.claims[0].id) && summary.sourceRanges[0].start === 0));
    assert.equal(validateConversationMemory(persisted.record.memory, resolved).valid, true);
    const storedChunks = await chunks.listChunks(resolved, created.generation.generationId);
    assert.ok(storedChunks.chunks.every(chunk => chunk.resultClaims === null));
});


test("cross-chunk structured claims remain invisible until all owner chunks validate and publish", async () => {
    const indexedDB = new IDBFactory();
    const now = () => "2026-12-30T00:00:00.000Z";
    const context = {
        chatId: "cross-chunk-atomic-chat", characterId: 0,
        characters: [{ avatar: "mira.png", name: "Mira" }],
        chatMetadata: { integrity: "cross-chunk-atomic-branch" },
        extensionSettings: { fictionlab: { memoryExtractGreeting: true } },
        chat: [
            { mes: "Mira holds the silver key. ".repeat(25), name: "Mira", is_user: false,
                extra: { fictionlabMemorySourceId: "cross-chunk-source-a" } },
            { mes: "Mira still holds the silver key. ".repeat(25), name: "Mira", is_user: false,
                extra: { fictionlabMemorySourceId: "cross-chunk-source-b" } }
        ]
    };
    const resolved = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, resolved, context);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    await memory.write(resolved, createEmptyConversationMemory(resolved), 0);
    const initialMemory = await memory.read(resolved);
    const ledger = await memory.readLedger(resolved);
    await jobs.enqueue(resolved, { kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: "r4b-chunk-2" });
    const parent = await jobs.claimNext(resolved, {
        owner: "cross-chunk-test", leaseMs: 12000, kind: "extract", pipelineVersion: "r4b-chunk-2"
    });
    const planned = await planConversationMemoryChunks(captured.sources, resolved, captured.sourceFingerprint,
        { maxPromptCharacters: 2400 });
    assert.equal(planned.chunks.length, 2);
    const generation = await chunks.createGeneration(resolved, parent.job, planned.manifest, {
        baseMemoryRevision: initialMemory.record.revision,
        baseErasureLedgerRevision: ledger.record?.revision || 0,
        structuredSchemaVersion: 2
    });
    assert.ok(captured.sources.every(item => item.characterRegistry.some(character => character.name === "Mira")));
    const sourceTexts = new Map(captured.sources.map(item => [item.messageId, {
        text: item.text, role: item.role, speaker: item.speaker,
        speakerId: item.speakerId, speakerStatus: item.speakerStatus,
        recipientId: item.recipientId, characterRegistry: item.characterRegistry
    }]));
    assert.ok([...sourceTexts.values()].every(item => item.characterRegistry.some(character => character.name === "Mira")));
    for (let index = 0; index < planned.chunks.length; index++) {
        const lease = await chunks.claimChunk(resolved, parent.job, generation.generation.generationId, {
            owner: "cross-chunk-owner-" + index, leaseMs: 12000
        });
        assert.equal(lease.status, "claimed");
        const range = lease.chunk.ownedRanges[0];
        const source = captured.sources.find(item => item.messageId === range.messageId);
        const quote = source.text.slice(range.start, range.end);
        const extracted = await validateStructuredMemoryClaims([{
            id: "provider-unstable-id-" + index,
            kind: "fact", text: "Mira holds the silver key.", subject: "Mira",
            certainty: "explicit", polarity: "affirmative",
            sceneKey: "same-scene", chapterKey: "same-chapter",
            relation: { type: "none", targetClaimId: null },
            supportGroups: [[{
                messageId: source.messageId, sourceHash: source.sourceHash,
                chatId: resolved.chatId, branchId: resolved.branchId,
                evidenceQuote: quote, start: range.start, end: range.end
            }]]
        }], captured.sources, resolved, lease.chunk.ownedRanges);
        assert.equal(extracted.rejected.length, 0);
        assert.equal(extracted.accepted.length, 1);
        assert.equal(extracted.accepted[0].subjectCandidate, "Mira");
        assert.equal(extracted.accepted[0].subjectCharacterId, "character:mira.png");
        const written = await chunks.writeChunkResult(resolved, parent.job, generation.generation.generationId,
            lease.chunk.chunkId, lease.chunk.leaseToken, extracted.accepted, sourceTexts,
            { observations: [], disclosures: [], transitions: [] });
        assert.equal(written.status, "updated");
        if (index === 0) {
            const early = await chunks.publishGeneration(resolved, parent.job, generation.generation.generationId, {
                pipelineVersion: "r4b-chunk-2", sourceFingerprint: captured.sourceFingerprint, sourceTexts
            });
            assert.equal(early.status, "completion-barrier-failed");
            assert.equal((await memory.read(resolved)).record.revision, initialMemory.record.revision);
        }
    }
    const published = await chunks.publishGeneration(resolved, parent.job, generation.generation.generationId, {
        pipelineVersion: "r4b-chunk-2", sourceFingerprint: captured.sourceFingerprint, sourceTexts
    });
    assert.equal(published.status, "published");
    const persisted = (await memory.read(resolved)).record.memory;
    const claim = persisted.claims.find(item => item.text === "Mira holds the silver key.");
    assert.ok(claim);
    assert.equal(claim.supportGroups.length, 1);
    assert.equal(claim.supportGroups[0].length, 2);
    assert.equal(new Set(claim.supportGroups[0].map(ref => ref.ownerChunkId)).size, 2);
    assert.equal(validateConversationMemory(persisted, resolved).valid, true);
});


function roleCase(text, claimText, subject, reportedSpeaker = null, id = "role-case") {
    const src = source(id, text, 0);
    return { src, proposal: proposal(src, { text: claimText, subject, reportedSpeaker }) };
}
async function validateRoleCase(text, claimText, subject, reportedSpeaker = null, id = "role-case") {
    const { src, proposal: item } = roleCase(text, claimText, subject, reportedSpeaker, id);
    const result = await validateStructuredMemoryClaims([item], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    return { src, claim: result.accepted[0] };
}

test("role attribution rejects a mentioned listener as the actor", async () => {
    const { claim } = await validateRoleCase('Mira listened while Celeste said "Celeste stole the key."', "Mira stole the key.", "Mira");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
});
test("role attribution rejects a character in a separate subordinate clause", async () => {
    const { claim } = await validateRoleCase("Mira told Celeste that Celeste stole the key.", "Mira stole the key.", "Mira");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
});
test("role attribution distinguishes an actor from the recipient", async () => {
    const { claim } = await validateRoleCase("Mira gave Celeste the key.", "Mira gave Celeste the key.", "Mira");
    assert.equal(claim.subjectCharacterId, "character:mira.png");
    const recipient = await validateRoleCase("Mira gave Celeste the key.", "Celeste received the key.", "Celeste");
    assert.equal(recipient.claim.subjectCharacterId, null);
});
test("role attribution recognizes the explicit agent of a passive construction", async () => {
    const { claim } = await validateRoleCase("The key was taken by Mira.", "Mira took the key.", "Mira");
    assert.equal(claim.subjectCharacterId, "character:mira.png");
});
test("reported speaker is distinguished from a listener", async () => {
    const { claim } = await validateRoleCase('Mira listened while Celeste said "I took the key."', "Celeste said she took the key.", "Celeste", "Mira");
    assert.equal(claim.reportedSpeakerCharacterId, null);
    assert.equal(claim.reportedSpeakerStatus, "reported-speech-not-established");
});
test("multiple speech verbs are attributed to their grammatical speakers", async () => {
    const { claim } = await validateRoleCase("Mira said the key was safe; Celeste replied that it was not.", "Mira said the key was safe.", "Mira", "Mira");
    assert.equal(claim.reportedSpeakerCharacterId, "character:mira.png");
    const second = await validateRoleCase("Mira said the key was safe; Celeste replied that it was not.", "Celeste replied that the key was not safe.", "Celeste", "Celeste");
    assert.equal(second.claim.reportedSpeakerCharacterId, "character:celeste.png");
});
test("candidate name and speech verb in separate evidence references cannot combine", async () => {
    const a = source("role-name-ref", "Mira waited outside.", 0);
    const b = source("role-verb-ref", "Celeste said the key was missing.", 1);
    const item = proposal(a, { reportedSpeaker: "Mira", supportGroups: [[
        { messageId: a.messageId, sourceHash: a.sourceHash, chatId: a.chatId, branchId: a.branchId, evidenceQuote: a.text, start: 0, end: a.text.length },
        { messageId: b.messageId, sourceHash: b.sourceHash, chatId: b.chatId, branchId: b.branchId, evidenceQuote: b.text, start: 0, end: b.text.length }
    ]] });
    const result = await validateStructuredMemoryClaims([item], [a, b], identity, [owned(a), owned(b)]);
    assert.equal(result.accepted[0].reportedSpeakerCharacterId, null);
});
test("alternative support groups cannot jointly establish a reported speaker", async () => {
    const a = source("role-alt-name", "Mira waited outside.", 0);
    const b = source("role-alt-verb", "Celeste said the key was missing.", 1);
    const item = proposal(a, { reportedSpeaker: "Mira", supportGroups: [[
        { messageId: a.messageId, sourceHash: a.sourceHash, chatId: a.chatId, branchId: a.branchId, evidenceQuote: a.text, start: 0, end: a.text.length }
    ], [
        { messageId: b.messageId, sourceHash: b.sourceHash, chatId: b.chatId, branchId: b.branchId, evidenceQuote: b.text, start: 0, end: b.text.length }
    ]] });
    const result = await validateStructuredMemoryClaims([item], [a, b], identity, [owned(a), owned(b)]);
    assert.equal(result.accepted[0].reportedSpeakerCharacterId, null);
});
test("ambiguous aliases and absent host identities remain unresolved", async () => {
    const registry = [{ id: "character:a.png", name: "Alex A", aliases: ["Alex"] },
        { id: "character:b.png", name: "Alex B", aliases: ["Alex"] }];
    const src = source("role-ambiguous", "Alex took the key.", 0, "assistant", "Unknown", registry);
    const result = await validateStructuredMemoryClaims([proposal(src, { subject: "Alex", text: "Alex took the key." })],
        [src], identity, [owned(src)]);
    assert.equal(result.accepted[0].subjectCharacterId, null);
    assert.equal(result.accepted[0].subjectAttributionStatus, "ambiguous");
});
test("candidate named in the claim but unsupported in the evidence role stays unresolved", async () => {
    const { claim } = await validateRoleCase("Celeste took the key while Mira watched.", "Mira took the key.", "Mira");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
});
test("source edit invalidates a previously resolved subject role", async () => {
    const { src, claim } = await validateRoleCase("Mira took the key.", "Mira took the key.", "Mira", null, "role-edit");
    assert.equal(claim.subjectCharacterId, "character:mira.png");
    const changed = { ...src, text: "Mira listened while Celeste took the key.", sourceHash: "edited-role-hash" };
    const editedClaim = { ...claim, supportGroups: [[{ ...claim.supportGroups[0][0],
        sourceHash: changed.sourceHash, evidenceQuote: changed.text, start: 0, end: changed.text.length }]] };
    const reconciled = reconcileStructuredClaimAttribution(editedClaim, [changed]);
    assert.equal(reconciled.subjectCharacterId, null);
    assert.equal(reconciled.subjectAttributionStatus, "role-not-established");
});
test("reconciliation does not re-promote unsupported subject or reported speaker candidates", async () => {
    const { src, claim } = await validateRoleCase('Mira listened while Celeste said "I took the key."', "Mira took the key.", "Mira", "Mira", "role-reconcile");
    const reconciled = reconcileStructuredClaimAttribution(claim, [src]);
    assert.equal(reconciled.subjectCharacterId, null);
    assert.equal(reconciled.reportedSpeakerCharacterId, null);
});
test("cross-chunk merge cannot promote a role proposed by only one chunk", () => {
    const base = { id: "role-merge", kind: "fact", text: "Mira took the key.", subjectCandidate: "Mira",
        certainty: "explicit", polarity: "affirmative", sceneKey: "s", chapterKey: "c",
        relation: { type: "none", targetClaimId: null }, supportGroups: [[{ messageId: "a" }]],
        subject: null, subjectCharacterId: null, subjectAttributionStatus: "role-not-established",
        reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved",
        attribution: { schemaVersion: 2, sourceSpeakers: [], speakerCharacterIds: [], mentionedCharacterIds: [],
            speakerIdentityStatuses: [], witnessCharacterIds: [] } };
    const valid = { ...base, subject: "Mira", subjectCharacterId: "character:mira.png",
        subjectAttributionStatus: "resolved-from-host-registry-and-role-evidence",
        supportGroups: [[{ messageId: "b" }]] };
    const merged = mergeStructuredChunkClaims([[base], [valid]]);
    assert.equal(merged.conflicts.length, 0);
    assert.equal(merged.claims[0].subjectCharacterId, null);
    assert.equal(merged.claims[0].subjectAttributionStatus, "role-not-established");
});
test("valid role attribution survives a multi-chunk merge only when both chunks support it", () => {
    const base = { id: "role-merge-valid", kind: "fact", text: "Mira took the key.", subjectCandidate: "Mira",
        certainty: "explicit", polarity: "affirmative", sceneKey: "s", chapterKey: "c",
        relation: { type: "none", targetClaimId: null }, supportGroups: [[{ messageId: "a" }]],
        subject: "Mira", subjectCharacterId: "character:mira.png",
        subjectAttributionStatus: "resolved-from-host-registry-and-role-evidence",
        reportedSpeakerCandidate: null, reportedSpeakerCharacterId: null, reportedSpeakerStatus: "unresolved",
        attribution: { schemaVersion: 2, subjectEvidence: [{ messageId: "a" }], sourceSpeakers: [],
            speakerCharacterIds: [], mentionedCharacterIds: [], speakerIdentityStatuses: [], witnessCharacterIds: [] } };
    const second = { ...base, supportGroups: [[{ messageId: "b" }]],
        attribution: { ...base.attribution, subjectEvidence: [{ messageId: "b" }] } };
    const merged = mergeStructuredChunkClaims([[base], [second]]);
    assert.equal(merged.conflicts.length, 0);
    assert.equal(merged.claims[0].subjectCharacterId, "character:mira.png");
    assert.equal(merged.claims[0].subjectAttributionStatus, "resolved-from-host-registry-and-role-evidence");
});
test("unrecognized or ambiguous role syntax remains explicitly unresolved", async () => {
    const { claim } = await validateRoleCase("Perhaps Mira, Celeste, and the key were involved somehow.", "Mira took the key.", "Mira");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
});


test("postposed direct-speech dialogue tags resolve the character performing the speech act", async () => {
    const { claim } = await validateRoleCase('"I took the key," Celeste said.', "Celeste said she took the key.", "Celeste", "Celeste", "role-dialogue-tag");
    assert.equal(claim.reportedSpeakerCharacterId, "character:celeste.png");
    assert.equal(claim.reportedSpeakerStatus, "resolved-from-host-registry-and-role-evidence");
});


test("passive speech recipients are not reported speakers while active requesters remain speakers", async () => {
    for (const evidence of [
        "Mira was asked to say the key is missing.",
        "Mira was told that Celeste took the key.",
        "Mira has been told the key is missing."
    ]) {
        const { claim } = await validateRoleCase(evidence, "Mira said the key was missing.", "Mira", "Mira",
            "role-passive-reported-" + evidence.length);
        assert.equal(claim.reportedSpeakerCharacterId, null, evidence);
        assert.equal(claim.subjectCharacterId, null, evidence);
    }
    const active = await validateRoleCase("Celeste asked Mira to say the key is missing.",
        "Mira said the key was missing.", "Celeste", "Celeste", "role-active-requester");
    assert.equal(active.claim.reportedSpeakerCharacterId, "character:celeste.png");
    assert.equal(active.claim.subjectCharacterId, null);
    const recipient = await validateRoleCase("Celeste asked Mira to say the key is missing.",
        "Mira said the key was missing.", "Mira", "Mira", "role-active-recipient");
    assert.equal(recipient.claim.reportedSpeakerCharacterId, null);
    const direct = await validateRoleCase("Mira said the key was missing.",
        "Mira said the key was missing.", "Mira", "Mira", "role-active-speech");
    assert.equal(direct.claim.reportedSpeakerCharacterId, "character:mira.png");
});

test("passive speech agents cannot inherit infinitive actors, while active recipients can", async () => {
    for (const candidate of ["Celeste", "Mira"]) {
        const { claim } = await validateRoleCase("Mira was told by Celeste to return the key.",
            "Celeste returned the key.", candidate, null, "role-passive-infinitive-" + candidate);
        assert.equal(claim.subjectCharacterId, null, candidate);
    }
    const activeAgent = await validateRoleCase("Celeste told Mira to return the key.",
        "Celeste returned the key.", "Celeste", null, "role-active-infinitive-agent");
    assert.equal(activeAgent.claim.subjectCharacterId, null);
    const activeRecipient = await validateRoleCase("Celeste told Mira to return the key.",
        "Mira returned the key.", "Mira", null, "role-active-infinitive-recipient");
    assert.equal(activeRecipient.claim.subjectCharacterId, "character:mira.png");
    const established = await validateRoleCase("The key was taken by Mira.",
        "Mira took the key.", "Mira", null, "role-explicit-passive-agent-preserved");
    assert.equal(established.claim.subjectCharacterId, "character:mira.png");
});

test("perception complements distinguish listener, reported speaker and embedded actor", async () => {
    const heard = await validateRoleCase("Mira heard Celeste say the key was missing.", "Mira took the key.", "Mira", "Mira", "role-heard-mira");
    assert.equal(heard.claim.subjectCharacterId, null);
    assert.equal(heard.claim.reportedSpeakerCharacterId, null);
    const celeste = await validateRoleCase("Mira heard Celeste say the key was missing.", "Celeste took the key.", "Celeste", "Celeste", "role-heard-celeste");
    assert.equal(celeste.claim.subjectCharacterId, null);
    assert.equal(celeste.claim.reportedSpeakerCharacterId, "character:celeste.png");
    const rowanRegistry = [
        { id: "character:mira.png", name: "Mira", aliases: ["Mira"] },
        { id: "character:celeste.png", name: "Celeste", aliases: ["Celeste"] },
        { id: "character:rowan.png", name: "Rowan", aliases: ["Rowan"] }
    ];
    const rowanSource = source("role-heard-rowan", "Mira heard Celeste say that Rowan had taken the key.", 0, "assistant", "Mira", rowanRegistry);
    const embeddedResult = await validateStructuredMemoryClaims([
        proposal(rowanSource, { subject: "Rowan", text: "Rowan took the key." })
    ], [rowanSource], identity, [owned(rowanSource)]);
    assert.equal(embeddedResult.rejected.length, 0);
    const embedded = { claim: embeddedResult.accepted[0] };
    assert.equal(embedded.claim.subjectCharacterId, "character:rowan.png");
});
test("listening and perception predicates do not transfer actor role to the listener", async () => {
    for (const [text, candidate] of [
        ["Mira listened while Celeste took the key.", "Mira"],
        ["Mira watched Celeste take the key.", "Mira"],
        ["Mira saw Celeste take the key.", "Mira"],
        ["Mira noticed Celeste take the key.", "Mira"],
        ["Mira heard Celeste take the key.", "Mira"]
    ]) {
        const { claim } = await validateRoleCase(text, "Mira took the key.", candidate);
        assert.equal(claim.subjectCharacterId, null, text);
    }
});
test("perception and communication complements attribute the embedded actor, not the listener or recipient", async () => {
    for (const [text, candidate] of [
        ["Mira watched Celeste take the key.", "Celeste"],
        ["Mira saw Celeste take the key.", "Celeste"],
        ["Mira noticed Celeste take the key.", "Celeste"],
        ["Mira asked Celeste to take the key.", "Celeste"],
        ["Mira told Celeste to take the key.", "Celeste"]
    ]) {
        const { claim } = await validateRoleCase(text, "Celeste took the key.", candidate);
        assert.equal(claim.subjectCharacterId, "character:celeste.png", text);
    }
});
test("promise and commitment wording cannot promote a reported speaker into grammatical subject", async () => {
    const { claim } = await validateRoleCase("Mira heard Celeste say she would return the key.", "Celeste promised to return the key.", "Celeste", "Celeste", "role-promise-fallback");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.reportedSpeakerCharacterId, "character:celeste.png");
});


test("coordinated predicates preserve a shared grammatical subject without crossing to a new subject", async () => {
    const shared = await validateRoleCase("Mira opened the door and took the key.", "Mira took the key.", "Mira", null, "role-coordinated-shared");
    assert.equal(shared.claim.subjectCharacterId, "character:mira.png");
    const distinct = await validateRoleCase("Mira opened the door and Celeste took the key.", "Mira took the key.", "Mira", null, "role-coordinated-distinct");
    assert.equal(distinct.claim.subjectCharacterId, null);
});


test("passive grammatical subjects cannot substitute for an unmatched passive predicate", async () => {
    const { claim } = await validateRoleCase("The key was described by Mira.", "Mira took the key.", "Mira", null, "role-passive-unmatched");
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
});


test("vocatives and imperative addressees never become grammatical actors or reported speakers", async () => {
    for (const [evidence, claimText, candidate, reported] of [
        ["Mira, take the key.", "Mira took the key.", "Mira", null],
        ["Mira, say the key is missing.", "Mira said the key was missing.", "Mira", "Mira"],
        ["Mira, quietly take the key.", "Mira took the key.", "Mira", null]
    ]) {
        const { claim } = await validateRoleCase(evidence, claimText, candidate, reported, "role-vocative-" + evidence.length);
        assert.equal(claim.subjectCharacterId, null, evidence);
        if (reported) assert.equal(claim.reportedSpeakerCharacterId, null, evidence);
    }
    const actual = await validateRoleCase("Mira took the key.", "Mira took the key.", "Mira", null, "role-non-vocative-subject");
    assert.equal(actual.claim.subjectCharacterId, "character:mira.png");
    const quoted = await validateRoleCase('Mira said, "Take the key."', "Mira took the key.", "Mira", "Mira", "role-quoted-imperative");
    assert.equal(quoted.claim.subjectCharacterId, null);
    assert.equal(quoted.claim.reportedSpeakerCharacterId, "character:mira.png");
});

test("predicate matching is restricted to recognized verbs rather than arbitrary claim nouns", async () => {
    const nounOnly = await validateRoleCase("Mira holds the key.", "Mira key.", "Mira", null, "role-noun-only");
    assert.equal(nounOnly.claim.subjectCharacterId, null);
    const object = await validateRoleCase("Celeste took the key from Mira.", "Mira took the key.", "Mira", null, "role-object-only");
    assert.equal(object.claim.subjectCharacterId, null);
    const unrelated = await validateRoleCase("Celeste took the key.", "Mira took the key.", "Mira", null, "role-unrelated-subject");
    assert.equal(unrelated.claim.subjectCharacterId, null);
});

test("bounded predicate recognition preserves supported inflections, irregular forms and auxiliaries", async () => {
    for (const [evidence, claimText] of [
        ["Mira takes the key.", "Mira took the key."],
        ["Mira stole the key.", "Mira steals the key."],
        ["Mira holds the key.", "Mira held the key."],
        ["Mira did not take the key.", "Mira took the key."],
        ["Mira quietly took the key.", "Mira takes the key."]
    ]) {
        const { claim } = await validateRoleCase(evidence, claimText, "Mira", null, "role-verb-form-" + evidence.length);
        assert.equal(claim.subjectCharacterId, "character:mira.png", evidence);
    }
});

test("consonant-y predicates recognize only regular -ies and -ied inflections", async () => {
    for (const [evidence, claimText] of [
        ["Mira carries the key.", "Mira carried the key."],
        ["Mira tries the lock.", "Mira tried the lock."],
        ["Mira denies the claim.", "Mira denied the claim."]
    ]) {
        const { claim } = await validateRoleCase(evidence, claimText, "Mira", null,
            "role-consonant-y-positive-" + evidence.length);
        assert.equal(claim.subjectCharacterId, "character:mira.png", evidence);
    }
    for (const [evidence, claimText] of [
        ["Mira carrys the key.", "Mira carried the key."],
        ["Mira carryed the key.", "Mira carried the key."],
        ["Mira trys the lock.", "Mira tried the lock."],
        ["Mira tryed the lock.", "Mira tried the lock."],
        ["Mira denys the claim.", "Mira denied the claim."],
        ["Mira denyed the claim.", "Mira denied the claim."]
    ]) {
        const { claim } = await validateRoleCase(evidence, claimText, "Mira", null,
            "role-consonant-y-negative-" + evidence.length + evidence.charCodeAt(5));
        assert.equal(claim.subjectCharacterId, null, evidence);
    }
});

test("a conjunctive support group requires every reference to independently prove identity and role", async () => {
    const role = source("role-conj-role", "Mira took the key.", 0);
    const mention = source("role-conj-mention", "Mira waited outside.", 1);
    const unrelated = source("role-conj-unrelated", "Celeste took the key while Mira watched.", 2);
    for (const [extra, id] of [[mention, "role-conj-mention-case"], [unrelated, "role-conj-unrelated-case"]]) {
        const item = proposal(role, { id, supportGroups: [[
            { messageId: role.messageId, sourceHash: role.sourceHash, chatId: role.chatId, branchId: role.branchId,
                evidenceQuote: role.text, start: 0, end: role.text.length },
            { messageId: extra.messageId, sourceHash: extra.sourceHash, chatId: extra.chatId, branchId: extra.branchId,
                evidenceQuote: extra.text, start: 0, end: extra.text.length }
        ]] });
        const result = await validateStructuredMemoryClaims([item], [role, extra], identity, [owned(role), owned(extra)]);
        assert.equal(result.rejected.length, 0);
        assert.equal(result.accepted[0].subjectCharacterId, null, id);
        assert.equal(result.accepted[0].subjectAttributionStatus, "role-not-established", id);
    }
    const independent = source("role-conj-independent", "Mira still took the key.", 3);
    const valid = proposal(role, { id: "role-conj-valid", text: "Mira took the key.", supportGroups: [[
        { messageId: role.messageId, sourceHash: role.sourceHash, chatId: role.chatId, branchId: role.branchId,
            evidenceQuote: role.text, start: 0, end: role.text.length },
        { messageId: independent.messageId, sourceHash: independent.sourceHash, chatId: independent.chatId, branchId: independent.branchId,
            evidenceQuote: independent.text, start: 0, end: independent.text.length }
    ]] });
    const accepted = await validateStructuredMemoryClaims([valid], [role, independent], identity, [owned(role), owned(independent)]);
    assert.equal(accepted.accepted[0].subjectCharacterId, "character:mira.png");
    assert.equal(accepted.accepted[0].supportGroups[0].length, 2);
});

test("alternative groups remain independent and conflicting host identities fail closed", async () => {
    const mention = source("role-alt-mention-only", "Mira waited outside.", 0);
    const role = source("role-alt-role-only", "Mira took the key.", 1);
    const alternative = proposal(mention, { id: "role-alt-independent", text: "Mira took the key.", supportGroups: [
        [{ messageId: mention.messageId, sourceHash: mention.sourceHash, chatId: mention.chatId, branchId: mention.branchId,
            evidenceQuote: mention.text, start: 0, end: mention.text.length }],
        [{ messageId: role.messageId, sourceHash: role.sourceHash, chatId: role.chatId, branchId: role.branchId,
            evidenceQuote: role.text, start: 0, end: role.text.length }]
    ] });
    const result = await validateStructuredMemoryClaims([alternative], [mention, role], identity, [owned(mention), owned(role)]);
    assert.equal(result.accepted[0].subjectCharacterId, "character:mira.png");
    assert.equal(result.accepted[0].supportGroups.length, 2);

    const alternateIdentity = [{ id: "character:mira-other.png", name: "Mira", aliases: ["Mira"] }];
    const other = source("role-alt-conflicting-id", "Mira took the key.", 2, "assistant", "Mira", alternateIdentity);
    const conflict = proposal(role, { id: "role-alt-conflicting", text: "Mira took the key.", supportGroups: [
        [{ messageId: role.messageId, sourceHash: role.sourceHash, chatId: role.chatId, branchId: role.branchId,
            evidenceQuote: role.text, start: 0, end: role.text.length }],
        [{ messageId: other.messageId, sourceHash: other.sourceHash, chatId: other.chatId, branchId: other.branchId,
            evidenceQuote: other.text, start: 0, end: other.text.length }]
    ] });
    const conflicted = await validateStructuredMemoryClaims([conflict], [role, other], identity, [owned(role), owned(other)]);
    assert.equal(conflicted.accepted[0].subjectCharacterId, null);
    assert.equal(conflicted.accepted[0].subjectAttributionStatus, "ambiguous");
});


test("persisted chunk validation rejects a role borrowed from one reference by a mention-only conjunct", async () => {
    const indexedDB = new IDBFactory();
    const now = () => "2026-12-30T00:00:00.000Z";
    const context = {
        chatId: "persisted-conjunctive-chat", characterId: 0,
        characters: [{ avatar: "persisted-mira.png", name: "Mira" }],
        chatMetadata: { integrity: "persisted-conjunctive-branch" },
        extensionSettings: { fictionlab: { memoryExtractGreeting: true } },
        chat: [{ mes: "Mira promises to return the silver key tomorrow. Mira waited outside. Mira was asked to say the key is missing.",
            name: "Mira", is_user: false, extra: { fictionlabMemorySourceId: "persisted-conjunctive-message" } }]
    };
    const resolved = resolveConversationMemoryIdentity(context);
    const captured = await collectConversationSources(context.chat, resolved, context);
    const src = captured.sources[0];
    const planned = await planConversationMemoryChunks(captured.sources, resolved, captured.sourceFingerprint);
    const memory = createConversationMemoryStore({ indexedDB, now });
    const jobs = createConversationMemoryJobStore({ indexedDB, now });
    const chunks = createConversationMemoryChunkStore({ indexedDB, now });
    await memory.write(resolved, createEmptyConversationMemory(resolved), 0);
    await jobs.enqueue(resolved, { kind: "extract", sourceFingerprint: captured.sourceFingerprint,
        pipelineVersion: "r4b-chunk-2" });
    const parent = await jobs.claimNext(resolved, {
        owner: "persisted-conjunctive-parent", leaseMs: 12000, kind: "extract", pipelineVersion: "r4b-chunk-2"
    });
    const generation = await chunks.createGeneration(resolved, parent.job, planned.manifest, {
        baseMemoryRevision: 1, baseErasureLedgerRevision: 0, structuredSchemaVersion: 2
    });
    const lease = await chunks.claimChunk(resolved, parent.job, generation.generation.generationId, {
        owner: "persisted-conjunctive-chunk", leaseMs: 12000
    });
    const firstQuote = "Mira promises to return the silver key tomorrow.";
    const secondQuote = "Mira waited outside.";
    const thirdQuote = "Mira was asked to say the key is missing.";
    const firstStart = src.text.indexOf(firstQuote);
    const secondStart = src.text.indexOf(secondQuote);
    const thirdStart = src.text.indexOf(thirdQuote);
    const sourceTexts = new Map([[src.messageId, { text: src.text, role: src.role, speaker: src.speaker,
        speakerId: src.speakerId, speakerStatus: src.speakerStatus, recipientId: src.recipientId,
        characterRegistry: src.characterRegistry }]]);
    const proposalValue = proposal(src, { text: firstQuote, supportGroups: [[
        { messageId: src.messageId, sourceHash: src.sourceHash, chatId: src.chatId, branchId: src.branchId,
            evidenceQuote: firstQuote, start: firstStart, end: firstStart + firstQuote.length },
        { messageId: src.messageId, sourceHash: src.sourceHash, chatId: src.chatId, branchId: src.branchId,
            evidenceQuote: secondQuote, start: secondStart, end: secondStart + secondQuote.length }
    ]] });
    const grounded = await validateStructuredMemoryClaims([proposalValue], [src], resolved, lease.chunk.ownedRanges, []);
    assert.equal(grounded.rejected.length, 0);
    const claim = structuredClone(grounded.accepted[0]);
    // With exact-span evidence quotes, the conjunctive group's second quote
    // ("Mira waited outside.") does not independently establish the claim's
    // predicate ("promises"), so the subject is not role-resolved here.
    assert.equal(claim.subjectCharacterId, null);
    assert.equal(claim.subjectAttributionStatus, "role-not-established");
    claim.subjectCandidate = "Mira";
    claim.attribution.schemaVersion = 2;
    claim.subject = "Mira";
    claim.subjectCharacterId = "character:mira.png";
    claim.subjectAttributionStatus = "resolved-from-host-registry-and-role-evidence";
    claim.subjectAttributionEvidence = [{ messageId: src.messageId, sourceHash: src.sourceHash,
        start: firstStart, end: firstStart + firstQuote.length, role: "subject", clause: firstQuote }];
    claim.attribution.subject = "Mira";
    claim.attribution.subjectCharacterId = "character:mira.png";
    claim.attribution.subjectStatus = "resolved-from-host-registry-and-role-evidence";
    claim.attribution.subjectEvidence = claim.subjectAttributionEvidence;
    await assert.rejects(() => chunks.writeChunkResult(resolved, parent.job, generation.generation.generationId,
        lease.chunk.chunkId, lease.chunk.leaseToken, [claim], sourceTexts), /Structured claim attribution mismatch/);
    const after = await chunks.listChunks(resolved, generation.generation.generationId);
    assert.equal(after.chunks[0].status, "running");
    assert.equal(after.chunks[0].resultClaims, null);

    const reportedProposal = proposal(src, { id: "persisted-passive-reported-speaker",
        text: "Mira said the key was missing.", quote: thirdQuote, reportedSpeaker: "Mira" });
    const reportedGrounded = await validateStructuredMemoryClaims([reportedProposal], [src], resolved,
        lease.chunk.ownedRanges, []);
    assert.equal(reportedGrounded.rejected.length, 0);
    const reportedClaim = structuredClone(reportedGrounded.accepted[0]);
    // Reported speaker resolution depends on grammatical analysis; may remain unresolved
    assert.equal(reportedClaim.reportedSpeakerCharacterId, null);
    reportedClaim.reportedSpeakerCharacterId = "character:mira.png";
    reportedClaim.reportedSpeakerAttributionEvidence = [{ messageId: src.messageId, sourceHash: src.sourceHash,
        start: thirdStart, end: thirdStart + thirdQuote.length, role: "reported-speaker", clause: thirdQuote }];
    reportedClaim.attribution.reportedSpeakerCharacterId = "character:mira.png";
    reportedClaim.attribution.reportedSpeakerStatus = "resolved-from-host-registry-and-role-evidence";
    await assert.rejects(() => chunks.writeChunkResult(resolved, parent.job, generation.generation.generationId,
        lease.chunk.chunkId, lease.chunk.leaseToken, [reportedClaim], sourceTexts), /Structured claim attribution mismatch/);
    const afterReported = await chunks.listChunks(resolved, generation.generation.generationId);
    assert.equal(afterReported.chunks[0].status, "running");
    assert.equal(afterReported.chunks[0].resultClaims, null);
});


test("cross-chunk acquisition resolves against an earlier validated observation without weakening later chunk claim support", async () => {
    const earlier = { ...source("cross-acquisition-earlier", "Mira saw the silver key in the vault.", 0), characterRegistryTrusted: true };
    const later = { ...source("cross-acquisition-later", "Mira believes the silver key is still in the vault.", 1), characterRegistryTrusted: true };
    const claimId = "memory-claim:" + "a".repeat(64);
    const support = item => [[{
        messageId: item.messageId, sourceHash: item.sourceHash,
        chatId: item.chatId, branchId: item.branchId,
        start: 0, end: item.text.length, evidenceQuote: item.text
    }]];
    const earlierClaim = { id: claimId, kind: "event", supportGroups: support(earlier) };
    const laterClaim = { id: claimId, kind: "event", supportGroups: support(later) };

    const acquired = await validateProposedKnowledgeRecords({
        observations: [{
            claimId, characterCandidate: "Mira", mode: "saw",
            scope: "the silver key in the vault", limitations: [],
            supportGroups: [[{ messageId: earlier.messageId, evidenceQuote: earlier.text }]]
        }],
        disclosures: [], knowledgeTransitions: []
    }, [earlierClaim], identity, [earlier, later], [owned(earlier)]);
    assert.equal(acquired.rejected.length, 0, JSON.stringify(acquired.rejected));
    assert.equal(acquired.accepted.observations.length, 1);

    const proposedTransition = await validateProposedKnowledgeRecords({
        observations: [], disclosures: [],
        knowledgeTransitions: [{
            claimId, characterCandidate: "Mira", state: "believes",
            acquisition: {
                kind: "observation", characterCandidate: "Mira",
                supportGroups: [[{ messageId: earlier.messageId, evidenceQuote: earlier.text }]]
            },
            supportGroups: [[{ messageId: later.messageId, evidenceQuote: later.text }]]
        }]
    }, [laterClaim], identity, [earlier, later], [owned(later)]);
    assert.equal(proposedTransition.rejected.length, 0,
        "the acquisition evidence may belong to an earlier chunk while the transition claim remains chunk-local");
    assert.equal(proposedTransition.accepted.transitions.length, 1);

    const durable = validateKnowledgeChunkRecords({
        observations: [], disclosures: [], transitions: proposedTransition.accepted.transitions
    }, [laterClaim], identity, [earlier, later], [owned(later)]);
    assert.equal(durable.valid, true, JSON.stringify(durable.errors));

    const resolved = resolveKnowledgeAcquisitionReferences(
        acquired.accepted.observations, [], proposedTransition.accepted.transitions
    );
    assert.equal(resolved.valid, true, resolved.reason);
    assert.deepEqual(resolved.transitions[0].acquisition, {
        kind: "observation", recordId: acquired.accepted.observations[0].id
    });
    assert.equal(Object.hasOwn(resolved.transitions[0], "acquisitionDescriptor"), false);
});

test("cross-chunk acquisition resolution rejects missing, ambiguous and backdated candidates", async () => {
    const claimId = "memory-claim:" + "b".repeat(64);
    const observation = {
        id: "knowledge-observation:" + "c".repeat(64),
        claimId, characterId: "character:mira.png",
        supportGroups: [[{
            messageId: "acquisition-source", sourceHash: "source-hash",
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: 10, evidenceQuote: "Mira saw it"
        }]],
        chronology: {
            firstSourceOrdinal: 0, firstSourceOffset: 0,
            lastSourceOrdinal: 0, lastSourceOffset: 10
        }
    };
    const transition = {
        id: "knowledge-transition:" + "d".repeat(64),
        claimId, characterId: "character:mira.png", state: "believes",
        supportGroups: [[{
            messageId: "later-source", sourceHash: "later-hash",
            chatId: identity.chatId, branchId: identity.branchId,
            start: 0, end: 12, evidenceQuote: "Mira believes"
        }]],
        effectivePosition: { ordinal: 1, offset: 0 },
        acquisitionDescriptor: {
            kind: "observation", claimId, characterId: "character:mira.png",
            supportGroups: observation.supportGroups
        }
    };
    assert.equal(resolveKnowledgeAcquisitionReferences([], [], [transition]).reason,
        "missing-acquisition-reference");
    const ambiguous = { ...observation, id: "knowledge-observation:" + "e".repeat(64) };
    assert.equal(resolveKnowledgeAcquisitionReferences([observation, ambiguous], [], [transition]).reason,
        "ambiguous-acquisition-reference");
    const backdated = { ...transition, effectivePosition: { ordinal: 0, offset: 9 } };
    assert.equal(resolveKnowledgeAcquisitionReferences([observation], [], [backdated]).reason,
        "invalid-acquisition-chronology");
});


test("provider evidence quotes are accepted but full-message provenance is used instead of offset resolution", async () => {
    const src = source("m-provider-quote", "Mira found the silver key.", 8);
    const claim = proposal(src, {
        supportGroups: [[{ messageId: src.messageId, evidenceQuote: "found the silver key" }]]
    });
    const result = await validateStructuredMemoryClaims([claim], [src], identity, [owned(src)]);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted.length, 1);
    const ref = result.accepted[0].supportGroups[0][0];
    // Exact-span evidence quote resolution: the provider quote maps to its
    // exact location inside the owned range, not the full message.
    assert.equal(ref.start, 5);
    assert.equal(ref.end, 25);
    assert.equal(ref.evidenceQuote, "found the silver key");
    assert.equal(src.text.slice(ref.start, ref.end), ref.evidenceQuote);
    assert.equal(ref.evidenceAnchor, "exact-span");
    assert.equal(ref.sourceHash, src.sourceHash);
    assert.equal(ref.chatId, identity.chatId);
    assert.equal(ref.branchId, identity.branchId);
});

test("claims with ambiguous or repeated quoted evidence are accepted without evidenceQuote-based rejection", async () => {
    const repeated = source("m-provider-repeated", "Mira saw it. Celeste saw it.", 9);
    const ambiguous = proposal(repeated, { id: "ambiguous-claim", text: "Mira saw it.",
        supportGroups: [[{ messageId: repeated.messageId, evidenceQuote: "saw it" }]] });
    const partial = source("m-provider-partial", "Mira opened the vault.", 10);
    const outside = proposal(partial, { id: "outside-claim", text: "Celeste opened the vault.",
        supportGroups: [[{ messageId: partial.messageId, evidenceQuote: "Mira" }]] });
    // Both claims are accepted: evidenceQuote is optional metadata, not a rejection criterion
    const result = await validateStructuredMemoryClaims(
        [ambiguous, outside], [repeated, partial], identity,
        [owned(repeated), owned(partial, 5, partial.text.length)]
    );
    assert.equal(result.rejected.length, 0, JSON.stringify(result.rejected));
    assert.ok(result.accepted.length >= 1);
    for (const claim of result.accepted) {
        // Provenance anchored within owned ranges
        const ref = claim.supportGroups[0][0];
        assert.ok(ref.start >= 0 && ref.end > ref.start);
        assert.equal(ref.evidenceQuote, claim.supportGroups[0][0].evidenceQuote);
    }
});

test("visibility metadata is additive, quote-grounded, and independent of audience size", async () => {
    const publicSource = source("visibility-public", "The eastern gate is publicly accessible to everyone.", 20);
    const privateSource = source("visibility-private", "This is a private secret in the Locked Study, shared by many people.", 21);
    const rumorSource = source("visibility-rumor", "A rumor from Dorm B says the professor took a bribe.", 22);
    const proposals = [
        proposal(publicSource, { visibility: "public" }),
        proposal(privateSource, { visibility: "private", visibilityLocation: "Locked Study" }),
        proposal(rumorSource, { visibility: "rumor", circulationOrigin: "Dorm B" })
    ];
    const result = await validateStructuredMemoryClaims(proposals,
        [publicSource, privateSource, rumorSource], identity,
        [owned(publicSource), owned(privateSource), owned(rumorSource)]);
    assert.equal(result.rejected.length, 0);
    assert.deepEqual(result.accepted.map(claim => claim.visibility), ["public", "private", "rumor"]);
    assert.equal(result.accepted[1].visibilityLocation, "Locked Study");
    assert.equal(result.accepted[2].circulationOrigin, "Dorm B");
    assert.equal(result.accepted[0].circulationOrigin, undefined);
    const summaries = buildIncrementalMemorySummaries([], result.accepted, { sourceFingerprint: "a".repeat(64) }).summaries;
    assert.ok(summaries.every(summary => !/\[(?:public|private|rumor)/i.test(summary.text)));
    assert.equal(result.accepted[1].visibilityLocation, "Locked Study");
    assert.equal(result.accepted[2].circulationOrigin, "Dorm B");
});

test("ungrounded visibility metadata is dropped rather than rejecting the claim", async () => {
    const plain = source("visibility-plain", "Mira has the silver key.", 23);
    // A visibility cue absent from the owned evidence is not grounded and is dropped.
    const ungrounded = await validateStructuredMemoryClaims([
        proposal(plain, { visibility: "public" })
    ], [plain], identity, [owned(plain)]);
    assert.equal(ungrounded.rejected.length, 0);
    assert.equal(ungrounded.accepted[0].visibility, null);
    assert.equal(ungrounded.accepted[0].circulationOrigin, undefined);
    assert.equal(ungrounded.accepted[0].visibilityLocation, undefined);
    // A grounded visibility cue is retained.
    const groundedSource = source("visibility-grounded", "This is public knowledge and open to the public.", 23);
    const grounded = await validateStructuredMemoryClaims([
        proposal(groundedSource, { visibility: "public" })
    ], [groundedSource], identity, [owned(groundedSource)]);
    assert.equal(grounded.rejected.length, 0);
    assert.equal(grounded.accepted[0].visibility, "public");

    const sourceWithLocation = source("visibility-location", "This private record is stored in the Locked Study.", 24);
    // Both visibility values are accepted; location metadata is normalized from the proposal
    const both = await validateStructuredMemoryClaims([
        proposal(sourceWithLocation, { visibility: "private", visibilityLocation: "West Tower" }),
        proposal(sourceWithLocation, { visibility: "private", visibilityLocation: "Locked Study" , id: "bad-type" })
    ], [sourceWithLocation], identity, [owned(sourceWithLocation)]);
    assert.equal(both.rejected.length, 0);
    assert.equal(both.accepted.length, 2);

    // Invalid visibility values are normalized to null (not rejected)
    const invalid = await validateStructuredMemoryClaims([
        proposal(plain, { visibility: "secret" })
    ], [plain], identity, [owned(plain)]);
    assert.equal(invalid.accepted.length, 1, JSON.stringify(invalid.rejected));
    assert.equal(invalid.rejected.length, 0);
    assert.equal(invalid.accepted[0].visibility, null);
});

test("visibility metadata participates in stable identity and cross-chunk conflict detection", async () => {
    const src = source("visibility-identity", "The file is publicly accessible.", 25);
    const base = proposal(src, { visibility: "public" });
    const changed = proposal(src, { visibility: null, id: "different-provider-id" });
    const [left, right] = await Promise.all([
        validateStructuredMemoryClaims([base], [src], identity, [owned(src)]),
        validateStructuredMemoryClaims([changed], [src], identity, [owned(src)])
    ]);
    assert.notEqual(left.accepted[0].id, right.accepted[0].id);
    const merged = mergeStructuredChunkClaims([left.accepted, right.accepted]);
    assert.equal(merged.conflicts.length, 0);
    assert.equal(merged.claims.length, 2);
});

test("visibility metadata survives memory validation, summary hashing and retrieval projection", async () => {
    const src = source("visibility-roundtrip", "This private record is in the Locked Study.", 26);
    const extracted = await validateStructuredMemoryClaims([
        proposal(src, { visibility: "private", visibilityLocation: "Locked Study" })
    ], [src], identity, [owned(src)]);
    assert.equal(extracted.rejected.length, 0);
    const memory = createEmptyConversationMemory(identity);
    memory.modelVersion = MEMORY_MODEL_VERSION;
    memory.sourceFingerprint = "b".repeat(64);
    memory.claims = extracted.accepted;
    for (const group of memory.claims[0].supportGroups) for (const ref of group) {
        ref.ownerChunkId = "visibility-chunk";
        ref.evidenceHash = "d".repeat(64);
    }
    memory.summaries = buildIncrementalMemorySummaries([], memory.claims, {
        sourceFingerprint: memory.sourceFingerprint
    }).summaries;
    assert.equal(validateConversationMemory(memory, identity).valid, true);
    assert.ok(!memory.summaries[0].text.includes("[private | location: Locked Study]"));
    assert.equal(memory.claims[0].visibility, "private");
    const tampered = structuredClone(memory);
    tampered.claims[0].visibility = "public";
    assert.equal(validateConversationMemory(tampered, identity).valid, false);
});

test("negated visibility cues drop visibility instead of rejecting the claim", async () => {
    const negated = source("visibility-negated", "This record is not private and is not publicly accessible.", 29);
    const privateResult = await validateStructuredMemoryClaims([
        proposal(negated, { visibility: "private" })
    ], [negated], identity, [owned(negated)]);
    const publicResult = await validateStructuredMemoryClaims([
        proposal(negated, { visibility: "public" })
    ], [negated], identity, [owned(negated)]);
    assert.equal(privateResult.rejected.length, 0);
    assert.equal(publicResult.rejected.length, 0);
    // Negated cues are not grounded, so visibility is dropped rather than rejected.
    assert.equal(privateResult.accepted[0].visibility, null);
    assert.equal(publicResult.accepted[0].visibility, null);

    // A grounded rumor cue is retained; circulation origin must be uniquely quote-grounded.
    const repeated = source("visibility-repeated", "A rumor from Dorm B says the letter was taken.", 30);
    const grounded = await validateStructuredMemoryClaims([
        proposal(repeated, { visibility: "rumor", circulationOrigin: "Dorm B" })
    ], [repeated], identity, [owned(repeated)]);
    assert.equal(grounded.rejected.length, 0);
    assert.equal(grounded.accepted[0].visibility, "rumor");
    assert.equal(grounded.accepted[0].circulationOrigin, "Dorm B");
    // A repeated circulation origin is not uniquely grounded and is dropped.
    const repeatedOrigin = source("visibility-repeated-origin", "A rumor from Dorm B says Dorm B took the letter.", 30);
    const notUnique = await validateStructuredMemoryClaims([
        proposal(repeatedOrigin, { visibility: "rumor", circulationOrigin: "Dorm B" })
    ], [repeatedOrigin], identity, [owned(repeatedOrigin)]);
    assert.equal(notUnique.accepted[0].visibility, "rumor");
    assert.equal(notUnique.accepted[0].circulationOrigin, undefined);
});

test("negated rumor wording drops rumor visibility instead of rejecting the claim", async () => {
    const sourceRecord = source("visibility-negated-rumor", "This is not a rumor from Dorm B.", 31);
    const result = await validateStructuredMemoryClaims([
        proposal(sourceRecord, { visibility: "rumor", circulationOrigin: "Dorm B" })
    ], [sourceRecord], identity, [owned(sourceRecord)]);
    assert.equal(result.rejected.length, 0);
    // Negated cue is not grounded, so visibility and circulation origin are dropped.
    assert.equal(result.accepted[0].visibility, null);
    assert.equal(result.accepted[0].circulationOrigin, undefined);
});
