import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { planConversationMemoryChunks, validateConversationMemoryManifest } from "../conversation-memory-chunk-planner.js";

const identity = { chatId: "chat-α", branchId: "branch-1" };
const source = (messageId, text, sourceHash = "hash-" + messageId) => ({
    messageId, sourceHash, chatId: identity.chatId, branchId: identity.branchId, role: "user", speaker: "A", text
});
function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
    return JSON.stringify(value);
}
async function rehash(manifest) {
    const { manifestHash, ...body } = manifest;
    const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(body)));
    return { ...body, manifestHash: [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("") };
}
async function malformedFrom(valid, mutate) {
    const copy = structuredClone(valid);
    mutate(copy);
    return rehash(copy);
}

async function refreshChunkIds(manifest) {
    for (const chunk of manifest.chunks) {
        const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({
            plannerVersion: manifest.plannerVersion, ordinal: chunk.ordinal, ownedRanges: chunk.ownedRanges
        })));
        chunk.chunkId = "cmc-" + String(chunk.ordinal).padStart(6, "0") + "-" +
            [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("").slice(0, 16);
    }
}

test("identical ordered inputs produce deterministic manifests and valid chunk IDs", async () => {
    const sources = [source("m1", "Short message."), source("m2", "Second message.")];
    const a = await planConversationMemoryChunks(sources, identity, "fingerprint", { maxPromptCharacters: 3000 });
    const b = await planConversationMemoryChunks(sources, identity, "fingerprint", { maxPromptCharacters: 3000 });
    assert.deepEqual(a.manifest, b.manifest);
    assert.deepEqual(a.chunks.map(c => c.chunkId), b.chunks.map(c => c.chunkId));
    assert.equal(await validateConversationMemoryManifest(a.manifest), true);
});

test("manifest hash changes for order, source hash, planner version and limits", async () => {
    const sources = [source("m1", "one"), source("m2", "two")];
    const base = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 1600 });
    const reversed = await planConversationMemoryChunks([...sources].reverse(), identity, "fp", { maxPromptCharacters: 1600 });
    const changed = await planConversationMemoryChunks([source("m1", "one", "changed"), sources[1]], identity, "fp", { maxPromptCharacters: 1600 });
    const version = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 1600, plannerVersion: "next" });
    const limit = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 1601 });
    for (const other of [reversed, changed, version, limit]) assert.notEqual(other.manifest.manifestHash, base.manifest.manifestHash);
});

test("source records must match the supplied chat and branch identity", async () => {
    await assert.rejects(planConversationMemoryChunks([{ ...source("m1", "x"), chatId: "other-chat" }], identity, "fp"),
        error => error.code === "source-identity-mismatch");
    await assert.rejects(planConversationMemoryChunks([{ ...source("m1", "x"), branchId: "other-branch" }], identity, "fp"),
        error => error.code === "source-identity-mismatch");
});

test("prompt framing contains explicit narrative extraction instructions and serialized JSON remains within the bound", async () => {
    const result = await planConversationMemoryChunks([source("m1", "Mira promised to return the silver key tomorrow.")], identity, "fp", { maxPromptCharacters: 1600 });
    for (const chunk of result.chunks) {
        assert.equal(chunk.prompt.includes("Return claims:[] only if no eligible narrative information exists."), true);
        assert.equal(chunk.prompt.includes("do not calculate or return character offsets"), true);
        assert.equal(chunk.prompt.includes("absolute UTF-16 offsets in the full message"), false);
        assert.equal(chunk.prompt.includes("Return JSON only.\n{"), true);
        assert.equal(chunk.prompt.endsWith("}\nOnly cite verbatim evidence wholly inside an owned range."), true);
        assert.ok(chunk.prompt.length <= 1600);
    }
});
test("oversized messages split deterministically without bisecting emoji or combining sequences", async () => {
    const text = "A😀e\u0301\n".repeat(900);
    const result = await planConversationMemoryChunks([source("m1", text)], identity, "fp", { maxPromptCharacters: 3000 });
    assert.ok(result.chunks.length > 1);
    const ranges = result.chunks.flatMap(chunk => chunk.ownedRanges);
    assert.equal(ranges.map(range => text.slice(range.start, range.end)).join(""), text);
    for (const range of ranges) {
        assert.equal(range.start === 0 || !(text.charCodeAt(range.start) >= 0xDC00 && text.charCodeAt(range.start) <= 0xDFFF), true);
        assert.equal(range.end === text.length || !(text.charCodeAt(range.end) >= 0xDC00 && text.charCodeAt(range.end) <= 0xDFFF), true);
    }
});

test("large multi-megabyte input is partitioned completely with bounded prompt sizes", async () => {
    const text = ("large-input-😀-\\n".repeat(100000));
    assert.ok(text.length > 1_000_000);
    const result = await planConversationMemoryChunks([source("large", text)], identity, "large-fp", { maxPromptCharacters: 9000 });
    assert.ok(result.chunks.length > 100);
    assert.ok(result.chunks.every(chunk => chunk.prompt.length <= 9000));
    const ranges = result.chunks.flatMap(chunk => chunk.ownedRanges);
    assert.equal(ranges[0].start, 0);
    assert.equal(ranges.at(-1).end, text.length);
    for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i - 1].end, ranges[i].start);
    assert.equal(await validateConversationMemoryManifest(result.manifest), true);
});

