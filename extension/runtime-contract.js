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

export function migrateChatState(context = {}) {
    const chatId = getChatKey(context);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const binding = metadata.functionlabScenarioBinding;
    const stored = metadata.functionlabPlaythroughState;
    if (!binding?.blueprintId || !binding?.contentHash || !binding.chatId || binding.chatId === chatId) return false;
    if (stored?.schemaVersion === 1 && stored.chatId === binding.chatId) {
        metadata.functionlabPlaythroughState = { ...structuredClone(stored), chatId };
    } else {
        metadata.functionlabPlaythroughState = createInitialState(chatId);
    }
    binding.chatId = chatId;
    if (context.characterId !== undefined) binding.characterId = context.characterId;
    return true;
}

export async function persistChatState(context = {}) {
    if (typeof context.saveMetadata === "function") await context.saveMetadata();
}

function createMemoryAdapter() {
    const values = new Map();
    return {
        async setItem(key, value) { values.set(key, value); return value; },
        async removeItem(key) { values.delete(key); },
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
        removeItem: key => transact("readwrite", store => store.delete(key)),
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
    const serialized = JSON.stringify(source);
    const contentHash = await sha256Hex(serialized);
    const key = blueprintKey(scenarioId, contentHash);
    const rawSourceHash = typeof options.rawSourceText === "string" ? await sha256Hex(options.rawSourceText) : (typeof options.rawSourceHash === "string" ? options.rawSourceHash : null);
    try {
        const existing = await storage.getItem(key);
        if (!existing) await storage.setItem(key, serialized);
        if (typeof options.rawSourceText === "string") await storage.setItem(key + ":raw-source:" + rawSourceHash, options.rawSourceText);
    } catch (error) {
        throw new Error(`Failed to save scenario blueprint to browser storage: ${error?.message || error}. Please check browser storage availability and quota, then re-import the scenario.`);
    }
    try {
        let suppliedIndex = options.normalizedIndex || null;
        if (!suppliedIndex && typeof options.rawSourceText !== "string") {
            try { const previous = await storage.getItem(key + ":normalized-index:v1"); suppliedIndex = previous ? (typeof previous === "string" ? JSON.parse(previous) : previous) : null; } catch {}
            if (!suppliedIndex) { try { suppliedIndex = { resolvedImages: JSON.parse(await storage.getItem(key + ":resolved-images:v1") || "[]") }; } catch {} }
        }
        const normalizedIndex = buildNormalizedSearchIndex(source, options.rawSourceText, suppliedIndex);
        await storage.setItem(key + ":normalized-index:v1", JSON.stringify(normalizedIndex));
        if (Array.isArray(normalizedIndex.resolvedImages) && normalizedIndex.resolvedImages.length) await storage.setItem(key + ":resolved-images:v1", JSON.stringify(normalizedIndex.resolvedImages));
    } catch (error) { console.warn("[FictionLab] Scenario loaded, but normalized search index could not be built or saved:", error); }
    const metadata = context.chatMetadata || (context.chatMetadata = {});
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

export async function bindScenarioBlueprintAtomically(context, source, storage, options = {}) {
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousState = metadata.functionlabPlaythroughState;
    try {
        const binding = await bindScenarioBlueprint(context, source, storage, options);
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        return binding;
    } catch (error) {
        if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
        if (previousState === undefined) delete metadata.functionlabPlaythroughState; else metadata.functionlabPlaythroughState = previousState;
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); } catch {}
        throw new Error("Scenario re-import failed; the previous chat binding and playthrough state were preserved: " + (error?.message || error));
    }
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
    nextState.chatId = currentChatId;
    const nextBinding = { ...structuredClone(backup.binding), chatId: currentChatId,
        characterId: context.characterId ?? null, characterAvatar: context.characters?.[context.characterId]?.avatar ?? null,
        rawSourceHash: backup.rawSourceHash };
    const key = blueprintKey(nextBinding.blueprintId, nextBinding.contentHash);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const previousBinding = metadata.functionlabScenarioBinding;
    const previousState = metadata.functionlabPlaythroughState;
    let wroteBlueprint = false, wroteRaw = false, previousRaw = null;
    try {
        const existing = await storage.getItem(key);
        if (existing && await sha256Hex(typeof existing === "string" ? existing : JSON.stringify(existing)) !== nextBinding.contentHash) throw new Error("An existing blueprint version conflicts with the backup.");
        if (!existing) { await storage.setItem(key, JSON.stringify(source)); wroteBlueprint = true; }
        previousRaw = await storage.getItem(key + ":raw-source:" + backup.rawSourceHash);
        await storage.setItem(key + ":raw-source:" + backup.rawSourceHash, backup.rawSourceText); wroteRaw = true;
        metadata.functionlabScenarioBinding = nextBinding;
        metadata.functionlabPlaythroughState = nextState;
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        return { source, binding: nextBinding, state: nextState, chatId: currentChatId };
    } catch (error) {
        if (previousBinding === undefined) delete metadata.functionlabScenarioBinding; else metadata.functionlabScenarioBinding = previousBinding;
        if (previousState === undefined) delete metadata.functionlabPlaythroughState; else metadata.functionlabPlaythroughState = previousState;
        try { if (wroteRaw) { if (previousRaw !== null && previousRaw !== undefined) await storage.setItem(key + ":raw-source:" + backup.rawSourceHash, previousRaw); else await storage.removeItem?.(key + ":raw-source:" + backup.rawSourceHash); } } catch {}
        try { if (wroteBlueprint) await storage.removeItem?.(key); } catch {}
        try { if (typeof context.saveMetadata === "function") await context.saveMetadata(); } catch {}
        throw new Error("Restore failed atomically; the current chat binding and playthrough state were preserved: " + (error?.message || error));
    }
}

