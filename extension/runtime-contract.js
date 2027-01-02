import { createInitialState } from "./lore-engine.js";
import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";
import { getBlueprintIdentity } from "./playthrough-state.js";
import { resolvePlaythroughIdentity } from "./playthrough-store.js";
import { getScenarioLockStore } from "./scenario-lock-store.js";
import { readChatState, persistChatState, loadChatState, invalidateChatState, replaceChatState, createChatSnapshot, restoreChatSnapshot, resetChatState } from "./playthrough-runtime.js";

const BLUEPRINT_PREFIX = "functionlab.blueprints.v2:";

/**
 * Return the stable chat ID for the given host context. This is a lightweight
 * extraction used as a dictionary key; it does not validate character/group
 * scope (that is done by resolvePlaythroughIdentity before any state write).
 * Returns an empty string when no chat ID is available.
 */
export function getChatKey(context = {}) {
    let value = context.chatId ?? context.chatMetadata?.chatId;
    if ((value === null || value === undefined || String(value).trim() === "") && typeof context.getCurrentChatId === "function") {
        try { value = context.getCurrentChatId(); } catch { /* identity remains unavailable */ }
    }
    if ((value === null || value === undefined || String(value).trim() === "") && context.currentChatId !== undefined) {
        value = context.currentChatId;
    }
    if ((value === null || value === undefined || String(value).trim() === "") && context.chat_id !== undefined) {
        value = context.chat_id;
    }
    return value === null || value === undefined ? "" : String(value).trim();
}

export function migrateChatState() {
    // Chat-ID changes are not proof of a branch/duplicate relationship. Migration is
    // performed only by loadChatState after validating the current host identity.
    return false;
}

export { readChatState, persistChatState, loadChatState, invalidateChatState, replaceChatState, createChatSnapshot, restoreChatSnapshot, resetChatState };

const volatileStorageAdapters = new WeakSet();
const isVolatileStorage = storage => Boolean(storage && (typeof storage === "object" || typeof storage === "function") && volatileStorageAdapters.has(storage));

function createMemoryAdapter() {
    const values = new Map();
    return {
        async setItem(key, value) { values.set(key, value); return value; },
        async removeItem(key) { values.delete(key); },
        async getItem(key) { return values.has(key) ? values.get(key) : null; },
        async keys() { return [...values.keys()]; }
    };
}

function createIndexedDbAdapter(indexedDb = globalThis.indexedDB) {
    if (!indexedDb) return null;
    let databasePromise;
    const open = () => databasePromise ||= new Promise((resolve, reject) => {
        let wasBlocked = false;
        const request = indexedDb.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION);
        request.onupgradeneeded = () => ensureFictionLabDatabaseSchema(request.result, request.transaction);
        request.onsuccess = () => {
            const db = request.result;
            if (wasBlocked) { db.close(); return; }
            db.onversionchange = () => { db.close(); databasePromise = null; };
            resolve(db);
        };
        request.onerror = () => { databasePromise = null; reject(request.error || new Error("IndexedDB open failed")); };
        request.onblocked = () => {
            wasBlocked = true; databasePromise = null;
            reject(Object.assign(new Error("IndexedDB upgrade is blocked."), { code: "blocked" }));
        };
    });
    const transact = async (mode, operation) => {
        const db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("blueprints", mode);
            const store = tx.objectStore("blueprints");
            let request;
            try { request = operation(store); } catch (error) { reject(error); return; }
            tx.oncomplete = () => resolve(request?.result ?? null);
            tx.onerror = () => reject(tx.error || request?.error || new Error("IndexedDB transaction failed"));
            tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        });
    };
    return {
        setItem: (key, value) => transact("readwrite", store => store.put(value, key)),
        removeItem: key => transact("readwrite", store => store.delete(key)),
        getItem: key => transact("readonly", store => store.get(key)),
        keys: async () => {
            const db = await open();
            return new Promise((resolve, reject) => {
                const tx = db.transaction("blueprints", "readonly");
                const request = tx.objectStore("blueprints").getAllKeys();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = () => reject(request.error || new Error("Could not enumerate saved scenario storage."));
            });
        }
    };
}

