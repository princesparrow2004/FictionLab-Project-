const DATABASE_NAME = "FictionLabBlueprints";
const DATABASE_VERSION = 2;
const BLUEPRINT_STORE = "blueprints";
const STATE_STORE = "playthroughStates";
const KEY_PREFIX = "ptstate:v1:";

function encodeKeyPart(value) {
    const bytes = new TextEncoder().encode(String(value));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function resolvePlaythroughIdentity(context = {}) {
    let chatId = context.chatId ?? context.chatMetadata?.chatId;
    if ((chatId === null || chatId === undefined || String(chatId).trim() === "") && typeof context.getCurrentChatId === "function") {
        try { chatId = context.getCurrentChatId(); } catch { /* identity remains unavailable */ }
    }
    if (chatId === null || chatId === undefined || String(chatId).trim() === "") {
        return { valid: false, error: "SillyTavern did not provide a stable chat ID." };
    }
    let scopeKind, scopeId;
    if (context.groupId !== null && context.groupId !== undefined && String(context.groupId).trim()) {
        scopeKind = "group";
        scopeId = String(context.groupId);
    } else {
        scopeKind = "character";
        const character = context.characters?.[context.characterId];
        scopeId = character?.avatar || context.characterAvatar || null;
        if (typeof scopeId !== "string" || !scopeId.trim()) {
            return { valid: false, error: "A stable character avatar identifier is unavailable for this chat." };
        }
    }
    const normalizedChatId = String(chatId);
    const normalizedScopeId = String(scopeId);
    const scopeKey = scopeKind + ":" + encodeKeyPart(normalizedScopeId);
    return {
        valid: true, scopeKind, scopeId: normalizedScopeId, chatId: normalizedChatId, scopeKey,
        storageKey: KEY_PREFIX + scopeKind + ":" + encodeKeyPart(normalizedScopeId) + ":" + encodeKeyPart(normalizedChatId)
    };
}


function isValidRecordEnvelope(record, identity) {
    return Boolean(record && typeof record === "object" && !Array.isArray(record) &&
        record.storageKey === identity.storageKey && record.scopeKey === identity.scopeKey &&
        record.scopeKind === identity.scopeKind && record.scopeId === identity.scopeId &&
        record.chatId === identity.chatId && record.schemaVersion === 1 &&
        typeof record.blueprintId === "string" && record.blueprintId.length > 0 &&
        Number.isSafeInteger(record.revision) && record.revision > 0 &&
        Number.isSafeInteger(record.generation) && record.generation >= 0 &&
        record.state && typeof record.state === "object" && !Array.isArray(record.state) &&
        record.state.schemaVersion === 1 && record.state.chatId === identity.chatId &&
        record.state.blueprintId === record.blueprintId &&
        Array.isArray(record.rawRecovery) && typeof record.updatedAt === "string");
}

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
    });
}

