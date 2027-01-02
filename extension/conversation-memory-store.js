import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";
import {
    applyMemoryErasureLedger, createEmptyConversationMemory, eraseMemoryClaims, validateConversationMemory
} from "./conversation-memory.js";
import { reconcileKnowledgePlane, resolveKnowledgeAcquisitionReferences, validateKnowledgePlane } from "./conversation-memory-knowledge.js";
import {
    dialogueEntryKey, dialoguePublicationDelta, quarantineDialogueEntries, verifyDialoguePublication
} from "./conversation-memory-dialogue.js";

// Only the module-owned singleton below is eligible to serve retrieval's
// authoritative ledger. Factory-created stores (including stores backed by
// caller-injected IndexedDB) remain useful for isolated workflows and tests,
// but never acquire production authority.
let productionConversationMemoryStore = null;
const PRODUCTION_STORE_INSTANCES = new WeakSet();

/**
 * Retrieval authority is deliberately not a factory option. This module owns
 * one lazy store over the platform's global IndexedDB; only that exact
 * module-created instance is admitted by the private WeakSet. Public factory
 * instances may use injected IndexedDB for other workflows and tests, but
 * cannot be passed to retrieval as an authority proof.
 */
function getProductionConversationMemoryStore() {
    if (productionConversationMemoryStore && PRODUCTION_STORE_INSTANCES.has(productionConversationMemoryStore)) {
        return productionConversationMemoryStore;
    }
    const platformIndexedDB = globalThis.indexedDB;
    if (!platformIndexedDB || typeof platformIndexedDB.open !== "function") return null;
    const store = createConversationMemoryStore({ indexedDB: platformIndexedDB });
    PRODUCTION_STORE_INSTANCES.add(store);
    productionConversationMemoryStore = store;
    return store;
}

export async function readAuthoritativeErasureLedger(identity) {
    const store = getProductionConversationMemoryStore();
    if (!store || !PRODUCTION_STORE_INSTANCES.has(store)) {
        return { status: "unavailable", record: null, error: "Platform IndexedDB is unavailable." };
    }
    return store.readLedger(identity);
}

// Key-sorted deep canonicalization. Ledger equality must not depend on
// property insertion order, so an out-of-order but semantically identical
// ledger is "stable" rather than falsely "inconsistent".
function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

export async function verifyAuthoritativeErasureLedgerRevision(identity, expectedLedger) {
    const expectedRevision = expectedLedger?.revision;
    if (!expectedLedger || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        return { status: "invalid-revision", revision: null };
    }
    const store = getProductionConversationMemoryStore();
    if (!store || !PRODUCTION_STORE_INSTANCES.has(store)) {
        return { status: "unavailable", revision: null };
    }
    const current = await store.readLedger(identity);
    if (!current || !["valid", "missing"].includes(current.status) ||
        !Number.isSafeInteger(current.record?.revision) || current.record.revision < expectedRevision) {
        return { status: "unavailable", revision: current?.record?.revision ?? null };
    }
    if (current.record.revision > expectedRevision) {
        return { status: "advanced", revision: current.record.revision };
    }
    // Equal revisions must identify equal canonical ledger state. This also
    // fails closed if an out-of-contract writer mutates tombstones without
    // advancing the revision.
    if (canonical(current.record) !== canonical(expectedLedger)) {
        return { status: "inconsistent", revision: current.record.revision };
    }
    return { status: "stable", revision: current.record.revision };
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

function identityFields(identity) {
    return {
        storageKey: identity.storageKey, scopeKey: identity.scopeKey,
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        chatId: identity.chatId, branchId: identity.branchId
    };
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

function emptyLedger(identity) {
    return { ...identityFields(identity), schemaVersion: 1, revision: 0, tombstones: [], updatedAt: null };
}

function validLedger(record, identity) {
    return Boolean(record && typeof record === "object" && record.storageKey === identity.storageKey &&
        record.scopeKey === identity.scopeKey && record.scopeKind === identity.scopeKind &&
        record.scopeId === identity.scopeId && record.chatId === identity.chatId &&
        record.branchId === identity.branchId && record.schemaVersion === 1 &&
        Number.isSafeInteger(record.revision) && record.revision > 0 &&
        Array.isArray(record.tombstones) && record.tombstones.every(item =>
            item && typeof item.claimHash === "string" && item.claimHash &&
            Array.isArray(item.sourceHashes) && item.sourceHashes.every(hash => typeof hash === "string") &&
            (item.evidenceHashes === undefined || (Array.isArray(item.evidenceHashes) && item.evidenceHashes.every(hash => typeof hash === "string")))));
}

function validLedgerSnapshot(record, identity) {
    return Boolean(record && typeof record === "object" && record.storageKey === identity.storageKey &&
        record.scopeKey === identity.scopeKey && record.scopeKind === identity.scopeKind &&
        record.scopeId === identity.scopeId && record.chatId === identity.chatId &&
        record.branchId === identity.branchId && record.schemaVersion === 1 &&
        Number.isSafeInteger(record.revision) && record.revision >= 0 &&
        Array.isArray(record.tombstones) && record.tombstones.every(item =>
            item && typeof item.claimHash === "string" && item.claimHash &&
            Array.isArray(item.sourceHashes) && item.sourceHashes.every(hash => typeof hash === "string") &&
            (item.evidenceHashes === undefined || (Array.isArray(item.evidenceHashes) && item.evidenceHashes.every(hash => typeof hash === "string")))));
}

function validBackup(record, identity) {
    return Boolean(record && typeof record === "object" && record.storageKey === identity.storageKey &&
        record.scopeKey === identity.scopeKey && record.scopeKind === identity.scopeKind &&
        record.scopeId === identity.scopeId && record.chatId === identity.chatId &&
        record.branchId === identity.branchId && record.schemaVersion === 1 &&
        typeof record.backupId === "string" && Number.isSafeInteger(record.revision) &&
        record.revision > 0 && validateConversationMemory(record.memory, identity).valid &&
        validLedgerSnapshot(record.ledger, identity));
}

function mergeTombstones(identity, ledgers, revision, now) {
    const merged = new Map();
    for (const ledger of ledgers) {
        for (const item of ledger?.tombstones || []) {
            if (!item || typeof item.claimHash !== "string" || !item.claimHash) continue;
            const current = merged.get(item.claimHash) || { claimHash: item.claimHash, sourceHashes: [] };
            current.sourceHashes = [...new Set([...current.sourceHashes, ...(item.sourceHashes || [])])];
            current.evidenceHashes = [...new Set([...(current.evidenceHashes || []), ...(item.evidenceHashes || [])])];
            if (item.knowledgeScope !== undefined) current.knowledgeScope = item.knowledgeScope;
            merged.set(item.claimHash, current);
        }
    }
    return {
        ...identityFields(identity), schemaVersion: 1, revision,
        tombstones: [...merged.values()], updatedAt: now()
    };
}

function transactionDone(tx) {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed."));
    });
}

