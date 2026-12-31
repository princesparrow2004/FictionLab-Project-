import test from "node:test";
import assert from "node:assert/strict";
import { createFictionLabGenerateInterceptor } from "../generation-guard.js";
import { prepareConversationMemoryPrompt } from "../conversation-memory-interceptor.js";
import { createEmptyDialoguePlane, classifyDialogueUnit, addDialogueCandidate } from "../conversation-memory-dialogue.js";
import { sha256Hex } from "../runtime-contract.js";

const identity = { valid: true, chatId: "chat-a", branchId: "branch-a" };
const sourceText = "Alice arrived safely.";
const sourceHash = "a".repeat(64);
const source = { messageId: "m1", chatId: "chat-a", branchId: "branch-a",
    sourceHash, sourceOrdinal: 0, messageIndex: 0, text: sourceText };
const sourceFingerprint = await sha256Hex("m1:" + sourceHash);
const ref = { messageId: "m1", sourceHash, chatId: "chat-a", branchId: "branch-a",
    sourceOrdinal: 0, start: 0, end: sourceText.length, evidenceQuote: sourceText };
const range = { messageId: "m1", sourceHash, chatId: "chat-a", branchId: "branch-a",
    sourceOrdinal: 0, start: 0, end: sourceText.length };
const claim = { id: "c1", modelVersion: 2, groundingStatus: "verified",
    supportGroups: [[ref]], firstSourceOrdinal: 0, firstSourceOffset: 0 };
const summary = { id: "s1", sourceFingerprint, claimIds: ["c1"], sourceRanges: [range],
    text: "Alice arrived safely.", revision: 1,
    contentHash: JSON.stringify({ text: "Alice arrived safely.", sourceRanges: [range] }) };
const segment = { claimId: "c1", sourceRefs: [range],
    summaryMaterial: [{ summaryId: "s1", sourceRefs: [range] }] };

function makePrompt(text = sourceText) {
    return [
        { extra: { fictionlabMemorySourceId: "m1", nested: { keep: true } },
            original_mes: text, mes: text, index: 0, name: "Alice" },
        { is_user: true, mes: "A recent user turn.", index: 1 },
        { is_user: false, mes: "Current generation target.", index: 2 }
    ];
}

async function invokeProductionGuard({ prompt = makePrompt(), sources = [source], claims = [claim],
    summaries = [summary], excludedMessageIds = [], dialoguePlane = null, promptSourceText = sourceText,
    segments = [segment], countTokens = async value => Math.ceil(value.length / 4),
    providerLimit = 10000, promptSections = [] } = {}) {
    const canonical = [{ mes: promptSourceText, extra: { fictionlabMemorySourceId: "m1",
        nested: { keep: true } }, name: "Alice" }];
    const context = { chatId: "chat-a", chatMetadata: {
        functionlabScenarioBinding: { blueprintId: "scenario", contentHash: "hash" }
    }, chat: canonical };
    const liveFingerprint = await sha256Hex(sources.map(item => item.messageId + ":" + item.sourceHash).join("\n"));
    const liveSummaries = summaries.map(item => ({ ...item, sourceFingerprint: liveFingerprint }));
    let prepared = null;
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => ({ source: { id: "scenario", lorePieces: [] } }),
        onReady: async (_blueprint, _context, ephemeralChat) => {
            prepared = await prepareConversationMemoryPrompt({
                promptMessages: ephemeralChat, identity, sources, claims, summaries: liveSummaries,
                sourceFingerprint: liveFingerprint, dialoguePlane,
                excludedMessageIds, content: "A", segments,
                recentWindow: 2, countTokens, providerLimit, reservedTokens: 100, promptSections
            });
            if (prepared.status === "ok") ephemeralChat.splice(0, ephemeralChat.length, ...prepared.messages);
        }
    });
    await interceptor(prompt, providerLimit, () => assert.fail("unexpected abort"), "normal");
    return { prompt, canonical, prepared };
}

test("real generation-guard callback replaces a fully covered older prompt turn", async () => {
    const { prompt, canonical, prepared } = await invokeProductionGuard();
    assert.equal(prepared.status, "ok", prepared.reason);
    assert.equal(prompt[0].mes, "A");
    assert.equal(prompt[0].is_system, true);
    assert.equal(prompt[1].mes, "A recent user turn.");
    assert.equal(prompt[2].mes, "Current generation target.");
    assert.equal(canonical[0].mes, sourceText);
});

