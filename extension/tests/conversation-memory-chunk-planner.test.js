import test from "node:test";
import assert from "node:assert/strict";
import { planConversationMemoryChunks, validateConversationMemoryManifest } from "../conversation-memory-chunk-planner.js";

const identity = { chatId: "chat-α", branchId: "branch-1" };
const source = (messageId, text, sourceHash = "hash-" + messageId) => ({
    messageId, sourceHash, chatId: identity.chatId, branchId: identity.branchId, role: "user", speaker: "A", text
});

test("identical ordered inputs produce byte-identical deterministic chunk manifests", async () => {
    const sources = [source("m1", "Short message."), source("m2", "Second message.")];
    const a = await planConversationMemoryChunks(sources, identity, "fingerprint", { maxPromptCharacters: 500 });
    const b = await planConversationMemoryChunks(sources, identity, "fingerprint", { maxPromptCharacters: 500 });
    assert.deepEqual(a.manifest, b.manifest);
    assert.deepEqual(a.chunks.map(c => c.chunkId), b.chunks.map(c => c.chunkId));
    assert.equal(await validateConversationMemoryManifest(a.manifest), true);
});

test("manifest hash changes when source order, source hash, planner version or prompt limit changes", async () => {
    const sources = [source("m1", "one"), source("m2", "two")];
    const base = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 500 });
    const reversed = await planConversationMemoryChunks([...sources].reverse(), identity, "fp", { maxPromptCharacters: 500 });
    const changed = await planConversationMemoryChunks([source("m1", "one", "changed"), sources[1]], identity, "fp", { maxPromptCharacters: 500 });
    const version = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 500, plannerVersion: "next" });
    const limit = await planConversationMemoryChunks(sources, identity, "fp", { maxPromptCharacters: 501 });
    for (const other of [reversed, changed, version, limit]) assert.notEqual(other.manifest.manifestHash, base.manifest.manifestHash);
});

test("serialized JSON escaping is included in the hard prompt bound", async () => {
    const result = await planConversationMemoryChunks([source("m1", "\\\"\\n".repeat(100))], identity, "fp", { maxPromptCharacters: 500 });
    assert.ok(result.chunks.every(chunk => chunk.prompt.length <= 500));
});

test("oversized messages split deterministically without bisecting emoji surrogate pairs", async () => {
    const text = "A😀e\u0301\n".repeat(90);
    const result = await planConversationMemoryChunks([source("m1", text)], identity, "fp", { maxPromptCharacters: 500 });
    assert.ok(result.chunks.length > 1);
    const slices = result.chunks.flatMap(chunk => chunk.ownedRanges).map(range => text.slice(range.start, range.end));
    assert.equal(slices.join(""), text);
    for (const range of result.chunks.flatMap(chunk => chunk.ownedRanges)) {
        assert.equal(range.start === 0 || !(text.charCodeAt(range.start) >= 0xDC00 && text.charCodeAt(range.start) <= 0xDFFF), true);
        assert.equal(range.end === text.length || !(text.charCodeAt(range.end) >= 0xDC00 && text.charCodeAt(range.end) <= 0xDFFF), true);
    }
});

test("empty messages create no phantom coverage and exact ownership has no gaps or overlap", async () => {
    const result = await planConversationMemoryChunks([source("empty", ""), source("m1", "abcdefgh")], identity, "fp", { maxPromptCharacters: 500 });
    assert.equal(result.manifest.expectedChunkCount, result.chunks.length);
    assert.deepEqual(result.chunks.flatMap(c => c.ownedRanges).map(r => [r.messageId, r.start, r.end]), [["m1",0,8]]);
    assert.equal(await validateConversationMemoryManifest(result.manifest), true);
});

test("manifest validator rejects tampering, reordered ordinals and incomplete coverage", async () => {
    const result = await planConversationMemoryChunks([source("m1", "abcdefgh")], identity, "fp", { maxPromptCharacters: 500 });
    const tampered = structuredClone(result.manifest);
    tampered.chunks[0].ownedRanges[0].end--;
    assert.equal(await validateConversationMemoryManifest(tampered), false);
    const reordered = structuredClone(result.manifest);
    reordered.chunks[0].ordinal = 4;
    assert.equal(await validateConversationMemoryManifest(reordered), false);
});

test("unpaired UTF-16 surrogates and a code point larger than the bound fail explicitly", async () => {
    await assert.rejects(planConversationMemoryChunks([source("bad", "\\uD800")], identity, "fp"), error => error.code === "invalid-unicode");
    await assert.rejects(planConversationMemoryChunks([source("large", "😀")], identity, "fp", { maxPromptCharacters: 180 }), error => error.code === "message-too-large");
});
