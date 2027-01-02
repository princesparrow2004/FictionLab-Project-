import test from "node:test";
import assert from "node:assert/strict";
import { buildModelGeneratedHierarchy, validateGeneratedHierarchyRecord } from "../conversation-memory-hierarchy.js";
import { computeSummaryContentHash } from "../conversation-memory-shared.js";
import { canonicalPromptFenceSerialization } from "../conversation-memory-prompt-fence.js";
const identity = { valid: true, chatId: "chat-a", branchId: "branch-a" };
const claim = (id, ordinal = 0, quote = "Mara opens the door.", overrides = {}) => ({
    id, kind: "event", text: quote, chapterKey: "Chapter 1", arcKey: "Arc 1", volumeKey: "Campaign",
    groundingStatus: "verified", firstSourceOrdinal: ordinal, firstSourceOffset: 0,
    supportGroups: [[{ messageId: "m" + ordinal, sourceHash: "a".repeat(64), chatId: "chat-a", branchId: "branch-a", start: 0, end: quote.length, sourceOrdinal: ordinal, evidenceQuote: quote, sourceRole: "assistant", sourceSpeaker: "Mara", sourceSpeakerId: "character:mara", sourceSpeakerStatus: "known" }]],
    ...overrides
});
const slimResponse = (input, { summary = "A source-grounded event.", title = null, location = null, namedCharacters = [], unresolvedThreads = [], contradictions = [] } = {}) => ({
    summary, title, location, namedCharacters, unresolvedThreads, contradictions
});
test("generates chapter, arc and volume summaries with complete immediate-child mappings", async () => {
    const calls = [];
    const result = await buildModelGeneratedHierarchy({
        claims: [claim("c1"), claim("c2", 1)],
        identity, sourceFingerprint: "b".repeat(64),
        profileAdapter: { requestHierarchy: async x => (calls.push(x), { status: "success", record: slimResponse(x.input) }) }
    });
    assert.equal(result.status, "success");
    const scene = result.summaries.find(x => x.kind === "scene");
    const chapter = result.summaries.find(x => x.kind === "chapter");
    const arc = result.summaries.find(x => x.kind === "arc");
    const volume = result.summaries.find(x => x.kind === "volume");
    assert.ok(scene && chapter && arc && volume);
    assert.equal(scene.parentId, chapter.id);
    assert.equal(chapter.parentId, arc.id);
    assert.equal(arc.parentId, volume.id);
    assert.deepEqual(chapter.childIds, [scene.id]);
    assert.deepEqual(arc.childIds, [chapter.id]);
    assert.deepEqual(volume.childIds, [arc.id]);
    assert.equal(calls.length, 4, "one LLM call per scene/chapter/arc/volume node");
    // No participant boilerplate is appended to model prose.
    assert.ok(!/Present in scene:|Other explicitly present:|Scene participants are not identified/.test(scene.summary));
    assert.ok(!/Present in scene:|Other explicitly present:|Scene participants are not identified/.test(scene.text));
    // Host-attached provenance, never echoed by the LLM.
    assert.equal(scene.origin, "model");
    assert.equal(scene.modelVersion, 2);
    assert.ok(typeof scene.groupingKey === "string" && scene.groupingKey.length > 0);
    assert.equal(scene.partIndex, 0);
    assert.equal(scene.contentHash, computeSummaryContentHash(scene));
    assert.deepEqual(scene.claimIds, ["c1", "c2"]);
    assert.deepEqual(scene.childIds, []);
    assert.ok(Array.isArray(scene.sourceRanges) && scene.sourceRanges.length > 0);
    assert.ok(Number.isSafeInteger(scene.chronology.startOrdinal) && Number.isSafeInteger(scene.chronology.endOrdinal));
    // No undefined own properties (passes canonicalPromptFenceSerialization).
    assert.doesNotThrow(() => canonicalPromptFenceSerialization(scene));
    for (const s of result.summaries) assert.doesNotThrow(() => canonicalPromptFenceSerialization(s));
});
test("slim LLM response yields fully valid persisted summary with host-attached provenance", () => {
    const c = claim("c1");
    const r = c.supportGroups[0][0];
    const expected = { id: "id", kind: "scene", childIds: [], claimIds: ["c1"], sourceRanges: [r], pipelineVersion: "r4b-chunk-4-hierarchy-v5-slim", key: "scene-1", partIndex: 0 };
    const raw = {
        summary: "Mara opens the door and finds the vault.",
        title: "Vault revealed", location: "the vault", namedCharacters: ["Mara"], unresolvedThreads: ["what is inside"], contradictions: []
    };
    const record = validateGeneratedHierarchyRecord(raw, expected, identity, new Map([["c1", c]]), new Map(), "fp");
    assert.equal(record.summary, "Mara opens the door and finds the vault.");
    assert.equal(record.title, "Vault revealed");
    assert.equal(record.location, "the vault");
    assert.deepEqual(record.namedCharacters, ["Mara"]);
    assert.deepEqual(record.unresolvedThreads, ["what is inside"]);
    assert.deepEqual(record.claimIds, ["c1"]);
    assert.deepEqual(record.childIds, []);
    assert.equal(record.origin, "model");
    assert.equal(record.groupingKey, "scene-1");
    assert.equal(record.partIndex, 0);
    assert.deepEqual(record.dialogueReferences, []);
    assert.deepEqual(record.uncertainty, []);
    assert.equal(record.contentHash, computeSummaryContentHash(record));
    assert.equal(record.text, record.summary);
    assert.equal(record.speakerAttribution[0].claimId, "c1");
    assert.equal(record.speakerAttribution[0].speakerId, "character:mara");
    assert.equal(record.speakerAttribution[0].speakerLabel, "Mara");
});
test("boilerplate trailing lines are stripped and generic crowds removed from namedCharacters", () => {
    const c = claim("c1");
    const r = c.supportGroups[0][0];
    const expected = { id: "id", kind: "scene", childIds: [], claimIds: ["c1"], sourceRanges: [r], pipelineVersion: "r4b-chunk-4-hierarchy-v5-slim", key: "scene-1", partIndex: 0 };
    const raw = {
        summary: "Mara enters the hall.\nOther explicitly present: a porter.\nPresent in scene: Mara.\nScene participants are not identified by the available speaker metadata.",
        title: null, location: null,
        namedCharacters: ["Mara", "porters", "newsboys", "students", " Mara "],
        unresolvedThreads: [], contradictions: []
    };
    const record = validateGeneratedHierarchyRecord(raw, expected, identity, new Map([["c1", c]]), new Map(), "fp");
    assert.ok(!/Other explicitly present:|Present in scene:|Scene participants are not identified/.test(record.summary));
    assert.deepEqual(record.namedCharacters, ["Mara"]);
});
test("rejects missing summary and invalid slim fields", () => {
    const c = claim("c1");
    const r = c.supportGroups[0][0];
    const expected = { id: "id", kind: "scene", childIds: [], claimIds: ["c1"], sourceRanges: [r], pipelineVersion: "r4b-chunk-4-hierarchy-v5-slim", key: "scene-1", partIndex: 0 };
    assert.throws(() => validateGeneratedHierarchyRecord({ title: "x" }, expected, identity, new Map([["c1", c]]), new Map(), "fp"));
    assert.throws(() => validateGeneratedHierarchyRecord({ summary: "ok", title: "x".repeat(200) }, expected, identity, new Map([["c1", c]]), new Map(), "fp"));
    const crowd = validateGeneratedHierarchyRecord({ summary: "ok", namedCharacters: ["porters", "Mara", "porters", " newsboys "] }, expected, identity, new Map([["c1", c]]), new Map(), "fp");
    assert.deepEqual(crowd.namedCharacters, ["Mara"]);
});
test("unsupported contradictions are dropped instead of crashing the job", () => {
    const c = claim("c1");
    const r = c.supportGroups[0][0];
    const expected = { id: "id", kind: "scene", childIds: [], claimIds: ["c1"], sourceRanges: [r], pipelineVersion: "r4b-chunk-4-hierarchy-v5-slim", key: "scene-1", partIndex: 0 };
    const claimIdsOnly = new Map([["c1", c]]);
    const raw = { summary: "ok", contradictions: [{ claimIds: ["c1", "nonexistent"], description: "bad" }] };
    const record = validateGeneratedHierarchyRecord(raw, expected, identity, claimIdsOnly, new Map(), "fp");
    assert.deepEqual(record.contradictions, []);
});
test("scenes with only static-profile claims emit no episodic scene summary", async () => {
    const result = await buildModelGeneratedHierarchy({
        claims: [
            claim("c1", 0, "Static hair detail.", { sceneKey: "s1", chapterKey: "ch1", arcKey: "ar1", volumeKey: "vo1", isStaticProfile: true }),
            claim("c2", 1, "Static eye detail.", { sceneKey: "s1", chapterKey: "ch1", arcKey: "ar1", volumeKey: "vo1", isStaticProfile: true }),
            claim("c3", 2, "Mara opens the door.", { sceneKey: "s2", chapterKey: "ch1", arcKey: "ar1", volumeKey: "vo1" })
        ],
        identity, sourceFingerprint: "y".repeat(64),
        profileAdapter: { requestHierarchy: async x => ({ status: "success", record: slimResponse(x.input) }) }
    });
    assert.equal(result.status, "success");
    const scenes = result.summaries.filter(x => x.kind === "scene");
    assert.equal(scenes.length, 1, "only the non-static scene gets an episodic summary");
    assert.equal(scenes[0].claimIds[0], "c3");
});
test("soft contraction retry keeps the shorter chapter draft", async () => {
    let chapterCalls = 0;
    const result = await buildModelGeneratedHierarchy({
        claims: [
            claim("c1", 0, "Scene one event.", { sceneKey: "s1", chapterKey: "ch1", arcKey: "ar1", volumeKey: "vo1" }),
            claim("c2", 1, "Scene two event.", { sceneKey: "s2", chapterKey: "ch1", arcKey: "ar1", volumeKey: "vo1" })
        ],
        identity, sourceFingerprint: "w".repeat(64),
        profileAdapter: {
            requestHierarchy: async input => {
                if (input.kind === "chapter") {
                    chapterCalls++;
                    if (input.condenseTargetChars) {
                        return { status: "success", record: slimResponse(input, { summary: "shorter retry" }) };
                    }
                    return { status: "success", record: slimResponse(input, { summary: "x".repeat(300) }) };
                }
                return { status: "success", record: slimResponse(input, { summary: "scene summary" }) };
            }
        }
    });
    assert.equal(result.status, "success");
    const chapter = result.summaries.find(x => x.kind === "chapter");
    assert.ok(chapter);
    assert.equal(chapterCalls, 2, "one retry call was issued for the over-long chapter draft");
    assert.equal(chapter.summary, "shorter retry", "the shorter retry draft was kept");
    assert.equal(chapter.compressionWarning, false);
});
test("oversized chapter groups split deterministically into bounded parent-linked nodes", async () => {
    const claims = Array.from({ length: 85 }, (_, i) => claim("c" + i, i, "Evidence " + i));
    const result = await buildModelGeneratedHierarchy({ claims, identity, sourceFingerprint: "c".repeat(64), profileAdapter: { requestHierarchy: async x => ({ status: "success", record: slimResponse(x.input) }) } });
    assert.equal(result.status, "success");
    const scenes = result.summaries.filter(x => x.kind === "scene");
    const chapters = result.summaries.filter(x => x.kind === "chapter");
    assert.ok(scenes.length >= 2, "oversized scene input must split into multiple bounded nodes");
    assert.ok(chapters.length >= 1, "oversized chapter input must remain represented by bounded chapter nodes");
    assert.ok(scenes.every(x => x.claimIds.length <= 40 && x.summary.length <= 6000));
    assert.ok(scenes.every(x => result.summaries.some(p => p.id === x.parentId)));
    assert.equal(new Set(scenes.flatMap(x => x.claimIds)).size, 85);
});
test("incremental append reuses unchanged scene summaries and rebuilds affected ancestors", async () => {
    const firstClaims = [{ ...claim("a1", 0), sceneKey: "scene-a", chapterKey: "chapter-a", arcKey: "arc-a", volumeKey: "volume-a" }, { ...claim("b1", 1), sceneKey: "scene-b", chapterKey: "chapter-a", arcKey: "arc-a", volumeKey: "volume-a" }];
    let firstCalls = 0;
    const adapter = { requestHierarchy: async x => (firstCalls++, { status: "success", record: slimResponse(x.input) }) };
    const first = await buildModelGeneratedHierarchy({ claims: firstClaims, identity, sourceFingerprint: "d".repeat(64), profileAdapter: adapter });
    assert.equal(first.status, "success");
    const reusedIds = first.summaries.filter(x => x.kind === "scene").map(x => x.id);
    let secondCalls = 0;
    const nextClaims = [...firstClaims, { ...claim("c1", 2), sceneKey: "scene-c", chapterKey: "chapter-a", arcKey: "arc-a", volumeKey: "volume-a" }];
    const second = await buildModelGeneratedHierarchy({ claims: nextClaims, identity, sourceFingerprint: "e".repeat(64), profileAdapter: { requestHierarchy: async x => (secondCalls++, { status: "success", record: slimResponse(x.input) }) }, previousSummaries: first.summaries });
    assert.equal(second.status, "success");
    assert.ok(reusedIds.every(id => second.summaries.some(x => x.id === id)));
    assert.equal(secondCalls, 4, "only the new scene and affected chapter/arc/volume ancestors are regenerated");
    assert.ok(firstCalls > 0);
});

test("does not append speaker-derived participant inventories to any hierarchy level",async()=>{const result=await buildModelGeneratedHierarchy({claims:[claim("c1")],identity,sourceFingerprint:"f".repeat(64),profileAdapter:{requestHierarchy:async x=>({status:"success",record:{...slimResponse(x.input),summary:"Mara opens the door while Julian waits nearby."}})}});assert.equal(result.status,"success");for(const summary of result.summaries){assert.doesNotMatch(summary.text,/Present in scene:|Other explicitly present:|Scene participants are not identified/);assert.match(summary.text,/Mara opens the door/);}});
