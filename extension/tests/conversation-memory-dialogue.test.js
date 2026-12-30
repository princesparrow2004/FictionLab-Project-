import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import {
    createEmptyDialoguePlane, classifyDialogueUnit, addDialogueCandidate,
    reclassifyDialogueCandidate, validateDialoguePlane, eraseDialogueEntries, persistDialogueReclassification,
    persistDialogueCandidate, classifyDialogueGroup, persistDialogueGroup, reconcileDialogueSources, filterDialoguePlaneByErasureLedger, isDistinctiveCallbackPhrase
} from "../conversation-memory-dialogue.js";
import { createEmptyConversationMemory, resolveConversationMemoryIdentity, validateConversationMemory, reconcileConversationMemory, applyMemoryErasureLedger } from "../conversation-memory.js";
import { createConversationMemoryStore } from "../conversation-memory-store.js";
import { createConversationMemoryJobStore } from "../conversation-memory-jobs.js";
import { parseDialogueAttributions, attributionIdentityAllowsCallback } from "../conversation-memory-attribution.js";

const identity = resolveConversationMemoryIdentity({
    chatId: "dialogue-test-chat", characterId: 0, characters: [{ avatar: "dialogue-test.png" }],
    chatMetadata: { integrity: "dialogue-test-branch" }
});
const source = (text, owner = identity) => ({
    messageId: "message-1", sourceHash: "source-revision-1", sourceOrdinal: 0, chatId: owner.chatId, branchId: owner.branchId, text,
    role: "assistant", speaker: "Mira", speakerId: "character:mira", speakerStatus: "unique-host-name"
});
async function fullArchiveFixture(owner = identity) {
    const fillerText = "I promise I will return.";
    const fillerSource = { ...source(fillerText, owner), messageId: "filler-0", sourceHash: "filler-hash-0", sourceOrdinal: 0 };
    const base = await classifyDialogueUnit({ identity: owner, source: fillerSource, startOffset: 0, endOffset: fillerText.length });
    const archive = [], sources = [];
    for (let i = 0; i < 500; i++) {
        const id = "filler-" + i, hash = "filler-hash-" + i;
        const currentSource = { ...source(fillerText, owner), messageId: id, sourceHash: hash, sourceOrdinal: i };
        const candidate = structuredClone(base.candidate);
        candidate.entryId = "dialogue-entry:filler-" + i;
        candidate.source.messageId = id; candidate.source.sourceHash = hash; candidate.source.sourceOrdinal = i;
        candidate.source.sourceLength = fillerText.length; candidate.source.startOffset = 0; candidate.source.endOffset = fillerText.length;
        candidate.verbatimText = fillerText;
        archive.push(candidate); sources.push(currentSource);
    }
    return { plane: { ...createEmptyDialoguePlane(owner), archive }, sources };
}

async function groupedDialogueSources(owner = identity, offset = 500) {
    const registry = [{ id: "character:mara", name: "Mara", aliases: [] }, { id: "character:tobin", name: "Tobin", aliases: [] }];
    const texts = ['[Mara]: "I promise I will protect the witness."', '[Tobin]: "I promise I will return."'];
    return texts.map((text, index) => ({ ...source(text, owner), messageId: "group-message-" + index,
        sourceHash: "group-hash-" + index, sourceOrdinal: offset + index, characterRegistry: registry, characterRegistryTrusted: true }));
}
const classify = (text, extra = {}) => {
    const item = source(text);
    return classifyDialogueUnit({ identity, source: item, startOffset: 0, endOffset: text.length, ...extra });
};

test("four-tier boundaries carry deterministic rule explanations", async () => {
    const critical = await classify("I promise you I will protect the witness.");
    const high = await classify("Keep this between us.");
    const contextual = await classify("I disagree with your decision.");
    const routine = await classify("Okay.");
    assert.equal(critical.candidate.tier, "critical");
    assert.ok(critical.candidate.classification.matchedRuleIds.includes("critical.promise"));
    assert.equal(high.candidate.tier, "high");
    assert.ok(high.candidate.classification.matchedRuleIds.includes("high.secrecy-directive"));
    assert.equal(contextual.candidate.tier, "contextual");
    assert.equal(routine.candidate.tier, "routine");
});

test("lexical false positives, hypothetical and reported speech do not become decisive", async () => {
    for (const line of ["Let's kill time.", "You killed it.", "I swear it's funny.",
        "What if I promised to help?", "She said, \"I will destroy the evidence.\"",
        "The secret ingredient is cinnamon.", "I promise it is fine.", "I don't promise anything."]) {
        const result = await classify(line);
        assert.notEqual(result.candidate.tier, "critical", line);
        assert.notEqual(result.candidate.tier, "high", line);
    }
    assert.equal((await classify("I promise I will return the key.")).candidate.tier, "critical");
    assert.equal((await classify("I killed the guard.")).candidate.tier, "critical");
    assert.equal((await classify("I will kill you if you tell them.")).candidate.tier, "critical");
    assert.equal((await classify("Don't tell anyone. Keep this secret.")).candidate.tier, "high");
    assert.equal((await classify("Actually, I was wrong about the key.")).candidate.tier, "high");
});

test("exact source excerpts preserve UTF-16 offsets, punctuation, whitespace and line endings", async () => {
    const text = "  “I promise 🗝️.”\r\n";
    const start = text.indexOf("“");
    const end = text.length - 2;
    const result = await classifyDialogueUnit({ identity, source: source(text), startOffset: start, endOffset: end });
    assert.equal(result.candidate.verbatimText, text.slice(start, end));
    assert.equal(result.candidate.isVerbatim, true);
    assert.equal(result.candidate.source.offsetUnit, "utf16-code-units");
    assert.equal(result.candidate.source.endBoundary, "exclusive");
});

test("routine and contextual candidates keep pointers without duplicating text", async () => {
    const result = await classify("We should decide what happens next.");
    assert.equal(result.candidate.tier, "contextual");
    assert.equal(result.candidate.verbatimText, undefined);
    assert.equal(result.candidate.isVerbatim, false);
});

test("model proposals cannot downgrade deterministic importance or force unsupported promotion", async () => {
    const critical = await classify("I promise I will protect you.", { modelProposal: { tier: "routine", confidence: 1 } });
    assert.equal(critical.candidate.tier, "critical");
    const unsupported = await classify("The weather is pleasant today.", { modelProposal: { tier: "critical", confidence: 1 } });
    assert.equal(unsupported.candidate.tier, "contextual");
    assert.equal(unsupported.candidate.classification.source, "conservative-fallback");
    assert.equal(unsupported.candidate.verbatimText, undefined);
    assert.equal((await classify("Keep this between us.", { modelProposal: { tier: "routine" } })).candidate.tier, "high");
});

test("uncertain model output preserves a contextual source pointer", async () => {
    const result = await classify("The room felt different after that.", { modelProposal: { tier: "critical" } });
    assert.equal(result.candidate.tier, "contextual");
    assert.equal(result.candidate.source.messageId, "message-1");
    assert.equal(result.candidate.verbatimText, undefined);
});

test("later callback promotes exact earlier wording from its original source", async () => {
    const original = source("You can use the blue door.");
    const first = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length });
    let plane = (await addDialogueCandidate(createEmptyDialoguePlane(identity), first)).plane;
    const callback = source("Remember when you said, 'You can use the blue door'? That was our code phrase.");
    callback.messageId = "callback";
    callback.sourceHash = "callback-hash";
    callback.sourceOrdinal = 1;
    const result = await reclassifyDialogueCandidate(plane, first.candidate.entryId, {
        identity, sources: new Map([[original.messageId, original]]),
        contextSources: [callback], canonicalSources: [original, callback]
    });
    assert.equal(result.status, "reclassified");
    plane = result.plane;
    const entry = plane.archive.find(item => item.entryId === first.candidate.entryId);
    assert.equal(entry.verbatimText, original.text);
    assert.equal(entry.source.startOffset, 0);
    assert.equal(entry.source.endOffset, original.text.length);
    assert.equal(entry.source.sourceHash, original.sourceHash);
});

test("stale source revision blocks promotion and repeated reclassification is idempotent", async () => {
    const original = source("You can use the blue door.");
    const first = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length });
    const plane = (await addDialogueCandidate(createEmptyDialoguePlane(identity), first)).plane;
    const stale = await reclassifyDialogueCandidate(plane, first.candidate.entryId, {
        identity, sources: new Map([[original.messageId, { ...original, sourceHash: "edited-revision" }]])
    });
    assert.equal(stale.status, "stale-source");
    const callback = source("Remember when you said that exact phrase?");
    callback.messageId = "m2";
    callback.sourceHash = "h2";
    callback.sourceOrdinal = 1;
    const once = await reclassifyDialogueCandidate(plane, first.candidate.entryId, {
        identity, sources: new Map([[original.messageId, original]]), contextSources: [callback],
        canonicalSources: [original, callback]
    });
    const twice = await reclassifyDialogueCandidate(once.plane, first.candidate.entryId, {
        identity, sources: new Map([[original.messageId, original]]), contextSources: [callback],
        canonicalSources: [original, callback]
    });
    assert.equal(twice.status, "unchanged");
    assert.equal(twice.plane.revision, once.plane.revision);
});

test("malformed dialogue schema and invalid source bounds fail closed", async () => {
    const result = await classify("I promise to return.");
    const added = await addDialogueCandidate(createEmptyDialoguePlane(identity), result);
    assert.equal(validateDialoguePlane(added.plane, identity).valid, true);
    const corrupt = structuredClone(added.plane);
    corrupt.archive[0].source.endOffset = corrupt.archive[0].source.sourceLength + 1;
    assert.equal(validateDialoguePlane(corrupt, identity).valid, false);
    corrupt.archive[0].isVerbatim = false;
    assert.equal(validateDialoguePlane(corrupt, identity).valid, false);
});

test("classification never creates witness, disclosure or character-knowledge grants", async () => {
    const result = await classify("I confess that I betrayed them.");
    assert.equal(result.candidate.tier, "critical");
    for (const field of ["witnessCharacterIds", "knowledge", "disclosures", "visibilityPermissions"]) {
        assert.equal(Object.hasOwn(result.candidate, field), false);
    }
});

test("dialogue archive persists through the per-chat store and backup", async () => {
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2, getCanonicalSources: async () => [source("I promise I will return.")] });
    const memory = createEmptyConversationMemory(identity);
    const result = await classify("I promise I will return.");
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, result)).plane;
    const written = await store.write(identity, memory, 0);
    const read = await store.read(identity);
    assert.equal(read.status, "valid");
    assert.equal(read.record.memory.dialoguePlane.archive[0].verbatimText, "I promise I will return.");
    await store.createBackup(identity);
    const backups = await store.listBackups(identity);
    assert.equal(backups.status, "valid");
    assert.equal(backups.backups[0].memory.dialoguePlane.archive[0].verbatimText, "I promise I will return.");
    assert.equal(written.revision, 1);
});

