import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importScenarioAtomically, createBlueprintStorage, getChatKey } from "../runtime-contract.js";
import { resolvePlaythroughIdentity, createPlaythroughStateStore } from "../playthrough-store.js";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import { createScenarioLockStore } from "../scenario-lock-store.js";
import fakeIDB from "fake-indexeddb";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    return JSON.parse(await readFile(FIXTURE_URL, "utf8"));
}

function makeStateStore() {
    return createPlaythroughStateStore({ indexedDB: fakeIDB });
}

function makeContext(chatId, avatar = "avatar.webp") {
    return {
        chatId,
        characterId: "c1",
        characters: { c1: { avatar } },
        chatMetadata: {},
        saveMetadata: async () => {}
    };
}

async function makeSource() {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    return result.source;
}

function importOpts(stateStore = makeStateStore()) {
    return { stateStore };
}

// ---------------------------------------------------------------------------
// Cross-chat isolation: two chats sharing one blueprint
// ---------------------------------------------------------------------------

test("r5.isolation two chats maintain independent bindings and metadata", async () => {
    const sourceA = await makeSource();
    const sourceB = structuredClone(await makeSource());
    sourceB.id = "scenario-b-distinct";
    sourceB.displayName = "Scenario B";
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctxA = makeContext("chat-a");
    const ctxB = makeContext("chat-b");
    const resultA = await importScenarioAtomically(ctxA, sourceA, storage, importOpts());
    const resultB = await importScenarioAtomically(ctxB, sourceB, storage, importOpts());
    assert.equal(resultA.binding.blueprintId, sourceA.id, "chat A binding matches its scenario");
    assert.equal(resultB.binding.blueprintId, sourceB.id, "chat B binding matches its scenario");
    assert.equal(getChatKey(ctxA), "chat-a");
    assert.equal(getChatKey(ctxB), "chat-b");
    assert.equal(ctxA.chatMetadata.functionlabScenarioBinding.chatId, "chat-a", "chat A binding chatId");
    assert.equal(ctxB.chatMetadata.functionlabScenarioBinding.chatId, "chat-b", "chat B binding chatId");
    assert.notEqual(ctxA.chatMetadata.functionlabScenarioBinding.chatId, ctxB.chatMetadata.functionlabScenarioBinding.chatId, "bindings have distinct chat IDs");
});

// ---------------------------------------------------------------------------
// Chat switch during import: no cross-chat publication
// ---------------------------------------------------------------------------

test("r5.isolation delayed import does not publish into a different chat", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctxA = makeContext("chat-a");
    const ctxB = makeContext("chat-b");

    // Start import on chat A but pause during the blueprint write.
    let release;
    const paused = new Promise(res => { release = res; });
    const pauseStorage = createBlueprintStorage({ memoryOnly: true });
    const origSet = pauseStorage.setItem.bind(pauseStorage);
    pauseStorage.setItem = async (key, value) => {
        if (key.includes("blueprints.v2:") && !key.includes(":normalized-index") && !key.includes(":resolved-images")) {
            await paused; // pause the blueprint write
        }
        return origSet(key, value);
    };

    const importPromise = importScenarioAtomically(ctxA, source, pauseStorage, importOpts());

    // Switch to chat B and import there while A is paused.
    const resultB = await importScenarioAtomically(ctxB, source, storage, importOpts());
    assert.equal(resultB.binding.blueprintId, source.id, "chat B import completes");

    // Release chat A's import.
    release();
    const resultA = await importPromise.catch(err => { throw err; });
    assert.ok(resultA, "chat A import completes after release");
    assert.equal(resultA.binding.blueprintId, source.id, "chat A import completes after release");

    // Each chat retains only its own binding.
    assert.equal(getChatKey(ctxA), "chat-a");
    assert.equal(getChatKey(ctxB), "chat-b");
    assert.equal(ctxA.chatMetadata.functionlabScenarioBinding.blueprintId, source.id);
    assert.equal(ctxB.chatMetadata.functionlabScenarioBinding.blueprintId, source.id);
    assert.equal(ctxA.chatMetadata.functionlabScenarioBinding.chatId, "chat-a", "chat A binding chatId");
    assert.equal(ctxB.chatMetadata.functionlabScenarioBinding.chatId, "chat-b", "chat B binding chatId");
    assert.notEqual(ctxA.chatMetadata.functionlabScenarioBinding.chatId, ctxB.chatMetadata.functionlabScenarioBinding.chatId, "bindings have distinct chat IDs");
});

// ---------------------------------------------------------------------------
// Detach during import: stale writes do not restore cleared data
// ---------------------------------------------------------------------------

