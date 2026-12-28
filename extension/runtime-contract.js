import { createInitialState } from "./lore-engine.js";

const BLUEPRINT_PREFIX = "functionlab.blueprints.v2:";

export function getChatKey(context = {}) {
    return String(context.chatId ?? context.chatMetadata?.chatId ?? context.groupId ?? context.characterId ?? "active-chat");
}

export function readChatState(context = {}) {
    const chatId = getChatKey(context);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const stored = metadata.functionlabPlaythroughState;
    if (stored?.schemaVersion === 1 && stored.chatId === chatId) return stored;
    const fresh = createInitialState(chatId);
    metadata.functionlabPlaythroughState = fresh;
    return fresh;
}

export async function persistChatState(context = {}) {
    if (typeof context.saveMetadata === "function") await context.saveMetadata();
}

function createMemoryAdapter() {
    const values = new Map();
    return {
        async setItem(key, value) { values.set(key, value); return value; },
        async getItem(key) { return values.has(key) ? values.get(key) : null; }
    };
}

function createIndexedDbAdapter(indexedDb = globalThis.indexedDB) {
    if (!indexedDb) return null;
    let databasePromise;
    const open = () => databasePromise ||= new Promise((resolve, reject) => {
        const request = indexedDb.open("FictionLabBlueprints", 1);
        request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains("blueprints")) request.result.createObjectStore("blueprints");
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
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
        getItem: key => transact("readonly", store => store.get(key))
    };
}

export function createBlueprintStorage(options = {}) {
    if (options.adapter) return options.adapter;
    if (options.memoryOnly) return createMemoryAdapter();
    const localforage = options.localforage;
    if (localforage) {
        const store = typeof localforage.createInstance === "function"
            ? localforage.createInstance({ name: "SillyTavern", storeName: "functionlab_blueprints" })
            : localforage;
        return store;
    }
    return createIndexedDbAdapter(options.indexedDB) || createMemoryAdapter();
}

async function sha256Hex(value) {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto SHA-256 is unavailable in this browser.");
    const bytes = new TextEncoder().encode(value);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function blueprintKey(id, hash) {
    return BLUEPRINT_PREFIX + encodeURIComponent(String(id)) + ":" + hash;
}

export async function bindScenarioBlueprint(context, source, storage = createBlueprintStorage(), options = {}) {
    if (!context || !source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected an active chat context and a FictionLab scenario source.");
    }
    const scenarioId = String(source.id ?? source.displayName ?? "");
    if (!scenarioId) throw new Error("Scenario blueprint must have a stable scenario ID.");
    const serialized = JSON.stringify(source);
    const contentHash = await sha256Hex(serialized);
    const key = blueprintKey(scenarioId, contentHash);
    try {
        const existing = await storage.getItem(key);
        if (!existing) await storage.setItem(key, serialized);
    } catch (error) {
        throw new Error(`Failed to save scenario blueprint to browser storage: ${error?.message || error}. Please check browser storage availability and quota, then re-import the scenario.`);
    }
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    metadata.functionlabScenarioBinding = {
        chatId: getChatKey(context),
        characterId: context.characterId ?? null,
        characterAvatar: options.characterAvatar ?? context.characters?.[context.characterId]?.avatar ?? null,
        blueprintId: scenarioId,
        contentHash
    };
    return metadata.functionlabScenarioBinding;
}

export async function resolveScenarioBlueprint(context, storage = createBlueprintStorage()) {
    const binding = context?.chatMetadata?.functionlabScenarioBinding;
    if (!binding || binding.chatId !== getChatKey(context)) return { source: null, error: null };
    if (binding.characterAvatar) {
        const activeAvatar = context.characters?.[context.characterId]?.avatar;
        if (activeAvatar && String(binding.characterAvatar) !== String(activeAvatar)) return { source: null, error: null };
    } else {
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
        for (const packet of payload.apiPackets) {
            if (packet && typeof packet === "object" && packet.data !== undefined) candidates.push(packet.data);
        }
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