test("legacy memory without a dialogue plane remains valid", () => {
    const memory = createEmptyConversationMemory(identity);
    delete memory.dialoguePlane;
    assert.equal(validateConversationMemory(memory, identity).valid, true);
});

test("canonical source reconciliation invalidates edited and deleted dialogue revisions", async () => {
    const original = source("I promise I will return.");
    const classified = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length });
    const memory = createEmptyConversationMemory(identity);
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, classified)).plane;
    const unchanged = reconcileConversationMemory(memory, [original], { identity });
    assert.equal(unchanged.memory.dialoguePlane.archive.length, 1);
    const edited = { ...original, text: "I promise I will not return.", sourceHash: "edited-revision" };
    const afterEdit = reconcileConversationMemory(memory, [edited], { identity });
    assert.equal(afterEdit.memory.dialoguePlane.archive.length, 0);
    const afterDelete = reconcileConversationMemory(memory, [], { identity });
    assert.equal(afterDelete.memory.dialoguePlane.archive.length, 0);
});

test("persistent erasure tombstones filter dialogue excerpts sharing erased source provenance", async () => {
    const original = source("I promise I will return.");
    const classified = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length });
    const memory = createEmptyConversationMemory(identity);
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, classified)).plane;
    const erased = await applyMemoryErasureLedger(memory, {
        tombstones: [{ claimHash: "erased-claim", sourceHashes: [original.sourceHash], evidenceHashes: [] }]
    });
    assert.equal(erased.dialoguePlane.archive.length, 0);
});

test("dialogue erasure atomically scrubs memory and backups and survives restore", async () => {
    const eraseIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-erasure-chat", characterId: 0,
        characters: [{ avatar: "dialogue-erasure.png" }], chatMetadata: { integrity: "dialogue-erasure-branch" } });
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2, getCanonicalSources: async () => [original] });
    const memory = createEmptyConversationMemory(eraseIdentity);
    const original = source("I promise I will return.", eraseIdentity);
    const result = await classifyDialogueUnit({ identity: eraseIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    const added = await addDialogueCandidate(memory.dialoguePlane, result);
    memory.dialoguePlane = added.plane;
    await store.write(eraseIdentity, memory, 0);
    const backup = await store.createBackup(eraseIdentity);
    const erased = await eraseDialogueEntries(store, eraseIdentity, [result.candidate.entryId]);
    assert.equal(erased.status, "erased");
    const current = await store.read(eraseIdentity);
    assert.equal(current.record.memory.dialoguePlane.archive.length, 0);
    const backups = await store.listBackups(eraseIdentity);
    assert.equal(backups.backups[0].memory.dialoguePlane.archive.length, 0);
    await store.restoreBackup(eraseIdentity, backup.backupId);
    const restored = await store.read(eraseIdentity);
    assert.equal(restored.record.memory.dialoguePlane.archive.length, 0);
});

test("reclassification racing with permanent erasure cannot resurrect an archived excerpt", async () => {
    const raceIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-race-chat", characterId: 0,
        characters: [{ avatar: "dialogue-race.png" }], chatMetadata: { integrity: "dialogue-race-branch" } });
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2, getCanonicalSources: async () => [original] });
    const original = source("You can use the blue door.", raceIdentity);
    const first = await classifyDialogueUnit({ identity: raceIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    const memory = createEmptyConversationMemory(raceIdentity);
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, first)).plane;
    await store.write(raceIdentity, memory, 0);
    const racingStore = {
        read: store.read.bind(store),
        write: async (...args) => {
            await eraseDialogueEntries(store, raceIdentity, [first.candidate.entryId]);
            return store.write(...args);
        }
    };
    await assert.rejects(() => persistDialogueReclassification(racingStore, raceIdentity, first.candidate.entryId, {
        getCurrentSources: async () => [original, { messageId: "callback", sourceHash: "cb", chatId: raceIdentity.chatId,
            branchId: raceIdentity.branchId, sourceOrdinal: 1,
            text: "Remember when you said, 'You can use the blue door'? That was our code phrase." }],
        contextSources: [{ messageId: "callback", sourceHash: "cb", chatId: raceIdentity.chatId, branchId: raceIdentity.branchId,
            sourceOrdinal: 1, text: "Remember when you said, 'You can use the blue door'? That was our code phrase." }]
    }));
    const current = await store.read(raceIdentity);
    assert.equal(current.record.memory.dialoguePlane.archive.length, 0);
    assert.equal(current.record.memory.dialoguePlane.candidates.length, 0);
});

test("foreign-branch callback cannot promote another branch's dialogue candidate", async () => {
    const original = source("You can use the blue door.");
    const first = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length });
    const plane = (await addDialogueCandidate(createEmptyDialoguePlane(identity), first)).plane;
    const result = await reclassifyDialogueCandidate(plane, first.candidate.entryId, {
        identity, sources: new Map([[original.messageId, original]]),
        contextSources: [{ messageId: "foreign-callback", sourceHash: "foreign-hash",
            chatId: identity.chatId, branchId: "different-branch", sourceOrdinal: 1,
            text: "Remember when you said that exact phrase? It was our code." }]
    });
    assert.equal(result.status, "invalid-source");
    assert.equal(result.plane.archive.length, 0);
});


test("same-branch forged context is rejected and generic callback wording is not candidate-specific", async () => {
    const original = source("You can use the blue door.");
    const canonical = source("Remember when you said, 'You can use the blue door'? That was our code.");
    canonical.messageId = "callback";
    canonical.sourceHash = "callback-hash";
    canonical.sourceOrdinal = 1;
    const forged = { ...canonical, text: "Remember when you said, 'You can use the red door'? That was our code." };
    const invalid = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length,
        contextSources: [forged], canonicalSources: [original, canonical] });
    assert.equal(invalid.status, "invalid-source");
    const generic = { ...canonical, text: "Remember when you said that exact phrase? It mattered." };
    const notLinked = await classifyDialogueUnit({ identity, source: original, startOffset: 0, endOffset: original.text.length,
        contextSources: [generic], canonicalSources: [original, generic] });
    assert.equal(notLinked.candidate.tier, "contextual");
});
test("persistence rejects a forged verbatim excerpt and rechecks current source before writing", async () => {
    const testIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-persist-test", characterId: 0,
        characters: [{ avatar: "dialogue-persist.png" }], chatMetadata: { integrity: "dialogue-persist-branch" } });
    const store = createConversationMemoryStore({ indexedDB });
    const original = source("I promise I will return.", testIdentity);
    const forged = await classifyDialogueUnit({ identity: testIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    forged.candidate.verbatimText = "I promise I will not return.";
    const rejected = await persistDialogueCandidate(store, testIdentity, forged, { getCurrentSources: async () => [original] });
    assert.equal(rejected.status, "invalid-source");
    assert.equal((await store.read(testIdentity)).status, "missing");
    const valid = await classifyDialogueUnit({ identity: testIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    let reads = 0;
    const stale = await persistDialogueCandidate(store, testIdentity, valid, { getCurrentSources: async () => {
        reads++;
        return reads === 1 ? [original] : [{ ...original, sourceHash: "edited-revision", text: "Edited source text." }];
    } });
    assert.equal(stale.status, "stale-source");
    assert.equal((await store.read(testIdentity)).status, "missing");
});
test("UTF-16 offsets cannot split surrogate pairs and malformed excerpts fail validation", async () => {
    const text = "A😀B";
    const startSplit = await classifyDialogueUnit({ identity, source: source(text), startOffset: 2, endOffset: 3 });
    const endSplit = await classifyDialogueUnit({ identity, source: source(text), startOffset: 1, endOffset: 2 });
    assert.equal(startSplit.status, "invalid-source");
    assert.equal(endSplit.status, "invalid-source");
    const result = await classify("I promise I will return.");
    const added = await addDialogueCandidate(createEmptyDialoguePlane(identity), result);
    const corrupt = structuredClone(added.plane);
    corrupt.archive[0].verbatimText = "\uD83D";
    assert.equal(validateDialoguePlane(corrupt, identity).valid, false);
});
test("bounded multi-message groups require contiguous members and persist as one CAS write", async () => {
    const groupIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-group-test", characterId: 0,
        characters: [{ avatar: "dialogue-group.png" }], chatMetadata: { integrity: "dialogue-group-branch" } });
    const first = source("I cannot tell you the whole plan.", groupIdentity);
    const second = { ...source("Then tell me what you can safely share.", groupIdentity), messageId: "message-2",
        sourceHash: "source-revision-2", sourceOrdinal: 1 };
    const group = await classifyDialogueGroup({ identity: groupIdentity, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: second, startOffset: 0, endOffset: second.text.length }
    ] });
    assert.equal(group.status, "classified");
    assert.equal(group.candidates.length, 2);
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => [first, second] });
    const saved = await persistDialogueGroup(store, groupIdentity, group, { getCurrentSources: async () => [first, second] });
    assert.equal(saved.status, "stored");
    const all = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.equal(all.length, 2);
    assert.equal(validateDialoguePlane(saved.record.memory.dialoguePlane, groupIdentity).valid, true);
    const corrupt = structuredClone(saved.record.memory.dialoguePlane);
    corrupt.candidates.pop();
    assert.equal(validateDialoguePlane(corrupt, groupIdentity).valid, false);
    const revision = saved.record.revision;
    const retried = await persistDialogueGroup(store, groupIdentity, group, { getCurrentSources: async () => [first, second] });
    assert.equal(retried.status, "unchanged");
    assert.equal((await store.read(groupIdentity)).record.revision, revision);
    const gap = await classifyDialogueGroup({ identity: groupIdentity, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: { ...second, sourceOrdinal: 3 }, startOffset: 0, endOffset: second.text.length }
    ] });
    assert.equal(gap.status, "invalid-group");
});
test("group publication rejects the entire group when one member has been edited", async () => {
    const groupIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-group-edit-test", characterId: 0,
        characters: [{ avatar: "dialogue-group-edit.png" }], chatMetadata: { integrity: "dialogue-group-edit-branch" } });
    const first = source("I cannot tell you the whole plan.", groupIdentity);
    const second = { ...source("Then tell me what you can safely share.", groupIdentity), messageId: "message-2",
        sourceHash: "source-revision-2", sourceOrdinal: 1 };
    const group = await classifyDialogueGroup({ identity: groupIdentity, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: second, startOffset: 0, endOffset: second.text.length }
    ] });
    const store = createConversationMemoryStore({ indexedDB });
    const rejected = await persistDialogueGroup(store, groupIdentity, group, { getCurrentSources: async () =>
        [first, { ...second, text: "Edited member.", sourceHash: "edited" }] });
    assert.equal(rejected.status, "invalid-source");
    assert.equal((await store.read(groupIdentity)).status, "missing");
});

