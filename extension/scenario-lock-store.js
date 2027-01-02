import { ensureFictionLabDatabaseSchema, FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION } from "./storage-schema.js";
import { resolvePlaythroughIdentity } from "./playthrough-store.js";

function sameOwner(current, owner) {
    return Boolean(current && current.ownerKey === owner.ownerKey &&
        current.scopeKind === owner.scopeKind && current.scopeId === owner.scopeId);
}
function createLockToken() {
    try { if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID(); } catch {}
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 14);
}

function ownerFor(context) {
    const identity = resolvePlaythroughIdentity(context);
    let chatId = "";
    const accessors = [
        () => context?.chatId,
        () => context?.chatMetadata?.chatId,
        () => typeof context?.getCurrentChatId === "function" ? context.getCurrentChatId() : undefined,
        () => context?.currentChatId,
        () => context?.chat_id
    ];
    for (const read of accessors) {
        let value;
        try { value = read(); } catch { value = undefined; }
        if (value !== null && value !== undefined && String(value).trim()) { chatId = String(value).trim(); break; }
    }
    if (!chatId) throw Object.assign(new Error(identity.error || "A stable chat ID is required for scenario ownership."), { code: "identity-unavailable" });
    const scopeKind = identity.valid ? identity.scopeKind : (context?.groupId != null ? "group" : "chat");
    const scopeId = identity.valid ? identity.scopeId : String(context?.groupId ?? "");
    return { ownerKey: JSON.stringify(["chat", chatId]), scopeKind, scopeId, chatId };
}