function createId() {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    return "flb-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

export function createConversationMemoryStore(options = {}) {
    const indexedDb = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    const maxBackups = Number.isSafeInteger(options.maxBackups) ? Math.max(1, options.maxBackups) : 10;
    // The canonical host-source provider is fixed at construction by the composition
    // root. Callers of write()/writeFromJob()/restoreBackup() cannot supply or replace
    // the evidence used to admit new dialogue into durable storage.
    const getCanonicalSources = typeof options.getCanonicalSources === "function" ? options.getCanonicalSources : null;
    const queues = new Map();
    let databasePromise;
    // In-memory read cache (max 8 entries, LRU) for read(identity). Cached
    // entries store the fully validated + erasure-filtered snapshot keyed by
    // the scalar revision/updatedAt fields of the memory and ledger records.
    // Mutating writers (write, eraseClaims, restoreBackup) invalidate it.
    const READ_CACHE_MAX = 8;
    const readCache = new Map();

    function ledgerHashOf(ledgerRecord) {
        try {
            let hash = 0;
            const text = JSON.stringify(ledgerRecord || {});
            for (let i = 0; i < text.length; i++) {
                hash = ((hash << 5) - hash) + text.charCodeAt(i);
                hash |= 0;
            }
            return hash.toString(36);
        } catch {
            return "null";
        }
    }

    function readCacheKey(identity, memoryRecord, ledgerRecord) {
        return [
            identity.storageKey,
            Number.isSafeInteger(memoryRecord?.revision) ? String(memoryRecord.revision) : "null",
            typeof memoryRecord?.updatedAt === "string" ? memoryRecord.updatedAt : "null",
            Number.isSafeInteger(ledgerRecord?.revision) ? String(ledgerRecord.revision) : "0",
            ledgerHashOf(ledgerRecord)
        ].join("|");
    }

    function readCacheGet(identity, memoryRecord, ledgerRecord) {
        const key = readCacheKey(identity, memoryRecord, ledgerRecord);
        const entry = readCache.get(key);
        if (!entry) return null;
        // Confirm every cache-validating field still matches the snapshot.
        if (entry.storageKey !== identity.storageKey ||
            entry.memoryRevision !== (Number.isSafeInteger(memoryRecord?.revision) ? memoryRecord.revision : null) ||
            entry.memoryUpdatedAt !== (typeof memoryRecord?.updatedAt === "string" ? memoryRecord.updatedAt : null) ||
            entry.ledgerRevision !== (Number.isSafeInteger(ledgerRecord?.revision) ? ledgerRecord.revision : null) ||
            entry.ledgerUpdatedAt !== (typeof ledgerRecord?.updatedAt === "string" ? ledgerRecord.updatedAt : null)) {
            readCache.delete(key);
            return null;
        }
        // Refresh LRU order.
        readCache.delete(key);
        readCache.set(key, entry);
        return entry;
    }

    function readCacheSet(identity, memoryRecord, ledgerRecord, record, filteredByLedger) {
        const key = readCacheKey(identity, memoryRecord, ledgerRecord);
        if (readCache.has(key)) {
            readCache.delete(key);
        } else if (readCache.size >= READ_CACHE_MAX) {
            const firstKey = readCache.keys().next().value;
            if (firstKey !== undefined) readCache.delete(firstKey);
        }
        readCache.set(key, {
            storageKey: identity.storageKey,
            memoryRevision: Number.isSafeInteger(memoryRecord?.revision) ? memoryRecord.revision : null,
            memoryUpdatedAt: typeof memoryRecord?.updatedAt === "string" ? memoryRecord.updatedAt : null,
            ledgerRevision: Number.isSafeInteger(ledgerRecord?.revision) ? ledgerRecord.revision : null,
            ledgerUpdatedAt: typeof ledgerRecord?.updatedAt === "string" ? ledgerRecord.updatedAt : null,
            record, filteredByLedger
        });
    }

    function readCacheInvalidate() {
        readCache.clear();
    }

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

    async function readRawMemory(identity) {
        const db = await openDatabase();
        const tx = db.transaction("conversationMemories", "readonly");
        const done = transactionDone(tx);
        const [record] = await Promise.all([requestResult(tx.objectStore("conversationMemories").get(identity.storageKey)), done]);
        return record && validEnvelope(record, identity) ? record : null;
    }

    async function verifyDialogueAdditions(identity, memory, committedMemory) {
        const delta = dialoguePublicationDelta(memory?.dialoguePlane, committedMemory?.dialoguePlane);
        if (!delta.length) return { status: "verified", added: [], rejectedEntryIds: [], verifiedKeys: new Set() };
        let canonicalSources = null;
        if (getCanonicalSources) {
            try { canonicalSources = await getCanonicalSources(identity); } catch { canonicalSources = null; }
        }
        return verifyDialoguePublication({
            identity, plane: memory.dialoguePlane, baselinePlane: committedMemory?.dialoguePlane || null, canonicalSources
        });
    }

    function unverifiedDialogue(memory, committedMemory, verifiedKeys) {
        return dialoguePublicationDelta(memory?.dialoguePlane, committedMemory?.dialoguePlane)
            .filter(item => !verifiedKeys.has(dialogueEntryKey(item)));
    }

    async function verifyRestoredKnowledge(identity, memory) {
        const plane = memory?.knowledgePlane;
        // Backups predating the knowledge plane remain supported. A present plane,
        // including an empty one, must be checked against the live canonical chat.
        if (plane === undefined || plane === null) return { status: "not-present", sources: null };
        const hasRecords = Array.isArray(plane.observations) && plane.observations.length ||
            Array.isArray(plane.disclosures) && plane.disclosures.length ||
            Array.isArray(plane.transitions) && plane.transitions.length;
        if (!hasRecords) {
            const emptyValidation = validateKnowledgePlane(plane, memory.claims || [], identity);
            if (!emptyValidation.valid) {
                throw Object.assign(new Error("Restored empty character-knowledge plane is structurally invalid."), {
                    code: "knowledge-source-unverified"
                });
            }
            return { status: "empty", sources: null, plane };
        }
        if (!getCanonicalSources) {
            throw Object.assign(new Error("Cannot restore character knowledge without the canonical chat source."), {
                code: "knowledge-source-unavailable"
            });
        }
        let sources;
        try { sources = await getCanonicalSources(identity); } catch {
            sources = null;
        }
        if (!Array.isArray(sources)) {
            throw Object.assign(new Error("Cannot restore character knowledge because the canonical chat source is unavailable."), {
                code: "knowledge-source-unavailable"
            });
        }
        const reconciled = reconcileKnowledgePlane(plane, memory.claims || [], sources, identity);
        if (reconciled.invalid || reconciled.removedObservationIds.length ||
            reconciled.removedDisclosureIds.length || reconciled.removedTransitionIds.length) {
            throw Object.assign(new Error("Restored character knowledge contains stale or invalid canonical evidence."), {
                code: "knowledge-source-unverified"
            });
        }
        const observations = reconciled.plane.observations;
        const disclosures = reconciled.plane.disclosures;
        const acquisitionCandidates = reconciled.plane.transitions.map(transition => {
            const acquired = transition.acquisition?.kind === "observation"
                ? observations.find(record => record.id === transition.acquisition.recordId)
                : disclosures.find(record => record.id === transition.acquisition?.recordId);
            if (!acquired) return transition;
            return { ...transition, acquisitionDescriptor: {
                kind: transition.acquisition.kind, claimId: transition.claimId,
                characterId: transition.characterId, supportGroups: acquired.supportGroups
            }};
        });
        const acquisition = resolveKnowledgeAcquisitionReferences(observations, disclosures, acquisitionCandidates);
        if (!acquisition.valid || acquisition.transitions.length !== reconciled.plane.transitions.length ||
            acquisition.transitions.some((transition, index) =>
                transition.id !== reconciled.plane.transitions[index].id ||
                transition.acquisition.kind !== reconciled.plane.transitions[index].acquisition.kind ||
                transition.acquisition.recordId !== reconciled.plane.transitions[index].acquisition.recordId)) {
            throw Object.assign(new Error("Restored character knowledge contains an invalid acquisition reference or chronology."), {
                code: "knowledge-acquisition-unverified"
            });
        }
        const ownedRanges = sources.filter(source => typeof source.text === "string" && source.text.length > 0)
            .map(source => ({
                messageId: source.messageId, chatId: identity.chatId, branchId: identity.branchId,
                sourceHash: source.sourceHash, start: 0, end: source.text.length
            }));
        const checked = validateKnowledgePlane(reconciled.plane, memory.claims || [], identity, sources, ownedRanges);
        if (!checked.valid) {
            throw Object.assign(new Error("Restored character knowledge failed canonical evidence validation."), {
                code: "knowledge-source-unverified"
            });
        }
        return { status: "verified", sources, plane: reconciled.plane };
    }

    function sameCanonicalSources(left, right) {
        return Array.isArray(left) && Array.isArray(right) && JSON.stringify(left) === JSON.stringify(right);
    }

    function dialogueError(verification) {
        const code = verification.status === "source-unavailable" ? "dialogue-source-unavailable" : "dialogue-source-unverified";
        return Object.assign(new Error(code === "dialogue-source-unavailable"
            ? "Refusing dialogue that cannot be verified: canonical host source is unavailable."
            : "Refusing dialogue that does not match the canonical host source."), {
            code, rejectedEntryIds: verification.rejectedEntryIds
        });
    }

    async function readLedger(identity) {
        if (!identity?.valid) return { status: "identity-unavailable", record: null, error: identity?.error };
        try {
            const db = await openDatabase();
            const tx = db.transaction("memoryErasureLedger", "readonly");
            const done = transactionDone(tx);
            const recordPromise = requestResult(tx.objectStore("memoryErasureLedger").get(identity.storageKey));
            const [record] = await Promise.all([recordPromise, done]);
            if (!record) return { status: "missing", record: emptyLedger(identity) };
            if (!validLedger(record, identity)) return { status: "corrupt", record: null, error: "Memory erasure ledger failed identity or schema validation." };
            return { status: "valid", record };
        } catch (error) {
            return { status: error?.code || "unavailable", record: null, error: error?.message || String(error) };
        }
    }

    async function read(identity) {
        if (!identity?.valid) return { status: "identity-unavailable", record: null, error: identity?.error || "Chat identity unavailable." };
        try {
            const db = await openDatabase();
            const tx = db.transaction(["conversationMemories", "memoryErasureLedger"], "readonly");
            const done = transactionDone(tx);
            const memoryPromise = requestResult(tx.objectStore("conversationMemories").get(identity.storageKey));
            const ledgerPromise = requestResult(tx.objectStore("memoryErasureLedger").get(identity.storageKey));
            const [record, ledgerRecord] = await Promise.all([memoryPromise, ledgerPromise, done]);
            if (ledgerRecord && !validLedger(ledgerRecord, identity)) {
                return { status: "corrupt-ledger", record: null, error: "Memory erasure ledger is corrupt." };
            }
            if (!record) return { status: "missing", record: null };
            // Cache lookup: bypass expensive validateConversationMemory() +
            // applyMemoryErasureLedger() when the scalar snapshot fields match a
            // previously validated entry. Always return a clone so callers cannot
            // mutate cached state.
            const cached = readCacheGet(identity, record, ledgerRecord);
            if (cached) {
                return { status: "valid", record: structuredClone(cached.record),
                    filteredByLedger: Boolean(cached.filteredByLedger) };
            }
            if (!validEnvelope(record, identity)) {
                return { status: "corrupt", record: null, raw: record, error: "Stored conversation memory failed schema or identity validation." };
            }
            const ledger = ledgerRecord || emptyLedger(identity);
            const filteredMemory = await applyMemoryErasureLedger(record.memory, ledger);
            const result = { ...record, memory: filteredMemory };
            readCacheSet(identity, record, ledgerRecord, result,
                filteredMemory.claims.length !== record.memory.claims.length);
            return {
                status: "valid",
                record: structuredClone(result),
                filteredByLedger: filteredMemory.claims.length !== record.memory.claims.length
            };
        } catch (error) {
            return { status: error?.code || "unavailable", record: null, error: error?.message || String(error) };
        }
    }

    async function listBackups(identity) {
        if (!identity?.valid) return { status: "identity-unavailable", backups: [], error: identity?.error };
        try {
            const db = await openDatabase();
            const tx = db.transaction("conversationMemoryBackups", "readonly");
            const done = transactionDone(tx);
            const request = tx.objectStore("conversationMemoryBackups").index("byStorageKey").getAll(identity.storageKey);
            const [records] = await Promise.all([requestResult(request), done]);
            if (records.some(record => !validBackup(record, identity))) {
                return { status: "corrupt", backups: [], error: "One or more memory backups failed identity or schema validation." };
            }
            const ledgerRead = await readLedger(identity);
            if (!["valid", "missing"].includes(ledgerRead.status)) {
                return { status: "corrupt-ledger", backups: [], error: ledgerRead.error };
            }
            const filtered = await Promise.all(records.map(async record => {
                const ledger = mergeTombstones(identity, [ledgerRead.record, record.ledger],
                    Math.max(ledgerRead.record.revision, record.ledger.revision), now);
                return { ...record, memory: await applyMemoryErasureLedger(record.memory, ledger), ledger };
            }));
            return { status: "valid", backups: filtered.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))) };
        } catch (error) {
            return { status: error?.code || "unavailable", backups: [], error: error?.message || String(error) };
        }
    }

    async function readBackup(identity, backupId) {
        const db = await openDatabase();
        const tx = db.transaction("conversationMemoryBackups", "readonly");
        const done = transactionDone(tx);
        const request = tx.objectStore("conversationMemoryBackups").get(backupId);
        const [record] = await Promise.all([requestResult(request), done]);
        if (!record) return { status: "missing", record: null };
        if (!validBackup(record, identity)) return { status: "corrupt-or-foreign", record: null };
        return { status: "valid", record };
    }

    async function write(identity, memory, expectedRevision, jobLease = null) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        if (jobLease !== null && (!jobLease || typeof jobLease.jobId !== "string" || typeof jobLease.leaseToken !== "string" || !jobLease.leaseToken)) {
            throw Object.assign(new Error("A valid generation-job lease is required."), { code: "invalid-job-lease" });
        }
        const validation = validateConversationMemory(memory, identity);
        if (!validation.valid) throw Object.assign(new Error("Refusing invalid conversation memory: " + validation.errors.join("; ")), { code: "invalid-memory" });
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
            throw Object.assign(new Error("Expected memory revision must be a non-negative integer."), { code: "invalid-revision" });
        }
        return enqueue(identity.storageKey, async () => {
            readCacheInvalidate();
            const ledgerRead = await readLedger(identity);
            if (!["valid", "missing"].includes(ledgerRead.status)) {
                throw Object.assign(new Error(ledgerRead.error || "Memory erasure ledger unavailable."), { code: ledgerRead.status });
            }
            if (jobLease && Number.isSafeInteger(jobLease.expectedLedgerRevision) &&
                ledgerRead.record.revision !== jobLease.expectedLedgerRevision) {
                throw Object.assign(new Error("Erasure ledger changed during extraction."), { code: "erasure-ledger-conflict" });
            }
            const filteredMemory = await applyMemoryErasureLedger(memory, ledgerRead.record);
            if (jobLease && typeof memory.sourceFingerprint === "string" && memory.sourceFingerprint !== jobLease.sourceFingerprint) {
                throw Object.assign(new Error("Memory source fingerprint does not match the generation job."), { code: "stale-job-lease" });
            }
            const baseline = await readRawMemory(identity);
            const dialogue = await verifyDialogueAdditions(identity, filteredMemory, baseline?.memory);
            if (dialogue.status !== "verified") throw dialogueError(dialogue);
            const db = await openDatabase();
            return new Promise((resolve, reject) => {
                const stores = ["conversationMemories", "memoryErasureLedger", ...(jobLease ? ["conversationMemoryJobs"] : [])];
                const tx = db.transaction(stores, "readwrite");
                const memoryStore = tx.objectStore("conversationMemories");
                const ledgerStore = tx.objectStore("memoryErasureLedger");
                const jobStore = jobLease ? tx.objectStore("conversationMemoryJobs") : null;
                let memoryRecord, ledgerRecord, jobRecord, received = 0, committed = null, failure = null;
                const abort = error => { failure = error; try { tx.abort(); } catch { reject(error); } };
                const check = () => {
                    if (++received !== (jobLease ? 3 : 2)) return;
                    if (memoryRecord && !validEnvelope(memoryRecord, identity)) {
                        abort(Object.assign(new Error("Existing memory record is corrupt and will not be overwritten."), { code: "corrupt-record" }));
                        return;
                    }
                    if (ledgerRecord && !validLedger(ledgerRecord, identity)) {
                        abort(Object.assign(new Error("Existing erasure ledger is corrupt and will not be overwritten."), { code: "corrupt-ledger" }));
                        return;
                    }
                    const revision = memoryRecord?.revision || 0;
                    const ledgerRevision = ledgerRecord?.revision || 0;
                    if (revision !== expectedRevision) {
                        abort(Object.assign(new Error("Conversation memory revision conflict."), { code: "revision-conflict", currentRevision: revision }));
                        return;
                    }
                    if (ledgerRevision !== ledgerRead.record.revision) {
                        abort(Object.assign(new Error("Erasure ledger changed during memory write."), { code: "erasure-ledger-conflict" }));
                        return;
                    }
                    if (jobLease) {
                        const currentTime = Date.parse(now());
                        if (!jobRecord || jobRecord.storageKey !== identity.storageKey || jobRecord.scopeKey !== identity.scopeKey ||
                            jobRecord.scopeKind !== identity.scopeKind || jobRecord.scopeId !== identity.scopeId ||
                            jobRecord.chatId !== identity.chatId || jobRecord.branchId !== identity.branchId || jobRecord.status !== "running" ||
                            jobRecord.jobId !== jobLease.jobId || jobRecord.leaseToken !== jobLease.leaseToken ||
                            !Number.isFinite(Date.parse(jobRecord.leaseUntil)) || Date.parse(jobRecord.leaseUntil) <= currentTime ||
                            jobRecord.sourceFingerprint !== jobLease.sourceFingerprint ||
                            memory.sourceFingerprint !== jobRecord.sourceFingerprint) {
                            abort(Object.assign(new Error("Generation job lease is stale, cancelled, expired, or mismatched."), { code: "stale-job-lease" }));
                            return;
                        }
                    }
                    const unverified = unverifiedDialogue(filteredMemory, memoryRecord?.memory, dialogue.verifiedKeys);
                    if (unverified.length) {
                        abort(dialogueError({ status: "unverified", rejectedEntryIds: unverified.map(item => item.entryId) }));
                        return;
                    }
                    committed = {
                        ...identityFields(identity), schemaVersion: 1, revision: revision + 1,
                        memory: structuredClone(filteredMemory), updatedAt: now()
                    };
                    memoryStore.put(committed);
                    if (jobLease) {
                        jobRecord = { ...jobRecord, status: "completed", leaseToken: null, leaseUntil: null,
                            leaseOwner: null, lastErrorCode: null, completedAt: now(), updatedAt: now() };
                        jobStore.put(jobRecord);
                    }
                };
                const memoryRequest = memoryStore.get(identity.storageKey);
                const ledgerRequest = ledgerStore.get(identity.storageKey);
                const jobRequest = jobLease ? jobStore.get(jobLease.jobId) : null;
                memoryRequest.onsuccess = () => { memoryRecord = memoryRequest.result || null; check(); };
                ledgerRequest.onsuccess = () => { ledgerRecord = ledgerRequest.result || null; check(); };
                if (jobRequest) jobRequest.onsuccess = () => { jobRecord = jobRequest.result || null; check(); };
                memoryRequest.onerror = ledgerRequest.onerror = event => abort(event.target?.error || new Error("Memory write read failed."));
                if (jobRequest) jobRequest.onerror = event => abort(event.target?.error || new Error("Generation job lease read failed."));
                tx.oncomplete = () => resolve(structuredClone(committed));
                tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Conversation memory write aborted."));
            });
        });
    }

    async function createBackup(identity) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        return enqueue(identity.storageKey, async () => {
            const [memoryRead, ledgerRead, backupsRead] = await Promise.all([read(identity), readLedger(identity), listBackups(identity)]);
            if (memoryRead.status !== "valid") throw Object.assign(new Error(memoryRead.error || "No valid memory to back up."), { code: memoryRead.status });
            if (!["valid", "missing"].includes(ledgerRead.status) || backupsRead.status !== "valid") {
                throw Object.assign(new Error(ledgerRead.error || backupsRead.error || "Memory backup source is unavailable."), { code: "backup-source-invalid" });
            }
            const backupId = createId();
            const backup = {
                ...identityFields(identity), backupId, schemaVersion: 1, revision: 1,
                memory: structuredClone(memoryRead.record.memory),
                ledger: structuredClone(ledgerRead.record),
                createdAt: now(), updatedAt: now()
            };
            const db = await openDatabase();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(["conversationMemories", "memoryErasureLedger", "conversationMemoryBackups"], "readwrite");
                const memoryStore = tx.objectStore("conversationMemories");
                const ledgerStore = tx.objectStore("memoryErasureLedger");
                const backupStore = tx.objectStore("conversationMemoryBackups");
                let currentMemory, currentLedger, currentBackups, received = 0, failure = null, result = null;
                const abort = error => { failure = error; try { tx.abort(); } catch { reject(error); } };
                const check = () => {
                    if (++received !== 3) return;
                    if (!validEnvelope(currentMemory, identity) || currentMemory.revision !== memoryRead.record.revision) {
                        abort(Object.assign(new Error("Memory changed while creating backup."), { code: "revision-conflict" }));
                        return;
                    }
                    const ledgerRevision = currentLedger?.revision || 0;
                    if (ledgerRevision !== ledgerRead.record.revision) {
                        abort(Object.assign(new Error("Erasure ledger changed while creating backup."), { code: "erasure-ledger-conflict" }));
                        return;
                    }
                    if (currentBackups.some(item => !validBackup(item, identity))) {
                        abort(Object.assign(new Error("Existing backup is corrupt."), { code: "corrupt-backup" }));
                        return;
                    }
                    const ordered = [...currentBackups, backup].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
                    const keep = new Set(ordered.slice(0, maxBackups).map(item => item.backupId));
                    for (const item of currentBackups) if (!keep.has(item.backupId)) backupStore.delete(item.backupId);
                    backupStore.put(backup);
                    result = { backupId, revision: backup.revision, retained: Math.min(ordered.length, maxBackups) };
                };
                const a = memoryStore.get(identity.storageKey);
                const b = ledgerStore.get(identity.storageKey);
                const c = backupStore.index("byStorageKey").getAll(identity.storageKey);
                a.onsuccess = () => { currentMemory = a.result; check(); };
                b.onsuccess = () => { currentLedger = b.result || null; check(); };
                c.onsuccess = () => { currentBackups = c.result || []; check(); };
                a.onerror = b.onerror = c.onerror = event => abort(event.target?.error || new Error("Backup snapshot read failed."));
                tx.oncomplete = () => resolve(result);
                tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Backup transaction aborted."));
            });
        });
    }

    async function eraseClaims(identity, claimIds) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        return enqueue(identity.storageKey, async () => {
            readCacheInvalidate();
            const [memoryRead, ledgerRead, backupsRead] = await Promise.all([read(identity), readLedger(identity), listBackups(identity)]);
            if (!["valid", "missing"].includes(memoryRead.status) ||
                !["valid", "missing"].includes(ledgerRead.status) || backupsRead.status !== "valid") {
                throw Object.assign(new Error(memoryRead.error || ledgerRead.error || backupsRead.error || "Cannot safely erase memory."), { code: "erase-source-invalid" });
            }
            const baseMemory = memoryRead.status === "valid" ? memoryRead.record.memory : createEmptyConversationMemory(identity);
            const erasedCurrent = await eraseMemoryClaims(baseMemory, claimIds, { now });
            const backupChanges = [];
            const newTombstones = [...erasedCurrent.tombstones];
            for (const backup of backupsRead.backups) {
                const filtered = await applyMemoryErasureLedger(backup.memory, ledgerRead.record);
                const erasedBackup = await eraseMemoryClaims(filtered, claimIds, { now });
                newTombstones.push(...erasedBackup.tombstones);
                backupChanges.push({ backup, memory: erasedBackup.memory });
            }
            const uniqueLedger = mergeTombstones(identity, [ledgerRead.record, ...backupsRead.backups.map(item => item.ledger), { tombstones: newTombstones }], Math.max(ledgerRead.record.revision, ...backupsRead.backups.map(item => item.ledger.revision)) + 1, now);
            const ledgerChanged = JSON.stringify(uniqueLedger.tombstones) !== JSON.stringify(ledgerRead.record.tombstones);
            if (newTombstones.length === 0 && !ledgerChanged) return { status: "nothing-to-erase", erased: 0 };
            const finalMemory = await applyMemoryErasureLedger(erasedCurrent.memory, uniqueLedger);
            const finalBackups = await Promise.all(backupChanges.map(async item => ({
                ...item.backup,
                memory: await applyMemoryErasureLedger(item.memory, uniqueLedger),
                ledger: uniqueLedger,
                revision: item.backup.revision + 1,
                updatedAt: now()
            })));
            const db = await openDatabase();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(["conversationMemories", "memoryErasureLedger", "conversationMemoryBackups"], "readwrite");
                const memoryStore = tx.objectStore("conversationMemories");
                const ledgerStore = tx.objectStore("memoryErasureLedger");
                const backupStore = tx.objectStore("conversationMemoryBackups");
                let currentMemory, currentLedger, currentBackups, received = 0, failure = null, result = null;
                const abort = error => { failure = error; try { tx.abort(); } catch { reject(error); } };
                const check = () => {
                    if (++received !== 3) return;
                    const memoryRevision = currentMemory?.revision || 0;
                    const ledgerRevision = currentLedger?.revision || 0;
                    if (memoryRevision !== (memoryRead.record?.revision || 0) || ledgerRevision !== ledgerRead.record.revision) {
                        abort(Object.assign(new Error("Memory or erasure ledger changed during erase."), { code: "revision-conflict" }));
                        return;
                    }
                    if (currentBackups.length !== backupsRead.backups.length ||
                        currentBackups.some(item => !backupsRead.backups.some(old => old.backupId === item.backupId && old.revision === item.revision))) {
                        abort(Object.assign(new Error("Backup set changed during erase."), { code: "backup-conflict" }));
                        return;
                    }
                    if (dialoguePublicationDelta(finalMemory.dialoguePlane, currentMemory?.memory?.dialoguePlane).length) {
                        abort(Object.assign(new Error("Erasure may only remove dialogue."), { code: "dialogue-source-unverified" }));
                        return;
                    }
                    const memoryEnvelope = {
                        ...identityFields(identity), schemaVersion: 1, revision: memoryRevision + 1,
                        memory: structuredClone(finalMemory), updatedAt: now()
                    };
                    const ledgerEnvelope = uniqueLedger;
                    memoryStore.put(memoryEnvelope);
                    ledgerStore.put(ledgerEnvelope);
                    for (const backup of finalBackups) backupStore.put(backup);
                    result = { status: "erased", erased: new Set(newTombstones.map(item => item.claimHash)).size, memoryRevision: memoryEnvelope.revision, ledgerRevision: ledgerEnvelope.revision, backupsScrubbed: finalBackups.length };
                };
                const a = memoryStore.get(identity.storageKey);
                const b = ledgerStore.get(identity.storageKey);
                const c = backupStore.index("byStorageKey").getAll(identity.storageKey);
                a.onsuccess = () => { currentMemory = a.result || null; check(); };
                b.onsuccess = () => { currentLedger = b.result || null; check(); };
                c.onsuccess = () => { currentBackups = c.result || []; check(); };
                a.onerror = b.onerror = c.onerror = event => abort(event.target?.error || new Error("Erase transaction read failed."));
                tx.oncomplete = () => resolve(result);
                tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Memory erase transaction aborted."));
            });
        });
    }

    async function restoreBackup(identity, backupId) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        return enqueue(identity.storageKey, async () => {
            readCacheInvalidate();
            const [backupRead, memoryRead, ledgerRead] = await Promise.all([
                readBackup(identity, backupId), read(identity), readLedger(identity)
            ]);
            if (backupRead.status !== "valid") throw Object.assign(new Error("Backup is missing, corrupt, or belongs to another chat."), { code: "invalid-backup" });
            if (!["valid", "missing"].includes(memoryRead.status) || !["valid", "missing"].includes(ledgerRead.status)) {
                throw Object.assign(new Error(memoryRead.error || ledgerRead.error || "Current memory state is unavailable."), { code: "restore-source-invalid" });
            }
            const backup = backupRead.record;
            const ledger = mergeTombstones(identity, [ledgerRead.record, backup.ledger], Math.max(ledgerRead.record.revision, backup.ledger.revision) + 1, now);
            let restoredMemory = await applyMemoryErasureLedger(backup.memory, ledger);
            // Knowledge is not admitted on structural validity or the backup's historical
            // fingerprint alone. Reconcile every surviving record against the live canonical
            // chat before opening the durable replacement transaction.
            const knowledge = await verifyRestoredKnowledge(identity, restoredMemory);
            if (knowledge.status === "verified") {
                restoredMemory = { ...restoredMemory, knowledgePlane: knowledge.plane };
            }
            // Restore republishes historical dialogue: anything not already committed must be
            // re-derived from the current canonical source. Unverifiable entries (and their
            // whole groups) are quarantined: they stay in the backup record but not live memory.
            const dialogue = await verifyDialogueAdditions(identity, restoredMemory, memoryRead.record?.memory);
            if (dialogue.rejectedEntryIds.length) {
                restoredMemory = { ...restoredMemory,
                    dialoguePlane: quarantineDialogueEntries(restoredMemory.dialoguePlane, dialogue.rejectedEntryIds) };
            }
            const restoredValidation = validateConversationMemory(restoredMemory, identity);
            if (!restoredValidation.valid) {
                throw Object.assign(new Error("Restored memory failed validation: " + restoredValidation.errors.join("; ")), { code: "invalid-backup" });
            }
            const db = await openDatabase();
            // Recollect after database initialization and immediately before the commit
            // transaction. This fences ordinary source/branch changes during preflight;
            // IndexedDB then independently fences memory, ledger and backup revisions.
            if (knowledge.status === "verified") {
                let latestSources = null;
                try { latestSources = await getCanonicalSources(identity); } catch { latestSources = null; }
                if (!sameCanonicalSources(knowledge.sources, latestSources)) {
                    throw Object.assign(new Error("Canonical chat source changed during memory restore."), {
                        code: "knowledge-source-changed"
                    });
                }
            }
            return new Promise((resolve, reject) => {
                const tx = db.transaction(["conversationMemories", "memoryErasureLedger", "conversationMemoryBackups"], "readwrite");
                const memoryStore = tx.objectStore("conversationMemories");
                const ledgerStore = tx.objectStore("memoryErasureLedger");
                const backupStore = tx.objectStore("conversationMemoryBackups");
                let currentMemory, currentLedger, currentBackup, received = 0, failure = null, result = null;
                const abort = error => { failure = error; try { tx.abort(); } catch { reject(error); } };
                const check = () => {
                    if (++received !== 3) return;
                    if ((currentMemory?.revision || 0) !== (memoryRead.record?.revision || 0) ||
                        (currentLedger?.revision || 0) !== ledgerRead.record.revision ||
                        !validBackup(currentBackup, identity) || currentBackup.revision !== backup.revision) {
                        abort(Object.assign(new Error("Memory, ledger, or backup changed during restore."), { code: "revision-conflict" }));
                        return;
                    }
                    const unverified = unverifiedDialogue(restoredMemory, currentMemory?.memory, dialogue.verifiedKeys);
                    if (unverified.length) {
                        abort(dialogueError({ status: "unverified", rejectedEntryIds: unverified.map(item => item.entryId) }));
                        return;
                    }
                    const memoryEnvelope = {
                        ...identityFields(identity), schemaVersion: 1,
                        revision: (currentMemory?.revision || 0) + 1,
                        memory: structuredClone(restoredMemory), updatedAt: now()
                    };
                    memoryStore.put(memoryEnvelope);
                    ledgerStore.put(ledger);
                    result = { status: "restored", revision: memoryEnvelope.revision, filteredClaims: backup.memory.claims.length - restoredMemory.claims.length,
                        quarantinedDialogueEntryIds: [...dialogue.rejectedEntryIds] };
                };
                const a = memoryStore.get(identity.storageKey);
                const b = ledgerStore.get(identity.storageKey);
                const c = backupStore.get(backupId);
                a.onsuccess = () => { currentMemory = a.result || null; check(); };
                b.onsuccess = () => { currentLedger = b.result || null; check(); };
                c.onsuccess = () => { currentBackup = c.result || null; check(); };
                a.onerror = b.onerror = c.onerror = event => abort(event.target?.error || new Error("Restore transaction read failed."));
                tx.oncomplete = () => resolve(result);
                tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Memory restore transaction aborted."));
            });
        });
    }

    const writeFromJob = (identity, memory, expectedRevision, lease) => write(identity, memory, expectedRevision, lease);

    return Object.freeze({
        openDatabase, read, readLedger, write, writeFromJob, listBackups, createBackup, eraseClaims, restoreBackup
    });
}