test("low-stakes promises and broader real-world credential formats are not archived", async () => {
    for (const line of ["I promise I'll be right back.", "I promise to buy coffee.", "I promise to call you back.",
        "I confess that I like you.", "I will ruin the game.", "I refuse to help with the dishes."]) {
        const result = await classify(line);
        assert.notEqual(result.candidate.tier, "critical", line);
    }
    const stripeLike = ["sk_live_", "x".repeat(32)].join("");
    for (const secret of [
        "I promise the key is " + stripeLike + ".",
        "The bearer token is Bearer " + "x".repeat(40),
        "The database is postgres://user:password@example.test/db",
        "The private key is -----BEGIN PRIVATE KEY-----"
    ]) {
        const result = await classify(secret);
        assert.equal(result.status, "privacy-rejected", secret);
    }
});

test("cancellation before publication leaves the previous store state untouched", async () => {
    const cancelIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-cancel-test", characterId: 0,
        characters: [{ avatar: "dialogue-cancel.png" }], chatMetadata: { integrity: "dialogue-cancel-branch" } });
    const store = createConversationMemoryStore({ indexedDB });
    const original = source("I promise I will return.", cancelIdentity);
    const result = await classifyDialogueUnit({ identity: cancelIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    const controller = new AbortController();
    const cancelled = await persistDialogueCandidate(store, cancelIdentity, result, {
        getCurrentSources: async () => { controller.abort(); return [original]; }, signal: controller.signal
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal((await store.read(cancelIdentity)).status, "missing");
});
test("reclassification publication rejects a callback source edited after classification", async () => {
    const reclassIdentity = resolveConversationMemoryIdentity({ chatId: "dialogue-reclass-test", characterId: 0,
        characters: [{ avatar: "dialogue-reclass.png" }], chatMetadata: { integrity: "dialogue-reclass-branch" } });
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => [original] });
    const original = source("You can use the blue door.", reclassIdentity);
    const first = await classifyDialogueUnit({ identity: reclassIdentity, source: original, startOffset: 0, endOffset: original.text.length });
    const memory = createEmptyConversationMemory(reclassIdentity);
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, first)).plane;
    await store.write(reclassIdentity, memory, 0);
    const callback = { ...source("Remember when you said, 'You can use the blue door'? That was our code.", reclassIdentity),
        messageId: "callback", sourceHash: "callback-hash", sourceOrdinal: 1 };
    let reads = 0;
    const result = await persistDialogueReclassification(store, reclassIdentity, first.candidate.entryId, {
        contextSources: [callback],
        getCurrentSources: async () => {
            reads++;
            return reads === 1 ? [original, callback] : [original, { ...callback, text: "A different callback.", sourceHash: "edited-callback" }];
        }
    });
    assert.equal(result.status, "stale-source");
    const current = await store.read(reclassIdentity);
    assert.equal(current.record.memory.dialoguePlane.archive.length, 0);
});

// ---------------------------------------------------------------------------
// Durable storage boundary: dialogue admission is re-derived from canonical source.
// ---------------------------------------------------------------------------
const freshIdentity = label => resolveConversationMemoryIdentity({ chatId: "slice1-integrity-" + label, characterId: 0,
    characters: [{ avatar: "slice1-integrity-" + label + ".png" }], chatMetadata: { integrity: "slice1-integrity-branch-" + label } });
const msg = (owner, messageId, sourceOrdinal, text, sourceHash = "hash-" + messageId) =>
    ({ ...source(text, owner), messageId, sourceOrdinal, sourceHash });
const legacyClaim = (owner, id, messageId) => ({ id, kind: "fact", text: "Claim " + id,
    supportGroups: [[{ messageId, sourceHash: "claim-hash-" + id, chatId: owner.chatId, branchId: owner.branchId }]] });
const unit = (owner, item, extra = {}) => classifyDialogueUnit({ identity: owner, source: item, startOffset: item.startOffset ?? 0, endOffset: item.endOffset ?? item.text.length, ...extra });
const allEntries = memory => [...(memory?.dialoguePlane?.candidates || []), ...(memory?.dialoguePlane?.archive || [])];
const withEntry = (memory, entry) => {
    const next = structuredClone(memory);
    const archived = ["critical", "high"].includes(entry.tier);
    next.dialoguePlane.candidates = next.dialoguePlane.candidates.filter(item => item.entryId !== entry.entryId);
    next.dialoguePlane.archive = next.dialoguePlane.archive.filter(item => item.entryId !== entry.entryId);
    (archived ? next.dialoguePlane.archive : next.dialoguePlane.candidates).push(structuredClone(entry));
    next.dialoguePlane.revision++;
    return next;
};
const rejectsDialogue = (promise, code = "dialogue-source-unverified") => assert.rejects(promise, error => error?.code === code);
async function rawPut(store, storeName, record) {
    const db = await store.openDatabase();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(record);
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => reject(tx.error);
    });
}
async function rawGet(store, storeName, key) {
    const db = await store.openDatabase();
    return new Promise((resolve, reject) => {
        const request = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

test("direct public store.write rejects structurally valid fabricated Critical dialogue and keeps the prior revision", async () => {
    const id = freshIdentity("direct-forge");
    const live = [msg(id, "m1", 0, "I promise I will return the key."), msg(id, "m2", 1, "We should go now.")];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const memory = createEmptyConversationMemory(id);
    memory.claims.push(legacyClaim(id, "claim-1", "m1"));
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, await unit(id, live[0]))).plane;
    const first = await store.write(id, memory, 0);
    assert.equal(first.revision, 1);
    const fabricatedText = "I promise I will burn the letter.";
    const fabricated = await unit(id, { ...live[1], text: fabricatedText });
    assert.equal(fabricated.candidate.tier, "critical");
    const forged = withEntry(first.memory, fabricated.candidate);
    assert.equal(validateConversationMemory(forged, id).valid, true, "the attack object is structurally valid");
    await rejectsDialogue(store.write(id, forged, 1));
    const after = await store.read(id);
    assert.equal(after.record.revision, 1);
    assert.deepEqual(after.record.memory.dialoguePlane, first.memory.dialoguePlane);
    assert.deepEqual(after.record.memory.claims, first.memory.claims);
    assert.equal(allEntries(after.record.memory).some(item => item.verbatimText === fabricatedText), false);
});

test("forgeries copying a legitimate identity, source hash or offsets cannot pass the storage boundary", async () => {
    const id = freshIdentity("copy-forge");
    const live = [msg(id, "m1", 0, "I promise I will return the key."), msg(id, "m2", 1, "You can use the blue door."),
        msg(id, "m3", 2, "The weather turned cold.")];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const base = createEmptyConversationMemory(id);
    base.claims.push(legacyClaim(id, "claim-keep", "m3"));
    const committed = await store.write(id, base, 0);
    const critical = (await unit(id, live[0])).candidate;
    const contextual = (await unit(id, live[1])).candidate;
    assert.equal(contextual.tier, "contextual");
    const forgeries = {
        alteredVerbatim: { ...structuredClone(critical), verbatimText: "I promise I will return the key!" },
        promotedWithExactSlice: { ...structuredClone(contextual), tier: "critical", isVerbatim: true, verbatimText: live[1].text },
        narrowedOffsets: (() => { const item = structuredClone(critical); item.source.endOffset = 9; item.verbatimText = live[0].text.slice(0, 9); return item; })(),
        swappedRules: (() => { const item = structuredClone(critical); item.tier = "high"; item.classification.matchedRuleIds = ["high.secrecy-directive"]; return item; })(),
        staleHash: (() => { const item = structuredClone(critical); item.source.sourceHash = "older-revision"; return item; })(),
        foreignMessage: (() => { const item = structuredClone(critical); item.source.messageId = "m3"; item.source.sourceOrdinal = 2; return item; })(),
        fakeCallback: (() => {
            const item = structuredClone(contextual);
            item.tier = "high"; item.isVerbatim = true; item.verbatimText = live[1].text;
            item.classification.matchedRuleIds = ["high.later-callback"];
            item.classification.rationale = "Deterministic rules: high.later-callback";
            item.classification.contextualFeatures = [{ messageId: "m3", sourceHash: "hash-m3", sourceOrdinal: 2, feature: "candidate-specific-later-callback" }];
            return item;
        })()
    };
    for (const [name, entry] of Object.entries(forgeries)) {
        const forged = withEntry(committed.memory, entry);
        if (!validateConversationMemory(forged, id).valid) continue;
        await assert.rejects(store.write(id, forged, committed.revision), error => error?.code === "dialogue-source-unverified", name);
        const after = await store.read(id);
        assert.equal(after.record.revision, committed.revision, name);
        assert.equal(allEntries(after.record.memory).length, 0, name);
        assert.deepEqual(after.record.memory.claims.map(item => item.id), ["claim-keep"], name);
    }
    // Every forgery above except the structurally invalid ones must have reached the boundary.
    assert.equal(validateConversationMemory(withEntry(committed.memory, forgeries.alteredVerbatim), id).valid, true);
    assert.equal(validateConversationMemory(withEntry(committed.memory, forgeries.fakeCallback), id).valid, true);
});

test("source-grounded dialogue persists through the supported wrapper and through a verified direct write", async () => {
    const id = freshIdentity("valid-route");
    const live = [msg(id, "m1", 0, "I promise I will return the key."), msg(id, "m2", 1, "Keep this between us.")];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const viaWrapper = await persistDialogueCandidate(store, id, await unit(id, live[0]), { getCurrentSources: async () => live });
    assert.equal(viaWrapper.status, "stored");
    assert.equal(viaWrapper.record.revision, 1);
    const high = await unit(id, live[1]);
    const direct = await store.write(id, withEntry(viaWrapper.record.memory, high.candidate), 1);
    assert.equal(direct.revision, 2);
    const archived = (await store.read(id)).record.memory.dialoguePlane.archive;
    assert.deepEqual(archived.map(item => item.verbatimText).sort(), [live[0].text, live[1].text].sort());
});

test("without a canonical source provider new dialogue is refused but claim writes and carried-forward dialogue survive", async () => {
    const id = freshIdentity("no-provider");
    const live = [msg(id, "m1", 0, "I promise I will return the key."), msg(id, "m2", 1, "Keep this between us.")];
    const grounded = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const ungrounded = createConversationMemoryStore({ indexedDB });
    const throwing = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => { throw new Error("host unavailable"); } });
    const memory = createEmptyConversationMemory(id);
    memory.dialoguePlane = (await addDialogueCandidate(memory.dialoguePlane, await unit(id, live[0]))).plane;
    const first = await grounded.write(id, memory, 0);
    const withClaim = structuredClone(first.memory);
    withClaim.claims.push(legacyClaim(id, "claim-after", "m2"));
    const second = await ungrounded.write(id, withClaim, 1);
    assert.equal(second.revision, 2);
    assert.equal(second.memory.dialoguePlane.archive.length, 1);
    const addition = withEntry(second.memory, (await unit(id, live[1])).candidate);
    await rejectsDialogue(ungrounded.write(id, addition, 2), "dialogue-source-unavailable");
    await rejectsDialogue(throwing.write(id, addition, 2), "dialogue-source-unavailable");
    const after = await grounded.read(id);
    assert.equal(after.record.revision, 2);
    assert.equal(after.record.memory.dialoguePlane.archive.length, 1);
    assert.deepEqual(after.record.memory.claims.map(item => item.id), ["claim-after"]);
});