/** Enumerate only complete, hash-verified saved scenario blueprints. */
export async function listSavedScenarioBlueprints(context, storage = createBlueprintStorage()) {
    if (!context) throw new Error("An active chat context is required to list saved scenarios.");
    if (typeof storage?.keys !== "function") return [];
    const keys = await storage.keys();
    const candidates = (Array.isArray(keys) ? keys : [])
        .filter(key => typeof key === "string" && key.startsWith(BLUEPRINT_PREFIX))
        .map(key => {
            const suffix = key.slice(BLUEPRINT_PREFIX.length);
            const split = suffix.lastIndexOf(":");
            if (split < 1) return null;
            const encodedId = suffix.slice(0, split), contentHash = suffix.slice(split + 1);
            if (!/^[a-f0-9]{64}$/i.test(contentHash)) return null;
            try { return { key, blueprintId: decodeURIComponent(encodedId), contentHash }; } catch { return null; }
        }).filter(Boolean);
    const unique = new Map();
    for (const item of candidates) {
        if (unique.has(item.key)) continue;
        const raw = await storage.getItem(item.key);
        if (!raw) continue;
        let source;
        try { source = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { continue; }
        if (!source || !Array.isArray(source.lorePieces) ||
            String(source.id ?? source.displayName ?? "") !== item.blueprintId ||
            await sha256Hex(JSON.stringify(source)) !== item.contentHash) continue;
        const lock = await getScenarioLockStore({ volatileStorage: isVolatileStorage(storage), volatileKey: storage })
            .verify(context, item.blueprintId);
        unique.set(item.key, { blueprintId: item.blueprintId, contentHash: item.contentHash,
            displayName: String(source.displayName ?? source.name ?? item.blueprintId), recordCount: source.lorePieces.length,
            lockedElsewhere: !lock.ok, lock: lock.lock, source });
    }
    return [...unique.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Delete one saved blueprint and its derived/raw records after explicit user confirmation. */
export async function deleteSavedScenarioBlueprint(context, blueprintId, contentHash, storage = createBlueprintStorage(), options = {}) {
    if (options.confirmed !== true) throw new Error("Deleting a saved scenario requires explicit confirmation.");
    const id = String(blueprintId || ""), hash = String(contentHash || "");
    if (!id || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error("A valid saved scenario identity is required.");
    const base = blueprintKey(id, hash);
    if (typeof storage?.keys !== "function") throw new Error("This storage adapter cannot safely enumerate scenario records.");
    const lockStore = getScenarioLockStore({ volatileStorage: isVolatileStorage(storage), volatileKey: storage });
    const status = await lockStore.verify(context, id);
    let rebind = null, claimed = null;
    const snapshot = new Map();
    // Locks are scenario-ID scoped, while saved blueprints are content-hash
    // versioned. Never disturb a lock that belongs to a different saved version.
    const lockCoversThisVersion = !status.lock || status.lock.contentHash === hash;
    try {
        if (lockCoversThisVersion && !status.ok) rebind = await lockStore.rebind(context, id, hash, status.lock);
        else if (lockCoversThisVersion) claimed = await lockStore.claim(context, id, hash);
        const keys = (await storage.keys()).filter(key => key === base || (typeof key === "string" && key.startsWith(base + ":")));
        if (!keys.includes(base)) throw new Error("Saved scenario blueprint was not found; no records were deleted.");
        for (const key of keys) snapshot.set(key, await storage.getItem(key));
        for (const key of keys) await storage.removeItem(key);
        if (rebind || claimed) {
            const released = await lockStore.release(context, id, rebind?.lock || claimed?.lock || null);
            if (!released) throw Object.assign(new Error("Scenario lock changed during deletion; saved records were restored."), { code: "scenario-lock-changed" });
        }
        return { deleted: true, removedRecords: keys.length, blueprintId: id };
    } catch (error) {
        const storageRollbackFailures = [];
        for (const [key, value] of snapshot) {
            try { await storage.setItem(key, value); }
            catch (rollbackError) { storageRollbackFailures.push({ key, message: rollbackError?.message || String(rollbackError) }); }
        }
        if (rebind) {
            try { await lockStore.restoreRebind(context, id, rebind.lock, rebind.previous); }
            catch (rollbackError) { throw Object.assign(new Error((error?.message || error) + " Lock rollback failed: " + (rollbackError?.message || rollbackError) +
                (storageRollbackFailures.length ? " Storage rollback failed for " + storageRollbackFailures.length + " record(s)." : "")), { cause: error, rollbackError, storageRollbackFailures }); }
        } else if (claimed?.created) {
            try { await lockStore.release(context, id); } catch {}
        }
        if (storageRollbackFailures.length) throw Object.assign(new Error((error?.message || error) + " Storage rollback failed for " + storageRollbackFailures.length + " record(s)."), { cause: error, storageRollbackFailures });
        throw error;
    }
}

export function createBlueprintStorage(options = {}) {
    if (options.adapter) { if (typeof options.adapter === "object" || typeof options.adapter === "function") volatileStorageAdapters.add(options.adapter); return options.adapter; }
    if (options.memoryOnly) { const adapter = createMemoryAdapter(); volatileStorageAdapters.add(adapter); return adapter; }
    const localforage = options.localforage;
    if (localforage) {
        const store = typeof localforage.createInstance === "function"
            ? localforage.createInstance({ name: "SillyTavern", storeName: "functionlab_blueprints" })
            : localforage;
        return store;
    }
    return createIndexedDbAdapter(options.indexedDB) || createMemoryAdapter();
}

export async function sha256Hex(value) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
    if (globalThis.crypto?.subtle?.digest) {
        const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
        return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const bitLength = bytes.length * 8, paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
    const data = new Uint8Array(paddedLength); data.set(bytes); data[bytes.length] = 0x80;
    const view = new DataView(data.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
    view.setUint32(paddedLength - 4, bitLength >>> 0, false);
    const rotr = (x,n) => (x >>> n) | (x << (32-n));
    for (let offset=0; offset<paddedLength; offset+=64) {
        const w = new Uint32Array(64);
        for(let i=0;i<16;i++) w[i]=view.getUint32(offset+i*4,false);
        for(let i=16;i<64;i++){const a=w[i-15],b=w[i-2],s0=rotr(a,7)^rotr(a,18)^(a>>>3),s1=rotr(b,17)^rotr(b,19)^(b>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}
        let [a,b,c,d,e,f,g,h]=H;
        for(let i=0;i<64;i++){const S1=rotr(e,6)^rotr(e,11)^rotr(e,25),ch=(e&f)^(~e&g),t1=(h+S1+ch+K[i]+w[i])>>>0,S0=rotr(a,2)^rotr(a,13)^rotr(a,22),maj=(a&b)^(a&c)^(b&c),t2=(S0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
        H[0]=(H[0]+a)>>>0;H[1]=(H[1]+b)>>>0;H[2]=(H[2]+c)>>>0;H[3]=(H[3]+d)>>>0;H[4]=(H[4]+e)>>>0;H[5]=(H[5]+f)>>>0;H[6]=(H[6]+g)>>>0;H[7]=(H[7]+h)>>>0;
    }
    return H.map(x=>x.toString(16).padStart(8,"0")).join("");
}

function blueprintKey(id, hash) {
    return BLUEPRINT_PREFIX + encodeURIComponent(String(id)) + ":" + hash;
}

async function captureBlueprintStorageSnapshot(source, storage, options = {}) {
    const scenarioId = String(source?.id ?? source?.displayName ?? "");
    if (!scenarioId) throw new Error("Scenario blueprint must have a stable scenario ID.");
    const contentHash = await sha256Hex(JSON.stringify(source));
    const baseKey = blueprintKey(scenarioId, contentHash);
    const keys = [
        baseKey,
        baseKey + ":normalized-index:v1",
        baseKey + ":resolved-images:v1"
    ];
    if (typeof options.rawSourceText === "string") {
        const rawSourceHash = await sha256Hex(options.rawSourceText);
        keys.push(baseKey + ":raw-source:" + rawSourceHash);
    }
    const records = new Map();
    for (const key of keys) records.set(key, await storage.getItem?.(key));
    return records;
}

async function restoreBlueprintStorageSnapshot(storage, records) {
    const failures = [];
    if (!records) return failures;
    for (const [key, previous] of records) {
        try {
            if (previous === null || previous === undefined) await storage.removeItem?.(key);
            else await storage.setItem(key, previous);
        } catch (error) {
            failures.push({ key, message: error?.message || String(error) });
        }
    }
    return failures;
}

export function findDuplicateLoreIds(source) {
    if (!source || !Array.isArray(source.lorePieces)) return [];
    const seen = new Set(), duplicates = new Set();
    for (const piece of source.lorePieces) {
        const id = String(piece?.id ?? "").trim();
        if (!id) continue;
        if (seen.has(id)) duplicates.add(id);
        seen.add(id);
    }
    return [...duplicates];
}

export function assertUniqueLoreIds(source) {
    const duplicates = findDuplicateLoreIds(source);
    if (duplicates.length) throw new Error("Duplicate lore ID(s): " + duplicates.join(", "));
    return source;
}

export async function bindScenarioBlueprint(context, source, storage = createBlueprintStorage(), options = {}) {
    if (!context || !source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected an active chat context and a FictionLab scenario source.");
    }
    assertUniqueLoreIds(source);
    const scenarioId = String(source.id ?? source.displayName ?? "");
    if (!scenarioId) throw new Error("Scenario blueprint must have a stable scenario ID.");
    const wasDetached = context.chatMetadata?.functionlabScenarioDetached === true;
    const serialized = JSON.stringify(source);
    const contentHash = await sha256Hex(serialized);
    const key = blueprintKey(scenarioId, contentHash);
    const rawSourceHash = typeof options.rawSourceText === "string" ? await sha256Hex(options.rawSourceText) : (typeof options.rawSourceHash === "string" ? options.rawSourceHash : null);
    const lockStore = getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage });
    // The atomic importer may already have performed a compare-and-swap rebind.
    // Do not re-claim and mutate its timestamp; rollback must retain the exact
    // ownership token returned by that CAS operation.
    const lockClaim = options.lockAlreadyClaimed === true
        ? { created: false, lock: null }
        : await lockStore.claim(context, scenarioId, contentHash);
    try {
        const existing = await storage.getItem(key);
        if (!existing) await storage.setItem(key, serialized);
        if (typeof options.rawSourceText === "string") await storage.setItem(key + ":raw-source:" + rawSourceHash, options.rawSourceText);
    } catch (error) {
        if (lockClaim.created) { try { await lockStore.release(context, scenarioId); } catch {} }
        throw new Error(`Failed to save scenario blueprint to browser storage: ${error?.message || error}. Please check browser storage availability and quota, then re-import the scenario.`);
    }
    try {
        let suppliedIndex = options.normalizedIndex || null;
        if (!suppliedIndex && typeof options.rawSourceText !== "string") {
            try { const previous = await storage.getItem(key + ":normalized-index:v1"); suppliedIndex = previous ? (typeof previous === "string" ? JSON.parse(previous) : previous) : null; } catch {}
            if (!suppliedIndex) { try { suppliedIndex = { resolvedImages: JSON.parse(await storage.getItem(key + ":resolved-images:v1") || "[]") }; } catch {} }
        }
        const normalizedIndex = buildNormalizedSearchIndex(source, options.rawSourceText, suppliedIndex, options.resolvedImages);
        await storage.setItem(key + ":normalized-index:v1", JSON.stringify(normalizedIndex));
        if (Array.isArray(normalizedIndex.resolvedImages) && normalizedIndex.resolvedImages.length) await storage.setItem(key + ":resolved-images:v1", JSON.stringify(normalizedIndex.resolvedImages));
    } catch (error) { console.warn("[FictionLab] Scenario loaded, but normalized search index could not be built or saved:", error); }
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const forceRebind = options.forceRebind === true;
    const expectedPreviousLock = options.expectedPreviousLock || null;
    // When a force rebind has been explicitly confirmed, validate the pre-switch
    // expectedPreviousLock snapshot against the binding being displaced so a
    // stale cross-chat rebind cannot silently overwrite it. The confirmation
    // dialog error itself is raised by importScenarioPackage() before the bind,
    // so the baseline import path is unchanged here.
    if (forceRebind && expectedPreviousLock && previousBinding &&
        previousBinding.blueprintId && previousBinding.blueprintId !== scenarioId &&
        (expectedPreviousLock.blueprintId !== previousBinding.blueprintId ||
         expectedPreviousLock.contentHash !== previousBinding.contentHash)) {
        throw new Error("Force-rebind confirmation is stale: the previous chat binding changed. Re-import the scenario.");
    }
    if (!wasDetached && metadata.functionlabScenarioDetached === true) {
        if (lockClaim.created) { try { await lockStore.release(context, scenarioId); } catch {} }
        throw new Error("Cannot bind scenario: this chat was detached while the import was pending.");
    }
    delete metadata.functionlabScenarioDetached;
    metadata.functionlabScenarioBinding = {
        chatId: getChatKey(context),
        characterId: context.characterId ?? null,
        characterAvatar: options.characterAvatar ?? context.characters?.[context.characterId]?.avatar ?? null,
        blueprintId: scenarioId,
        contentHash,
        ...(rawSourceHash ? { rawSourceHash } : {})
    };
    return metadata.functionlabScenarioBinding;
}


export const FICTIONLAB_RECORD_TYPES = Object.freeze(["rule","character","intimacy","location","faction","item","lore","secret","monster","starts","event"]);
export function getVisibleBlueprintRecords(source, playthroughState) {
    const discovered = new Set(playthroughState?.discoveredIds || []);
    return (Array.isArray(source?.lorePieces) ? source.lorePieces : []).filter(piece => piece?.hidden !== true || discovered.has(String(piece?.id)));
}

export async function detachScenarioFromChat(context, clearPrompts, options = {}) {
    if (!context) throw new Error("An active chat context is required to detach a scenario.");
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousDetached = metadata.functionlabScenarioDetached;
    delete metadata.functionlabScenarioBinding;
    metadata.functionlabScenarioDetached = true;
    if (typeof clearPrompts === "function") clearPrompts(context);
    try {
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        const lockStore = getScenarioLockStore(options);
        if (typeof lockStore.releaseAll === "function") await lockStore.releaseAll(context);
        else if (previousBinding?.blueprintId) await lockStore.release(context, previousBinding.blueprintId);
    } catch (error) {
        if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
        if (previousDetached === undefined) delete metadata.functionlabScenarioDetached; else metadata.functionlabScenarioDetached = previousDetached;
        // Lock cleanup can fail after the detached metadata was already saved.
        // Persist the restored metadata mirror so memory and durable chat state
        // do not disagree about whether the scenario is attached.
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); }
        catch (rollbackError) {
            throw Object.assign(
                new Error("Scenario detachment failed and restoring the previous chat metadata could not be persisted: " + (rollbackError?.message || rollbackError)),
                { cause: error, rollbackError }
            );
        }
        throw error;
    }
    return metadata;
}

export async function bindScenarioBlueprintAtomically(context, source, storage, options = {}) {
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousState = metadata.functionlabPlaythroughState;
    const previousDetached = metadata.functionlabScenarioDetached;
    const previousRawHash = metadata.functionlabRawSourceHash;
    let storageSnapshot = null;
    let bindCompleted = false;
    try {
        storageSnapshot = await captureBlueprintStorageSnapshot(source, storage, options);
        const binding = await bindScenarioBlueprint(context, source, storage, options);
        bindCompleted = true;
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        // If requested, initialize per-chat playthrough state within the same
        // transaction so a state-store failure cannot leave a committed binding
        // without durable per-chat state.
        if (options.initializeState !== false && source && Array.isArray(source.lorePieces)) {
            const { loadChatState } = await import("./playthrough-runtime.js");
            const stateLoad = await loadChatState(context, source, { allowBlueprintReplacement: true, store: options.stateStore });
            if (!stateLoad.state || stateLoad.status === "storage-unavailable-readonly") {
                throw new Error("Per-chat playthrough state could not be safely persisted: " + (stateLoad.error || stateLoad.status));
            }
        }
        if (previousBinding?.blueprintId && previousBinding.blueprintId !== binding.blueprintId) {
            try { await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).release(context, previousBinding.blueprintId); }
            catch (error) { console.warn("[FictionLab] Superseded scenario lock cleanup failed:", error); }
        }
        return binding;
    } catch (error) {
        const attemptedScenarioId = String(source?.id ?? source?.displayName ?? "");
        if (bindCompleted && attemptedScenarioId && previousBinding?.blueprintId !== attemptedScenarioId) {
            try { await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).release(context, attemptedScenarioId); } catch {}
        }
        const rollbackFailures = await restoreBlueprintStorageSnapshot(storage, storageSnapshot);
        // Restore in-memory metadata mirrors to their pre-import values.
        const detachedDuringImport = context.chatMetadata?.functionlabScenarioDetached === true;
        if (detachedDuringImport) {
            delete metadata.functionlabScenarioBinding;
            metadata.functionlabScenarioDetached = true;
        } else {
            if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
            if (previousDetached === undefined) delete metadata.functionlabScenarioDetached; else metadata.functionlabScenarioDetached = previousDetached;
        }
        if (previousState === undefined) delete metadata.functionlabPlaythroughState; else metadata.functionlabPlaythroughState = previousState;
        if (previousRawHash === undefined) delete metadata.functionlabRawSourceHash; else metadata.functionlabRawSourceHash = previousRawHash;
        let metadataRollbackError = null;
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); }
        catch (rollbackError) { metadataRollbackError = { message: rollbackError?.message || String(rollbackError) }; }
        const wrappedError = Object.assign(
            new Error("Scenario re-import failed; the previous chat binding and playthrough state were preserved in memory: " + (error?.message || error) +
                (rollbackFailures.length ? " Storage rollback was incomplete (" + rollbackFailures.length + " record(s))." : "") +
                (metadataRollbackError ? " Durable metadata rollback failed: " + metadataRollbackError.message : "")),
            error?.code ? { code: error.code } : {},
            error?.lock ? { lock: error.lock } : {},
            rollbackFailures.length ? { rollbackFailures } : {},
            metadataRollbackError ? { metadataRollbackError } : {}
        );
        throw wrappedError;
    }
}

