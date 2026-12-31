import test from "node:test";
import assert from "node:assert/strict";
import { deriveWholeMessageCoverage, reconstructPromptMessages } from "../conversation-memory-coverage.js";
import { sha256Hex } from "../runtime-contract.js";
import { createEmptyDialoguePlane, classifyDialogueUnit, addDialogueCandidate, verifyDialogueArchiveForRendering } from "../conversation-memory-dialogue.js";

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


test("verified archive dialogue completes coverage and renders the exact source excerpt", async () => {
    const text = "Alice arrived. I promise I will return.";
    const sourceHash = "a".repeat(64), current = { ...source, sourceHash, text, sourceOrdinal: 0, messageIndex: 0 };
    const end = "Alice arrived.".length;
    const claimRef = { ...ref, sourceHash, end, evidenceQuote: text.slice(0,end) };
    const claimRange = { ...sourceRange, sourceHash, end };
    const currentClaim = { ...claim, supportGroups: [[claimRef]] };
    const currentSummary = { ...summary, sourceFingerprint: await sha256Hex("m1:"+sourceHash), sourceRanges: [claimRange], contentHash: JSON.stringify({text:"Alice arrived.",sourceRanges:[claimRange]}) };
    const start = text.indexOf("I promise");
    const classified = await classifyDialogueUnit({ identity, source: current, startOffset:start, endOffset:text.length });
    const plane = (await addDialogueCandidate(createEmptyDialoguePlane(identity), classified)).plane;
    const fingerprint = await sha256Hex("m1:"+sourceHash);
    const coverage = await deriveWholeMessageCoverage({ identity, sources:[current], claims:[currentClaim], summaries:[currentSummary], sourceFingerprint:fingerprint, dialoguePlane:plane });
    assert.equal(coverage.status,"ok",coverage.reason); assert.equal(coverage.messages.length,1); assert.equal(coverage.messages[0].dialoguePreserved,true);
    const prompt = [{extra:{fictionlabMemorySourceId:"m1"},original_mes:text,mes:text,index:0},{mes:"recent",index:1}];
    const rendered = reconstructPromptMessages(prompt,coverage,{content:"Alice arrived.",recentWindow:1});
    assert.equal(rendered.status,"ok"); assert.ok(rendered.messages[0].mes.includes(classified.candidate.verbatimText));
    assert.equal(rendered.messages[0].mes.slice(rendered.messages[0].mes.indexOf(classified.candidate.verbatimText)),classified.candidate.verbatimText);
    assert.deepEqual(rendered.dialogueEntryIds,[classified.candidate.entryId]);
});

test("stale archive hashes, malformed offsets and candidate-only entries fail closed", async () => {
    const text="I promise I will return.", sourceHash="b".repeat(64), current={...source,sourceHash,text,sourceOrdinal:0};
    const classified=await classifyDialogueUnit({identity,source:current,startOffset:0,endOffset:text.length});
    const plane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),classified)).plane;
    const fingerprint=await sha256Hex("m1:"+sourceHash);
    const stale=structuredClone(plane); stale.archive[0].source.sourceHash="c".repeat(64);
    assert.equal((await deriveWholeMessageCoverage({identity,sources:[current],claims:[],summaries:[],sourceFingerprint:fingerprint,dialoguePlane:stale})).status,"rejected");
    const malformed=structuredClone(plane); malformed.archive[0].source.endOffset=text.length+1;
    assert.equal((await deriveWholeMessageCoverage({identity,sources:[current],claims:[],summaries:[],sourceFingerprint:fingerprint,dialoguePlane:malformed})).status,"rejected");
    const candidateText="The room felt different after that.";
    const candidateSource={...current,text:candidateText,sourceHash:"d".repeat(64)};
    const candidateClassified=await classifyDialogueUnit({identity,source:candidateSource,startOffset:0,endOffset:candidateText.length});
    const candidatePlane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),candidateClassified)).plane;
    assert.equal(candidatePlane.candidates.length,1); assert.equal(candidatePlane.archive.length,0);
    const candidateFingerprint=await sha256Hex("m1:"+candidateSource.sourceHash);
    const result=await deriveWholeMessageCoverage({identity,sources:[candidateSource],claims:[],summaries:[],sourceFingerprint:candidateFingerprint,dialoguePlane:candidatePlane});
    assert.equal(result.status,"ok"); assert.equal(result.messages.length,0);
});

 
test("multiple verified dialogue excerpts retain source order and surrounding-source association", async () => {
    const text="I promise I will return. I confess that I betrayed them.";
    const current={...source,sourceHash:"e".repeat(64),text,sourceOrdinal:0};
    const secondStart=text.indexOf("I confess");
    const first=await classifyDialogueUnit({identity,source:current,startOffset:0,endOffset:secondStart-1});
    const second=await classifyDialogueUnit({identity,source:current,startOffset:secondStart,endOffset:text.length});
    let plane=createEmptyDialoguePlane(identity);
    plane=(await addDialogueCandidate(plane,first)).plane;
    plane=(await addDialogueCandidate(plane,second)).plane;
    const fingerprint=await sha256Hex("m1:"+current.sourceHash);
    const coverage=await deriveWholeMessageCoverage({identity,sources:[current],claims:[],summaries:[],sourceFingerprint:fingerprint,dialoguePlane:plane});
    assert.equal(coverage.status,"ok",coverage.reason);
    assert.equal(coverage.messages.length,1);
    const prompt=[{extra:{fictionlabMemorySourceId:"m1"},original_mes:text,mes:text,index:0},{mes:"recent",index:1}];
    const rendered=reconstructPromptMessages(prompt,coverage,{content:"Validated summary",recentWindow:1});
    assert.equal(rendered.status,"ok");
    const firstAt=rendered.messages[0].mes.indexOf(first.candidate.verbatimText);
    const secondAt=rendered.messages[0].mes.indexOf(second.candidate.verbatimText);
    assert.ok(firstAt>=0 && secondAt>firstAt);
    assert.deepEqual(rendered.dialogueEntryIds,[first.candidate.entryId,second.candidate.entryId]);
});