test("a group with one forged or stale member is rejected as a whole and no member is published", async () => {
    const id = freshIdentity("group-forge");
    const first = msg(id, "g1", 0, "I promise I will protect the witness.");
    const second = msg(id, "g2", 1, "Then keep this between us.");
    let live = [first, second];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const base = createEmptyConversationMemory(id);
    base.claims.push(legacyClaim(id, "claim-group", "g1"));
    const committed = await store.write(id, base, 0);
    const group = await classifyDialogueGroup({ identity: id, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: second, startOffset: 0, endOffset: second.text.length }
    ] });
    assert.equal(group.status, "classified");
    const grouped = memory => group.candidates.reduce((next, result) => withEntry(next, result.candidate), memory);
    const forgedMember = grouped(committed.memory);
    forgedMember.dialoguePlane.archive.find(item => item.source.messageId === "g2").verbatimText = "Then tell everyone.";
    assert.equal(validateConversationMemory(forgedMember, id).valid, true);
    await rejectsDialogue(store.write(id, forgedMember, committed.revision));
    const forgedGroupId = grouped(committed.memory);
    for (const item of allEntries(forgedGroupId)) item.group.groupId = "dialogue-group:forged";
    await rejectsDialogue(store.write(id, forgedGroupId, committed.revision));
    live = [first, { ...second, text: "Then tell everyone.", sourceHash: "hash-g2-edited" }];
    await rejectsDialogue(store.write(id, grouped(committed.memory), committed.revision));
    await rejectsDialogue(persistDialogueGroup(store, id, group, { getCurrentSources: async () => [first, second] }));
    let after = await store.read(id);
    assert.equal(after.record.revision, committed.revision);
    assert.equal(allEntries(after.record.memory).length, 0);
    assert.deepEqual(after.record.memory.claims.map(item => item.id), ["claim-group"]);
    live = [first, second];
    const stored = await persistDialogueGroup(store, id, group, { getCurrentSources: async () => live });
    assert.equal(stored.status, "stored");
    after = await store.read(id);
    assert.equal(allEntries(after.record.memory).length, 2);
});

test("writeFromJob is held to the same dialogue integrity rule as write", async () => {
    const id = freshIdentity("job-route");
    const live = [msg(id, "m1", 0, "I promise I will return the key.")];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const jobs = createConversationMemoryJobStore({ indexedDB });
    const fingerprint = "fingerprint-job-route";
    await jobs.enqueue(id, { kind: "extract", sourceFingerprint: fingerprint });
    const claimed = await jobs.claimNext(id, { owner: "integrity-worker", leaseMs: 60000 });
    assert.equal(claimed.status, "claimed");
    const lease = { jobId: claimed.job.jobId, leaseToken: claimed.job.leaseToken, sourceFingerprint: fingerprint, expectedLedgerRevision: 0 };
    const memory = createEmptyConversationMemory(id);
    memory.sourceFingerprint = fingerprint;
    memory.claims.push(legacyClaim(id, "job-claim", "m1"));
    const valid = (await unit(id, live[0])).candidate;
    const forged = withEntry(memory, { ...structuredClone(valid), verbatimText: "I promise I will keep the key." });
    await rejectsDialogue(store.writeFromJob(id, forged, 0, lease));
    assert.equal((await store.read(id)).status, "missing");
    assert.equal(await jobs.ownsLease(id, lease.jobId, lease.leaseToken), true, "the rejected write did not consume the lease");
    const saved = await store.writeFromJob(id, withEntry(memory, valid), 0, lease);
    assert.equal(saved.revision, 1);
    assert.equal(saved.memory.dialoguePlane.archive[0].verbatimText, live[0].text);
});

test("backup restore quarantines forged and stale dialogue while restoring unrelated claims and valid dialogue", async () => {
    const id = freshIdentity("restore-gate");
    const m1 = msg(id, "m1", 0, "I promise I will return the key.");
    const m2 = msg(id, "m2", 1, "Keep this between us.");
    let live = [m1, m2];
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 5, getCanonicalSources: async () => live });
    const memory = createEmptyConversationMemory(id);
    memory.claims.push(legacyClaim(id, "claim-restore", "m1"));
    const entry1 = (await unit(id, m1)).candidate, entry2 = (await unit(id, m2)).candidate;
    const written = await store.write(id, withEntry(withEntry(memory, entry1), entry2), 0);
    const backup = await store.createBackup(id);
    // Inject a forged entry directly into the stored backup record (bypassing every API).
    const backupRecord = await rawGet(store, "conversationMemoryBackups", backup.backupId);
    const forgedText = "I promise I will burn the letter.";
    const forged = (await unit(id, { ...m2, text: forgedText })).candidate;
    backupRecord.memory = withEntry(backupRecord.memory, forged);
    await rawPut(store, "conversationMemoryBackups", backupRecord);
    // Live memory drops dialogue (subtraction is always admissible), then m1 is edited on the host.
    const emptied = structuredClone(written.memory);
    emptied.dialoguePlane = createEmptyDialoguePlane(id);
    emptied.claims = [];
    await store.write(id, emptied, 1);
    live = [{ ...m1, text: "I promise nothing.", sourceHash: "hash-m1-edited" }, m2];
    const restored = await store.restoreBackup(id, backup.backupId);
    assert.equal(restored.status, "restored");
    assert.deepEqual(restored.quarantinedDialogueEntryIds.sort(), [entry1.entryId, forged.entryId].sort());
    const after = (await store.read(id)).record.memory;
    assert.deepEqual(after.claims.map(item => item.id), ["claim-restore"]);
    assert.deepEqual(allEntries(after).map(item => item.entryId), [entry2.entryId]);
    assert.equal(allEntries(after).some(item => item.verbatimText === forgedText), false);
    // The quarantined material is retained only in the backup record, not in live memory.
    assert.equal((await rawGet(store, "conversationMemoryBackups", backup.backupId)).memory.dialoguePlane.archive.length, 3);
});

test("backup creation cannot launder legacy forged dialogue back into live memory", async () => {
    const id = freshIdentity("backup-launder");
    const m1 = msg(id, "m1", 0, "We should go now.");
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => [m1] });
    const memory = createEmptyConversationMemory(id);
    memory.claims.push(legacyClaim(id, "claim-legacy", "m1"));
    await store.write(id, memory, 0);
    // Simulate pre-boundary legacy data written directly into IndexedDB.
    const raw = await rawGet(store, "conversationMemories", id.storageKey);
    const forged = (await unit(id, { ...m1, text: "I promise I will burn the letter." })).candidate;
    raw.memory = withEntry(raw.memory, forged);
    await rawPut(store, "conversationMemories", raw);
    const backup = await store.createBackup(id);
    const cleaned = structuredClone((await store.read(id)).record.memory);
    cleaned.dialoguePlane = createEmptyDialoguePlane(id);
    await store.write(id, cleaned, raw.revision);
    const restored = await store.restoreBackup(id, backup.backupId);
    assert.deepEqual(restored.quarantinedDialogueEntryIds, [forged.entryId]);
    const after = (await store.read(id)).record.memory;
    assert.equal(allEntries(after).length, 0);
    assert.deepEqual(after.claims.map(item => item.id), ["claim-legacy"]);
});

test("erasure tombstones still dominate retries, direct writes and restore of erased dialogue", async () => {
    const id = freshIdentity("erasure-retry");
    const m1 = msg(id, "m1", 0, "I promise I will return the key.");
    const m2 = msg(id, "m2", 1, "Keep this between us.");
    const live = [m1, m2];
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 3, getCanonicalSources: async () => live });
    const result1 = await unit(id, m1), result2 = await unit(id, m2);
    const memory = createEmptyConversationMemory(id);
    memory.claims.push(legacyClaim(id, "claim-erasure", "m2"));
    await store.write(id, withEntry(withEntry(memory, result1.candidate), result2.candidate), 0);
    const backup = await store.createBackup(id);
    assert.equal((await eraseDialogueEntries(store, id, [result1.candidate.entryId])).status, "erased");
    const retried = await persistDialogueCandidate(store, id, result1, { getCurrentSources: async () => live });
    assert.equal(allEntries(retried.record.memory).some(item => item.entryId === result1.candidate.entryId), false);
    const current = await store.read(id);
    const direct = await store.write(id, withEntry(current.record.memory, result1.candidate), current.record.revision);
    assert.equal(allEntries(direct.memory).some(item => item.entryId === result1.candidate.entryId), false);
    await store.restoreBackup(id, backup.backupId);
    const after = (await store.read(id)).record.memory;
    assert.deepEqual(allEntries(after).map(item => item.entryId), [result2.candidate.entryId]);
    assert.deepEqual(after.claims.map(item => item.id), ["claim-erasure"]);
});

test("erasing one group member erases the whole bounded exchange and restore cannot revive either member", async () => {
    const id = freshIdentity("group-erasure");
    const first = msg(id, "g1", 0, "I promise I will protect the witness.");
    const second = msg(id, "g2", 1, "Then keep this between us.");
    const live = [first, second];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    const group = await classifyDialogueGroup({ identity: id, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: second, startOffset: 0, endOffset: second.text.length }
    ] });
    await persistDialogueGroup(store, id, group, { getCurrentSources: async () => live });
    const backup = await store.createBackup(id);
    const erased = await eraseDialogueEntries(store, id, [group.candidates[0].candidate.entryId]);
    assert.equal(erased.status, "erased");
    let current = await store.read(id);
    assert.equal(current.status, "valid");
    assert.equal(allEntries(current.record.memory).length, 0);
    await store.restoreBackup(id, backup.backupId);
    current = await store.read(id);
    assert.equal(current.status, "valid");
    assert.equal(allEntries(current.record.memory).length, 0);
});

// ---------------------------------------------------------------------------
// Candidate-specific callback linkage.
// ---------------------------------------------------------------------------
test("minimum meaningful callback phrase boundaries are explicit", () => {
    for (const phrase of ["", "A", "No", "Tomorrow.", "Meet dock", "at the dock", "I know that.", "See you later.", "Thank you so much."]) {
        assert.equal(isDistinctiveCallbackPhrase(phrase), false, phrase);
    }
    for (const phrase of ["Meet the dock", "Meet at the dock", "You can use the blue door.", "“Meet   at the dock — okay”"]) {
        assert.equal(isDistinctiveCallbackPhrase(phrase), true, phrase);
    }
});