export async function resolveScenarioBlueprint(context, storage = createBlueprintStorage()) {
    const metadata = context?.chatMetadata || (context.chatMetadata = {});
    let binding = metadata.functionlabScenarioBinding;
    if (!binding) {
        const characterId = context.characterId;
        if (context.characters?.[characterId]?.shallow && typeof context.unshallowCharacter === "function") {
            try { await context.unshallowCharacter(characterId); } catch { /* card metadata may remain unavailable */ }
        }
        const card = context.characters?.[characterId]?.data?.extensions?.fictionlab;
        const cardBlueprintId = card?.blueprintId ?? card?.scenarioId;
        if (cardBlueprintId && card?.contentHash) {
            binding = metadata.functionlabScenarioBinding = {
                chatId: metadata.functionlabPlaythroughState?.chatId || getChatKey(context),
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
export function buildNormalizedSearchIndex(source, rawSourceText = null, suppliedIndex = null) {
 const records=Array.isArray(source?.lorePieces)?source.lorePieces:[];
 const byId={},byType={},byTrigger={},relationships={};
 const normalizedRecords=records.map((piece,index)=>{
  const id=String(piece?.id??"");
  const type=String(piece?.type??"unknown");
  const triggers=valuesAsStrings(piece?.triggers);
  const linkedPieces=(Array.isArray(piece?.linkedPieces)?piece.linkedPieces:[]).map(link=>String(link&&typeof link==="object"?link.id:link)).filter(Boolean);
  const searchableText=[piece?.title,piece?.name,piece?.content,piece?.description,...triggers].filter(x=>typeof x==="string").join(" ").toLocaleLowerCase();
  byId[id]=index;(byType[type]||=[]).push(id);
  for(const trigger of triggers)(byTrigger[trigger.toLocaleLowerCase()]||=[]).push(id);
  relationships[id]=linkedPieces;
  return {sourceId:id,id,type,title:String(piece?.title??piece?.name??""),triggers,linkedPieces,searchableText};
 });
 let resolvedImages=[];
 if(typeof rawSourceText==="string") {
  try {const envelope=JSON.parse(rawSourceText);if(Array.isArray(envelope?.resolvedImages))resolvedImages=envelope.resolvedImages;else if(Array.isArray(envelope?.resolvedImages?.items))resolvedImages=envelope.resolvedImages.items;}
  catch {}
 }
 if(!resolvedImages.length&&Array.isArray(source?.resolvedImages))resolvedImages=source.resolvedImages;
 if(!resolvedImages.length&&Array.isArray(suppliedIndex?.resolvedImages))resolvedImages=suppliedIndex.resolvedImages;
 const imageByLabel={};
 for(const image of resolvedImages){const label=String(image?.label??image?.name??"");if(label)(imageByLabel[label.toLocaleLowerCase()]||=[]).push(String(image?.url??""));}
 return {schemaVersion:2,sourceId:String(source?.id??source?.displayName??""),recordCount:normalizedRecords.length,lorePieces:normalizedRecords,byId,byType,byTrigger,relationships,resolvedImages,imageByLabel};
}
export async function loadOrRebuildNormalizedSearchIndex(source,binding,storage=createBlueprintStorage(),rawSourceText=null,suppliedIndex=null) {
 const key=blueprintKey(binding.blueprintId,binding.contentHash)+":normalized-index:v1";
 try {
  const existing=await storage.getItem(key);
  if(existing){const parsed=typeof existing==="string"?JSON.parse(existing):existing;if(parsed?.schemaVersion===2&&parsed?.sourceId===String(binding.blueprintId)&&parsed?.recordCount===source.lorePieces.length)return parsed;}
 } catch {}
 if(rawSourceText===null){try{const base=blueprintKey(binding.blueprintId,binding.contentHash);rawSourceText=binding.rawSourceHash?await storage.getItem(base+":raw-source:"+binding.rawSourceHash):await storage.getItem(base+":raw-source");}catch{}}
 if(!suppliedIndex){try{suppliedIndex={resolvedImages:JSON.parse(await storage.getItem(blueprintKey(binding.blueprintId,binding.contentHash)+":resolved-images:v1")||"[]")};}catch{}}
 try {
  const index=buildNormalizedSearchIndex(source,rawSourceText,suppliedIndex);
  await storage.setItem(key,JSON.stringify(index));
  return index;
 } catch(error) {console.warn("[FictionLab] Scenario loaded, but normalized search index could not be rebuilt or saved:",error);return null;}
}