test("empty messages create no phantom coverage and exact ownership has no gaps or overlap", async () => {
    const result = await planConversationMemoryChunks([source("empty", ""), source("m1", "abcdefgh")], identity, "fp", { maxPromptCharacters: 3000 });
    assert.equal(result.manifest.expectedChunkCount, result.chunks.length);
    assert.deepEqual(result.chunks.flatMap(c => c.ownedRanges).map(r => [r.messageId, r.start, r.end]), [["m1",0,8]]);
    assert.equal(await validateConversationMemoryManifest(result.manifest), true);
});

test("manifest validator rejects ordinary tampering and reordered ordinals", async () => {
    const result = await planConversationMemoryChunks([source("m1", "abcdefgh")], identity, "fp", { maxPromptCharacters: 3000 });
    const tampered = structuredClone(result.manifest);
    tampered.chunks[0].ownedRanges[0].end--;
    assert.equal(await validateConversationMemoryManifest(tampered), false);
    const reordered = structuredClone(result.manifest);
    reordered.chunks[0].ordinal = 4;
    assert.equal(await validateConversationMemoryManifest(reordered), false);
});


test("reused extraction coverage excludes unchanged source ranges from provider chunks", async () => {
    const oldSources = [
        source("unchanged", "Mira enters the archive."),
        source("edited", "Mira finds the silver key.")
    ];
    const first = await planConversationMemoryChunks(oldSources, identity, "old-fingerprint", { maxPromptCharacters: 3000 });
    const reusable = first.manifest.chunks.flatMap(chunk => chunk.ownedRanges).map(range => ({
        ...range, schemaHash: first.manifest.schemaHash, plannerVersion: first.manifest.plannerVersion
    }));
    const currentSources = [
        oldSources[0],
        source("edited", "Mira loses the silver key.", "new-edited-source-hash")
    ];
    const incremental = await planConversationMemoryChunks(currentSources, identity, "new-fingerprint", {
        maxPromptCharacters: 3000, reusedRanges: reusable
    });
    assert.equal(await validateConversationMemoryManifest(incremental.manifest), true);
    assert.deepEqual(incremental.manifest.reusedRanges.map(range => range.messageId), ["unchanged"]);
    assert.ok(incremental.chunks.length > 0);
    assert.ok(incremental.chunks.every(chunk => chunk.ownedRanges.every(range => range.messageId === "edited")));
    assert.ok(incremental.chunks.every(chunk => !chunk.prompt.includes("Mira enters the archive.")));
    assert.ok(incremental.chunks.some(chunk => chunk.prompt.includes("Mira loses the silver key.")));
});

test("reused coverage cannot conceal gaps, overlaps, stale hashes or foreign branches", async () => {
    const src = source("coverage", "0123456789");
    const planned = await planConversationMemoryChunks([src], identity, "fp", { maxPromptCharacters: 3000 });
    const reusable = planned.manifest.chunks.flatMap(chunk => chunk.ownedRanges).map(range => ({
        ...range, schemaHash: planned.manifest.schemaHash, plannerVersion: planned.manifest.plannerVersion
    }));
    const complete = await planConversationMemoryChunks([src], identity, "fp", {
        maxPromptCharacters: 3000, reusedRanges: reusable
    });
    assert.equal(complete.chunks.length, 0);
    assert.equal(await validateConversationMemoryManifest(complete.manifest), true);
    const malformed = structuredClone(complete.manifest);
    malformed.reusedRanges[0].start = 1;
    const invalid = await rehash(malformed);
    assert.equal(await validateConversationMemoryManifest(invalid), false);
});

test("validator rejects malformed manifests even when their manifest hashes are recomputed", async () => {
    const valid = (await planConversationMemoryChunks([source("m1", "abcdefgh"), source("m2", "ijkl")],
        identity, "fp", { maxPromptCharacters: 3000 })).manifest;
    const cases = [
        ["duplicate source IDs", m => { m.sources[1].messageId = m.sources[0].messageId; }],
        ["source chat identity mismatch", m => { m.sources[0].chatId = "other"; }],
        ["source branch identity mismatch", m => { m.sources[0].branchId = "other"; }],
        ["invalid source length", m => { m.sources[0].length = -1; }],
        ["invalid prompt limit", m => { m.limits.maxPromptCharacters = 10; }],
        ["prompt metadata over limit", m => { m.chunks[0].promptCharacters = m.limits.maxPromptCharacters + 1; }],
        ["invalid prompt metadata type", m => { m.chunks[0].promptCharacters = "500"; }],
        ["forged deterministic chunk ID", m => { m.chunks[0].chunkId = "cmc-000000-forged"; }],
        ["invalid source hash", m => { m.sources[0].sourceHash = ""; }]
    ];
    for (const [label, mutate] of cases) {
        const malformed = await malformedFrom(valid, mutate);
        assert.equal(await validateConversationMemoryManifest(malformed), false, label);
    }
});