async function callbackCase(label, { candidates, callback, contextSources = null, snapshots = null, storeSources = null, targetIndex = 0, modelProposal = null }) {
    const id = freshIdentity("callback-" + label);
    const owned = candidates.map(item => ({ ...item, chatId: id.chatId, branchId: id.branchId }));
    const cb = callback ? { ...callback, chatId: id.chatId, branchId: callback.branchId === "foreign" ? "foreign-branch" : id.branchId } : null;
    const initial = [...owned, ...(cb && cb.branchId === id.branchId ? [cb] : [])].sort((a, b) => a.sourceOrdinal - b.sourceOrdinal);
    let providerSources = initial;
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => providerSources });
    const results = [];
    for (const item of owned) {
        const stored = await persistDialogueCandidate(store, id, await unit(id, item), { getCurrentSources: async () => initial });
        assert.equal(stored.status, "stored", label);
        results.push(stored);
    }
    const before = await store.read(id);
    const target = allEntries(before.record.memory).find(item => item.source.messageId === owned[targetIndex].messageId);
    const reads = (snapshots || [initial, initial]).map(list => list.map(item => ({ ...item, chatId: id.chatId, branchId: id.branchId })));
    if (storeSources) providerSources = storeSources.map(item => ({ ...item, chatId: id.chatId, branchId: id.branchId }));
    let call = 0, status;
    try {
        status = (await persistDialogueReclassification(store, id, target.entryId, {
            contextSources: contextSources || (cb ? [cb] : []), modelProposal,
            getCurrentSources: async () => reads[Math.min(call++, reads.length - 1)]
        })).status;
    } catch (error) { status = error.code || "error"; }
    const after = await store.read(id);
    const entry = allEntries(after.record.memory).find(item => item.source.messageId === owned[targetIndex].messageId);
    const others = owned.filter((_, index) => index !== targetIndex).map(item =>
        allEntries(after.record.memory).find(entry => entry.source.messageId === item.messageId)?.tier);
    return { status, tier: entry.tier, revisionBefore: before.record.revision, revisionAfter: after.record.revision,
        verbatim: entry.verbatimText, others, entry };
}
const cand = (messageId, sourceOrdinal, text) => ({ ...source(text), messageId, sourceOrdinal, sourceHash: "hash-" + messageId });
const cbk = (text, sourceOrdinal = 1, extra = {}) => ({ ...source(text), messageId: "callback", sourceOrdinal, sourceHash: "hash-callback", ...extra });
const assertNotPromoted = (result, label) => {
    assert.notEqual(result.tier, "high", label);
    assert.notEqual(result.tier, "critical", label);
    assert.equal(result.revisionAfter, result.revisionBefore, label + ": no durable write");
    assert.equal(result.verbatim, undefined, label);
};
const assertPromoted = (result, text, label) => {
    assert.equal(result.status, "reclassified", label);
    assert.equal(result.tier, "high", label);
    assert.equal(result.revisionAfter, result.revisionBefore + 1, label + ": durable write");
    assert.equal(result.verbatim, text, label);
    assert.ok(result.entry.classification.matchedRuleIds.includes("high.later-callback"), label);
};

test("callback linkage rejects short, generic and sub-token candidate wording", async () => {
    const cases = {
        oneCharacter: ["A", "Remember when you said 'A'?"],
        twoCharacters: ["No", "Remember when you said 'No'?"],
        genericOneWord: ["Tomorrow.", "Remember when you said, 'Tomorrow'?"],
        commonShortPhrase: ["See you later.", "Remember when you said 'see you later'?"],
        insideLongerToken: ["Meet at the dock", "Remember when you said meet at the dockyard?"],
        genericMarkerOnly: ["Meet at the dock", "Remember when you said that exact phrase? It mattered."]
    };
    for (const [label, [text, callbackText]] of Object.entries(cases)) {
        const result = await callbackCase(label, { candidates: [cand("c1", 0, text)], callback: cbk(callbackText) });
        assertNotPromoted(result, label);
        assert.equal(result.status, "unchanged", label);
    }
});

test("exact, punctuation-varied and alternate-marker callbacks promote the specific later-referenced candidate", async () => {
    const exact = await callbackCase("exact", { candidates: [cand("c1", 0, "Meet at the dock")],
        callback: cbk("Remember when you said meet at the dock? I went.") });
    assertPromoted(exact, "Meet at the dock", "exact");
    const varied = await callbackCase("varied", { candidates: [cand("c1", 0, "Meet   at the dock, okay?")],
        callback: cbk("Remember when you said: “meet at the  dock — okay”! I was there.") });
    assertPromoted(varied, "Meet   at the dock, okay?", "punctuation and whitespace variation; archived text stays exact");
    const exactWords = await callbackCase("exact-words", { candidates: [cand("c1", 0, "You can use the blue door.")],
        callback: cbk("Your exact words were 'you can use the blue door' and I believed you.") });
    assertPromoted(exactWords, "You can use the blue door.", "your exact words with an inline quotation");
});

test("a callback to one candidate does not promote a similar or shorter candidate", async () => {
    const candidates = [cand("a", 0, "Use the blue door tonight."), cand("b", 1, "Use the red door tonight."),
        cand("c", 2, "the blue door tonight")];
    const callback = cbk("Remember when you said, 'use the blue door tonight'? I did.", 3);
    const forA = await callbackCase("similar-a", { candidates, callback, targetIndex: 0 });
    assertPromoted(forA, "Use the blue door tonight.", "candidate A");
    for (const [targetIndex, label] of [[1, "similar-b"], [2, "subset-c"]]) {
        const other = await callbackCase(label, { candidates, callback, targetIndex });
        assertNotPromoted(other, label);
    }
});

test("quoted, reported and hypothetical callback markers do not count as genuine callbacks", async () => {
    const cases = {
        quotedMarker: "She said, \"Remember when you said meet at the dock?\"",
        reportedByName: "Kael told me you promised me meet at the dock.",
        reportedPronoun: "He said remember when you said meet at the dock?",
        hypothetical: "What if I asked: remember when you said meet at the dock?",
        imagined: "Imagine someone asking, remember when you said meet at the dock."
    };
    for (const [label, callbackText] of Object.entries(cases)) {
        const result = await callbackCase(label, { candidates: [cand("c1", 0, "Meet at the dock")], callback: cbk(callbackText) });
        assertNotPromoted(result, label);
    }
});

// ---------------------------------------------------------------------------
// R4B Slice 1 callback reported-speech integrity: attribution grammar.
// ---------------------------------------------------------------------------
const DOCK = "Meet at the dock";
async function assertReportedCases(cases) {
    for (const [label, callbackText] of Object.entries(cases)) {
        const result = await callbackCase(label, { candidates: [cand("c1", 0, DOCK)], callback: cbk(callbackText) });
        assertNotPromoted(result, label + ": " + callbackText);
        assert.equal(result.status, "unchanged", label);
        assert.ok(!result.entry.classification.matchedRuleIds.includes("high.later-callback"), label);
    }
}

test("reported-speech: common-noun, possessive and role/title subjects governing a marker do not promote", async () => {
    await assertReportedCases({
        commonNoun: "My sister told me: Remember when you said meet at the dock?",
        roleWhispered: "The guard whispered: Remember when you said meet at the dock?",
        roleTeacherComma: "Our teacher said, remember when you said meet at the dock?",
        repeatedThat: "The witness repeated that you promised me meet at the dock.",
        accordingTo: "According to my brother, you promised me meet at the dock.",
        accordingToNoMarker: "According to my brother, you said meet at the dock.",
        possessiveMessage: "My sister's message said: Remember when you said meet at the dock?",
        possessiveNoun: "The captain's daughter told everyone that you promised me meet at the dock.",
        titledName: "Captain Rhee insisted: remember when you said meet at the dock?",
        everyone: "Everyone says you promised me meet at the dock.",
        secondPerson: "You told me yourself: remember when you said meet at the dock?",
        firstPersonToThirdParty: "I told Kael: remember when you said meet at the dock?",
        passive: "I was told that you promised me meet at the dock.",
        heard: "I heard you promised me meet at the dock.",
        inverted: "Said the guard: remember when you said meet at the dock?",
        andIQuote: "The guard told Kael, and I quote, remember when you said meet at the dock?",
        unrelatedClauseStillGoverns: "The guard told me the plan, and that you promised me meet at the dock."
    });
});

test("reported-speech: every listed reporting verb inflection with a third-party subject is reported", async () => {
    const verbs = ["said", "says", "told", "tells", "claimed", "claims", "repeated", "repeats", "reported", "reports",
        "whispered", "whispers", "wrote", "writes", "asked", "asks", "insisted", "insists", "shouted", "mentioned",
        "reminded", "texted", "muttered", "explained", "admitted", "is saying", "had written", "never said", "quietly said"];
    await assertReportedCases(Object.fromEntries(verbs.map(verb =>
        [verb, `The old sailor ${verb}: remember when you said meet at the dock?`])));
});

test("reported-speech: colon, comma, dash, bare, line-break and nominal attribution variants are reported", async () => {
    await assertReportedCases({
        colon: "The guard whispered: remember when you said meet at the dock?",
        comma: "The guard whispered, remember when you said meet at the dock?",
        emDash: "The guard whispered \u2014 remember when you said meet at the dock?",
        enDash: "The guard whispered\u2013remember when you said meet at the dock?",
        doubleHyphen: "The guard whispered -- remember when you said meet at the dock?",
        noPunctuation: "The guard whispered remember when you said meet at the dock?",
        semicolonWithoutComplement: "The guard whispered; remember when you said meet at the dock?",
        newlineAfterColon: "My sister told me:\nRemember when you said meet at the dock?",
        blankLineAfterColon: "My sister told me:\r\n\r\nRemember when you said meet at the dock?",
        accordingNoComma: "According to the guard you promised me meet at the dock.",
        inHerWords: "In her words, you promised me meet at the dock.",
        herExactWordsWere: "Her exact words were: remember when you said meet at the dock?",
        noteRead: "The note read: remember when you said meet at the dock?",
        reportedly: "Reportedly, you promised me meet at the dock.",
        apparently: "Apparently you promised me meet at the dock."
    });
});

test("reported-speech: a marker inside any quoted passage is never a callback", async () => {
    await assertReportedCases({
        straightDouble: "The guard whispered, \"Remember when you said meet at the dock?\"",
        curlyDouble: "The guard whispered, \u201CRemember when you said meet at the dock?\u201D",
        curlySingle: "The guard whispered, \u2018Remember when you said meet at the dock?\u2019",
        straightSingle: "The guard whispered, 'Remember when you said meet at the dock?'",
        quoteThenTag: "\u201CRemember when you said meet at the dock?\u201D the guard asked.",
        bareQuoted: "'Remember when you said meet at the dock?'",
        unclosedQuote: "She wrote \u201CRemember when you said meet at the dock"
    });
});

test("reported-speech: attribution after the marker still makes it reported speech", async () => {
    await assertReportedCases({
        trailingTag: "Remember when you said 'meet at the dock', my sister said.",
        trailingInverted: "Remember when you said \u201Cmeet at the dock,\u201D said the guard.",
        parenthetical: "Remember when you said, the guard told me, 'meet at the dock'?",
        lowercaseTag: "Remember when you said meet at the dock? the guard asked.",
        invertedTag: "Remember when you said meet at the dock? asked the guard.",
        bareCapitalTag: "Remember when you said meet at the dock? My sister asked me that yesterday.",
        whisperedTag: "Remember when you said meet at the dock? The guard whispered."
    });
});