test("r5.isolation detach during import prevents stale write from republishing", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctx = makeContext("chat-detach");

    // Pause during the blueprint write.
    let release, markWriteStarted;
    const paused = new Promise(res => { release = res; });
    const writeStarted = new Promise(res => { markWriteStarted = res; });
    const pauseStorage = createBlueprintStorage({ memoryOnly: true });
    const origSet = pauseStorage.setItem.bind(pauseStorage);
    pauseStorage.setItem = async (key, value) => {
        if (key.includes("blueprints.v2:") && !key.includes(":normalized-index")) {
            markWriteStarted();
            await paused;
        }
        return origSet(key, value);
    };

    const importPromise = importScenarioAtomically(ctx, source, pauseStorage, importOpts());
    await writeStarted;

    // Detach while the blueprint write is genuinely pending.
    ctx.chatMetadata.functionlabScenarioDetached = true;
    ctx.chatMetadata.functionlabScenarioBinding = undefined;

    // Release the paused import so it reaches the post-bind detached check.
    release();
    // The stale import continuation must fail closed on a detached chat.
    await assert.rejects(importPromise, /detached/);
    assert.equal(ctx.chatMetadata.functionlabScenarioBinding, undefined, "detached chat has no active binding republished");
    assert.equal(ctx.chatMetadata.functionlabScenarioDetached, true, "the newer detach marker must survive import rollback");
});

// ---------------------------------------------------------------------------
// Concurrent imports: overlapping imports on the same chat
// ---------------------------------------------------------------------------

test("r5.isolation overlapping imports on same chat leave consistent state", async () => {
    const source = structuredClone(await makeSource());
    source.id = "scenario-a-" + Math.random().toString(36).slice(2);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const ctx = makeContext("chat-concurrent-" + Math.random().toString(36).slice(2));
    const other = makeContext("chat-other-" + Math.random().toString(36).slice(2));
    const lockStore = createScenarioLockStore({ indexedDB: fakeIDB });

    const importA = importScenarioAtomically(ctx, source, storage, { ...importOpts(), lockStore });
    const importB = importScenarioAtomically(ctx, { id: "scenario-b-" + Math.random().toString(36).slice(2), displayName: "Scenario B", lorePieces: [{ id: "b1", type: "lore", content: "x" }] }, storage, { ...importOpts(), lockStore });

    // Both imports must complete without throwing unhandled errors.
    await Promise.all([importA.catch(() => {}), importB.catch(() => {})]);

    // After concurrent imports on the same chat, state is consistent: if a
    // binding exists, its playthrough state matches. If both failed, no
    // partial binding/state is left.
    const finalBinding = ctx.chatMetadata.functionlabScenarioBinding;
    const finalState = ctx.chatMetadata.functionlabPlaythroughState;
    if (finalBinding) {
        assert.ok(finalBinding.blueprintId === source.id || finalBinding.blueprintId.startsWith("scenario-b-"), "published binding is one of the two scenarios");
        assert.ok(finalState, "playthrough state is published with binding");
        assert.equal(finalState.blueprintId, finalBinding.blueprintId, "state blueprintId matches binding");
        assert.equal((await lockStore.claim(other, source.id, "hash")).created, true,
            "the superseded scenario lock is released after the serialized replacement commits");
        await assert.rejects(
            () => lockStore.claim(other, finalBinding.blueprintId, "hash"),
            error => error.code === "scenario-locked"
        );
    } else {
        // Both imports failed - no binding should exist.
        assert.equal(finalBinding, undefined, "no binding left when both imports fail");
    }
});

// ---------------------------------------------------------------------------
// Identity fencing: invalid identity blocks all writes
// ---------------------------------------------------------------------------

test("r5.isolation invalid identity storageKey is never used for writes", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const writes = [];
    const trackingStorage = createBlueprintStorage({ memoryOnly: true });
    const origSet = trackingStorage.setItem.bind(trackingStorage);
    trackingStorage.setItem = async (key, value) => { writes.push(key); return origSet(key, value); };

    const noIdentityCtx = { chatMetadata: {}, saveMetadata: async () => {} };
    await assert.rejects(() => importScenarioAtomically(noIdentityCtx, source, trackingStorage, importOpts(stateStore)), /chat ID/i);
    assert.equal(writes.length, 0, "no storage writes for invalid identity");
    assert.equal(noIdentityCtx.chatMetadata.functionlabScenarioBinding, undefined, "no binding published");
});


test("startup restoration rechecks chat epoch after asynchronous state loading", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const startup = source.indexOf("const startupStillCurrent = () =>");
    const resolution = source.indexOf("const resolution = await resolveScenarioBlueprint(context, getBlueprintStorage());", startup);
    const stateLoad = source.indexOf("const stateLoad = resolution.source ? await loadChatState(context, resolution.source) : null;", resolution);
    const postLoadFence = source.indexOf("if (!startupStillCurrent()) return;", stateLoad);
    const publication = source.indexOf("blueprint = resolution.source && stateLoad?.state ? deepFreeze(resolution.source) : null;", stateLoad);
    assert.ok(startup >= 0 && resolution > startup && stateLoad > resolution,
        "startup restoration must capture an epoch before asynchronous resolution and state loading");
    assert.ok(postLoadFence > stateLoad && postLoadFence < publication,
        "the captured epoch/chat identity must be revalidated after state loading and before publishing the blueprint");
    const catchStart = source.indexOf("} catch (error) {", publication);
    const catchFence = source.indexOf("if (!startupStillCurrent()) return;", catchStart);
    const catchPublication = source.indexOf("blueprintLoadError = error?.message || String(error);", catchStart);
    assert.ok(catchFence > catchStart && catchFence < catchPublication,
        "a stale startup failure must not publish an error into the newly active chat");
});