export function createScenarioLockStore(options = {}) {
    const indexedDB = Object.hasOwn(options, "indexedDB") ? options.indexedDB : globalThis.indexedDB;
    const now = options.now || (() => new Date().toISOString());
    if (!indexedDB) throw Object.assign(new Error("Persistent scenario locking requires IndexedDB; refusing an unsafe in-memory fallback."), { code: "unavailable" });
    let databasePromise;
    function open() {
        if (!databasePromise) databasePromise = new Promise((resolve, reject) => {
            let wasBlocked = false;
            const request = indexedDB.open(FICTIONLAB_DATABASE_NAME, FICTIONLAB_DATABASE_VERSION);
            request.onupgradeneeded = () => ensureFictionLabDatabaseSchema(request.result, request.transaction);
            request.onerror = () => reject(request.error || new Error("Could not open scenario lock storage."));
            request.onblocked = () => {
                wasBlocked = true;
                reject(Object.assign(new Error("Scenario lock database upgrade is blocked."), { code: "blocked" }));
            };
            request.onsuccess = () => {
                const db = request.result;
                // A blocked open can still later succeed after another tab closes.
                // The caller has already received a rejection; close this late
                // connection rather than leaking it and blocking future upgrades.
                if (wasBlocked) { db.close(); return; }
                db.onversionchange = () => { db.close(); databasePromise = null; };
                resolve(db);
            };
        }).catch(error => { databasePromise = null; throw error; });
        return databasePromise;
    }
    async function claim(context, scenarioId, contentHash) {
        if (!scenarioId) throw new Error("A stable scenario ID is required for locking.");
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let result, failure;
            const request = store.get(String(scenarioId));
            request.onsuccess = () => {
                const current = request.result;
                if (current && !sameOwner(current, owner)) {
                    failure = Object.assign(new Error("Scenario is locked to another SillyTavern chat. Detach it from its owning chat before importing or opening it here."), { code: "scenario-locked", lock: current });
                    tx.abort(); return;
                }
                const created = !current;
                result = { scenarioId: String(scenarioId), ...owner, contentHash: String(contentHash || ""), acquiredAt: current?.acquiredAt || now(), updatedAt: now(), lockToken: createLockToken(), schemaVersion: 1 };
                store.put(result);
                result = { lock: result, created };
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(result);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario lock transaction failed."));
        });
    }
    async function rebind(context, scenarioId, contentHash, expectedLock) {
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let result, failure;
            const request = store.get(String(scenarioId));
            request.onsuccess = () => {
                const current = request.result || null;
                const matches = current && expectedLock &&
                    current.ownerKey === expectedLock.ownerKey &&
                    current.scopeKind === expectedLock.scopeKind && current.scopeId === expectedLock.scopeId &&
                    current.updatedAt === expectedLock.updatedAt &&
                    current.contentHash === expectedLock.contentHash &&
                    (!expectedLock.lockToken || current.lockToken === expectedLock.lockToken);
                if (!matches) {
                    failure = Object.assign(new Error("Scenario ownership changed while rebinding. Refresh the saved-scenario list and try again."), { code: "scenario-lock-changed", lock: current });
                    tx.abort(); return;
                }
                const next = { scenarioId: String(scenarioId), ...owner, contentHash: String(contentHash || ""),
                    acquiredAt: now(), updatedAt: now(), lockToken: createLockToken(), schemaVersion: 1 };
                store.put(next);
                result = { previous: current, lock: next };
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(result);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario rebind transaction failed."));
        });
    }
    async function restoreRebind(context, scenarioId, expectedCurrent, previousLock) {
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let restored = false, failure;
            const request = store.get(String(scenarioId));
            request.onsuccess = () => {
                const current = request.result || null;
                if (!sameOwner(current, owner) || !expectedCurrent ||
                    current.updatedAt !== expectedCurrent.updatedAt ||
                    current.contentHash !== expectedCurrent.contentHash ||
                    (expectedCurrent.lockToken && current.lockToken !== expectedCurrent.lockToken)) {
                    failure = Object.assign(new Error("Scenario lock changed during rollback; refusing to overwrite a newer owner."), { code: "scenario-lock-changed" });
                    tx.abort(); return;
                }
                store.put(previousLock);
                restored = true;
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(restored);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario rebind rollback failed."));
        });
    }
    async function removeOrphan(scenarioId, expectedLock) {
        const db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let removed = false, failure;
            const request = store.get(String(scenarioId));
            request.onsuccess = () => {
                const current = request.result || null;
                if (!current) return;
                if (!expectedLock || current.ownerKey !== expectedLock.ownerKey ||
                    current.scopeKind !== expectedLock.scopeKind || current.scopeId !== expectedLock.scopeId ||
                    current.updatedAt !== expectedLock.updatedAt || current.contentHash !== expectedLock.contentHash ||
                    (expectedLock.lockToken && current.lockToken !== expectedLock.lockToken)) {
                    failure = Object.assign(new Error("Scenario lock changed; refusing to delete a newer lock."), { code: "scenario-lock-changed" });
                    tx.abort(); return;
                }
                store.delete(String(scenarioId)); removed = true;
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(removed);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario lock deletion failed."));
        });
    }
    async function release(context, scenarioId, expectedLock = null) {
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let released = false, failure;
            const request = store.get(String(scenarioId));
            request.onsuccess = () => {
                const current = request.result;
                if (sameOwner(current, owner) && (!expectedLock?.lockToken || current.lockToken === expectedLock.lockToken)) { store.delete(String(scenarioId)); released = true; }
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(released);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario unlock transaction failed."));
        });
    }
    async function releaseAll(context) {
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readwrite");
            const store = tx.objectStore("scenarioLocks");
            let released = 0, failure;
            const request = store.index("byOwner").getAll(owner.ownerKey);
            request.onsuccess = () => {
                for (const lock of request.result || []) {
                    if (!sameOwner(lock, owner)) continue;
                    store.delete(lock.scenarioId);
                    released++;
                }
            };
            request.onerror = () => { failure = request.error; };
            tx.oncomplete = () => resolve(released);
            tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error("Scenario unlock transaction failed."));
        });
    }
    async function verify(context, scenarioId, contentHash) {
        const owner = ownerFor(context), db = await open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("scenarioLocks", "readonly");
            const request = tx.objectStore("scenarioLocks").get(String(scenarioId));
            request.onsuccess = () => {
                const lock = request.result || null;
                if (lock && !sameOwner(lock, owner)) resolve({ ok: false, lock });
                else resolve({ ok: true, lock });
            };
            request.onerror = () => reject(request.error || new Error("Could not verify scenario lock."));
        });
    }
    return Object.freeze({ claim, rebind, restoreRebind, removeOrphan, release, releaseAll, verify });
}