test("reported-speech: direct callbacks still promote despite unrelated reporting verbs elsewhere", async () => {
    const cases = {
        firstPersonColon: "I said: remember when you said meet at the dock?",
        firstPersonToYou: "I told you before: remember when you said meet at the dock?",
        recollection: "I remember when you said meet at the dock.",
        directQuestion: "Do you remember when you said \u201Cmeet at the dock\u201D?",
        imperative: "Tell me, remember when you said meet at the dock?",
        separateSentence: "The guard said nothing. Remember when you said meet at the dock?",
        separateLine: "My sister wrote to me yesterday.\nRemember when you said meet at the dock?",
        resetByBut: "The guard said we could pass, but remember when you said meet at the dock?",
        secondPersonReset: "You told me to wait, but remember when you said meet at the dock?",
        laterSentence: "Remember when you said meet at the dock? The guard told me the tide was high.",
        coordinatedTail: "Remember when you said 'meet at the dock' and the guard said nothing?",
        firstPersonTail: "Remember when you said 'meet at the dock,' I asked."
    };
    for (const [label, callbackText] of Object.entries(cases)) {
        const result = await callbackCase(label, { candidates: [cand("c1", 0, DOCK)], callback: cbk(callbackText) });
        assertPromoted(result, DOCK, label + ": " + callbackText);
        assert.equal(result.entry.classification.contextualFeatures[0].feature, "candidate-specific-later-callback", label);
    }
});

test("reported-speech: a direct callback beside an unrelated report promotes only the exact candidate", async () => {
    const candidates = [cand("a", 0, "Meet at the dock tonight."), cand("b", 1, "Meet at the dock"), cand("c", 2, "Meet at the pier tonight.")];
    const callback = cbk("The guard said nothing, but remember when you said 'meet at the dock tonight'?", 3);
    assertPromoted(await callbackCase("exact-a", { candidates, callback, targetIndex: 0 }), "Meet at the dock tonight.", "exact");
    for (const [targetIndex, label] of [[1, "shorter-b"], [2, "similar-c"]]) {
        assertNotPromoted(await callbackCase(label, { candidates, callback, targetIndex }), label);
    }
    const reported = cbk("My sister said, remember when you said 'meet at the dock tonight'?", 3);
    for (const targetIndex of [0, 1, 2]) {
        assertNotPromoted(await callbackCase("reported-" + targetIndex, { candidates, callback: reported, targetIndex }), "reported " + targetIndex);
    }
});

test("reported-speech: model proposals cannot bypass linkage and Critical entries are never downgraded", async () => {
    const reported = "My sister told me: Remember when you said meet at the dock?";
    const proposed = await callbackCase("model-high", { candidates: [cand("c1", 0, DOCK)], callback: cbk(reported), modelProposal: { tier: "high" } });
    assert.equal(proposed.tier, "contextual");
    assert.equal(proposed.verbatim, undefined);
    assert.equal(proposed.entry.classification.source, "conservative-fallback");
    assert.ok(!proposed.entry.classification.matchedRuleIds.includes("high.later-callback"));
    const id = freshIdentity("reported-model-unit");
    const candidate = msg(id, "c1", 0, DOCK);
    for (const tier of ["critical", "high"]) {
        const direct = await unit(id, candidate, { contextSources: [msg(id, "cb", 1, reported)],
            canonicalSources: [candidate, msg(id, "cb", 1, reported)], modelProposal: { tier } });
        assert.equal(direct.candidate.tier, "contextual", tier);
        assert.equal(direct.candidate.verbatimText, undefined, tier);
    }
    const criticalText = "I promise I will return the key.";
    const criticalCallback = "The guard whispered: remember when you said 'I promise I will return the key'?";
    const critical = await callbackCase("critical-reported", { candidates: [cand("c1", 0, criticalText)],
        callback: cbk(criticalCallback), modelProposal: { tier: "routine" } });
    assert.equal(critical.tier, "critical");
    assert.equal(critical.verbatim, criticalText);
    assert.ok(!critical.entry.classification.matchedRuleIds.includes("high.later-callback"));
    const criticalDirect = await callbackCase("critical-direct", { candidates: [cand("c1", 0, criticalText)],
        callback: cbk("Remember when you said 'I promise I will return the key'?"), modelProposal: { tier: "routine" } });
    assert.equal(criticalDirect.tier, "critical");
    assert.ok(criticalDirect.entry.classification.matchedRuleIds.includes("high.later-callback"));
});

test("callback chronology, branch and canonical snapshot freshness are enforced before promotion", async () => {
    const candidate = cand("c1", 1, "Meet at the dock");
    const callbackText = "Remember when you said meet at the dock?";
    const earlier = await callbackCase("earlier", { candidates: [candidate], callback: cbk(callbackText, 0) });
    assertNotPromoted(earlier, "callback earlier than candidate");
    const foreign = await callbackCase("foreign", { candidates: [cand("c1", 0, "Meet at the dock")],
        callback: cbk(callbackText, 1, { branchId: "foreign" }) });
    assertNotPromoted(foreign, "foreign branch");
    assert.equal(foreign.status, "invalid-source");
    const base = cand("c1", 0, "Meet at the dock"), cb = cbk(callbackText);
    const editedCallback = { ...cb, text: "Remember when you said meet at the gate?", sourceHash: "hash-callback-edited" };
    const callbackEditedAfter = await callbackCase("callback-edited", { candidates: [base], callback: cb,
        snapshots: [[base, cb], [base, editedCallback]] });
    assertNotPromoted(callbackEditedAfter, "callback edited after classification");
    assert.equal(callbackEditedAfter.status, "stale-source");
    const callbackEditedBefore = await callbackCase("callback-edited-before", { candidates: [base], callback: cb,
        snapshots: [[base, editedCallback]] });
    assertNotPromoted(callbackEditedBefore, "callback differs from canonical snapshot");
    assert.equal(callbackEditedBefore.status, "invalid-source");
    const callbackEditedAtStore = await callbackCase("callback-edited-store", { candidates: [base], callback: cb,
        storeSources: [base, editedCallback] });
    assertNotPromoted(callbackEditedAtStore, "callback edited between wrapper validation and the storage transaction");
    assert.equal(callbackEditedAtStore.status, "dialogue-source-unverified");
    const deleted = await callbackCase("callback-deleted", { candidates: [base], callback: cb, snapshots: [[base]] });
    assertNotPromoted(deleted, "callback deleted");
    assert.equal(deleted.status, "invalid-source");
    const editedCandidate = { ...base, text: "Meet at the gate", sourceHash: "hash-c1-edited" };
    const candidateEdited = await callbackCase("candidate-edited", { candidates: [base], callback: cb,
        snapshots: [[editedCandidate, cb]] });
    assertNotPromoted(candidateEdited, "candidate edited after classification");
    assert.equal(candidateEdited.status, "stale-source");
});

test("model proposals cannot bypass callback linkage and a linked callback never downgrades Critical", async () => {
    const id = freshIdentity("callback-model");
    const candidate = msg(id, "c1", 0, "Meet at the dock");
    const generic = msg(id, "cb", 1, "Remember when you said that exact phrase?");
    const proposed = await unit(id, candidate, { contextSources: [generic], canonicalSources: [candidate, generic], modelProposal: { tier: "high" } });
    assert.equal(proposed.candidate.tier, "contextual");
    assert.equal(proposed.candidate.classification.source, "conservative-fallback");
    const critical = msg(id, "c2", 2, "I promise I will return the key.");
    const callback = msg(id, "cb2", 3, "Remember when you said 'I promise I will return the key'?");
    const linked = await unit(id, critical, { contextSources: [callback], canonicalSources: [critical, callback] });
    assert.equal(linked.candidate.tier, "critical");
    assert.ok(linked.candidate.classification.matchedRuleIds.includes("high.later-callback"));
});

// ---------------------------------------------------------------------------

test("runtime callback promotion requires matching independently resolved speaker identities", async () => {
    const registry=[{id:"mara-id",name:"Mara",aliases:["M"]},{id:"tobin-id",name:"Tobin",aliases:[]}];
    const candidate=msg(identity,"speaker-candidate",0,'[Mara]: "You can use the blue door."');
    candidate.characterRegistry=registry;
    const start=candidate.text.indexOf('"'), end=candidate.text.lastIndexOf('"')+1;
    const matching=msg(identity,"speaker-callback",1,"Remember when you said 'You can use the blue door,' Mara asked.");
    matching.characterRegistry=registry;
    const accepted=await callbackCase("attributed-match",{candidates:[{...candidate,startOffset:start,endOffset:end}],callback:matching});
    assertPromoted(accepted,'"You can use the blue door."',"matching speaker identity");
    const different=msg(identity,"speaker-callback",1,"Remember when you said 'You can use the blue door,' Tobin asked.");
    different.characterRegistry=registry;
    const rejected=await callbackCase("attributed-different",{candidates:[{...candidate,startOffset:start,endOffset:end}],callback:different});
    assertNotPromoted(rejected,"different known callback speaker");
});
test("runtime callback promotion fails closed when an explicitly attributed candidate has an unknown callback speaker", async () => {
    const registry=[{id:"mara-id",name:"Mara",aliases:[]}];
    const candidate=msg(identity,"speaker-candidate",0,'[Mara]: "You can use the blue door."');
    candidate.characterRegistry=registry;
    const start=candidate.text.indexOf('"'), end=candidate.text.lastIndexOf('"')+1;
    const callback=msg(identity,"speaker-callback",1,"Remember when you said 'You can use the blue door'?");
    callback.characterRegistry=registry;
    const result=await callbackCase("attributed-unknown",{candidates:[{...candidate,startOffset:start,endOffset:end}],callback});
    assertNotPromoted(result,"unknown callback speaker");
});
test("legacy unattributed direct callbacks remain eligible when neither side asserts a speaker identity", async () => {
    const candidate=msg(identity,"legacy-candidate",0,"You can use the blue door.");
    const callback=msg(identity,"legacy-callback",1,"Remember when you said 'You can use the blue door'? That was our code.");
    const result=await callbackCase("legacy-unattributed",{candidates:[candidate],callback});
    assertPromoted(result,"You can use the blue door.","legacy unattributed direct callback");
});
test("a callback from one of two named speakers cannot promote the other speaker's identical candidate", async () => {
    const registry=[{id:"mara-id",name:"Mara",aliases:[]},{id:"tobin-id",name:"Tobin",aliases:[]}];
    const phrase='"You can use the blue door."';
    const mara=msg(identity,"multi-mara",0,'[Mara]: "You can use the blue door."');
    const tobin=msg(identity,"multi-tobin",1,'[Tobin]: "You can use the blue door."');
    mara.characterRegistry=registry;tobin.characterRegistry=registry;
    const maraStart=mara.text.indexOf('"'),maraEnd=mara.text.lastIndexOf('"')+1;
    const tobinStart=tobin.text.indexOf('"'),tobinEnd=tobin.text.lastIndexOf('"')+1;
    const callback=msg(identity,"multi-callback",2,"Remember when you said 'You can use the blue door,' Mara asked.");
    callback.characterRegistry=registry;
    const result=await callbackCase("multi-speaker-isolation",{
        candidates:[
            {...mara,startOffset:maraStart,endOffset:maraEnd},
            {...tobin,startOffset:tobinStart,endOffset:tobinEnd}
        ],
        callback,targetIndex:0
    });
    assertPromoted(result,phrase,"Mara callback promotes Mara candidate");
    assert.equal(result.others[0],"contextual","identical Tobin candidate remains unpromoted");
});

