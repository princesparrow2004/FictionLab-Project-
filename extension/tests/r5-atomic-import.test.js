import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPlaythroughStateStore, resolvePlaythroughIdentity } from "../playthrough-store.js";
import { importScenarioAtomically, bindScenarioBlueprint, bindScenarioBlueprintAtomically, detachScenarioFromChat, createBlueprintStorage, sha256Hex, listSavedScenarioBlueprints, deleteSavedScenarioBlueprint } from "../runtime-contract.js";
import { parseAndPreserveFictionLabExport } from "../scenario-compatibility.js";
import { startScenarioChatWithSource } from "../scenario-helpers.js";
import fakeIDB from "fake-indexeddb";

const FIXTURE_URL = new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url);

async function loadFixture() {
    return JSON.parse(await readFile(FIXTURE_URL, "utf8"));
}

function makeStateStore() {
    return createPlaythroughStateStore({ indexedDB: fakeIDB });
}

function makeContext(overrides = {}) {
    return {
        chatId: "chat-atomic",
        characterId: "c1",
        characters: { c1: { avatar: "avatar.webp" } },
        chatMetadata: {},
        saveMetadata: async () => {},
        ...overrides
    };
}

async function makeSource() {
    const payload = await loadFixture();
    const result = parseAndPreserveFictionLabExport(payload);
    assert.equal(result.ok, true);
    return result.source;
}

// ---------------------------------------------------------------------------
// Atomic import: success
// ---------------------------------------------------------------------------

test("r5.atomic import commits binding and state on success", async () => {
    const source = await makeSource();
    const context = makeContext();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const result = await importScenarioAtomically(context, source, storage, { stateStore });
    assert.ok(result.binding, "binding returned");
    assert.ok(result.binding.blueprintId, "binding has blueprintId");
    assert.ok(result.state, "state returned");
    assert.equal(context.chatMetadata.functionlabScenarioBinding.blueprintId, result.binding.blueprintId, "metadata binding blueprintId matches");
    assert.equal(context.chatMetadata.functionlabPlaythroughState.blueprintId, result.state.blueprintId, "metadata state blueprintId matches");
    assert.equal(context.chatMetadata.functionlabPlaythroughState.chatId, "chat-atomic", "state chatId is correct");
});

// ---------------------------------------------------------------------------
// Atomic import: failed identity -> zero writes
// ---------------------------------------------------------------------------

test("r5.atomic failed identity causes zero blueprint writes and zero metadata mutation", async () => {
    const source = await makeSource();
    const context = makeContext({ chatId: undefined, characters: {} }); // no identity
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    let setCalled = 0;
    const origSet = storage.setItem.bind(storage);
    storage.setItem = async (key, value) => { setCalled++; return origSet(key, value); };
    await assert.rejects(() => importScenarioAtomically(context, source, storage, { stateStore }), /chat ID/i);
    assert.equal(setCalled, 0, "no blueprint storage writes when identity is invalid");
    assert.equal(context.chatMetadata.functionlabScenarioBinding, undefined, "no metadata binding on identity failure");
});

// ---------------------------------------------------------------------------
// Atomic import: rollback on initial state write failure
// ---------------------------------------------------------------------------

test("r5.atomic rollback preserves previous binding when initial state write fails", async () => {
    const source = await makeSource();
    const context = makeContext();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const first = await importScenarioAtomically(context, source, storage, { stateStore });
    const previousBinding = { ...context.chatMetadata.functionlabScenarioBinding };

    // A second import that fails during state persistence.
    const sourceB = { id: "scenario-b", displayName: "Scenario B", lorePieces: [{ id: "b1", type: "lore", content: "x" }] };
    const failingContext = makeContext();
    // A state store whose write always fails (not frozen, so we can replace methods).
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("state store unavailable"); },
        resolveIdentity: resolvePlaythroughIdentity
    };

    await assert.rejects(() => importScenarioAtomically(failingContext, sourceB, storage, { stateStore: failingStore }), /state store unavailable/);
    // The failing context should not have a new binding published.
    assert.equal(failingContext.chatMetadata.functionlabScenarioBinding, undefined, "no new binding published after state failure");
});

// ---------------------------------------------------------------------------
// bindScenarioBlueprintAtomically still works (backward compat)
// ---------------------------------------------------------------------------

