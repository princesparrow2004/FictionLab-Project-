import test from "node:test";
import assert from "node:assert/strict";
import { deriveWholeMessageCoverage, reconstructPromptMessages } from "../conversation-memory-coverage.js";
import { sha256Hex } from "../runtime-contract.js";

const identity = { valid: true, chatId: "chat-a", branchId: "branch-a" };
const source = { messageId: "m1", chatId: "chat-a", branchId: "branch-a", sourceHash: "a".repeat(64),
    sourceOrdinal: 0, messageIndex: 0, text: "Alice arrived." };
const sourceFingerprint = await sha256Hex("m1:" + source.sourceHash);
const ref = { messageId: "m1", sourceHash: source.sourceHash, chatId: "chat-a", branchId: "branch-a",
    sourceOrdinal: 0, start: 0, end: source.text.length, evidenceQuote: source.text };
const claim = { id: "c1", modelVersion: 2, groundingStatus: "verified", supportGroups: [[ref]] };
const sourceRange = { messageId: ref.messageId, sourceHash: ref.sourceHash, chatId: ref.chatId,
    branchId: ref.branchId, start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal };
const summary = { id: "s1", sourceFingerprint, claimIds: ["c1"],
    sourceRanges: [sourceRange], text: "Alice arrived.", revision: 1,
    contentHash: JSON.stringify({ text: "Alice arrived.", sourceRanges: [sourceRange] }) };

test("whole-message coverage requires complete exact evidence and validated summary ownership", async () => {
    const result = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [claim],
        summaries: [summary], sourceFingerprint });
    assert.equal(result.status, "ok");
    assert.equal(result.messages.length, 1);
    assert.deepEqual(result.messages[0].intervals.map(item => item.kind), ["memory"]);
});

test("one uncovered non-whitespace interval prevents replacement eligibility", async () => {
    const changed = { ...source, text: "Alice arrived. Then she left." };
    const result = await deriveWholeMessageCoverage({ identity, sources: [changed], claims: [claim],
        summaries: [summary], sourceFingerprint });
    assert.equal(result.messages.length, 0);
});

test("claim quotation coverage cannot certify the rest of a message", async () => {
    const partialSource = { ...source, text: "Alice arrived. The room was dark." };
    const partialRef = { ...ref, end: 14, evidenceQuote: "Alice arrived." };
    const partialClaim = { ...claim, supportGroups: [[partialRef]] };
    const partialRange = { ...sourceRange, end: 14 };
    const partialSummary = { ...summary, sourceRanges: [partialRange] };
    partialSummary.contentHash = JSON.stringify({ text: partialSummary.text, sourceRanges: [partialRange] });
    const result = await deriveWholeMessageCoverage({ identity, sources: [partialSource], claims: [partialClaim],
        summaries: [partialSummary], sourceFingerprint });
    assert.equal(result.messages.length, 0);
});

test("foreign source identity and hash cannot establish coverage", async () => {
    const foreign = { ...claim, supportGroups: [[{ ...ref, messageId: "other" }]] };
    const result = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [foreign],
        summaries: [summary], sourceFingerprint });
    assert.equal(result.messages.length, 0);
});

test("overlapping evidence intervals reject coverage atomically", async () => {
    const overlapRef = { ...ref, start: 5, evidenceQuote: source.text.slice(5) };
    const overlap = { ...claim, id: "c2", supportGroups: [[overlapRef]] };
    const ranges = [sourceRange, { ...sourceRange, start: 5 }];
    const combined = { ...summary, claimIds: ["c1", "c2"], sourceRanges: ranges };
    combined.contentHash = JSON.stringify({ text: combined.text, sourceRanges: ranges });
    const result = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [claim, overlap],
        summaries: [combined], sourceFingerprint });
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "overlapping-source-coverage");
});

test("missing or stale summary coverage fails closed", async () => {
    const missing = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [claim],
        summaries: [], sourceFingerprint });
    const stale = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [claim],
        summaries: [summary], sourceFingerprint: "e".repeat(64) });
    assert.equal(missing.messages.length, 0);
    assert.equal(stale.messages.length, 0);
});