let defaultStore;
const volatileStores = new WeakMap();
function createVolatileLockStore() {
const volatileLocks = new Map();
return Object.freeze({
    async claim(context, scenarioId, contentHash) {
        const owner = ownerFor(context), key = String(scenarioId), current = volatileLocks.get(key);
        if (current && !sameOwner(current, owner)) throw Object.assign(new Error("Scenario is locked to another chat."), { code: "scenario-locked", lock: current });
        const lock = { scenarioId: key, ...owner, contentHash: String(contentHash || ""), updatedAt: new Date().toISOString(), lockToken: createLockToken() };
        volatileLocks.set(key, lock);
        return { lock, created: !current };
    },
    async rebind(context, scenarioId, contentHash, expectedLock) {
        const owner = ownerFor(context), key = String(scenarioId), current = volatileLocks.get(key) || null;
        if (!current || !expectedLock || current.ownerKey !== expectedLock.ownerKey ||
            current.scopeKind !== expectedLock.scopeKind || current.scopeId !== expectedLock.scopeId ||
            current.updatedAt !== expectedLock.updatedAt || current.contentHash !== expectedLock.contentHash ||
            (expectedLock.lockToken && current.lockToken !== expectedLock.lockToken)) {
            throw Object.assign(new Error("Scenario ownership changed while rebinding. Refresh the saved-scenario list and try again."), { code: "scenario-lock-changed", lock: current });
        }
        const lock = { scenarioId: key, ...owner, contentHash: String(contentHash || ""), acquiredAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lockToken: createLockToken() };
        volatileLocks.set(key, lock);
        return { previous: current, lock };
    },
    async restoreRebind(context, scenarioId, expectedCurrent, previousLock) {
        const owner = ownerFor(context), key = String(scenarioId), current = volatileLocks.get(key) || null;
        if (!sameOwner(current, owner) || !expectedCurrent || current.updatedAt !== expectedCurrent.updatedAt || current.contentHash !== expectedCurrent.contentHash ||
            (expectedCurrent.lockToken && current.lockToken !== expectedCurrent.lockToken)) {
            throw Object.assign(new Error("Scenario lock changed during rollback; refusing to overwrite a newer owner."), { code: "scenario-lock-changed" });
        }
        volatileLocks.set(key, previousLock); return true;
    },
    async removeOrphan(scenarioId, expectedLock) {
        const key = String(scenarioId), current = volatileLocks.get(key) || null;
        if (!current) return false;
        if (!expectedLock || current.ownerKey !== expectedLock.ownerKey || current.scopeKind !== expectedLock.scopeKind ||
            current.scopeId !== expectedLock.scopeId || current.updatedAt !== expectedLock.updatedAt ||
            current.contentHash !== expectedLock.contentHash || (expectedLock.lockToken && current.lockToken !== expectedLock.lockToken)) {
            throw Object.assign(new Error("Scenario lock changed; refusing to delete a newer lock."), { code: "scenario-lock-changed" });
        }
        volatileLocks.delete(key); return true;
    },
    async release(context, scenarioId, expectedLock = null) {
        const owner = ownerFor(context), current = volatileLocks.get(String(scenarioId));
        if (!sameOwner(current, owner) || (expectedLock?.lockToken && current.lockToken !== expectedLock.lockToken)) return false;
        volatileLocks.delete(String(scenarioId)); return true;
    },
    async releaseAll(context) {
        const owner = ownerFor(context); let released = 0;
        for (const [key, lock] of volatileLocks) if (sameOwner(lock, owner)) { volatileLocks.delete(key); released++; }
        return released;
    },
    async verify(context, scenarioId) {
        const owner = ownerFor(context), lock = volatileLocks.get(String(scenarioId)) || null;
        return { ok: !lock || sameOwner(lock, owner), lock };
    }
});
}
const defaultVolatileLockStore = createVolatileLockStore();

export function getScenarioLockStore(options = {}) {
    if (options.lockStore) return options.lockStore;
    if (options.volatileStorage === true) {
        const key = options.volatileKey;
        if (!key || (typeof key !== "object" && typeof key !== "function")) return defaultVolatileLockStore;
        if (!volatileStores.has(key)) volatileStores.set(key, createVolatileLockStore());
        return volatileStores.get(key);
    }
    if (options.stateStore?.indexedDB) return createScenarioLockStore({ ...options, indexedDB: options.stateStore.indexedDB });
    // Node's automated tests often inject plain storage adapters without an IndexedDB global.
    // This fallback is confined to Node; browser/runtime use remains fail-closed.
    if (!globalThis.indexedDB && typeof process !== "undefined" && process.versions?.node) {
        const key = options.volatileKey;
        if (key && (typeof key === "object" || typeof key === "function")) {
            if (!volatileStores.has(key)) volatileStores.set(key, createVolatileLockStore());
            return volatileStores.get(key);
        }
        return defaultVolatileLockStore;
    }
    defaultStore ||= createScenarioLockStore(options);
    return defaultStore;
}