/**
 * Import a scenario atomically across identity validation, blueprint storage,
 * binding metadata and initial per-chat playthrough-state persistence.
 *
 * Fail-closed: identity and durable-state capability are validated before any
 * binding is published. If any later step fails, the previous binding, state,
 * detached marker and metadata are restored, and any newly-created blueprint
 * record is removed where safe.
 */
async function importScenarioAtomicallyUnlocked(context, source, storage, options = {}) {
    if (!context || !source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected an active chat context and a FictionLab scenario source with lorePieces.");
    }
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    // Fail closed if the chat is detached - a stale async import must not
    // republish a binding into a detached chat.
    if (metadata.functionlabScenarioDetached === true) {
        throw new Error("Cannot import scenario: this chat is detached from any scenario. Re-attach or start a new import.");
    }
    // Fail closed on identity before any write.
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) {
        throw new Error("Cannot import scenario: " + identity.error);
    }
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousState = metadata.functionlabPlaythroughState;
    const previousDetached = metadata.functionlabScenarioDetached;
    const previousRawHash = metadata.functionlabRawSourceHash;
    let storageSnapshot = null;
    let bindCompleted = false;
    let lockRebind = null;
    let lockRollbackError = null;
    const lockStore = getScenarioLockStore({ volatileStorage: isVolatileStorage(storage), volatileKey: storage });
    const assertImportTargetCurrent = () => {
        if (typeof options.assertCurrentContext === "function" && options.assertCurrentContext() !== true) {
            throw new Error("Scenario import target chat changed while the import was pending; the stale chat was not rebound.");
        }
    };
    try {
        assertImportTargetCurrent();
        const lockStatus = await lockStore.verify(context, String(source.id ?? source.displayName ?? ""));
        assertImportTargetCurrent();
        if (!lockStatus.ok) {
            if (options.forceRebind !== true) {
                throw Object.assign(new Error("Scenario is locked to another SillyTavern chat. Confirm a force-rebind before importing or opening it here."), { code: "scenario-locked", lock: lockStatus.lock });
            }
            if (options.expectedRebindOwner !== undefined && String(lockStatus.lock?.chatId ?? "") !== String(options.expectedRebindOwner)) {
                throw Object.assign(new Error("Scenario lock ownership changed during new-chat startup. The confirmed source chat no longer owns this scenario; no rebind was performed."), { code: "scenario-locked", lock: lockStatus.lock });
            }
            lockRebind = await lockStore.rebind(context, String(source.id ?? source.displayName ?? ""), await sha256Hex(JSON.stringify(source)), lockStatus.lock);
        }
        // Capture all records this bind may create or replace before the first write.
        storageSnapshot = await captureBlueprintStorageSnapshot(source, storage, options);
        // Snapshotting is asynchronous. Do not let bindScenarioBlueprint's
        // re-attach behaviour clear a detach that happened during preflight.
        if (context.chatMetadata?.functionlabScenarioDetached === true) {
            throw new Error("Cannot import scenario: this chat was detached while the import was being prepared.");
        }
        const binding = await bindScenarioBlueprint(context, source, storage, { ...options, lockAlreadyClaimed: Boolean(lockRebind) });
        bindCompleted = true;
        // Re-check detached after the async blueprint bind: a stale async
        // import must not republish into a chat that was detached while it
        // was paused.
        const metadata2 = context.chatMetadata || {};
        if (metadata2.functionlabScenarioDetached === true) {
            throw new Error("Cannot import scenario: this chat was detached while the import was pending.");
        }
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        const stateLoad = await loadChatState(context, source, { allowBlueprintReplacement: true, store: options.stateStore });
        assertImportTargetCurrent();
        if (!stateLoad.state || stateLoad.status === "storage-unavailable-readonly") {
            throw new Error("Per-chat playthrough state could not be safely persisted: " + (stateLoad.error || stateLoad.status));
        }
        if (previousBinding?.blueprintId && previousBinding.blueprintId !== binding.blueprintId) {
            try { await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).release(context, previousBinding.blueprintId); }
            catch (error) { console.warn("[FictionLab] Superseded scenario lock cleanup failed:", error); }
        }
        return { binding, state: stateLoad.state, status: stateLoad.status };
    } catch (error) {
        const attemptedScenarioId = String(source?.id ?? source?.displayName ?? "");
        if (lockRebind) {
            // rebind() returns the exact CAS rollback snapshot. Never silently
            // discard a failed restoration: callers must know ownership may need
            // manual recovery even though blueprint/state rollback still ran.
            try { await lockStore.restoreRebind(context, attemptedScenarioId, lockRebind.lock, lockRebind.previous); }
            catch (rollbackError) {
                lockRollbackError = { message: rollbackError?.message || String(rollbackError) };
                console.error("[FictionLab] Previous scenario lock could not be restored:", rollbackError);
            }
        } else if (bindCompleted && attemptedScenarioId && previousBinding?.blueprintId !== attemptedScenarioId) {
            try { await lockStore.release(context, attemptedScenarioId); } catch {}
        }
        // Restore every blueprint record touched by the attempted bind, including
        // raw-source and derived records, without deleting pre-existing data.
        const rollbackFailures = await restoreBlueprintStorageSnapshot(storage, storageSnapshot);
        const detachedDuringImport = context.chatMetadata?.functionlabScenarioDetached === true;
        if (detachedDuringImport) {
            delete metadata.functionlabScenarioBinding;
            metadata.functionlabScenarioDetached = true;
        } else {
            if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
            if (previousDetached === undefined) delete metadata.functionlabScenarioDetached; else metadata.functionlabScenarioDetached = previousDetached;
        }
        if (previousState === undefined) delete metadata.functionlabPlaythroughState; else metadata.functionlabPlaythroughState = previousState;
        if (previousRawHash === undefined) delete metadata.functionlabRawSourceHash; else metadata.functionlabRawSourceHash = previousRawHash;
        let metadataRollbackError = null;
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); }
        catch (rollbackError) { metadataRollbackError = { message: rollbackError?.message || String(rollbackError) }; }
        const wrappedError = Object.assign(
            new Error("Scenario import failed; the previous chat binding and playthrough state were preserved in memory: " + (error?.message || error) +
                (rollbackFailures.length ? " Storage rollback was incomplete (" + rollbackFailures.length + " record(s))." : "") +
                (metadataRollbackError ? " Durable metadata rollback failed: " + metadataRollbackError.message : "") +
                (lockRollbackError ? " Scenario lock rollback failed: " + lockRollbackError.message : "")),
            error?.code ? { code: error.code } : {},
            error?.lock ? { lock: error.lock } : {},
            rollbackFailures.length ? { rollbackFailures } : {},
            metadataRollbackError ? { metadataRollbackError } : {},
            lockRollbackError ? { lockRollbackError } : {}
        );
        throw wrappedError;
    }
}


