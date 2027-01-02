import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { createScenarioLockStore } from "../scenario-lock-store.js";

const context = (chatId, avatar = "character.webp") => ({
    chatId, characterId: "c1", characters: { c1: { avatar } }, chatMetadata: {}
});

test("scenario lock is exclusive across chats regardless of content hash", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB });
    await locks.claim(context("chat-a"), "scenario-1", "hash-a");
    await assert.rejects(locks.claim(context("chat-b"), "scenario-1", "hash-b"), error =>
        error.code === "scenario-locked" && error.lock.chatId === "chat-a");
});

test("same owner can re-claim a scenario and the lock survives store recreation", async () => {
    const indexedDB = new IDBFactory();
    const first = createScenarioLockStore({ indexedDB });
    const owner = context("chat-a");
    const claim = await first.claim(owner, "scenario-1", "hash-a");
    assert.equal(claim.created, true);
    const second = createScenarioLockStore({ indexedDB });
    const repeated = await second.claim(owner, "scenario-1", "hash-b");
    assert.equal(repeated.created, false);
    assert.equal(repeated.lock.ownerKey, claim.lock.ownerKey);
    await assert.rejects(second.claim(context("chat-b"), "scenario-1", "hash-a"), { code: "scenario-locked" });
});

test("concurrent claims from independent tabs have exactly one winner", async () => {
    const indexedDB = new IDBFactory();
    const left = createScenarioLockStore({ indexedDB });
    const right = createScenarioLockStore({ indexedDB });
    const outcomes = await Promise.allSettled([
        left.claim(context("chat-a"), "scenario-race", "hash"),
        right.claim(context("chat-b"), "scenario-race", "hash")
    ]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(result => result.status === "rejected" && result.reason.code === "scenario-locked").length, 1);
});

test("only the owning chat can release a scenario lock", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB });
    await locks.claim(context("chat-a"), "scenario-1", "hash");
    assert.equal(await locks.release(context("chat-b"), "scenario-1"), false);
    assert.equal(await locks.release(context("chat-a"), "scenario-1"), true);
    assert.equal((await locks.claim(context("chat-b"), "scenario-1", "hash")).created, true);
});

test("scenario locking fails closed without persistent IndexedDB", () => {
    assert.throws(() => createScenarioLockStore({ indexedDB: null }), { code: "unavailable" });
});

test("owner-scoped bulk release clears superseded locks without touching another chat", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB });
    const owner = context("chat-a"), other = context("chat-b");
    await locks.claim(owner, "scenario-one", "hash-1");
    await locks.claim(owner, "scenario-two", "hash-2");
    await locks.claim(other, "scenario-three", "hash-3");
    assert.equal(await locks.releaseAll(owner), 2);
    assert.equal((await locks.claim(other, "scenario-one", "hash-1")).created, true);
    await assert.rejects(locks.claim(owner, "scenario-three", "hash-3"), { code: "scenario-locked" });
});


test("same chat ID in a different character scope is not the same lock owner", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB });
    const characterA = context("shared-chat-id", "character-a.webp");
    const characterB = context("shared-chat-id", "character-b.webp");
    await locks.claim(characterA, "scenario-scope-collision", "hash");
    await assert.rejects(
        locks.claim(characterB, "scenario-scope-collision", "hash"),
        { code: "scenario-locked" }
    );
    assert.equal((await locks.verify(characterB, "scenario-scope-collision")).ok, false);
    assert.equal(await locks.release(characterB, "scenario-scope-collision"), false);
    assert.equal(await locks.releaseAll(characterB), 0);
    assert.equal((await locks.verify(characterA, "scenario-scope-collision")).ok, true);
});


test("confirmed rebind atomically transfers ownership and rollback restores the exact previous lock", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB, now: (() => {
        let tick = 0;
        return () => "2027-01-02T00:00:0" + (++tick) + ".000Z";
    })() });
    const oldOwner = context("deleted-chat");
    const newOwner = context("replacement-chat");
    const original = (await locks.claim(oldOwner, "orphaned-scenario", "old-hash")).lock;
    const moved = await locks.rebind(newOwner, "orphaned-scenario", "new-hash", original);
    assert.equal(moved.previous.ownerKey, original.ownerKey);
    assert.equal(moved.lock.chatId, "replacement-chat");
    assert.equal((await locks.verify(oldOwner, "orphaned-scenario")).ok, false);
    assert.equal((await locks.verify(newOwner, "orphaned-scenario")).ok, true);
    assert.equal(await locks.restoreRebind(newOwner, "orphaned-scenario", moved.lock, moved.previous), true);
    assert.deepEqual((await locks.verify(newOwner, "orphaned-scenario")).lock, original);
    await assert.rejects(
        locks.rebind(newOwner, "orphaned-scenario", "new-hash", { ...original, updatedAt: "stale" }),
        { code: "scenario-lock-changed" }
    );
});

test("orphan lock removal uses compare-and-swap and cannot delete a newer owner", async () => {
    const indexedDB = new IDBFactory();
    const locks = createScenarioLockStore({ indexedDB });
    const owner = context("orphan-owner");
    const original = (await locks.claim(owner, "orphan-to-delete", "hash")).lock;
    await assert.rejects(
        locks.removeOrphan("orphan-to-delete", { ...original, contentHash: "stale" }),
        { code: "scenario-lock-changed" }
    );
    assert.equal((await locks.verify(owner, "orphan-to-delete")).ok, true);
    assert.equal(await locks.removeOrphan("orphan-to-delete", original), true);
    assert.equal((await locks.verify(owner, "orphan-to-delete")).lock, null);
});