test("r5.atomic bindScenarioBlueprintAtomically preserves previous binding on failure", async () => {
    const source = await makeSource();
    const context = makeContext();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const first = await bindScenarioBlueprintAtomically(context, source, storage, { initializeState: false, stateStore: makeStateStore() });
    const previousBinding = { ...context.chatMetadata.functionlabScenarioBinding };

    // Blueprint setItem fails -> bindScenarioBlueprint throws -> rollback.
    const failingStorage = createBlueprintStorage({ memoryOnly: true });
    const origSet = failingStorage.setItem.bind(failingStorage);
    failingStorage.setItem = async (key, value) => { if (key.includes("blueprints.v2:")) throw new Error("blueprint save rejected"); return origSet(key, value); };
    const sourceB = { id: "scenario-b", displayName: "Scenario B", lorePieces: [{ id: "b1", type: "lore", content: "x" }] };
    await assert.rejects(() => bindScenarioBlueprintAtomically(context, sourceB, failingStorage, { initializeState: false, stateStore: makeStateStore() }), /blueprint save rejected/);
    assert.equal(context.chatMetadata.functionlabScenarioBinding.blueprintId, previousBinding.blueprintId, "previous binding preserved on rollback");
    assert.equal(context.chatMetadata.functionlabScenarioBinding.contentHash, previousBinding.contentHash, "previous content hash preserved on rollback");
});

// ---------------------------------------------------------------------------
// resolvePlaythroughIdentity used by import path returns actionable diagnostic
// ---------------------------------------------------------------------------

test("r5.atomic identity diagnostic distinguishes chat ID from scope failures", async () => {
    // Missing chat ID.
    const noChat = resolvePlaythroughIdentity({ characterId: "c1", characters: { c1: { avatar: "av.webp" } } });
    assert.equal(noChat.valid, false);
    assert.ok(noChat.missing.includes("chatId"));

    // Missing character avatar (chat ID present).
    const noAvatar = resolvePlaythroughIdentity({ chatId: "chat-x", characterId: "c1", characters: { c1: { name: "No Avatar" } } });
    assert.equal(noAvatar.valid, false);
    assert.ok(noAvatar.missing.includes("characterAvatar"));
    assert.ok(!noAvatar.missing.includes("chatId"));
});


test("scenario ownership prevents a second chat from importing the same scenario", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const owner = makeContext({ chatId: "scenario-owner" });
    const contender = makeContext({ chatId: "scenario-contender" });
    await importScenarioAtomically(owner, source, storage, { stateStore });
    await assert.rejects(
        () => importScenarioAtomically(contender, structuredClone(source), storage, { stateStore }),
        error => /locked to another/i.test(error.message)
    );
    assert.equal(contender.chatMetadata.functionlabScenarioBinding, undefined);
});

test("failed import releases only its newly acquired scenario lock", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("state persistence deliberately failed"); },
        resolveIdentity: resolvePlaythroughIdentity
    };
    const failedOwner = makeContext({ chatId: "failed-owner" });
    await assert.rejects(() => importScenarioAtomically(failedOwner, source, storage, { stateStore }), /state persistence deliberately failed/);
    const nextOwner = makeContext({ chatId: "next-owner" });
    const workingStore = makeStateStore();
    const result = await importScenarioAtomically(nextOwner, source, storage, { stateStore: workingStore });
    assert.ok(result.binding);
});


test("detachment releases scenario ownership only after metadata persistence succeeds", async () => {
    const source = await makeSource();
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const owner = makeContext({ chatId: "detach-owner" });
    const contender = makeContext({ chatId: "detach-contender" });
    await importScenarioAtomically(owner, source, storage, { stateStore });
    const failing = { ...owner, async saveMetadata() { throw new Error("metadata save failed"); } };
    await assert.rejects(
        () => detachScenarioFromChat(failing, null, { volatileStorage: true, volatileKey: storage }),
        /metadata save failed/
    );
    assert.ok(owner.chatMetadata.functionlabScenarioBinding);
    await assert.rejects(
        () => importScenarioAtomically(contender, source, storage, { stateStore }),
        error => error.code === "scenario-locked"
    );
    await detachScenarioFromChat(owner, null, { volatileStorage: true, volatileKey: storage });
    const result = await importScenarioAtomically(contender, source, storage, { stateStore });
    assert.ok(result.binding);
});