test("prompt reconstruction replaces one older contiguous run and preserves recent messages", () => {
    const messages = [
        { extra: { fictionlabMemorySourceId: "m1" }, original_mes: source.text, index: 0, name: "Alice" },
        { is_user: true, mes: "recent", index: 1 },
        { is_user: true, mes: "current", index: 2 }
    ];
    const proof = { messageId: "m1", sourceText: source.text, messageIndex: 0 };
    const result = reconstructPromptMessages(messages, { status: "ok", messages: [proof] },
        { content: "Compacted context", recentWindow: 2 });
    assert.equal(result.status, "ok");
    assert.equal(result.messages.length, 3);
    assert.equal(result.messages[0].mes, "Compacted context");
    assert.deepEqual(result.messages.slice(1), messages.slice(1));
    assert.equal(messages[0].mes, undefined);
});


test("dialogue-bearing source IDs are excluded from reconstruction coverage", async () => {
    const result = await deriveWholeMessageCoverage({ identity, sources: [source], claims: [claim],
        summaries: [summary], sourceFingerprint, excludedMessageIds: ["m1"] });
    assert.equal(result.status, "ok");
    assert.equal(result.messages.length, 0);
});

test("duplicate prompt source IDs reject reconstruction instead of reusing one proof", () => {
    const duplicate = [
        { extra: { fictionlabMemorySourceId: "m1" }, original_mes: source.text, index: 0 },
        { extra: { fictionlabMemorySourceId: "m1" }, original_mes: source.text, index: 1 },
        { mes: "recent", index: 2 }
    ];
    const result = reconstructPromptMessages(duplicate, { status: "ok", messages: [
        { messageId: "m1", sourceText: source.text, messageIndex: 0 }
    ] }, { content: "Compacted context", recentWindow: 1 });
    assert.equal(result.status, "rejected");
    assert.equal(result.messages, duplicate);
});


test("Unicode evidence is accepted only at complete UTF-16 code-point boundaries", async () => {
    const unicodeText = "A😀B";
    const unicodeSource = { ...source, text: unicodeText, sourceHash: "f".repeat(64) };
    const unicodeFingerprint = await sha256Hex("m1:" + unicodeSource.sourceHash);
    const splitRef = { ...ref, sourceHash: unicodeSource.sourceHash, end: 2,
        evidenceQuote: unicodeText.slice(0, 2) };
    const splitClaim = { ...claim, supportGroups: [[splitRef]] };
    const splitRange = { ...sourceRange, sourceHash: unicodeSource.sourceHash, end: 2 };
    const splitSummary = { ...summary, sourceFingerprint: unicodeFingerprint,
        sourceRanges: [splitRange], contentHash: JSON.stringify({ text: summary.text, sourceRanges: [splitRange] }) };
    const rejected = await deriveWholeMessageCoverage({ identity, sources: [unicodeSource], claims: [splitClaim],
        summaries: [splitSummary], sourceFingerprint: unicodeFingerprint });
    assert.equal(rejected.messages.length, 0);
    const fullRef = { ...ref, sourceHash: unicodeSource.sourceHash, end: unicodeText.length, evidenceQuote: unicodeText };
    const fullRange = { ...sourceRange, sourceHash: unicodeSource.sourceHash, end: unicodeText.length };
    const fullSummary = { ...summary, sourceFingerprint: unicodeFingerprint, sourceRanges: [fullRange],
        contentHash: JSON.stringify({ text: summary.text, sourceRanges: [fullRange] }) };
    const accepted = await deriveWholeMessageCoverage({ identity, sources: [unicodeSource],
        claims: [{ ...claim, supportGroups: [[fullRef]] }], summaries: [fullSummary],
        sourceFingerprint: unicodeFingerprint });
    assert.equal(accepted.messages.length, 1);
});