test("partially covered source remains raw in the actual callback prompt", async () => {
    const partial = { ...source, text: sourceText + " A second sentence." };
    const { prompt, prepared } = await invokeProductionGuard({ sources: [partial] });
    assert.notEqual(prepared.status, "ok");
    assert.equal(prompt[0].mes, sourceText);
});

test("uncovered messages between eligible turns cannot be crossed or dropped", async () => {
    const secondText = "Bob opened the door.";
    const second = { ...source, messageId: "m2", sourceOrdinal: 1, messageIndex: 2,
        sourceHash: "b".repeat(64), text: secondText };
    const secondRef = { ...ref, messageId: "m2", sourceOrdinal: 1, sourceHash: second.sourceHash,
        end: secondText.length, evidenceQuote: secondText };
    const secondRange = { ...range, messageId: "m2", sourceOrdinal: 1, sourceHash: second.sourceHash,
        end: secondText.length };
    const secondClaim = { ...claim, id: "c2", supportGroups: [[secondRef]], firstSourceOrdinal: 1 };
    const secondSummary = { ...summary, id: "s2", claimIds: ["c2"], sourceRanges: [secondRange],
        text: secondText, contentHash: JSON.stringify({ text: secondText, sourceRanges: [secondRange] }) };
    const prompt = [
        { extra: { fictionlabMemorySourceId: "m1" }, original_mes: sourceText, mes: sourceText, index: 0 },
        { mes: "Uncovered narrative text.", index: 1 },
        { extra: { fictionlabMemorySourceId: "m2" }, original_mes: secondText, mes: secondText, index: 2 },
        { mes: "Recent.", index: 3 }, { mes: "Target.", index: 4 }
    ];
    const { prepared } = await invokeProductionGuard({ prompt, sources: [source, second],
        claims: [claim, secondClaim], summaries: [summary, secondSummary] });
    assert.notEqual(prepared.status, "ok");
    assert.equal(prompt.length, 5);
    assert.equal(prompt[1].mes, "Uncovered narrative text.");
});

test("recent raw window and current generation target are retained", async () => {
    const { prompt } = await invokeProductionGuard();
    assert.equal(prompt.at(-1).mes, "Current generation target.");
    assert.equal(prompt.at(-2).mes, "A recent user turn.");
});

test("canonical chat and nested metadata are not mutated", async () => {
    const prompt = makePrompt();
    const nested = prompt[0].extra.nested;
    const before = structuredClone(prompt);
    const { canonical, prepared } = await invokeProductionGuard({ prompt });
    assert.equal(prepared.status, "ok");
    assert.equal(canonical[0].mes, sourceText);
    assert.deepEqual(canonical[0].extra.nested, { keep: true });
    assert.equal(prompt[0].extra.nested, nested);
    assert.equal(before[0].mes, sourceText);
});

test("dialogue, erased dialogue and stale dialogue sources remain raw", async () => {
    for (const excludedMessageIds of [["m1"], ["m1"], ["m1"]]) {
        const { prompt, prepared } = await invokeProductionGuard({ excludedMessageIds });
        assert.notEqual(prepared.status, "ok");
        assert.equal(prompt[0].mes, sourceText);
    }
});

test("tokenizer failures and final provider budget overflow leave the original prompt untouched", async () => {
    const failed = await invokeProductionGuard({ countTokens: async () => { throw new Error("tokenizer offline"); } });
    assert.notEqual(failed.prepared.status, "ok");
    assert.equal(failed.prompt[0].mes, sourceText);
    const over = await invokeProductionGuard({ countTokens: async () => 1000, providerLimit: 500 });
    assert.notEqual(over.prepared.status, "ok");
    assert.equal(over.prompt[0].mes, sourceText);
});

test("ordinary non-FictionLab generation does not invoke the memory callback", async () => {
    let called = false;
    const context = { chatId: "plain-chat", chatMetadata: {} };
    const interceptor = createFictionLabGenerateInterceptor({
        getContext: () => context, getStorage: () => ({}),
        resolveBlueprint: async () => { throw new Error("must not resolve"); },
        onReady: () => { called = true; }
    });
    const prompt = makePrompt();
    await interceptor(prompt, 1000, () => assert.fail("unexpected abort"), "normal");
    assert.equal(called, false);
    assert.equal(prompt[0].mes, sourceText);
});


