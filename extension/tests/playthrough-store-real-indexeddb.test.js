import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBObjectStore, IDBRequest } from "fake-indexeddb";
import { createPlaythroughState } from "../playthrough-state.js";
import { createPlaythroughStateStore, resolvePlaythroughIdentity } from "../playthrough-store.js";

const blueprint = () => ({
    id: "rollback-blueprint", sourceFingerprint: "sha256:rollback-fixture",
    lorePieces: [{ id: "scene", type: "scene", title: "Rollback fixture" }]
});
const context = chatId => ({ chatId, characterId: 0, characters: [{ avatar: "rollback-character.png" }], chatMetadata: {} });
const state = (chatId, scene) => {
    const value = createPlaythroughState(blueprint(), chatId);
    value.currentScene = scene;
    value.customFixtureField = { nested: ["durable", scene] };
    return value;
};
const proposal = (chatId, scene, expectedRevision, expectedGeneration, extra = {}) => ({
    blueprintId: "rollback-blueprint", state: state(chatId, scene),
    rawRecovery: [{ source: "fixture", scene, retained: true }],
    expectedRevision, expectedGeneration, ...extra
});
const deferred = () => {
    let resolve;
    const promise = new Promise(yes => { resolve = yes; });
    return { promise, resolve };
};

function patchPutAfterScheduling({ afterPut }) {
    const original = IDBObjectStore.prototype.put;
    const calls = [];
    IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args);
        if (this.name === "playthroughStates") {
            const call = { request, transaction: this.transaction, value: structuredClone(args[0]) };
            calls.push(call);
            afterPut?.(call);
        }
        return request;
    };
    return {
        calls,
        restore() { IDBObjectStore.prototype.put = original; }
    };
}

async function openStore() {
    const indexedDB = new IDBFactory();
    const store = createPlaythroughStateStore({ indexedDB, now: () => "2026-12-31T00:00:00.000Z" });
    await store.openDatabase();
    return { indexedDB, store };
}

test("real IndexedDB commits, rolls back an already-scheduled put, preserves the full old envelope, and recovers", async () => {
    const { store } = await openStore();
    const identity = resolvePlaythroughIdentity(context("real-idb-rollback"));
    const first = await store.write(identity, proposal(identity.chatId, "committed-before-abort", 0, 0));
    assert.equal(first.revision, 1);
    assert.equal(first.generation, 0);

    // Seed a second generation so the old durable envelope has non-default revision/generation.
    const seeded = await store.write(identity, proposal(identity.chatId, "durable-old-state", 1, 0, { incrementGeneration: true }));
    assert.equal(seeded.revision, 2);
    assert.equal(seeded.generation, 1);
    const before = (await store.read(identity)).record;
    assert.deepEqual(before, seeded);
    assert.equal(before.blueprintId, "rollback-blueprint");
    assert.equal(before.chatId, identity.chatId);
    assert.equal(before.scopeKey, identity.scopeKey);
    assert.equal(before.scopeId, identity.scopeId);
    assert.deepEqual(before.rawRecovery, [{ source: "fixture", scene: "durable-old-state", retained: true }]);

    const controller = new AbortController();
    const abortReason = new Error("generation cancelled after IndexedDB put was scheduled");
    const scheduled = deferred();
    let abortInvoked = false;
    const abortEvent = deferred();
    const instrument = patchPutAfterScheduling({
        afterPut(call) {
            assert.ok(call.request instanceof IDBRequest, "put() must return a real IDBRequest");
            assert.equal(call.transaction.mode, "readwrite");
            const abort = call.transaction.abort.bind(call.transaction);
            call.transaction.abort = (...args) => { abortInvoked = true; return abort(...args); };
            const onabort = call.transaction.onabort;
            call.transaction.onabort = event => { abortEvent.resolve(event); return onabort?.call(call.transaction, event); };
            scheduled.resolve(call);
            // The native IDBObjectStore.put() has already returned its IDBRequest.
            // Abort synchronously while the transaction is still active.
            controller.abort(abortReason);
        }
    });
    let rejected;
    try {
        const write = store.write(identity, proposal(identity.chatId, "must-never-be-visible", 2, 1, { signal: controller.signal }));
        const call = await scheduled.promise;
        assert.ok(call.request, "put() must have returned an IDBRequest before cancellation");
        assert.equal(instrument.calls.length, 1, "exactly one durable put must have been scheduled");
        await assert.rejects(write, error => {
            rejected = error;
            return error === abortReason || /cancelled after IndexedDB put/.test(error.message);
        });
        assert.equal(abortInvoked, true, "the production AbortSignal path must call the real transaction.abort()");
        await Promise.race([
            abortEvent.promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error("real IndexedDB abort event was not observed")), 1000))
        ]);
    } finally {
        instrument.restore();
    }

    const afterAbort = await store.read(identity); // new readonly transaction
    assert.equal(afterAbort.status, "valid");
    assert.deepEqual(afterAbort.record, before, "every prior envelope field and state value must remain unchanged");
    assert.equal(afterAbort.record.state.currentScene, "durable-old-state");
    assert.equal(afterAbort.record.revision, 2);
    assert.equal(afterAbort.record.generation, 1);
    assert.deepEqual(afterAbort.record.rawRecovery, before.rawRecovery);
    assert.notEqual(afterAbort.record.state.currentScene, "must-never-be-visible");

    // A later valid write must still commit after the aborted transaction and queue cleanup.
    const recovered = await store.write(identity, proposal(identity.chatId, "valid-after-abort", 2, 1));
    assert.equal(recovered.revision, 3);
    assert.equal(recovered.generation, 1);
    assert.equal((await store.read(identity)).record.state.currentScene, "valid-after-abort");

    // A distinct storage-error path aborts after a real put() is queued. This
    // models a transaction-level quota/storage failure without pretending the
    // in-memory IndexedDB implementation can enforce an operating-system quota.
    const errorStore = store;
    const errorScheduled = deferred();
    let errorAbortInvoked = false;
    const errorAbortEvent = deferred();
    const errorInstrument = patchPutAfterScheduling({
        afterPut(call) {
            const abort = call.transaction.abort.bind(call.transaction);
            call.transaction.abort = (...args) => { errorAbortInvoked = true; return abort(...args); };
            const onabort = call.transaction.onabort;
            call.transaction.onabort = event => { errorAbortEvent.resolve(event); return onabort?.call(call.transaction, event); };
            errorScheduled.resolve(call);
            queueMicrotask(() => call.transaction.abort());
        }
    });
    try {
        const failedWrite = errorStore.write(identity, proposal(identity.chatId, "storage-error-must-rollback", 3, 1));
        const call = await errorScheduled.promise;
        assert.ok(call.request instanceof IDBRequest);
        assert.equal(errorInstrument.calls.length, 1);
        await assert.rejects(failedWrite);
        assert.equal(errorAbortInvoked, true);
        await Promise.race([
            errorAbortEvent.promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error("storage-error IndexedDB abort event was not observed")), 1000))
        ]);
    } finally {
        errorInstrument.restore();
    }
    const afterStorageError = await errorStore.read(identity);
    assert.deepEqual(afterStorageError.record, recovered, "transaction-level storage error must preserve the previous committed record");

    // The store queue and database remain usable after both transaction aborts.
    const afterErrorRecovery = await errorStore.write(identity, proposal(identity.chatId, "valid-after-storage-error", 3, 1));
    assert.equal(afterErrorRecovery.revision, 4);
    assert.equal((await errorStore.read(identity)).record.state.currentScene, "valid-after-storage-error");
});