test("r5.atomic failed import removes only newly-created blueprint and derived records", async () => {
    const source = structuredClone(await makeSource());
    source.id = "scenario-rollback-new";
    const rawSourceText = JSON.stringify(source);
    const contentHash = await sha256Hex(JSON.stringify(source));
    const rawSourceHash = await sha256Hex(rawSourceText);
    const baseKey = "functionlab.blueprints.v2:" + encodeURIComponent(source.id) + ":" + contentHash;
    const storage = createBlueprintStorage({ memoryOnly: true });
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("deliberate state failure after blueprint bind"); },
        resolveIdentity: resolvePlaythroughIdentity
    };
    await assert.rejects(
        () => importScenarioAtomically(makeContext(), source, storage, { stateStore: failingStore, rawSourceText }),
        /deliberate state failure/
    );
    for (const key of [
        baseKey,
        baseKey + ":raw-source:" + rawSourceHash,
        baseKey + ":normalized-index:v1",
        baseKey + ":resolved-images:v1"
    ]) {
        assert.equal(await storage.getItem(key), null, "newly-created import record is removed: " + key);
    }
});

test("r5.atomic failed re-import restores pre-existing blueprint and derived records", async () => {
    const source = structuredClone(await makeSource());
    source.id = "scenario-rollback-existing";
    const rawSourceText = JSON.stringify(source);
    const contentHash = await sha256Hex(JSON.stringify(source));
    const rawSourceHash = await sha256Hex(rawSourceText);
    const baseKey = "functionlab.blueprints.v2:" + encodeURIComponent(source.id) + ":" + contentHash;
    const storage = createBlueprintStorage({ memoryOnly: true });
    const previousBlueprint = JSON.stringify({ ...source, preservedMarker: "old-blueprint" });
    const previousRaw = "previous raw export";
    const previousIndex = JSON.stringify({ schemaVersion: 1, preservedMarker: "old-index" });
    await storage.setItem(baseKey, previousBlueprint);
    await storage.setItem(baseKey + ":raw-source:" + rawSourceHash, previousRaw);
    await storage.setItem(baseKey + ":normalized-index:v1", previousIndex);
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("deliberate state failure after blueprint bind"); },
        resolveIdentity: resolvePlaythroughIdentity
    };
    await assert.rejects(
        () => importScenarioAtomically(makeContext(), source, storage, { stateStore: failingStore, rawSourceText }),
        /deliberate state failure/
    );
    assert.equal(await storage.getItem(baseKey), previousBlueprint);
    assert.equal(await storage.getItem(baseKey + ":raw-source:" + rawSourceHash), previousRaw);
    assert.equal(await storage.getItem(baseKey + ":normalized-index:v1"), previousIndex);
});

test("r5.atomic legacy atomic bind restores newly-created records when metadata save fails", async () => {
    const source = structuredClone(await makeSource());
    source.id = "scenario-legacy-atomic-rollback";
    const rawSourceText = JSON.stringify(source);
    const contentHash = await sha256Hex(JSON.stringify(source));
    const rawSourceHash = await sha256Hex(rawSourceText);
    const baseKey = "functionlab.blueprints.v2:" + encodeURIComponent(source.id) + ":" + contentHash;
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = makeContext({ async saveMetadata() { throw new Error("metadata persistence failed"); } });
    await assert.rejects(
        () => bindScenarioBlueprintAtomically(context, source, storage, { initializeState: false, rawSourceText }),
        /metadata persistence failed/
    );
    assert.equal(await storage.getItem(baseKey), null);
    assert.equal(await storage.getItem(baseKey + ":raw-source:" + rawSourceHash), null);
    assert.equal(await storage.getItem(baseKey + ":normalized-index:v1"), null);
});


test("r5.detach persists restored metadata when scenario lock cleanup fails", async () => {
    const context = makeContext();
    const originalBinding = { chatId: "chat-atomic", blueprintId: "scenario-detach-cleanup", contentHash: "hash" };
    context.chatMetadata.functionlabScenarioBinding = originalBinding;
    const persisted = [];
    context.saveMetadata = async () => { persisted.push(structuredClone(context.chatMetadata)); };
    const lockStore = {
        async releaseAll() { throw new Error("deliberate lock cleanup failure"); }
    };
    await assert.rejects(
        () => detachScenarioFromChat(context, null, { lockStore }),
        /deliberate lock cleanup failure/
    );
    assert.equal(persisted.length, 2, "metadata restoration is saved after the first detached save");
    assert.equal(persisted[0].functionlabScenarioDetached, true);
    assert.equal(persisted[0].functionlabScenarioBinding, undefined);
    assert.deepEqual(persisted[1].functionlabScenarioBinding, originalBinding);
    assert.equal(persisted[1].functionlabScenarioDetached, undefined);
    assert.deepEqual(context.chatMetadata.functionlabScenarioBinding, originalBinding);
});