test("repeated message text without the matching source ID cannot reuse a proof", async () => {
    const prompt = makePrompt();
    prompt[0].extra.fictionlabMemorySourceId = "different-message";
    const { prepared } = await invokeProductionGuard({ prompt });
    assert.notEqual(prepared.status, "ok");
    assert.equal(prompt[0].mes, sourceText);
});

test("stale message index and swipe source revision prevent replacement", async () => {
    const staleIndex = makePrompt();
    staleIndex[0].index = 99;
    const indexResult = await invokeProductionGuard({ prompt: staleIndex });
    assert.notEqual(indexResult.prepared.status, "ok");
    const swipedSource = { ...source, sourceHash: "c".repeat(64), text: "Alice arrived by train." };
    const swipeResult = await invokeProductionGuard({ sources: [swipedSource] });
    assert.notEqual(swipeResult.prepared.status, "ok");
    assert.equal(swipeResult.prompt[0].mes, sourceText);
});

test("foreign branch sources cannot reuse current-branch proofs", async () => {
    const foreign = { ...source, branchId: "branch-other" };
    const { prepared, prompt } = await invokeProductionGuard({ sources: [foreign] });
    assert.notEqual(prepared.status, "ok");
    assert.equal(prompt[0].mes, sourceText);
});

test("malformed host entries are preserved while a uniquely identified valid source can be reconstructed", async () => {
    const prompt = makePrompt();
    prompt.unshift(null);
    const { prepared } = await invokeProductionGuard({ prompt });
    assert.equal(prepared.status, "ok", prepared.reason);
    assert.equal(prompt[0], null);
    assert.equal(prompt[1].mes, "A");
});

test("multiple eligible runs separated by uncovered text fail closed", async () => {
    const secondText = "Bob opened the door.";
    const second = { ...source, messageId: "m2", sourceHash: "d".repeat(64),
        sourceOrdinal: 1, messageIndex: 2, text: secondText };
    const secondRef = { ...ref, messageId: "m2", sourceHash: second.sourceHash,
        sourceOrdinal: 1, end: secondText.length, evidenceQuote: secondText };
    const secondRange = { ...range, messageId: "m2", sourceHash: second.sourceHash,
        sourceOrdinal: 1, end: secondText.length };
    const secondClaim = { ...claim, id: "c2", supportGroups: [[secondRef]], firstSourceOrdinal: 1 };
    const secondSummary = { ...summary, id: "s2", claimIds: ["c2"], sourceRanges: [secondRange],
        text: secondText, contentHash: JSON.stringify({ text: secondText, sourceRanges: [secondRange] }) };
    const prompt = [
        { extra: { fictionlabMemorySourceId: "m1" }, original_mes: sourceText, mes: sourceText, index: 0 },
        { mes: "Uncovered.", index: 1 },
        { extra: { fictionlabMemorySourceId: "m2" }, original_mes: secondText, mes: secondText, index: 2 },
        { mes: "Recent.", index: 3 }, { mes: "Target.", index: 4 }
    ];
    const { prepared } = await invokeProductionGuard({ prompt, sources: [source, second],
        claims: [claim, secondClaim], summaries: [summary, secondSummary] });
    assert.notEqual(prepared.status, "ok");
    assert.equal(prompt[0].mes, sourceText);
    assert.equal(prompt[2].mes, secondText);
});


test("production generation guard reconstructs verified archived dialogue exactly without mutating canonical chat", async () => {
    const exactDialogue="I promise I will return.";
    const longSource=" ".repeat(1600)+exactDialogue;
    const currentSource={...source,sourceHash:"d".repeat(64),text:longSource};
    const classified=await classifyDialogueUnit({identity,source:currentSource,startOffset:1600,endOffset:longSource.length});
    const plane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),classified)).plane;
    assert.equal(plane.archive.length,1);
    const prompt=makePrompt(longSource);
    const beforeCanonical=structuredClone(longSource);
    const result=await invokeProductionGuard({prompt,promptSourceText:longSource,sources:[currentSource],
        claims:[],summaries:[],segments:[],dialoguePlane:plane});
    assert.equal(result.prepared.status,"ok",result.prepared.reason);
    assert.equal(result.prepared.coverage.messages[0].dialoguePreserved,true);
    assert.deepEqual(result.prepared.dialogueEntryIds,[classified.candidate.entryId]);
    assert.ok(result.prompt[0].mes.includes(exactDialogue));
    assert.equal(result.prompt[0].mes.slice(result.prompt[0].mes.indexOf(exactDialogue)),exactDialogue);
    assert.equal(result.canonical[0].mes,beforeCanonical);
});