const activeScenarioImports = new Map();

/**
 * Serialize scenario imports per validated playthrough identity. The scenario
 * lock prevents cross-chat ownership, while this queue prevents two concurrent
 * imports from the same chat from leaving multiple locks or mismatched state.
 */
export async function importScenarioAtomically(context, source, storage, options = {}) {
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) return importScenarioAtomicallyUnlocked(context, source, storage, options);
    const queueKey = identity.storageKey;
    const previous = activeScenarioImports.get(queueKey) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    activeScenarioImports.set(queueKey, tail);
    await previous.catch(() => {});
    try {
        return await importScenarioAtomicallyUnlocked(context, source, storage, options);
    } finally {
        release();
        if (activeScenarioImports.get(queueKey) === tail) activeScenarioImports.delete(queueKey);
    }
}

/**
 * Force-rebind-aware scenario import entry point. When a different scenario is
 * already bound to the active chat, importing another scenario requires an
 * explicit OK from the force-rebind confirmation dialog. Tapping OK preserves
 * forceRebind: true and the pre-switch expectedPreviousLock snapshot through
 * startNewChat() -> bindScenarioBlueprint() -> loadChatState() without throwing
 * the force-rebind confirmation error.
 */
export async function importScenarioPackage(context, source, storage, options = {}) {
    if (!context || !source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected an active chat context and a FictionLab scenario source with lorePieces.");
    }
    const { confirmForceRebind } = options;
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) throw new Error("Cannot import scenario: " + identity.error);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const scenarioId = String(source.id ?? source.displayName ?? "");
    const rebindingDifferent = Boolean(previousBinding && previousBinding.blueprintId &&
        previousBinding.blueprintId !== scenarioId);
    let forceRebind = options.forceRebind === true;
    let expectedPreviousLock = options.expectedPreviousLock || null;
    if (rebindingDifferent && !forceRebind) {
        let accepted = false;
        if (typeof confirmForceRebind === "function") {
            try { accepted = await confirmForceRebind(previousBinding, source) === true; } catch { accepted = false; }
        }
        if (!accepted) throw new Error("Confirm a force-rebind before importing or opening it here.");
        forceRebind = true;
    }
    if (forceRebind && !expectedPreviousLock && previousBinding) {
        expectedPreviousLock = {
            blueprintId: previousBinding.blueprintId,
            contentHash: previousBinding.contentHash,
            chatId: previousBinding.chatId || null,
            characterId: previousBinding.characterId || null,
            characterAvatar: previousBinding.characterAvatar || null,
            rawSourceHash: previousBinding.rawSourceHash || null
        };
    }
    return importScenarioAtomically(context, source, storage, {
        ...options, forceRebind, expectedPreviousLock
    });
}

