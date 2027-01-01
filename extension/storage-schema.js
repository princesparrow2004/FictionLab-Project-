export const FICTIONLAB_DATABASE_NAME = "FictionLabBlueprints";
export const FICTIONLAB_DATABASE_VERSION = 7;

function ensureIndex(store, name, keyPath) {
    if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, { unique: false });
}

function ensureStore(db, transaction, name, options, indexes = []) {
    const store = db.objectStoreNames.contains(name)
        ? transaction.objectStore(name)
        : db.createObjectStore(name, options);
    for (const [indexName, keyPath] of indexes) ensureIndex(store, indexName, keyPath);
    return store;
}

/** Shared additive schema upgrade. Never delete or rewrite existing records. */
export function ensureFictionLabDatabaseSchema(db, transaction) {
    if (!db.objectStoreNames.contains("blueprints")) db.createObjectStore("blueprints");
    ensureStore(db, transaction, "scenarioLocks", { keyPath: "scenarioId" }, [
        ["byOwner", "ownerKey"], ["byUpdatedAt", "updatedAt"]
    ]);
    ensureStore(db, transaction, "playthroughStates", { keyPath: "storageKey" }, [
        ["byScope", "scopeKey"], ["byBlueprint", "blueprintId"], ["byUpdatedAt", "updatedAt"]
    ]);
    ensureStore(db, transaction, "conversationMemories", { keyPath: "storageKey" }, [
        ["byScope", "scopeKey"], ["byUpdatedAt", "updatedAt"]
    ]);
    ensureStore(db, transaction, "memoryErasureLedger", { keyPath: "storageKey" }, [
        ["byScope", "scopeKey"], ["byUpdatedAt", "updatedAt"]
    ]);
    ensureStore(db, transaction, "conversationMemoryBackups", { keyPath: "backupId" }, [
        ["byStorageKey", "storageKey"], ["byCreatedAt", "createdAt"]
    ]);
    ensureStore(db, transaction, "conversationMemoryJobs", { keyPath: "jobId" }, [
        ["byStorageKey", "storageKey"], ["byStatus", "status"],
        ["byNextRunAt", "nextRunAt"], ["byUpdatedAt", "updatedAt"]
    ]);
    ensureStore(db, transaction, "conversationMemoryGenerations", { keyPath: "generationId" }, [
        ["byParentJob", "parentJobId"], ["byStorageKey", "storageKey"], ["byStatus", "status"]
    ]);
    ensureStore(db, transaction, "conversationMemoryChunks", { keyPath: "chunkId" }, [
        ["byGeneration", "generationId"], ["byStatus", "status"],
        ["byGenerationOrdinal", ["generationId", "ordinal"]]
    ]);
}
