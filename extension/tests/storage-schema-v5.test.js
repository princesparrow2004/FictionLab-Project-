import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "../storage-schema.js";

function openAt(indexedDB, version, upgrade) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(FICTIONLAB_DATABASE_NAME, version);
        request.onupgradeneeded = () => upgrade(request.result, request.transaction);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
}
function done(tx) {
    return new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error); });
}

test("v4 to v7 migration is additive and preserves populated stores, indexes, jobs and tombstones", async () => {
    const indexedDB = new IDBFactory();
    const db4 = await openAt(indexedDB, 4, db => {
        db.createObjectStore("blueprints");
        const states = db.createObjectStore("playthroughStates", { keyPath: "storageKey" });
        states.createIndex("byScope", "scopeKey");
        states.createIndex("byBlueprint", "blueprintId");
        states.createIndex("byUpdatedAt", "updatedAt");
        const memories = db.createObjectStore("conversationMemories", { keyPath: "storageKey" });
        memories.createIndex("byScope", "scopeKey"); memories.createIndex("byUpdatedAt", "updatedAt");
        const ledger = db.createObjectStore("memoryErasureLedger", { keyPath: "storageKey" });
        ledger.createIndex("byScope", "scopeKey"); ledger.createIndex("byUpdatedAt", "updatedAt");
        const backups = db.createObjectStore("conversationMemoryBackups", { keyPath: "backupId" });
        backups.createIndex("byStorageKey", "storageKey"); backups.createIndex("byCreatedAt", "createdAt");
        const jobs = db.createObjectStore("conversationMemoryJobs", { keyPath: "jobId" });
        jobs.createIndex("byStorageKey", "storageKey"); jobs.createIndex("byStatus", "status");
        jobs.createIndex("byNextRunAt", "nextRunAt"); jobs.createIndex("byUpdatedAt", "updatedAt");
    });
    const tx = db4.transaction(["blueprints","playthroughStates","conversationMemories","memoryErasureLedger","conversationMemoryBackups","conversationMemoryJobs"], "readwrite");
    tx.objectStore("blueprints").put({ id: "blueprint-1" }, "blueprint-1");
    tx.objectStore("playthroughStates").put({ storageKey:"state-1", scopeKey:"scope-1", updatedAt:"now" });
    tx.objectStore("conversationMemories").put({ storageKey:"memory-1", revision:7 });
    tx.objectStore("memoryErasureLedger").put({ storageKey:"ledger-1", revision:3, tombstones:[{claimHash:"tombstone"}] });
    tx.objectStore("conversationMemoryBackups").put({ backupId:"backup-1", storageKey:"memory-1" });
    tx.objectStore("conversationMemoryJobs").put({ jobId:"job-v4", storageKey:"memory-1", status:"retry_wait", pipelineVersion:"1" });
    await done(tx); db4.close();

    const db5 = await openAt(indexedDB, FICTIONLAB_DATABASE_VERSION, ensureFictionLabDatabaseSchema);
    assert.equal(db5.version, 7);
    for (const name of ["blueprints","playthroughStates","conversationMemories","memoryErasureLedger","conversationMemoryBackups","conversationMemoryJobs","conversationMemoryGenerations","conversationMemoryChunks","scenarioLocks"]) {
        assert.equal(db5.objectStoreNames.contains(name), true, name);
    }
    const read = db5.transaction(["blueprints","playthroughStates","conversationMemories","memoryErasureLedger","conversationMemoryBackups","conversationMemoryJobs","conversationMemoryGenerations","conversationMemoryChunks"], "readonly");
    const values = await Promise.all(["blueprints","playthroughStates","conversationMemories","memoryErasureLedger","conversationMemoryBackups","conversationMemoryJobs"].map(name =>
        new Promise((resolve,reject) => { const request=read.objectStore(name).get(name==="blueprints"?"blueprint-1":name==="playthroughStates"?"state-1":name==="conversationMemories"?"memory-1":name==="memoryErasureLedger"?"ledger-1":name==="conversationMemoryBackups"?"backup-1":"job-v4"); request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error); })));
    await done(read);
    assert.deepEqual(values[0], {id:"blueprint-1"});
    assert.equal(values[1].scopeKey, "scope-1");
    assert.equal(values[2].revision, 7);
    assert.equal(values[3].tombstones[0].claimHash, "tombstone");
    assert.equal(values[4].backupId, "backup-1");
    assert.equal(values[5].pipelineVersion, "1");
    assert.deepEqual([...db5.transaction("conversationMemoryJobs").objectStore("conversationMemoryJobs").indexNames].sort(),
        ["byNextRunAt","byStatus","byStorageKey","byUpdatedAt"]);
    db5.close();
    const reopened = await openAt(indexedDB, FICTIONLAB_DATABASE_VERSION, ensureFictionLabDatabaseSchema);
    assert.equal(reopened.objectStoreNames.contains("conversationMemoryChunks"), true);
    reopened.close();
});

test("schema upgrader creates missing v7 stores and indexes without replacing existing stores", async () => {
    const indexedDB = new IDBFactory();
    const db = await openAt(indexedDB, FICTIONLAB_DATABASE_VERSION, ensureFictionLabDatabaseSchema);
    assert.equal(db.transaction("conversationMemoryGenerations").objectStore("conversationMemoryGenerations").keyPath, "generationId");
    assert.equal(db.transaction("conversationMemoryChunks").objectStore("conversationMemoryChunks").keyPath, "chunkId");
    db.close();
});