export async function createScenarioBackup(rawSourceText, binding, playthroughState) {
    if (typeof rawSourceText !== "string") throw new Error("The original raw scenario source is unavailable; refusing to create an incomplete backup.");
    if (!binding?.blueprintId || !binding?.contentHash) throw new Error("This chat has no complete FictionLab scenario binding.");
    const rawSourceHash = await sha256Hex(rawSourceText);
    if (binding.rawSourceHash && binding.rawSourceHash !== rawSourceHash) throw new Error("Stored raw source hash does not match the active scenario binding.");
    const source = unwrapScenarioExport(rawSourceText);
    if (!source) throw new Error("Raw source does not contain a valid FictionLab scenario.");
    const sourceContentHash = await sha256Hex(JSON.stringify(source));
    if (sourceContentHash !== binding.contentHash) throw new Error("Raw source scenario does not match the active blueprint version.");
    const state = structuredClone(playthroughState || createInitialState(binding.chatId));
    return { format: "fictionlab-chat-backup", schemaVersion: 1, createdAt: new Date().toISOString(),
        rawSourceText, rawSourceHash, sourceContentHash, binding: structuredClone(binding), playthroughState: state,
        warnings: ["Raw source is preserved unchanged and may contain unrelated homepage packets captured in the original export."] };
}

export async function restoreScenarioBackup(context, backup, storage, options = {}) {
    if (!context || !backup || backup.format !== "fictionlab-chat-backup" || backup.schemaVersion !== 1) throw new Error("Unsupported FictionLab chat backup.");
    if (options.confirmed !== true) throw new Error("Restore requires explicit confirmation before overwriting the current chat state.");
    if (typeof backup.rawSourceText !== "string" || await sha256Hex(backup.rawSourceText) !== backup.rawSourceHash) throw new Error("Backup raw source hash verification failed.");
    const source = unwrapScenarioExport(backup.rawSourceText);
    if (!source || await sha256Hex(JSON.stringify(source)) !== backup.sourceContentHash) throw new Error("Backup scenario content hash verification failed.");
    assertUniqueLoreIds(source);
    if (String(source.id ?? source.displayName ?? "") !== String(backup.binding?.blueprintId) ||
        String(backup.binding?.contentHash) !== backup.sourceContentHash) throw new Error("Backup binding does not match its scenario payload.");
    const currentChatId = getChatKey(context);
    const nextState = structuredClone(backup.playthroughState);
    if (!nextState || nextState.schemaVersion !== 1 || !Array.isArray(nextState.discoveredIds) || !nextState.stateOverlay) throw new Error("Backup playthrough state is invalid.");
    const stateIdentity = getBlueprintIdentity(source);
    if (nextState.blueprintId != null && String(nextState.blueprintId) !== stateIdentity.blueprintId) throw new Error("Backup playthrough state belongs to a different blueprint.");
    if (nextState.sourceFingerprint != null && String(nextState.sourceFingerprint) !== stateIdentity.sourceFingerprint) throw new Error("Backup playthrough state belongs to a different source fingerprint.");
    nextState.blueprintId = stateIdentity.blueprintId;
    nextState.sourceFingerprint = stateIdentity.sourceFingerprint;
    if (nextState.currentStoryDate === "" || nextState.currentStoryDate === undefined) nextState.currentStoryDate = null;
    nextState.chatId = currentChatId;
    const nextBinding = { ...structuredClone(backup.binding), chatId: currentChatId,
        characterId: context.characterId ?? null, characterAvatar: context.characters?.[context.characterId]?.avatar ?? null,
        rawSourceHash: backup.rawSourceHash };
    const key = blueprintKey(nextBinding.blueprintId, nextBinding.contentHash);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousState = metadata.functionlabPlaythroughState;
    const previousDetached = metadata.functionlabScenarioDetached;
    let wroteBlueprint = false, wroteRaw = false, previousRaw = null, lockClaim = null;
    try {
        lockClaim = await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).claim(context, nextBinding.blueprintId, nextBinding.contentHash);
        const existing = await storage.getItem(key);
        if (existing && await sha256Hex(typeof existing === "string" ? existing : JSON.stringify(existing)) !== nextBinding.contentHash) throw new Error("An existing blueprint version conflicts with the backup.");
        if (!existing) { await storage.setItem(key, JSON.stringify(source)); wroteBlueprint = true; }
        previousRaw = await storage.getItem(key + ":raw-source:" + backup.rawSourceHash);
        await storage.setItem(key + ":raw-source:" + backup.rawSourceHash, backup.rawSourceText); wroteRaw = true;
        metadata.functionlabScenarioBinding = nextBinding;
        delete metadata.functionlabScenarioDetached;
        metadata.functionlabPlaythroughState = nextState;
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        await replaceChatState(context, source, nextState, { store: options.stateStore, rawRecovery: [{ key: "pre-restore-metadata", raw: previousState ?? null }] });
        if (previousBinding?.blueprintId && previousBinding.blueprintId !== nextBinding.blueprintId) {
            try {
                await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).release(context, previousBinding.blueprintId);
            } catch (cleanupError) {
                // The restore and new lock are already committed. A stale old lock
                // is safer than rolling metadata back while leaving durable state
                // replaced; report cleanup without undoing the successful restore.
                console.warn("[FictionLab] Superseded scenario lock cleanup failed after restore:", cleanupError);
            }
        }
        return { source, binding: nextBinding, state: nextState, chatId: currentChatId };
    } catch (error) {
        if (lockClaim?.created && previousBinding?.blueprintId !== nextBinding.blueprintId) {
            try { await getScenarioLockStore({ ...options, volatileStorage: isVolatileStorage(storage), volatileKey: storage }).release(context, nextBinding.blueprintId); } catch {}
        }
        if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
        if (previousState === undefined) delete metadata.functionlabPlaythroughState; else metadata.functionlabPlaythroughState = previousState;
        if (previousDetached === undefined) delete metadata.functionlabScenarioDetached; else metadata.functionlabScenarioDetached = previousDetached;
        try { if (wroteRaw) { if (previousRaw !== null && previousRaw !== undefined) await storage.setItem(key + ":raw-source:" + backup.rawSourceHash, previousRaw); else await storage.removeItem?.(key + ":raw-source:" + backup.rawSourceHash); } } catch {}
        try { if (wroteBlueprint) await storage.removeItem?.(key); } catch {}
        let metadataRollbackError = null;
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); }
        catch (rollbackError) { metadataRollbackError = { message: rollbackError?.message || String(rollbackError) }; }
        throw Object.assign(
            new Error("Restore failed atomically; the current chat binding and playthrough state were preserved in memory: " + (error?.message || error) +
                (metadataRollbackError ? " Durable metadata rollback failed: " + metadataRollbackError.message : "")),
            metadataRollbackError ? { metadataRollbackError } : {}
        );
    }
}