// Concurrency.
// ---------------------------------------------------------------------------
test("competing dialogue writers from the same revision: one commits, the stale writer cannot overwrite it", async () => {
    const id = freshIdentity("competing");
    const live = [msg(id, "m1", 0, "I promise I will return the key."), msg(id, "m2", 1, "Keep this between us.")];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    await store.write(id, createEmptyConversationMemory(id), 0);
    let arrived = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    const gated = async () => { if (++arrived === 2) release(); await gate; return live; };
    const [a, b] = await Promise.allSettled([
        persistDialogueCandidate(store, id, await unit(id, live[0]), { getCurrentSources: gated }),
        persistDialogueCandidate(store, id, await unit(id, live[1]), { getCurrentSources: gated })
    ]);
    const outcomes = [a, b];
    assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
    const loser = outcomes.find(item => item.status === "rejected");
    assert.equal(loser.reason.code, "revision-conflict");
    const winner = outcomes.find(item => item.status === "fulfilled").value;
    const after = await store.read(id);
    assert.equal(after.record.revision, 2);
    assert.deepEqual(allEntries(after.record.memory).map(item => item.entryId), allEntries(winner.record.memory).map(item => item.entryId));
    assert.equal(allEntries(after.record.memory).length, 1);
});

test("group publication racing with a newer memory revision is rejected without partial members", async () => {
    const id = freshIdentity("group-race");
    const first = msg(id, "g1", 0, "I promise I will protect the witness.");
    const second = msg(id, "g2", 1, "Then keep this between us.");
    const live = [first, second];
    const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => live });
    await store.write(id, createEmptyConversationMemory(id), 0);
    const group = await classifyDialogueGroup({ identity: id, units: [
        { source: first, startOffset: 0, endOffset: first.text.length },
        { source: second, startOffset: 0, endOffset: second.text.length }
    ] });
    const racing = {
        read: store.read,
        write: async (...args) => {
            const latest = await store.read(id);
            const newer = structuredClone(latest.record.memory);
            newer.claims.push(legacyClaim(id, "newer-claim", "g1"));
            await store.write(id, newer, latest.record.revision);
            return store.write(...args);
        }
    };
    await assert.rejects(persistDialogueGroup(racing, id, group, { getCurrentSources: async () => live }),
        error => error.code === "revision-conflict");
    const after = await store.read(id);
    assert.equal(after.record.revision, 2);
    assert.deepEqual(after.record.memory.claims.map(item => item.id), ["newer-claim"]);
    assert.equal(allEntries(after.record.memory).length, 0);
});

test("erasure racing with restore in either queue order never resurrects the erased entry", async () => {
    for (const order of ["erase-first", "restore-first"]) {
        const id = freshIdentity("erase-restore-" + order);
        const m1 = msg(id, "m1", 0, "I promise I will return the key.");
        const store = createConversationMemoryStore({ indexedDB, getCanonicalSources: async () => [m1] });
        const result = await unit(id, m1);
        await store.write(id, withEntry(createEmptyConversationMemory(id), result.candidate), 0);
        const backup = await store.createBackup(id);
        const erase = () => eraseDialogueEntries(store, id, [result.candidate.entryId]);
        const restore = () => store.restoreBackup(id, backup.backupId);
        await Promise.all(order === "erase-first" ? [erase(), restore()] : [restore(), erase()]);
        const after = await store.read(id);
        assert.equal(allEntries(after.record.memory).length, 0, order);
        const retry = await persistDialogueCandidate(store, id, result, { getCurrentSources: async () => [m1] });
        assert.equal(allEntries(retry.record.memory).length, 0, order);
    }
});


// All attribution fixtures below are synthetic. No private conversation samples are used.
const attribution = text => parseDialogueAttributions(text);
const firstAttribution = text => attribution(text)[0];
const knownSpeaker = (record,name,mode="direct") => {
    assert.equal(record?.status,"unresolved");
    assert.equal(record.speaker,name);
    assert.equal(record.speakerId,null);
    assert.equal(record.mode,mode);
};

test("attribution 01: bracketed mood tag binds the named speaker", () => {
    knownSpeaker(firstAttribution('[Mara] (Wary): "You are late."'),"Mara");
});
test("attribution 02: trailing reporting verb binds the named speaker", () => {
    knownSpeaker(firstAttribution('"Close the door," Tobin said.'),"Tobin");
});
test("attribution 03: interrupted quotation keeps one bound speaker across both spans", () => {
    const records=attribution('"If you go down there," Mara said, not looking up, "take a lamp."');
    assert.equal(records.length,2);
    for(const record of records) knownSpeaker(record,"Mara");
});
test("attribution 04: adjacent named action beat and unambiguous pronoun identify the speaker", () => {
    knownSpeaker(firstAttribution('Ilse set down her cup. "I never liked him," she said.'),"Ilse");
});
test("attribution 05: competing named people make a pronoun dialogue tag unknown", () => {
    const record=firstAttribution('Mara glanced at Ilse. "It was your idea," she said.');
    assert.equal(record.status,"unknown");
    assert.equal(record.speaker,null);
    assert.equal(record.speakerId,null);
});
test("attribution 06: a directly adjacent single-subject action beat identifies the speaker", () => {
    knownSpeaker(firstAttribution('Tobin shrugged. "Suit yourself."'),"Tobin");
});
test("attribution 07: a reporting verb names the speaker, not the person mentioned in the quote", () => {
    knownSpeaker(firstAttribution('"Tobin took the key," Ilse whispered.'),"Ilse");
});
test("attribution 08: explicit reported speech identifies reporter and listener", () => {
    const record=firstAttribution("Mara told Tobin that the gate would be locked at nine.");
    knownSpeaker(record,"Mara","reported");
    assert.equal(record.listener,"Tobin");
});
test("attribution 09: nested quotation remains an unverified claim inside the reporter's speech", () => {
    const records=attribution(`"You said you would wait," Tobin reminded her. "You said, 'I will be right here.'"`);
    assert.equal(records.length,3);
    knownSpeaker(records[0],"Tobin");
    assert.equal(records[1].status,"unknown");
    assert.equal(records[1].speaker,null);
    assert.equal(records[1].listener,null);
    assert.equal(records[2].status,"unknown");
    assert.equal(records[2].speaker,null);
    assert.equal(records[2].unverifiedClaim,true);
    assert.equal(records[2].mode,"reported");
});
test("attribution 10: negated speech does not become a statement by its named subject", () => {
    const record=firstAttribution("Ilse never said she would help.");
    assert.equal(record.mode,"negated");
    assert.equal(record.status,"unknown");
    assert.equal(record.speaker,null);
});
test("attribution 11: inverted reporting tag attributes hypothetical content to the reporter", () => {
    const record=firstAttribution('"If Mara says yes, we leave tonight," said Tobin.');
    knownSpeaker(record,"Tobin","hypothetical");
    assert.equal(record.unverifiedClaim,true);
});
test("attribution 12: a sign's written text is non-speech", () => {
    const record=firstAttribution('The sign read "No entry after dusk."');
    assert.equal(record.mode,"non-speech");
    assert.equal(record.status,"unknown");
    assert.equal(record.speaker,null);
});
test("attribution 13: italicized internal thought is not spoken dialogue", () => {
    knownSpeaker(firstAttribution("*He is lying,* Ilse thought."),"Ilse","thought");
});
test("attribution 14: adjacent action beat changes speaker for the next quote", () => {
    const records=attribution('"Ready?" Mara asked. Tobin nodded. "No."');
    assert.equal(records.length,2);
    knownSpeaker(records[0],"Mara");
    knownSpeaker(records[1],"Tobin");
});
test("attribution 15: an explicit named addressee is retained as listener", () => {
    const record=firstAttribution('Julian asked the girl by the window, "Is this seat taken?"');
    knownSpeaker(record,"Julian");
    assert.equal(record.listener,"the girl by the window");
});
test("attribution 16: an unnamed voice does not receive an invented identity", () => {
    const record=firstAttribution('"Move along," a voice called from the dark.');
    assert.equal(record.status,"unknown");
    assert.equal(record.speaker,null);
});
test("attribution 17: curly quotation marks preserve the explicit first speaker without carrying it to a new utterance", () => {
    const records=attribution('“I can’t,” Mara said. “It’s my brother’s.”');
    assert.equal(records.length,2);
    knownSpeaker(records[0],"Mara");
    assert.equal(records[1].status,"unknown");
    assert.equal(records[1].speaker,null);
});

test("attribution rule variants: renamed and reworded synthetic examples retain conservative outcomes", () => {
    const cases=[
        ['[Edda] (Calm): "Wait here."',"Edda","direct"],
        ['"Stay here," Rowan said.',"Rowan","direct"],
        ['"Come back," Sera said, then, "please."',"Sera","direct"],
        ['Riven set down the glass. "Enough," he said.',"Riven","direct"],
        ['Lena looked at Orin. "It was decided," she said.',null,"direct"],
        ['Dara shrugged. "Fine."',"Dara","direct"],
        ['"The map is gone," Venn whispered.',"Venn","direct"],
        ['Sera told Orin that the bridge was closed.',"Sera","reported"],
        [`"You said you would return," Rowan reminded him. "You said, 'I will return.'"`,"Rowan","direct"],
        ['Orin never told anyone he was leaving.',null,"negated"],
        ['"If the lights fail, we stop," said Venn.',"Venn","hypothetical"],
        ['The notice read "Keep out."',null,"non-speech"],
        ['*I should leave,* Riven thought.',"Riven","thought"],
        ['"Now?" Lena asked. Orin nodded. "Yes."',"Lena","direct"],
        ['Venn asked the woman near the stairs, "May I pass?"',"Venn","direct"],
        ['"Go away," a stranger called.',null,"direct"],
        ['“I’m ready,” Edda said. “Let’s begin.”',"Edda","direct"]
    ];
    for(const [text,name,mode] of cases){
        const record=firstAttribution(text);
        assert.equal(record?.mode,mode,text);
        if(name) knownSpeaker(record,name,mode);
        else {assert.equal(record?.status,"unknown",text);assert.equal(record?.speaker,null,text);}
    }
});