test("validator rejects duplicate or inconsistent chunk identities and uncovered ranges", async () => {
    const valid = (await planConversationMemoryChunks([source("m1", "abcdefgh")], identity, "fp",
        { maxPromptCharacters: 3000 })).manifest;
    const duplicate = await malformedFrom(valid, m => { m.chunks.push(structuredClone(m.chunks[0])); m.expectedChunkCount++; });
    assert.equal(await validateConversationMemoryManifest(duplicate), false);
    const gap = await malformedFrom(valid, m => { m.chunks[0].ownedRanges[0].start = 1; });
    assert.equal(await validateConversationMemoryManifest(gap), false);
});


test("rehash cannot legitimize swapped chunks that preserve complete per-message coverage", async () => {
    const planned = await planConversationMemoryChunks([source("m1", "0123456789".repeat(600))],
        identity, "fp", { maxPromptCharacters: 3000 });
    assert.ok(planned.manifest.chunks.length > 2);
    const malformed = structuredClone(planned.manifest);
    [malformed.chunks[0].ownedRanges, malformed.chunks[1].ownedRanges] =
        [malformed.chunks[1].ownedRanges, malformed.chunks[0].ownedRanges];
    await refreshChunkIds(malformed);
    const rehashed = await rehash(malformed);
    assert.equal(await validateConversationMemoryManifest(rehashed), false);
});

test("rehash cannot legitimize ranges reordered across source messages", async () => {
    const planned = await planConversationMemoryChunks([source("m1", "first"), source("m2", "second")],
        identity, "fp", { maxPromptCharacters: 3000 });
    assert.equal(planned.manifest.chunks.length, 1);
    assert.equal(planned.manifest.chunks[0].ownedRanges.length, 2);
    const malformed = structuredClone(planned.manifest);
    malformed.chunks[0].ownedRanges.reverse();
    await refreshChunkIds(malformed);
    const rehashed = await rehash(malformed);
    assert.equal(await validateConversationMemoryManifest(rehashed), false);
});

test("bounded sizing never serializes an oversized candidate source slice", async () => {
    const text = "😀".repeat(600000);
    const maxPromptCharacters = 3500;
    const originalStringify = JSON.stringify;
    let largestSerializedSource = 0;
    JSON.stringify = function (value, ...args) {
        if (value && Array.isArray(value.sources)) {
            for (const record of value.sources) {
                if (typeof record.text === "string") largestSerializedSource = Math.max(largestSerializedSource, record.text.length);
            }
        }
        return originalStringify.call(this, value, ...args);
    };
    let result;
    try {
        result = await planConversationMemoryChunks([source("stress", text)], identity, "stress-fp",
            { maxPromptCharacters });
    } finally {
        JSON.stringify = originalStringify;
    }
    assert.ok(result.chunks.length > 500);
    assert.ok(result.chunks.every(chunk => chunk.prompt.length <= maxPromptCharacters));
    assert.ok(largestSerializedSource <= maxPromptCharacters);
    assert.equal(await validateConversationMemoryManifest(result.manifest), true);
});

test("unpaired UTF-16 surrogates and a code point larger than the bound fail explicitly", async () => {
    await assert.rejects(planConversationMemoryChunks([source("bad", "\uD800")], identity, "fp"), error => error.code === "invalid-unicode");
    await assert.rejects(planConversationMemoryChunks([source("large", "😀")], identity, "fp", { maxPromptCharacters: 180 }), error => error.code === "message-too-large");
});

test("eighty long prior claims fit the default 12000-character budget and are trimmed", async () => {
    const longText = "x".repeat(400);
    const priorClaims = Array.from({ length: 80 }, (_, index) => ({
        id: "prior-" + index, kind: "fact",
        text: "Prior claim " + index + ": " + longText,
        sceneKey: "scene-" + index, chapterKey: "chapter-" + index
    }));
    const sources = [source("m1", "Mira holds the silver key.")];
    // 80 long claims far exceed the default budget; planning must still succeed
    // by trimming the oldest claims rather than throwing message-too-large.
    const planned = await planConversationMemoryChunks(sources, identity, "fp", { priorClaims });
    assert.ok(planned.manifest.chunks.length >= 1, "planning must succeed with many prior claims");
    assert.equal(planned.manifest.limits.maxPromptCharacters, 12000);
    assert.equal(typeof planned.manifest.priorClaimsHash, "string");
    // Re-planning the same input is deterministic: the manifest hashes the exact
    // trimmed priorClaims embedded in every chunk prompt.
    const repeated = await planConversationMemoryChunks(sources, identity, "fp", { priorClaims });
    assert.equal(repeated.manifest.priorClaimsHash, planned.manifest.priorClaimsHash);
    assert.ok(JSON.stringify(priorClaims).length > 6000, "fixture exercises the prior-claims budget");
});
