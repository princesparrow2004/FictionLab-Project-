import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";
import { validateConversationMemory } from "./conversation-memory.js";

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

function validEnvelope(record, identity) {
    return Boolean(record && typeof record === "object" && !Array.isArray(record) &&
        record.storageKey === identity.storageKey && record.scopeKey === identity.scopeKey &&
        record.scopeKind === identity.scopeKind && record.scopeId === identity.scopeId &&
        record.chatId === identity.chatId && record.branchId === identity.branchId &&
        record.schemaVersion === 1 && Number.isSafeInteger(record.revision) && record.revision > 0 &&
        record.memory && typeof record.updatedAt === "string" &&
        validateConversationMemory(record.memory, identity).valid);
}

export function createConversationMemoryStore(options = {}) {
    const indexedDb = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    const queues = new Map();
    let databasePromise;

    function openDatabase() {
        if (!indexedDb) return Promise.reject(Object.assign(new Error("IndexedDB is unavailable."), { code: "unavailable" }));
        if (!databasePromise) {
            databasePromise = new Promise((resolve, reject) => {
                let request, wasBlocked = false;
                try { request = indexedDb.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION); }
                catch (error) { reject(error); return; }
                request.onupgradeneeded = () => ensureFictionLabDatabaseSchema(request.result, request.transaction);
                request.onblocked = () => {
                    wasBlocked = true;
                    reject(Object.assign(new Error("IndexedDB upgrade is blocked by another open connection."), { code: "blocked" }));
                };
                request.onerror = () => reject(request.error || new Error("Could not open conversation-memory storage."));
                request.onsuccess = () => {
                    const db = request.result;
                    if (wasBlocked) { db.close(); return; }
                    db.onversionchange = () => { db.close(); databasePromise = null; };
                    resolve(db);
                };
            }).catch(error => { databasePromise = null; throw error; });
        }
        return databasePromise;
    }

    function enqueue(key, operation) {
        const previous = queues.get(key) || Promise.resolve();
        const current = previous.catch(() => {}).then(operation);
        queues.set(key, current);
        current.finally(() => { if (queues.get(key) === current) queues.delete(key); }).catch(() => {});
        return current;
    }

    async function read(identity) {
        if (!identity?.valid) return { status: "identity-unavailable", record: null, error: identity?.error || "Chat identity unavailable." };
        try {
            const db = await openDatabase();
            const tx = db.transaction("conversationMemories", "readonly");
            const completed = new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onabort = tx.onerror = () => reject(tx.error || new Error("Memory read transaction failed."));
            });
            const resultPromise = requestResult(tx.objectStore("conversationMemories").get(identity.storageKey));
            const [record] = await Promise.all([resultPromise, completed]);
            if (!record) return { status: "missing", record: null };
            if (!validEnvelope(record, identity)) {
                return { status: "corrupt", record: null, raw: record, error: "Stored conversation memory failed schema or identity validation." };
            }
            return { status: "valid", record };
        } catch (error) {
            return { status: error?.code || "unavailable", record: null, error: error?.message || String(error) };
        }
    }

    async function write(identity, memory, expectedRevision) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        const validation = validateConversationMemory(memory, identity);
        if (!validation.valid) throw Object.assign(new Error("Refusing invalid conversation memory: " + validation.errors.join("; ")), { code: "invalid-memory" });
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
            throw Object.assign(new Error("Expected memory revision must be a non-negative integer."), { code: "invalid-revision" });
        }
        return enqueue(identity.storageKey, async () => {
            const db = await openDatabase();
            return new Promise((resolve, reject) => {
                const tx = db.transaction("conversationMemories", "readwrite");
                const store = tx.objectStore("conversationMemories");
                let committed = null, failure = null;
                const getRequest = store.get(identity.storageKey);
                getRequest.onsuccess = () => {
                    const current = getRequest.result || null;
                    if (current && !validEnvelope(current, identity)) {
                        failure = Object.assign(new Error("Existing memory record is corrupt and will not be overwritten."), { code: "corrupt-record" });
                        tx.abort();
                        return;
                    }
                    const revision = current?.revision || 0;
                    if (revision !== expectedRevision) {
                        failure = Object.assign(new Error("Conversation memory revision conflict."), {
                            code: "revision-conflict", currentRevision: revision
                        });
                        tx.abort();
                        return;
                    }
                    committed = {
                        storageKey: identity.storageKey, scopeKey: identity.scopeKey,
                        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
                        chatId: identity.chatId, branchId: identity.branchId,
                        schemaVersion: 1, revision: revision + 1,
                        memory: structuredClone(memory), updatedAt: now()
                    };
                    store.put(committed);
                };
                getRequest.onerror = () => { failure = getRequest.error; };
                tx.oncomplete = () => resolve(structuredClone(committed));
                tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Conversation memory write aborted."));
            });
        });
    }

    return Object.freeze({ openDatabase, read, write });
}