test("overlapping archives and altered verbatim excerpts reject rendering", async () => {
    const text="I promise I will return.",current={...source,sourceHash:"f".repeat(64),text,sourceOrdinal:0};
    const a=await classifyDialogueUnit({identity,source:current,startOffset:0,endOffset:text.length});
    const b=await classifyDialogueUnit({identity,source:current,startOffset:0,endOffset:text.length-1});
    let plane=createEmptyDialoguePlane(identity);
    plane=(await addDialogueCandidate(plane,a)).plane;
    plane=(await addDialogueCandidate(plane,b)).plane;
    const overlap=await verifyDialogueArchiveForRendering({identity,plane,canonicalSources:[current]});
    assert.equal(overlap.status,"rejected");
    const single=(await addDialogueCandidate(createEmptyDialoguePlane(identity),a)).plane;
    single.archive[0].verbatimText="I promise I will not return.";
    const mismatch=await verifyDialogueArchiveForRendering({identity,plane:single,canonicalSources:[current]});
    assert.equal(mismatch.status,"rejected");
});

test("dialogue archive cannot certify uncovered narrative around an exact excerpt", async () => {
    const text="A quiet room. I promise I will return.";
    const current={...source,sourceHash:"9".repeat(64),text,sourceOrdinal:0};
    const start=text.indexOf("I promise");
    const classified=await classifyDialogueUnit({identity,source:current,startOffset:start,endOffset:text.length});
    const plane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),classified)).plane;
    const fingerprint=await sha256Hex("m1:"+current.sourceHash);
    const result=await deriveWholeMessageCoverage({identity,sources:[current],claims:[],summaries:[],sourceFingerprint:fingerprint,dialoguePlane:plane});
    assert.equal(result.status,"ok");
    assert.equal(result.messages.length,0);
});

test("reported dialogue remains explicitly reported after archive verification", async () => {
    const text="“I heard the guard say, ‘I promise I will return.’”";
    const current={...source,sourceHash:"8".repeat(64),text,sourceOrdinal:0};
    const start=text.indexOf("‘"), end=text.indexOf("’")+1;
    const classified=await classifyDialogueUnit({identity,source:current,startOffset:start,endOffset:end});
    const plane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),classified)).plane;
    const verified=await verifyDialogueArchiveForRendering({identity,plane,canonicalSources:[current]});
    assert.equal(verified.status,"verified");
    assert.equal(verified.entries[0].reportedSpeechStatus,"reported");
});

 
test("ordinary third-person reporting frames cannot relabel archived quotations as direct speech", async () => {
    const text='She said, "I promise I will return."';
    const current={...source,sourceHash:"7".repeat(64),text,sourceOrdinal:0};
    const start=text.indexOf('"');
    const classified=await classifyDialogueUnit({identity,source:current,startOffset:start,endOffset:text.length});
    const plane=(await addDialogueCandidate(createEmptyDialoguePlane(identity),classified)).plane;
    const verified=await verifyDialogueArchiveForRendering({identity,plane,canonicalSources:[current]});
    assert.equal(verified.status,"verified");
    assert.equal(verified.entries[0].reportedSpeechStatus,"reported");
});
