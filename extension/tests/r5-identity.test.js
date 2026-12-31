import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlaythroughIdentity, createPlaythroughStateStore } from "../playthrough-store.js";
import { getChatKey, bindScenarioBlueprint, importScenarioAtomically, createBlueprintStorage } from "../runtime-contract.js";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import fakeIDB from "fake-indexeddb";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    const { readFile } = await import("node:fs/promises");
    return JSON.parse(await readFile(FIXTURE_URL, "utf8"));
}

// ---------------------------------------------------------------------------
// Supported identity shapes
// ---------------------------------------------------------------------------

test("r5.identity accepts context.chatId", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-123", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, true);
    assert.equal(result.chatId, "chat-123");
});

test("r5.identity accepts context.chatMetadata.chatId", () => {
    const result = resolvePlaythroughIdentity({ chatMetadata: { chatId: "chat-meta" }, characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, true);
    assert.equal(result.chatId, "chat-meta");
});

test("r5.identity accepts context.getCurrentChatId()", () => {
    const result = resolvePlaythroughIdentity({ getCurrentChatId: () => "chat-getter", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, true);
    assert.equal(result.chatId, "chat-getter");
});

test("r5.identity accepts context.currentChatId", () => {
    const result = resolvePlaythroughIdentity({ currentChatId: "chat-current", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, true);
    assert.equal(result.chatId, "chat-current");
});

test("r5.identity accepts context.chat_id", () => {
    const result = resolvePlaythroughIdentity({ chat_id: "chat-snake", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, true);
    assert.equal(result.chatId, "chat-snake");
});

test("r5.identity prefers chatId over getCurrentChatId when both present", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-primary", getCurrentChatId: () => "chat-secondary", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.chatId, "chat-primary");
});

// ---------------------------------------------------------------------------
// Missing / blank identity
// ---------------------------------------------------------------------------

test("r5.identity rejects when no chat ID accessor yields a value", () => {
    const result = resolvePlaythroughIdentity({ characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, false);
    assert.ok(/stable chat ID/i.test(result.error));
    assert.ok(Array.isArray(result.missing));
    assert.ok(result.missing.includes("chatId"));
});

test("r5.identity rejects blank chatId", () => {
    const result = resolvePlaythroughIdentity({ chatId: "   ", characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, false);
    assert.ok(/stable chat ID/i.test(result.error));
});

test("r5.identity rejects null chatId", () => {
    const result = resolvePlaythroughIdentity({ chatId: null, characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, false);
});

test("r5.identity rejects undefined chatId", () => {
    const result = resolvePlaythroughIdentity({ characterId: "c1", characters: { c1: { avatar: "avatar.png" } } });
    assert.equal(result.valid, false);
});

test("r5.identity rejects when getCurrentChatId throws", () => {
    const result = resolvePlaythroughIdentity({ getCurrentChatId: () => { throw new Error("host error"); } });
    assert.equal(result.valid, false);
    assert.ok(/stable chat ID/i.test(result.error));
});

test("r5.identity reports missing fields in diagnostic", () => {
    const result = resolvePlaythroughIdentity({});
    assert.equal(result.valid, false);
    assert.ok(result.missing.includes("chatId"));
    // No private data exposed.
    assert.equal(result.error.includes("http"), false);
    assert.equal(result.error.includes("token"), false);
    assert.equal(result.error.includes("key"), false);
});

// ---------------------------------------------------------------------------
// Character and group scope
// ---------------------------------------------------------------------------

test("r5.identity resolves group scope from groupId", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-g", groupId: "group-42" });
    assert.equal(result.valid, true);
    assert.equal(result.scopeKind, "group");
    assert.equal(result.scopeId, "group-42");
    assert.ok(result.storageKey.includes("group:"));
});

test("r5.identity resolves character scope from character avatar", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-c", characterId: "c1", characters: { c1: { avatar: "seraphine.webp" } } });
    assert.equal(result.valid, true);
    assert.equal(result.scopeKind, "character");
    assert.equal(result.scopeId, "seraphine.webp");
    assert.ok(result.storageKey.includes("character:"));
});

test("r5.identity resolves character scope from characterAvatar field", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-c", characterAvatar: "kaito.png" });
    assert.equal(result.valid, true);
    assert.equal(result.scopeId, "kaito.png");
});

test("r5.identity rejects character scope with no avatar", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-c", characterId: "c1", characters: { c1: { name: "No Avatar" } } });
    assert.equal(result.valid, false);
    assert.ok(result.missing.includes("characterAvatar"));
    assert.ok(/character avatar identifier/i.test(result.error));
});

test("r5.identity rejects blank character avatar", () => {
    const result = resolvePlaythroughIdentity({ chatId: "chat-c", characterId: "c1", characters: { c1: { avatar: "   " } } });
    assert.equal(result.valid, false);
});

// ---------------------------------------------------------------------------
// Storage key stability
// ---------------------------------------------------------------------------

test("r5.identity produces stable storage keys for the same chat", () => {
    const a = resolvePlaythroughIdentity({ chatId: "chat-x", characterId: "c1", characters: { c1: { avatar: "av.webp" } } });
    const b = resolvePlaythroughIdentity({ chatId: "chat-x", characterId: "c1", characters: { c1: { avatar: "av.webp" } } });
    assert.equal(a.storageKey, b.storageKey);
    assert.equal(a.scopeKey, b.scopeKey);
});

test("r5.identity produces different storage keys for different chats", () => {
    const a = resolvePlaythroughIdentity({ chatId: "chat-a", characterId: "c1", characters: { c1: { avatar: "av.webp" } } });
    const b = resolvePlaythroughIdentity({ chatId: "chat-b", characterId: "c1", characters: { c1: { avatar: "av.webp" } } });
    assert.notEqual(a.storageKey, b.storageKey);
});

// ---------------------------------------------------------------------------
// getChatKey lightweight extraction (no scope validation)
// ---------------------------------------------------------------------------

test("r5.identity getChatKey extracts chatId without character scope", () => {
    const key = getChatKey({ chatId: "chat-only", characterId: "c1" });
    assert.equal(key, "chat-only");
});

test("r5.identity getChatKey returns empty string when no chat ID", () => {
    assert.equal(getChatKey({ characterId: "c1" }, ), "");
    assert.equal(getChatKey({}), "");
});

// ---------------------------------------------------------------------------
// Failed identity causes zero writes
// ---------------------------------------------------------------------------

test("r5.identity failed validation causes zero blueprint binding writes", async () => {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    const source = result.source;
    const writes = [];
    const storage = createBlueprintStorage({
        adapter: {
            async setItem(key, value) { writes.push({ key, value }); return value; },
            async getItem() { return null; },
            async removeItem() { return undefined; }
        }
    });
    const stateStore = createPlaythroughStateStore({ indexedDB: fakeIDB });
    const context = { chatMetadata: {}, saveMetadata() {} }; // no chatId, no avatar
    await assert.rejects(() => importScenarioAtomically(context, source, storage, { stateStore }), /chat ID/i);
    assert.equal(writes.length, 0, "no blueprint storage writes when identity is invalid");
    assert.equal(context.chatMetadata.functionlabScenarioBinding, undefined, "no metadata binding when identity is invalid");
});