test("r5.atomic reports when durable metadata rollback also fails", async () => {
    const source = structuredClone(await makeSource());
    source.id = "scenario-metadata-rollback-failure";
    const storage = createBlueprintStorage({ memoryOnly: true });
    let saveCalls = 0;
    const context = makeContext({
        async saveMetadata() {
            saveCalls++;
            if (saveCalls > 1) throw new Error("rollback metadata save rejected");
        }
    });
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("state write rejected"); },
        resolveIdentity: resolvePlaythroughIdentity
    };
    await assert.rejects(
        () => importScenarioAtomically(context, source, storage, { stateStore: failingStore }),
        error => error.metadataRollbackError?.message === "rollback metadata save rejected" &&
            /Durable metadata rollback failed/.test(error.message)
    );
    assert.equal(saveCalls, 2, "the initial metadata save and rollback save are both attempted");
    assert.equal(context.chatMetadata.functionlabScenarioBinding, undefined,
        "the in-memory metadata mirror is restored even when durable rollback fails");
});


test("confirmed force-rebind transfers an orphaned scenario lock without transferring old playthrough state", async () => {
    const source = { id: "orphan-import", displayName: "Orphan import", lorePieces: [{ id: "l1", type: "lore", content: "Blueprint" }] };
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const deletedOwner = makeContext({ chatId: "deleted-chat" });
    const destination = makeContext({ chatId: "replacement-chat" });
    const original = await importScenarioAtomically(deletedOwner, source, storage, { stateStore });
    original.state.currentStoryDate = "2026-12-31";
    deletedOwner.chatMetadata.functionlabPlaythroughState = original.state;
    await assert.rejects(
        () => importScenarioAtomically(destination, structuredClone(source), storage, { stateStore }),
        error => error.code === "scenario-locked" && error.lock.chatId === "deleted-chat"
    );
    const rebound = await importScenarioAtomically(destination, structuredClone(source), storage, { stateStore, forceRebind: true });
    assert.equal(rebound.binding.chatId, "replacement-chat");
    assert.equal(rebound.state.chatId, "replacement-chat");
    assert.equal(rebound.state.currentStoryDate, null, "old chat playthrough state is not transferred");
    await assert.rejects(() => importScenarioAtomically(deletedOwner, structuredClone(source), storage, { stateStore }), { code: "scenario-locked" });
});

test("failed force-rebind restores the exact previous scenario lock", async () => {
    const source = { id: "orphan-rollback", displayName: "Orphan rollback", lorePieces: [{ id: "l1", type: "lore", content: "Blueprint" }] };
    const storage = createBlueprintStorage({ memoryOnly: true });
    const owner = makeContext({ chatId: "original-owner" });
    const destination = makeContext({ chatId: "failed-destination" });
    await importScenarioAtomically(owner, source, storage, { stateStore: makeStateStore() });
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("destination state persistence failed"); },
        resolveIdentity: resolvePlaythroughIdentity
    };
    await assert.rejects(
        () => importScenarioAtomically(destination, structuredClone(source), storage, { stateStore: failingStore, forceRebind: true }),
        /destination state persistence failed/
    );
    const stillOwned = await importScenarioAtomically(owner, structuredClone(source), storage, { stateStore: makeStateStore() });
    assert.equal(stillOwned.binding.chatId, "original-owner");
    assert.equal(destination.chatMetadata.functionlabScenarioBinding, undefined);
});


test("unbound chat can enumerate, rebind, and delete an orphaned saved scenario", async () => {
    const source = { id: "saved-orphan", displayName: "Saved orphan", lorePieces: [{ id: "l1", type: "lore", content: "Stored blueprint" }] };
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const deletedOwner = makeContext({ chatId: "gone-chat" });
    const current = makeContext({ chatId: "current-chat" });
    await importScenarioAtomically(deletedOwner, source, storage, { stateStore });
    const listed = await listSavedScenarioBlueprints(current, storage);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].blueprintId, "saved-orphan");
    assert.equal(listed[0].lockedElsewhere, true);
    await assert.rejects(
        () => deleteSavedScenarioBlueprint(current, listed[0].blueprintId, listed[0].contentHash, storage),
        /explicit confirmation/
    );
    const deleted = await deleteSavedScenarioBlueprint(current, listed[0].blueprintId, listed[0].contentHash, storage, { confirmed: true });
    assert.equal(deleted.deleted, true);
    assert.ok(deleted.removedRecords >= 1);
    assert.deepEqual(await listSavedScenarioBlueprints(current, storage), []);
});