export function createPlaythroughStateStore(options = {}) {
    const indexedDb = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    const queues = new Map();
    let databasePromise;

    function openDatabase() {
        if (!indexedDb) return Promise.reject(Object.assign(new Error("IndexedDB is unavailable."), { code: "unavailable" }));
        if (!databasePromise) {
            databasePromise = new Promise((resolve, reject) => {
                let request, wasBlocked = false;
                try { request = indexedDb.open(DATABASE_NAME, DATABASE_VERSION); }
                catch (error) { reject(error); return; }
                request.onupgradeneeded = event => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(BLUEPRINT_STORE)) db.createObjectStore(BLUEPRINT_STORE);
                    if (!db.objectStoreNames.contains(STATE_STORE)) {
                        const store = db.createObjectStore(STATE_STORE, { keyPath: "storageKey" });
                        store.createIndex("byScope", "scopeKey", { unique: false });
                        store.createIndex("byBlueprint", "blueprintId", { unique: false });
                        store.createIndex("byUpdatedAt", "updatedAt", { unique: false });
                    } else {
                        const store = request.transaction.objectStore(STATE_STORE);
                        if (!store.indexNames.contains("byScope")) store.createIndex("byScope", "scopeKey", { unique: false });
                        if (!store.indexNames.contains("byBlueprint")) store.createIndex("byBlueprint", "blueprintId", { unique: false });
                        if (!store.indexNames.contains("byUpdatedAt")) store.createIndex("byUpdatedAt", "updatedAt", { unique: false });
                    }
                };
                request.onblocked = () => {
                    wasBlocked = true;
                    reject(Object.assign(new Error("IndexedDB upgrade is blocked by another open connection."), { code: "blocked" }));
                };
                request.onerror = () => reject(request.error || new Error("Could not open FictionLab storage."));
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

    async function read(identity) {
        if (!identity?.valid) return { status: "identity-unavailable", record: null, error: identity?.error || "Chat identity unavailable." };
        try {
            const db = await openDatabase();
            const tx = db.transaction(STATE_STORE, "readonly");
            const completed = new Promise((resolve, reject) => {
                tx.oncomplete = resolve;
                tx.onabort = tx.onerror = () => reject(tx.error || new Error("IndexedDB read transaction failed."));
            });
            const resultPromise = requestResult(tx.objectStore(STATE_STORE).get(identity.storageKey));
            const [result] = await Promise.all([resultPromise, completed]);
            if (!result) return { status: "missing", record: null };
            if (!isValidRecordEnvelope(result, identity)) {
                return { status: "corrupt", record: null, raw: result, error: "Stored playthrough record failed identity or envelope validation." };
            }
            return { status: "valid", record: result };
        } catch (error) {
            return { status: error?.code || "unavailable", record: null, error: error?.message || String(error) };
        }
    }

    function enqueue(key, operation) {
        const previous = queues.get(key) || Promise.resolve();
        const current = previous.catch(() => {}).then(operation);
        queues.set(key, current);
        current.finally(() => { if (queues.get(key) === current) queues.delete(key); }).catch(() => {});
        return current;
    }

    async function write(identity, proposal) {
        if (!identity?.valid) throw Object.assign(new Error(identity?.error || "Chat identity unavailable."), { code: "identity-unavailable" });
        if (!proposal || !proposal.state || typeof proposal.state !== "object" || Array.isArray(proposal.state) ||
            proposal.state.schemaVersion !== 1 || String(proposal.state.chatId) !== identity.chatId ||
            String(proposal.state.blueprintId) !== String(proposal.blueprintId) ||
            !Number.isSafeInteger(proposal.expectedRevision) || proposal.expectedRevision < 0 ||
            !Number.isSafeInteger(proposal.expectedGeneration) || proposal.expectedGeneration < 0) {
            throw Object.assign(new Error("Refusing to write an invalid schema-v1 state proposal or revision token."), { code: "invalid-proposal" });
        }
        return enqueue(identity.storageKey, async () => {
            const db = await openDatabase();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(STATE_STORE, "readwrite");
                const store = tx.objectStore(STATE_STORE);
                let committed = null, conflict = null;
                const getRequest = store.get(identity.storageKey);
                getRequest.onsuccess = () => {
                    const current = getRequest.result || null;
                    if (current && !isValidRecordEnvelope(current, identity)) {
                        conflict = Object.assign(new Error("Existing playthrough record is corrupt and will not be overwritten."), { code: "corrupt-record" });
                        tx.abort();
                        return;
                    }
                    const revision = current?.revision || 0;
                    const generation = current?.generation || 0;
                    if (revision !== proposal.expectedRevision || generation !== proposal.expectedGeneration) {
                        conflict = Object.assign(new Error("Playthrough state revision conflict; reload before retrying."), { code: "revision-conflict", currentRevision: revision, currentGeneration: generation });
                        tx.abort();
                        return;
                    }
                    committed = {
                        storageKey: identity.storageKey, scopeKey: identity.scopeKey, scopeKind: identity.scopeKind,
                        scopeId: identity.scopeId, chatId: identity.chatId,
                        blueprintId: String(proposal.blueprintId), schemaVersion: 1,
                        revision: revision + 1,
                        generation: proposal.incrementGeneration ? generation + 1 : generation,
                        state: structuredClone(proposal.state),
                        rawRecovery: proposal.rawRecovery ?? current?.rawRecovery ?? [],
                        updatedAt: now()
                    };
                    store.put(committed);
                };
                getRequest.onerror = () => { conflict = getRequest.error; };
                tx.oncomplete = () => resolve(structuredClone(committed));
                tx.onabort = tx.onerror = () => reject(conflict || tx.error || new Error("IndexedDB state write aborted."));
            });
        });
    }

    return Object.freeze({ openDatabase, read, write, resolveIdentity: resolvePlaythroughIdentity });
}
