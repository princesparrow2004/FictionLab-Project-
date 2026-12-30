import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB } from "fake-indexeddb";
import {
    createEmptyDialoguePlane, classifyDialogueUnit, addDialogueCandidate,
    reclassifyDialogueCandidate, validateDialoguePlane, eraseDialogueEntries, persistDialogueReclassification,
    persistDialogueCandidate, classifyDialogueGroup, persistDialogueGroup
} from "../conversation-memory-dialogue.js";
import { createEmptyConversationMemory, resolveConversationMemoryIdentity, validateConversationMemory, reconcileConversationMemory, applyMemoryErasureLedger } from "../conversation-memory.js";
import { createConversationMemoryStore } from "../conversation-memory-store.js";

const identity = resolveConversationMemoryIdentity({
    chatId: "dialogue-test-chat", characterId: 0, characters: [{ avatar: "dialogue-test.png" }],
    chatMetadata: { integrity: "dialogue-test-branch" }
});
const source = (text, owner = identity) => ({
    messageId: "message-1", sourceHash: "source-revision-1", sourceOrdinal: 0, chatId: owner.chatId, branchId: owner.branchId, text,
    role: "assistant", speaker: "Mira", speakerId: "character:mira", speakerStatus: "unique-host-name"
});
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
    assert.equal(validateDialoguePlane(corrupt, groupIdentity).valid, false);
    corrupt.archive[0].isVerbatim = false;
    assert.equal(validateDialoguePlane(corrupt, groupIdentity).valid, false);
});

test("classification never creates witness, disclosure or character-knowledge grants", async () => {
    const result = await classify("I confess that I betrayed them.");
    assert.equal(result.candidate.tier, "critical");
    for (const field of ["witnessCharacterIds", "knowledge", "disclosures", "visibilityPermissions"]) {
        assert.equal(Object.hasOwn(result.candidate, field), false);
    }
});

test("dialogue archive persists through the per-chat store and backup", async () => {
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2 });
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
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2 });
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
    const store = createConversationMemoryStore({ indexedDB, maxBackups: 2 });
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
    const store = createConversationMemoryStore({ indexedDB });
    const saved = await persistDialogueGroup(store, groupIdentity, group, { getCurrentSources: async () => [first, second] });
    assert.equal(saved.status, "stored");
    const all = [...saved.record.memory.dialoguePlane.candidates, ...saved.record.memory.dialoguePlane.archive];
    assert.equal(all.length, 2);
    assert.equal(validateDialoguePlane(saved.record.memory.dialoguePlane, groupIdentity).valid, true);
    const corrupt = structuredClone(saved.record.memory.dialoguePlane);
    corrupt.candidates.pop();
    assert.equal(validateDialoguePlane(corrupt, identity).valid, false);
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
    const store = createConversationMemoryStore({ indexedDB });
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