test("saved scenario enumeration ignores malformed keys and content-hash mismatches", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    await storage.setItem("functionlab.blueprints.v2:broken:not-a-hash", JSON.stringify({ id: "broken", lorePieces: [] }));
    await storage.setItem("functionlab.blueprints.v2:tampered:" + "0".repeat(64), JSON.stringify({ id: "tampered", lorePieces: [] }));
    const listed = await listSavedScenarioBlueprints(makeContext(), storage);
    assert.deepEqual(listed, []);
});


test("deleting an older saved version does not release a lock for a different active version", async () => {
    const activeSource = { id: "versioned-scenario", displayName: "Versioned scenario", lorePieces: [{ id: "active", type: "lore", content: "active version" }] };
    const oldSource = { id: "versioned-scenario", displayName: "Versioned scenario", lorePieces: [{ id: "old", type: "lore", content: "older version" }] };
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const owner = makeContext({ chatId: "version-owner" });
    const contender = makeContext({ chatId: "version-contender" });
    await importScenarioAtomically(owner, activeSource, storage, { stateStore });
    const oldHash = await sha256Hex(JSON.stringify(oldSource));
    const oldKey = "functionlab.blueprints.v2:" + encodeURIComponent(oldSource.id) + ":" + oldHash;
    await storage.setItem(oldKey, JSON.stringify(oldSource));
    const deleted = await deleteSavedScenarioBlueprint(contender, oldSource.id, oldHash, storage, { confirmed: true });
    assert.equal(deleted.deleted, true);
    await assert.rejects(
        () => importScenarioAtomically(contender, structuredClone(activeSource), storage, { stateStore }),
        { code: "scenario-locked" }
    );
});

test("force-rebind CHAT_CHANGED during new-chat startup is fenced until atomic ownership transfer completes", async () => {
    const source = { id: "chat-change-force-rebind", displayName: "Chat change race", lorePieces: [{ id: "l1", type: "lore", content: "Blueprint" }] };
    const storage = createBlueprintStorage({ memoryOnly: true });
    const stateStore = makeStateStore();
    const previousOwner = makeContext({ chatId: "old-chat", chat: [{ is_user: true, mes: "Existing conversation" }] });
    await importScenarioAtomically(previousOwner, source, storage, { stateStore });

    const newChat = makeContext({
        chatId: "new-chat",
        characters: { c1: { avatar: "avatar.webp", data: { extensions: { fictionlab: {} } } } },
        chat: [{ is_user: true, mes: "Existing conversation" }]
    });
    let currentContext = previousOwner;
    let transitionInProgress = false;
    let unavailableError = null;
    let chatChangedCalls = 0;
    const chatChanged = async () => {
        chatChangedCalls++;
        if (transitionInProgress) return;
        try {
            await importScenarioAtomically(currentContext, structuredClone(source), storage, { stateStore });
        } catch (error) {
            if (/FictionLab scenario unavailable|locked to another/i.test(error.message)) unavailableError = error.message;
            throw error;
        }
    };

    const result = await startScenarioChatWithSource(structuredClone(source), {
        getContext: () => currentContext,
        findCharacter: async () => "c1",
        writeCharacterBinding: async () => {},
        selectCharacter: async () => {},
        startNewChat: async () => {
            currentContext = newChat;
            await chatChanged();
        },
        beginChatTransition: () => { transitionInProgress = true; },
        endChatTransition: async () => { transitionInProgress = false; await chatChanged(); },
        bindBlueprint: (context, value, targetStorage, options) =>
            importScenarioAtomically(context, value, targetStorage, { ...options, stateStore, forceRebind: true, expectedRebindOwner: "old-chat" }),
        persistState: async () => { throw new Error("atomic import already persists initial playthrough state"); },
        persistStateAfterBind: false,
        getStorage: () => storage,
        getStableAvatar: character => character?.avatar || null,
        getChatKey: context => context.chatId,
        rawSourceHash: null,
        contentHash: "new-content-hash"
    });

    assert.equal(chatChangedCalls, 2);
    assert.equal(unavailableError, null);
    assert.equal(result.chatKey, "new-chat");
    assert.equal(result.context.chatMetadata.functionlabScenarioBinding.chatId, "new-chat");
    assert.equal(transitionInProgress, false);
    await assert.rejects(
        () => importScenarioAtomically(previousOwner, structuredClone(source), storage, { stateStore }),
        error => error.code === "scenario-locked" && error.lock.chatId === "new-chat"
    );
    const verifiedNewOwner = await importScenarioAtomically(newChat, structuredClone(source), storage, { stateStore });
    assert.equal(verifiedNewOwner.binding.chatId, "new-chat");
});