export async function resolveScenarioBlueprint(context, storage = createBlueprintStorage()) {
    if (!context) return { source: null, error: null };
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    if (metadata.functionlabScenarioDetached === true) return { source: null, error: null, detached: true };
    let binding = metadata.functionlabScenarioBinding;
    if (!binding) {
        const characterId = context.characterId;
        const initialChatKey = getChatKey(context);
        if (context.characters?.[characterId]?.shallow && typeof context.unshallowCharacter === "function") {
            try { await context.unshallowCharacter(characterId); } catch { /* card metadata may remain unavailable */ }
        }
        if (getChatKey(context) !== initialChatKey || context.characterId !== characterId || context.chatMetadata?.functionlabScenarioDetached === true) {
            return { source: null, error: null };
        }
        const liveMetadata = context.chatMetadata || (context.chatMetadata = {});
        const card = context.characters?.[characterId]?.data?.extensions?.fictionlab;
        const cardBlueprintId = card?.blueprintId ?? card?.scenarioId;
        if (cardBlueprintId && card?.contentHash) {
            binding = liveMetadata.functionlabScenarioBinding = {
                chatId: initialChatKey,
                characterId: characterId ?? null,
                characterAvatar: context.characters?.[characterId]?.avatar ?? null,
                blueprintId: String(cardBlueprintId), contentHash: String(card.contentHash),
                ...(typeof card.rawSourceHash === "string" ? { rawSourceHash: card.rawSourceHash } : {})
            };
        }
    }
    if (!binding) return { source: null, error: null };
    const activeCardBinding = context.characters?.[context.characterId]?.data?.extensions?.fictionlab;
    if (!binding.rawSourceHash && activeCardBinding?.blueprintId === binding.blueprintId && activeCardBinding?.contentHash === binding.contentHash && typeof activeCardBinding.rawSourceHash === "string") binding.rawSourceHash = activeCardBinding.rawSourceHash;
    const migrated = migrateChatState(context);
    if (migrated && typeof context.saveMetadata === "function") await context.saveMetadata();
    if (binding.chatId !== getChatKey(context)) return { source: null, error: null };
    if (binding.characterAvatar) {
        const activeAvatar = context.characters?.[context.characterId]?.avatar;
        if (activeAvatar && String(binding.characterAvatar) !== String(activeAvatar)) return { source: null, error: null };
    }
    try {
        const lock = await getScenarioLockStore({ volatileStorage: isVolatileStorage(storage), volatileKey: storage }).claim(context, binding.blueprintId, binding.contentHash);
        if (lock?.lock?.ownerKey && lock.lock.chatId !== getChatKey(context)) {
            return { source: null, error: "This scenario is locked to another chat. Open its owning chat or detach the scenario there first." };
        }
    } catch (error) {
        return { source: null, error: "FictionLab could not verify the persistent scenario lock: " + (error?.message || error) };
    }
    if (!binding.characterAvatar) {
        // Legacy bindings are chat-scoped. Character indexes are unstable when
        // SillyTavern inserts or reorders cards, so chatId is the authority.
        const activeAvatar = context.characters?.[context.characterId]?.avatar;
        if (activeAvatar) {
            binding.characterAvatar = activeAvatar;
            binding.characterId = context.characterId ?? null;
            if (typeof context.saveMetadata === "function") await context.saveMetadata();
        }
    }
    if (!binding.blueprintId || !binding.contentHash) {
        return { source: null, error: "This chat has an older FictionLab scenario binding. Please re-import this scenario." };
    }
    try {
        const raw = await storage.getItem(blueprintKey(binding.blueprintId, binding.contentHash));
        if (!raw) return { source: null, error: "FictionLab scenario data is missing from this browser's storage. Please re-import this scenario before generating; lore injection is disabled." };
        const source = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (!source || String(source.id ?? source.displayName ?? "") !== String(binding.blueprintId)) {
            return { source: null, error: "Stored FictionLab scenario data does not match this chat. Please re-import this scenario." };
        }
        await loadOrRebuildNormalizedSearchIndex(source, binding, storage);
        return { source, error: null };
    } catch (error) {
        return { source: null, error: `Could not load FictionLab scenario data: ${error?.message || error}. Please re-import this scenario; lore injection is disabled.` };
    }
}


/**
 * Accept a direct scenario source or common browser-export response wrappers.
 * The original scenario object is returned unchanged; wrapper metadata is not
 * merged into the blueprint.
 */
export function unwrapScenarioExport(payload, depth = 0, seen = new Set()) {
    if (typeof payload === "string") {
        try { payload = JSON.parse(payload); } catch { return null; }
    }
    if (!payload || typeof payload !== "object" || depth > 8 || seen.has(payload)) return null;
    seen.add(payload);
    if (Array.isArray(payload.lorePieces)) return payload;

    const candidates = [];
    if (Array.isArray(payload.apiPackets)) {
        const feedKeys = new Set(["featured", "trending", "popular", "customCarousels", "announcements"]);
        const containsFeedContainer = value => {
            if (!value || typeof value !== "object" || Array.isArray(value.lorePieces)) return false;
            return [...feedKeys].some(key => Object.hasOwn(value, key));
        };
        const directScenarioCandidates = [];
        for (const packet of payload.apiPackets) {
            if (!packet || typeof packet !== "object" || !packet.data || typeof packet.data !== "object") continue;
            const roots = [packet.data];
            if (packet.data.data && typeof packet.data.data === "object") roots.push(packet.data.data);
            for (const root of roots) {
                if (Array.isArray(root.lorePieces)) directScenarioCandidates.push(root);
                else if (!containsFeedContainer(root)) candidates.push(root);
            }
        }
        candidates.unshift(...directScenarioCandidates);
    }
    for (const key of ["data", "scenario", "source", "payload", "result", "response", "body"]) {
        if (payload[key] !== undefined) candidates.push(payload[key]);
    }
    if (Array.isArray(payload)) candidates.push(...payload);
    for (const candidate of candidates) {
        const unwrapped = unwrapScenarioExport(candidate, depth + 1, seen);
        if (unwrapped) return unwrapped;
    }
    return null;
}