test("attribution identity callback gate rejects unknown or conflicting speakers but accepts a unique registry match", () => {
    const registry=[{id:"char-1",name:"Mara",aliases:["M"]},{id:"char-2",name:"Tobin",aliases:[]}];
    const mara=firstAttribution('[Mara]: "Wait."');
    const maraResolved=parseDialogueAttributions('[Mara]: "Wait."',{characterRegistry:registry})[0];
    const tobinResolved=parseDialogueAttributions('[Tobin]: "Wait."',{characterRegistry:registry})[0];
    assert.equal(maraResolved.speakerId,"char-1");
    assert.equal(attributionIdentityAllowsCallback(maraResolved,maraResolved),true);
    assert.equal(attributionIdentityAllowsCallback(maraResolved,tobinResolved),false);
    assert.equal(attributionIdentityAllowsCallback(firstAttribution('"Move along," a voice called.'),maraResolved),false);
    assert.equal(mara.status,"unresolved");
    assert.equal(mara.speaker,"Mara");
    assert.equal(mara.speakerId,null);
});


test("attribution fails closed on conflicting tags, malformed quotes and unnamed pronoun antecedents", () => {
    for(const text of [
        '[Mara]: [Tobin]: "Wait."',
        'Mara: [Tobin]: "Wait."',
        '[Mara]: "Wait.',
        'A girl waited by the window. "I cannot," she said.'
    ]){
        const record=firstAttribution(text);
        assert.equal(record?.status,"unknown",text);
        assert.equal(record?.speaker,null,text);
    }
    const paragraphs=attribution('[Mara]: "Hello."\n\n"Goodbye."');
    assert.equal(paragraphs[0].speaker,"Mara");
    assert.equal(paragraphs[1].status,"unknown");
    assert.equal(paragraphs[1].speaker,null);
});

test("attribution ignores host message author and active-card metadata", () => {
    const [record]=parseDialogueAttributions('"Wait here," Tobin said.',{
        characterRegistry:[],
        role:"assistant",
        speaker:"host:user",
        speakerId:"host-active-character",
        speakerStatus:"unique-host-name"
    });
    assert.equal(record.status,"unresolved");
    assert.equal(record.speaker,"Tobin");
    assert.equal(record.speakerId,null);
});

test("explicit unique aliases resolve IDs, while duplicate registry aliases remain unresolved", () => {
    const unique=parseDialogueAttributions('[M]: "Wait."',{
        characterRegistry:[{id:"character-m",name:"Mara",aliases:["M"]}]
    })[0];
    const ambiguous=parseDialogueAttributions('[M]: "Wait."',{
        characterRegistry:[
            {id:"character-m",name:"Mara",aliases:["M"]},
            {id:"character-m2",name:"Mina",aliases:["M"]}
        ]
    })[0];
    assert.equal(unique.status,"known");
    assert.equal(unique.speaker,"M");
    assert.equal(unique.speakerId,"character-m");
    assert.equal(ambiguous.status,"unresolved");
    assert.equal(ambiguous.speaker,"M");
    assert.equal(ambiguous.speakerId,null);
    assert.equal(attributionIdentityAllowsCallback(ambiguous, ambiguous),false);
});



test("independent adjacent quotations do not inherit the preceding speaker", () => {
    const records=attribution('"Wait," Mara said. "No."');
    assert.equal(records.length,2);
    knownSpeaker(records[0],"Mara");
    assert.equal(records[1].status,"unknown");
    assert.equal(records[1].speaker,null);
});
test("a competing action beat identifies only its own single named subject", () => {
    const records=attribution('"Wait," Mara said. Tobin looked away. "No."');
    assert.equal(records.length,2);
    knownSpeaker(records[0],"Mara");
    knownSpeaker(records[1],"Tobin");
    const ambiguous=attribution('"Wait," Mara said. Tobin and Ilse looked away. "No."');
    assert.equal(ambiguous[1].status,"unknown");
});
test("action beats separated from the quotation by a paragraph break do not identify its speaker", () => {
    const records=attribution('"Wait," Mara said.\n\nTobin looked away.\n\n"No."');
    assert.equal(records.length,2);
    knownSpeaker(records[0],"Mara");
    assert.equal(records[1].status,"unknown");
});
test("colon-less parenthetical action roleplay tags identify their explicit speaker", () => {
    knownSpeaker(firstAttribution('[Julian] (crossing his arms) "Move."'),"Julian");
});
test("attribution rejects action beats with competing subjects", () => {
    const record=firstAttribution('Tobin shrugged, Mara looked away. "Fine."');
    assert.equal(record.status,"unknown");
    assert.equal(record.speaker,null);
});

test("capacity-rejected dialogue groups are atomic, visible and retryable", async () => {
    const full = await fullArchiveFixture();
    const groupSources = await groupedDialogueSources();
    const initial = await reconcileDialogueSources(full.plane, identity, [...full.sources, ...groupSources]);
    assert.equal(initial.status, "capacity-review-required");
    assert.equal(initial.diagnostics.omittedCount, 2);
    assert.deepEqual(initial.diagnostics.reviewItems.map(item => [item.messageId, item.startOffset, item.endOffset]),
        groupSources.map(item => [item.messageId, item.text.indexOf('"'), item.text.lastIndexOf('"') + 1]));
    assert.equal(initial.plane.archive.length, 500);
    assert.equal(initial.plane.archive.some(item => item.group?.groupId), false);
    assert.deepEqual(initial.plane.archive.map(item => item.entryId), full.plane.archive.map(item => item.entryId));
    assert.equal(validateDialoguePlane(initial.plane, identity).valid, true);
    const repeated = await reconcileDialogueSources(initial.plane, identity, [...full.sources, ...groupSources]);
    assert.equal(repeated.status, "capacity-review-required");
    assert.equal(repeated.diagnostics.omittedCount, 2);
    assert.equal(repeated.plane.reviewItems.length, 2);
    const availableSources = [...full.sources.slice(2), ...groupSources];
    const retried = await reconcileDialogueSources(initial.plane, identity, availableSources);
    assert.equal(retried.status, "reconciled");
    assert.equal(retried.diagnostics.omittedCount, 0);
    assert.equal(retried.plane.archive.length, 500);
    assert.equal(retried.plane.archive.filter(item => item.group).length, 2);
    assert.equal(retried.plane.reviewItems.length, 0);
});

test("individual capacity rejection records exact source range and stale revisions are not retried", async () => {
    const full = await fullArchiveFixture();
    const item = { ...source("I promise I will protect the witness."), messageId: "individual-omitted", sourceHash: "individual-hash", sourceOrdinal: 500 };
    const result = await reconcileDialogueSources(full.plane, identity, [...full.sources, item]);
    assert.equal(result.status, "capacity-review-required");
    assert.equal(result.diagnostics.omittedCount, 1);
    assert.equal(result.diagnostics.reviewItems[0].messageId, item.messageId);
    assert.equal(result.diagnostics.reviewItems[0].startOffset, 0);
    assert.equal(result.diagnostics.reviewItems[0].endOffset, item.text.length);
    const stale = { ...item, text: "Okay.", sourceHash: "edited-hash" };
    const retried = await reconcileDialogueSources(result.plane, identity, [...full.sources, stale]);
    assert.equal(retried.status, "reconciled");
    assert.equal(retried.diagnostics.omittedCount, 0);
    assert.equal(retried.plane.reviewItems.length, 0);
});

test("dialogue review diagnostics do not cross chat identity boundaries", async () => {
    const full = await fullArchiveFixture();
    const item = { ...source("I promise I will protect the witness."), messageId: "identity-review", sourceHash: "identity-review-hash", sourceOrdinal: 500 };
    const rejected = await reconcileDialogueSources(full.plane, identity, [...full.sources, item]);
    const other = resolveConversationMemoryIdentity({ chatId: "other-dialogue-chat", characterId: 0,
        characters: [{ avatar: "other-dialogue.png" }], chatMetadata: { integrity: "other-dialogue-branch" } });
    const cross = await reconcileDialogueSources(createEmptyDialoguePlane(other), other, []);
    assert.equal(cross.status, "reconciled");
    assert.equal(cross.diagnostics.omittedCount, 0);
    assert.equal(cross.plane.reviewItems.length, 0);
    assert.equal(rejected.plane.reviewItems[0].chatId, identity.chatId);
});

test("mixed reconciliation stores candidates that fit and reports the exact omitted range", async () => {
    const full = await fullArchiveFixture();
    const first = { ...source("I promise I will protect the witness."), messageId: "mixed-first", sourceHash: "mixed-first-hash", sourceOrdinal: 500 };
    const second = { ...source("I promise I will return."), messageId: "mixed-second", sourceHash: "mixed-second-hash", sourceOrdinal: 501 };
    const result = await reconcileDialogueSources(full.plane, identity, [...full.sources.slice(1), first, second]);
    assert.equal(result.status, "capacity-review-required");
    assert.equal(result.diagnostics.omittedCount, 1);
    assert.deepEqual(result.diagnostics.reviewItems.map(item => [item.messageId, item.startOffset, item.endOffset]),
        [[second.messageId, 0, second.text.length]]);
    assert.equal(result.plane.archive.length, 500);
    assert.equal(result.plane.archive.some(item => item.source.messageId === first.messageId), true);
    assert.equal(result.plane.archive.some(item => item.source.messageId === second.messageId), false);
});

test("successful dialogue group reconciliation is not omitted and remains idempotent", async () => {
    const full = await fullArchiveFixture();
    const groupSources = await groupedDialogueSources();
    const first = await reconcileDialogueSources(full.plane, identity, [...full.sources.slice(2), ...groupSources]);
    assert.equal(first.status, "reconciled");
    assert.equal(first.diagnostics.omittedCount, 0);
    assert.equal(first.plane.archive.filter(item => item.group).length, 2);
    const revision = first.plane.revision;
    const repeated = await reconcileDialogueSources(first.plane, identity, [...full.sources.slice(2), ...groupSources]);
    assert.equal(repeated.status, "reconciled");
    assert.equal(repeated.diagnostics.omittedCount, 0);
    assert.equal(repeated.changed, false);
    assert.equal(repeated.plane.revision, revision);
});

test("chat identity mismatch rejects a plane and erasure removes matching capacity-review ranges", async () => {
    const full = await fullArchiveFixture();
    const item = { ...source("I promise I will protect the witness."), messageId: "erased-review", sourceHash: "erased-review-hash", sourceOrdinal: 500 };
    const rejected = await reconcileDialogueSources(full.plane, identity, [...full.sources, item]);
    const other = resolveConversationMemoryIdentity({ chatId: "other-dialogue-chat", characterId: 0,
        characters: [{ avatar: "other-dialogue.png" }], chatMetadata: { integrity: "other-dialogue-branch" } });
    const cross = await reconcileDialogueSources(rejected.plane, other, []);
    assert.equal(cross.status, "invalid-source");
    assert.strictEqual(cross.plane, rejected.plane);
    const erased = filterDialoguePlaneByErasureLedger(rejected.plane, { tombstones: [{ sourceHashes: [item.sourceHash] }] });
    assert.equal(erased.reviewItems.length, 0);
});