function safePackagePath(value) {
    if (typeof value !== "string" || !value || value !== value.trim() || /[\x00-\x1f]/.test(value) ||
        value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\\")) return false;
    return value.split("/").every(segment => {
        let decoded = segment; try { decoded = decodeURIComponent(segment); } catch { return false; }
        return decoded && decoded === decoded.trim() && !/[\x00-\x1f]/.test(decoded) &&
            decoded !== "." && decoded !== ".." && !decoded.includes("/") && !decoded.includes("\\");
    });
}

export async function validateCanonicalPackage(manifest, suppliedFiles, options = {}) {
    const errors = [], warnings = [];
    const files = suppliedFiles instanceof Map ? suppliedFiles : new Map(Object.entries(suppliedFiles || {}));
    const declared = [...(manifest?.files?.assets || [])];
    if (!manifest?.files?.rawSource) errors.push("Manifest is missing files.rawSource.");
    if (!manifest?.files?.normalizedIndex) errors.push("Manifest is missing files.normalizedIndex.");
    if (!Array.isArray(manifest?.files?.assets)) errors.push("Manifest files.assets must be an array.");
    if (manifest?.files?.rawSource) {
        if (manifest.files.rawSource.path !== "raw/source.json") errors.push("manifest.files.rawSource.path must be raw/source.json.");
        declared.push(manifest.files.rawSource);
    }
    if (manifest?.files?.normalizedIndex) {
        if (manifest.files.normalizedIndex.path !== "normalized/index.json") errors.push("manifest.files.normalizedIndex.path must be normalized/index.json.");
        declared.push(manifest.files.normalizedIndex);
    }
    if (manifest?.packageSchemaVersion !== "1.0.0") errors.push("Unsupported canonical package schema version.");
    if (!manifest?.packageId || !manifest?.createdAt || !Number.isFinite(Date.parse(manifest.createdAt)) || manifest?.source?.platform !== "fictionlab") errors.push("Manifest identity, timestamp, or FictionLab source metadata is invalid.");
    const seenPaths = new Set();
    for (const record of declared) {
        const path = record?.path;
        if (!safePackagePath(path)) { errors.push("Unsafe package path: " + String(path)); continue; }
        const normalizedPath = decodeURIComponent(path);
        if (seenPaths.has(normalizedPath)) errors.push("Duplicate declared package path: " + path);
        seenPaths.add(normalizedPath);
        if (!Number.isInteger(record.sizeBytes) || record.sizeBytes < 0) errors.push("Invalid declared file size: " + path);
        if (typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(record.sha256)) errors.push("Missing or invalid SHA-256 checksum: " + path);
        const file = files.get(path);
        if (file === undefined) { errors.push("Declared package file is missing: " + path); continue; }
        let bytes;
        if (typeof file === "string") bytes = new TextEncoder().encode(file);
        else if (file instanceof Uint8Array) bytes = file;
        else if (file instanceof ArrayBuffer) bytes = new Uint8Array(file);
        else if (file && typeof file.arrayBuffer === "function") bytes = new Uint8Array(await file.arrayBuffer());
        else { errors.push("Unsupported package file value: " + path); continue; }
        if (Number(record.sizeBytes) !== bytes.byteLength) errors.push("Package file size mismatch: " + path);
        if (record.sha256 && String(record.sha256).toLowerCase() !== await sha256Hex(bytes)) errors.push("Package file SHA-256 mismatch: " + path);
    }
    const isOsJunkFile = path => String(path).split("/").some(part => part === "__MACOSX") || [".ds_store", "thumbs.db"].includes(String(path).split("/").pop().toLowerCase());
    for (const path of files.keys()) {
        let normalizedPath = path;
        try { normalizedPath = decodeURIComponent(path); } catch {}
        if (path !== "manifest.json" && !isOsJunkFile(path) && !seenPaths.has(normalizedPath)) errors.push("Unlisted package file: " + path);
    }
    let source = null, normalized = null;
    const rawRecord = manifest?.files?.rawSource;
    if (rawRecord && files.has(rawRecord.path)) {
        try {
            const rawText = typeof files.get(rawRecord.path) === "string" ? files.get(rawRecord.path) : new TextDecoder().decode(files.get(rawRecord.path));
            source = unwrapScenarioExport(JSON.parse(rawText));
            if (!source) errors.push("Canonical raw source must contain a FictionLab scenario or export envelope with lorePieces.");
        } catch { errors.push("raw/source.json is not valid JSON."); }
    }
    const indexRecord = manifest?.files?.normalizedIndex;
    if (indexRecord && files.has(indexRecord.path)) {
        try { normalized = JSON.parse(typeof files.get(indexRecord.path) === "string" ? files.get(indexRecord.path) : new TextDecoder().decode(files.get(indexRecord.path))); }
        catch { errors.push("normalized/index.json is not valid JSON."); }
    }
    if (source && !Array.isArray(source.lorePieces)) errors.push("Canonical raw source must contain lorePieces.");
    if (source?.lorePieces) {
        const duplicateIds = findDuplicateLoreIds(source);
        if (duplicateIds.length) errors.push("Duplicate lore ID(s): " + duplicateIds.join(", "));
    }
    if (source?.lorePieces) {
        const ids = new Set();
        for (const piece of source.lorePieces) {
            const id = String(piece?.id ?? "");
            if (!id) errors.push("Lore record has no stable ID.");
            if (piece && typeof piece.type !== "string") errors.push("Lore record has an invalid type: " + id);
            if (piece?.weight !== undefined && (!Number.isInteger(piece.weight) || piece.weight < 0)) errors.push("Lore record has an invalid weight: " + id);
            for (const flag of ["pinned", "hidden", "smartActivation", "isPlayable"]) if (piece?.[flag] !== undefined && typeof piece[flag] !== "boolean") errors.push("Lore record has an invalid " + flag + ": " + id);
            for (const flag of ["isSceneBackground", "isStartLocation"]) if (piece?.[flag] !== undefined && piece[flag] !== null && typeof piece[flag] !== "boolean") errors.push("Lore record has an invalid " + flag + ": " + id);
            if (piece?.linkedPieces !== undefined && piece.linkedPieces !== null && !Array.isArray(piece.linkedPieces)) errors.push("Lore record has invalid linkedPieces: " + id);
            if (piece?.triggers !== undefined && piece.triggers !== null && !Array.isArray(piece.triggers) && typeof piece.triggers !== "string") errors.push("Lore record has invalid triggers: " + id);
            ids.add(id);
        }
        for (const piece of source.lorePieces) for (const target of piece.linkedPieces || []) {
            const id = String(target && typeof target === "object" ? target.id : target);
            if (id && !ids.has(id)) warnings.push("Broken linkedPieces reference: " + String(piece.id) + " -> " + id);
        }
    }
    const sourceIds = new Set((source?.lorePieces || []).map(piece => String(piece.id)));
    const characterIds = new Set((source?.lorePieces || []).filter(piece => piece.type === "character").map(piece => String(piece.id)));
    for (const asset of manifest?.files?.assets || []) {
        if (!safePackagePath(asset.path) || !String(asset.path).startsWith("assets/")) errors.push("Asset path binding is invalid: " + String(asset.path));
        if (!["portrait", "character-image", "scene-image", "background", "audio", "other"].includes(asset.role)) errors.push("Asset role is invalid: " + String(asset.path));
        if (asset.sourceRecordId !== undefined && asset.sourceRecordId !== null && !sourceIds.has(String(asset.sourceRecordId))) warnings.push("Asset references unknown source record: " + String(asset.sourceRecordId));
        if (asset.characterId !== undefined && asset.characterId !== null && !characterIds.has(String(asset.characterId))) warnings.push("Asset references unknown character ID: " + String(asset.characterId));
    }
    if (normalized && Array.isArray(normalized.lorePieces)) {
        const normalizedIds = new Set();
        for (const item of normalized.lorePieces) {
            const id = String(item.sourceId ?? item.id ?? "");
            if (id && normalizedIds.has(id)) errors.push("Duplicate normalized index ID: " + id);
            if (id) normalizedIds.add(id);
            if (item.sourceId !== undefined && !sourceIds.has(String(item.sourceId))) warnings.push("Normalized index references unknown source ID: " + String(item.sourceId));
        }
    }
    return { valid: errors.length === 0, errors, warnings, source, normalized };
}


function valuesAsStrings(value) {
 const values = Array.isArray(value)
  ? value.flatMap(item => {
   if (typeof item === "string") return [item];
   if (item && typeof item === "object") {
    const selected = item.value ?? item.trigger ?? item.text;
    return typeof selected === "string" ? [selected] : [];
   }
   return [];
  })
  : typeof value === "string" ? value.split(/[\n,;]+/) : [];
 return values.filter(item => item.trim().length > 0);
}

export function canonicalizeValue(value, ancestors = new WeakSet()) {
 if (value === null || typeof value === "string" || typeof value === "boolean") return value;
 if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
 if (typeof value !== "object") return null;
 const proto = Object.getPrototypeOf(value);
 if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return null;
 if (ancestors.has(value)) throw new TypeError("Circular reference in canonical value");
 ancestors.add(value);
 try {
  if (Array.isArray(value)) return value.map(item => canonicalizeValue(item, ancestors));
  const result = {};
  for (const key of Object.keys(value).sort((a,b) => a < b ? -1 : a > b ? 1 : 0)) {
   const item = value[key];
   if (item === undefined || typeof item === "bigint" || typeof item === "function" || typeof item === "symbol") continue;
   if (item !== null && typeof item === "object" && !Array.isArray(item)) {
    const itemProto = Object.getPrototypeOf(item);
    if (itemProto !== Object.prototype && itemProto !== null) continue;
   }
   result[key] = canonicalizeValue(item, ancestors);
  }
  return result;
 } finally { ancestors.delete(value); }
}

function canonicalResolvedImages(images) {
 return (Array.isArray(images) ? images : []).map(img => ({
  label: String(img?.label ?? img?.name ?? ""),
  url: String(img?.url ?? "")
 })).sort((a,b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
}
function extractRawResolvedImages(rawSourceText) {
 if (typeof rawSourceText !== "string") return null;
 try {
  const envelope = JSON.parse(rawSourceText);
  const images = Array.isArray(envelope?.resolvedImages) ? envelope.resolvedImages
   : Array.isArray(envelope?.resolvedImages?.items) ? envelope.resolvedImages.items : null;
  return images && images.every(img => img && typeof img === "object") ? images : null;
 } catch { return null; }
}
function resolveTrustedImages(source, rawSourceText, fallbackResolvedImages) {
 const raw = extractRawResolvedImages(rawSourceText);
 if (raw) return raw;
 if (Array.isArray(source?.resolvedImages)) return source.resolvedImages;
 if (Array.isArray(fallbackResolvedImages)) return fallbackResolvedImages;
 return [];
}
function normalizedSourceRecords(source) {
 const records = Array.isArray(source?.lorePieces) ? source.lorePieces : [];
 return records.map(piece => {
  const triggers = valuesAsStrings(piece?.triggers);
  const linkedPieces = (Array.isArray(piece?.linkedPieces) ? piece.linkedPieces : [])
   .map(link => String(link && typeof link === "object" ? link.id : link)).filter(Boolean);
  return {
   sourceId: String(piece?.id ?? ""), id: String(piece?.id ?? ""),
   type: String(piece?.type ?? "unknown"),
   title: String(piece?.title ?? piece?.name ?? ""),
   triggers, linkedPieces,
   searchableText: [piece?.title,piece?.name,piece?.content,piece?.description,...triggers]
    .filter(x => typeof x === "string").join(" ").toLocaleLowerCase()
  };
 });
}
export function computeSourceFingerprint(source, resolvedImages = []) {
 const payload = canonicalizeValue({
  sourceId: String(source?.id ?? source?.displayName ?? ""),
  lorePieces: normalizedSourceRecords(source),
  resolvedImages: canonicalResolvedImages(resolvedImages)
 });
 const bytes = new TextEncoder().encode(JSON.stringify(payload));
 const seeds = [0x811c9dc5,0x9e3779b9,0x85ebca6b,0xc2b2ae35];
 const primes = [0x01000193,0x010001b3,0x010001c5,0x010001d7];
 const lanes = seeds.map((seed,i) => {
  let h = seed >>> 0;
  for (const byte of bytes) {
   h ^= (byte + i * 37) & 0xff;
   h = Math.imul(h, primes[i]) >>> 0;
   h ^= h >>> (13 + (i % 5));
  }
  h ^= bytes.length; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b + i * 2) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35 + i * 2) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
 });
 return lanes.map(x => x.toString(16).padStart(8,"0")).join("");
}
function deepFreeze(value, seen = new WeakSet()) {
 if (!value || typeof value !== "object" || seen.has(value)) return value;
 seen.add(value);
 for (const key of Object.keys(value)) deepFreeze(value[key], seen);
 return Object.freeze(value);
}
function constructExpectedNormalizedSearchIndex(source, resolvedImages) {
 const normalizedRecords = normalizedSourceRecords(source);
 const byId = {}, byType = {}, byTrigger = {}, relationships = {};
 normalizedRecords.forEach((piece,index) => {
  byId[piece.id] = index;
  (byType[piece.type] ||= []).push(piece.id);
  for (const trigger of piece.triggers) (byTrigger[trigger.toLocaleLowerCase()] ||= []).push(piece.id);
  relationships[piece.id] = piece.linkedPieces;
 });
 const images = canonicalResolvedImages(resolvedImages);
 const imageByLabel = {};
 for (const image of images) {
  const key = image.label.toLocaleLowerCase();
  if (key && !Object.prototype.hasOwnProperty.call(imageByLabel,key)) imageByLabel[key] = image.url;
 }
 return {
  schemaVersion: 3,
  sourceId: String(source?.id ?? source?.displayName ?? ""),
  recordCount: normalizedRecords.length,
  sourceFingerprint: computeSourceFingerprint(source, images),
  lorePieces: normalizedRecords,
  byId, byType, byTrigger, relationships,
  resolvedImages: images,
  imageByLabel
 };
}
function structurallyEqual(left, right) {
 if (left === right) return true;
 if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
 if (Array.isArray(left) !== Array.isArray(right)) return false;
 const a = Object.keys(left), b = Object.keys(right);
 if (a.length !== b.length || a.some((key,index) => key !== b[index])) return false;
 return a.every(key => structurallyEqual(left[key],right[key]));
}
export function isValidNormalizedSearchIndex(candidate, source, resolvedImages = []) {
 const expected = constructExpectedNormalizedSearchIndex(source, resolvedImages);
 try {
  if (!candidate || typeof candidate !== "object" || candidate.schemaVersion !== 3) return false;
  if (candidate.sourceId !== expected.sourceId || candidate.recordCount !== expected.recordCount ||
      candidate.sourceFingerprint !== computeSourceFingerprint(source, resolvedImages)) return false;
  return structurallyEqual(candidate, expected);
 } catch { return false; }
}
export function buildNormalizedSearchIndex(source, rawSourceText = null, suppliedIndex = null, fallbackResolvedImages = null) {
 const resolvedImages = resolveTrustedImages(source, rawSourceText, fallbackResolvedImages);
 const expected = constructExpectedNormalizedSearchIndex(source, resolvedImages);
 if (suppliedIndex && isValidNormalizedSearchIndex(suppliedIndex, source, resolvedImages)) {
  return deepFreeze(JSON.parse(JSON.stringify(suppliedIndex)));
 }
 return deepFreeze(expected);
}
export async function loadOrRebuildNormalizedSearchIndex(source,binding,storage=createBlueprintStorage(),rawSourceText=null,suppliedIndex=null) {
 const base = blueprintKey(binding.blueprintId,binding.contentHash);
 const key = base + ":normalized-index:v1";
 let fallbackResolvedImages = null;
 if (rawSourceText === null) {
  try {
   rawSourceText = binding.rawSourceHash
    ? await storage.getItem(base + ":raw-source:" + binding.rawSourceHash)
    : await storage.getItem(base + ":raw-source");
  } catch {}
 }
 if (!Array.isArray(source?.resolvedImages) && !extractRawResolvedImages(rawSourceText)) {
  try {
   const storedImages = await storage.getItem(base + ":resolved-images:v1");
   const parsedImages = typeof storedImages === "string" ? JSON.parse(storedImages || "[]") : storedImages;
   if (Array.isArray(parsedImages)) fallbackResolvedImages = parsedImages;
  } catch {}
 }
 const resolvedImages = resolveTrustedImages(source, rawSourceText, fallbackResolvedImages);
 try {
  const existing = await storage.getItem(key);
  if (existing) {
   const parsed = typeof existing === "string" ? JSON.parse(existing) : existing;
   if (isValidNormalizedSearchIndex(parsed, source, resolvedImages)) return deepFreeze(JSON.parse(JSON.stringify(parsed)));
  }
 } catch {}
 try {
  const index = buildNormalizedSearchIndex(source, rawSourceText, suppliedIndex, fallbackResolvedImages);
  await storage.setItem(key, JSON.stringify(index));
  if (index.resolvedImages.length) await storage.setItem(base + ":resolved-images:v1", JSON.stringify(index.resolvedImages));
  return index;
 } catch(error) {
  console.warn("[FictionLab] Scenario loaded, but normalized search index could not be rebuilt or saved:",error);
  return null;
 }
}
