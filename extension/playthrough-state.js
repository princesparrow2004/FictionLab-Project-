const SCHEMA_VERSION = 1;
const MAX_SNAPSHOTS = 20;
const LEGACY_KEYS = ["storyDate", "discoveredIds", "activeVariants"];

function clone(value) {
    if (value === undefined) return undefined;
    return structuredClone(value);
}
function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function stable(value) {
    if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
    if (isObject(value)) return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
    return JSON.stringify(value);
}
function hashText(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(16).padStart(8, "0");
}
export function getBlueprintIdentity(blueprint) {
    if (!isObject(blueprint)) throw new Error("A scenario blueprint is required.");
    const blueprintId = String(blueprint.id ?? blueprint.displayName ?? "").trim();
    if (!blueprintId) throw new Error("Blueprint is missing a stable ID.");
    const sourceFingerprint = String(blueprint.sourceFingerprint ?? blueprint.fingerprint ?? blueprint.contentHash ?? hashText(stable(blueprint)));
    if (!sourceFingerprint) throw new Error("Blueprint is missing a source fingerprint.");
    return { blueprintId, sourceFingerprint };
}
function blueprintIds(blueprint) {
    if (!Array.isArray(blueprint?.lorePieces)) throw new Error("Blueprint lorePieces must be an array.");
    const records = new Map();
    for (const row of blueprint.lorePieces) {
        const id = row?.id == null ? "" : String(row.id).trim();
        if (!id) continue;
        if (records.has(id)) throw new Error("Blueprint contains duplicate lore ID: " + id);
        records.set(id, row);
    }
    return records;
}
function validDate(value) {
    if (value === null) return true;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}
function nullableText(value, field) {
    if (value !== null && (typeof value !== "string" || value.length > 2000)) throw new Error(field + " must be a string or null.");
    return value;
}
function plainJson(value, path = "value", depth = 0) {
    if (depth > 12) throw new Error(path + " is nested too deeply.");
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number" && Number.isFinite(value)) return;
    if (Array.isArray(value)) { for (const item of value) plainJson(item, path, depth + 1); return; }
    if (isObject(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
        for (const [key, item] of Object.entries(value)) {
            if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error(path + " contains an unsafe key.");
            plainJson(item, path + "." + key, depth + 1);
        }
        return;
    }
    throw new Error(path + " must contain only plain JSON values.");
}
function normalizeOverlay(value, ids) {
    const input = value == null ? {} : value;
    if (!isObject(input)) throw new Error("stateOverlay must be an object.");
    const disabledIds = normalizeIds(input.disabledIds ?? [], ids, "stateOverlay.disabledIds");
    const activeVariantIds = normalizeIds(input.activeVariantIds ?? [], ids, "stateOverlay.activeVariantIds");
    const values = input.values ?? {};
    if (!isObject(values)) throw new Error("stateOverlay.values must be an object.");
    plainJson(values, "stateOverlay.values");
    const result = { disabledIds, activeVariantIds, values: clone(values) };
    if (input.variantSelectionEnabled !== undefined) {
        if (typeof input.variantSelectionEnabled !== "boolean") throw new Error("stateOverlay.variantSelectionEnabled must be boolean.");
        result.variantSelectionEnabled = input.variantSelectionEnabled;
    } else result.variantSelectionEnabled = activeVariantIds.length > 0;
    for (const [key, item] of Object.entries(input)) {
        if (!["disabledIds", "activeVariantIds", "values", "variantSelectionEnabled"].includes(key)) {
            plainJson(item, "stateOverlay." + key);
            result[key] = clone(item);
        }
    }
    return result;
}
function normalizeIds(values, ids, field) {
    if (!Array.isArray(values)) throw new Error(field + " must be an array.");
    const out = [];
    for (const raw of values) {
        if (typeof raw !== "string" || !raw.trim()) throw new Error(field + " contains an invalid ID.");
        const id = raw.trim();
        if (!ids.has(id)) throw new Error(field + " references unknown lore ID: " + id);
        if (!out.includes(id)) out.push(id);
    }
    return out;
}
function emptyState(blueprint, chatId) {
    const identity = getBlueprintIdentity(blueprint);
    if (chatId === null || chatId === undefined || String(chatId).trim() === "") throw new Error("A chatId is required.");
    return {
        schemaVersion: SCHEMA_VERSION, ...identity, chatId: String(chatId),
        currentStoryDate: null, discoveredIds: [], stateOverlay: { disabledIds: [], activeVariantIds: [], values: {}, variantSelectionEnabled: false },
        currentScene: null, currentLocation: null, activeCharacterIds: [], progressionFlags: {}, snapshots: []
    };
}
function normalizeState(raw, blueprint, chatId = raw?.chatId) {
    if (!isObject(raw)) throw new Error("Playthrough state must be an object.");
    const defaults = emptyState(blueprint, chatId);
    const ids = blueprintIds(blueprint);
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported playthrough state schema version: " + raw.schemaVersion);
    if (raw.blueprintId !== defaults.blueprintId || raw.sourceFingerprint !== defaults.sourceFingerprint) throw new Error("Playthrough state is bound to a different blueprint or source fingerprint.");
    if (String(raw.chatId ?? "") !== defaults.chatId) throw new Error("Playthrough state belongs to a different chat.");
    const currentStoryDate = raw.currentStoryDate ?? null;
    if (!validDate(currentStoryDate)) throw new Error("currentStoryDate must be a real YYYY-MM-DD in-world date or null.");
    const discoveredIds = normalizeIds(raw.discoveredIds ?? [], ids, "discoveredIds");
    const activeCharacterIds = normalizeIds(raw.activeCharacterIds ?? [], new Map([...ids].filter(([, row]) => String(row.type ?? "").toLowerCase() === "character")), "activeCharacterIds");
    const progressionFlags = raw.progressionFlags ?? {};
    if (!isObject(progressionFlags)) throw new Error("progressionFlags must be a plain object.");
    plainJson(progressionFlags, "progressionFlags");
    const snapshots = raw.snapshots ?? [];
    if (!Array.isArray(snapshots)) throw new Error("snapshots must be an array.");
    const state = {
        ...defaults,
        currentStoryDate,
        discoveredIds,
        stateOverlay: normalizeOverlay(raw.stateOverlay, ids),
        currentScene: nullableText(raw.currentScene ?? null, "currentScene"),
        currentLocation: nullableText(raw.currentLocation ?? null, "currentLocation"),
        activeCharacterIds,
        progressionFlags: clone(progressionFlags),
        snapshots: snapshots.slice(-MAX_SNAPSHOTS).map(snapshot => {
            if (!isObject(snapshot) || typeof snapshot.id !== "string" || typeof snapshot.label !== "string" || typeof snapshot.createdAt !== "string" || !isObject(snapshot.state)) throw new Error("Malformed playthrough snapshot.");
            if (snapshot.chatId !== defaults.chatId || snapshot.blueprintId !== defaults.blueprintId || snapshot.sourceFingerprint !== defaults.sourceFingerprint) throw new Error("Snapshot is bound to a different chat or blueprint.");
            return clone(snapshot);
        })
    };
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(state, key) && !["schemaVersion", "blueprintId", "sourceFingerprint", "chatId"].includes(key)) {
            plainJson(value, "extension." + key);
            state[key] = clone(value);
        }
    }
    return state;
}
export function createPlaythroughState(blueprint, chatId) { return clone(emptyState(blueprint, chatId)); }
export function validatePlaythroughState(rawState, blueprint, chatId = rawState?.chatId) {
    try { return { valid: true, state: normalizeState(rawState, blueprint, chatId), errors: [] }; }
    catch (error) { return { valid: false, state: null, errors: [error.message] }; }
}
export function readPlaythroughState(rawState, blueprint, chatId) {
    return rawState == null ? createPlaythroughState(blueprint, chatId) : clone(normalizeState(rawState, blueprint, chatId));
}
export function reconcilePlaythroughStateForChat(rawMetadata, context) {
    const blueprint = context?.blueprint;
    const chatId = context?.chatId;
    const wrapperKeys = ["playthroughState", "functionlabPlaythroughState"];
    let raw = null;
    let hasStoredState = false;
    if (isObject(rawMetadata)) {
        for (const key of wrapperKeys) {
            if (Object.hasOwn(rawMetadata, key)) {
                raw = rawMetadata[key];
                hasStoredState = raw != null;
                break;
            }
        }
        if (!hasStoredState) {
            const stateKeys = ["schemaVersion", "blueprintId", "sourceFingerprint", "chatId", "currentStoryDate", "storyDate", "discoveredIds", "stateOverlay", "activeVariants", "currentScene", "currentLocation", "activeCharacterIds", "progressionFlags", "snapshots"];
            hasStoredState = stateKeys.some(key => Object.hasOwn(rawMetadata, key));
            if (hasStoredState) raw = rawMetadata;
        }
    }
    if (!hasStoredState) return { state: createPlaythroughState(blueprint, chatId), status: "initialized", errors: [] };
    try { return { state: normalizeState(raw, blueprint, chatId), status: "valid", errors: [] }; }
    catch (error) { return { state: null, status: "recovery-required", errors: [error.message], recoverableRaw: clone(raw) }; }
}
export function clonePlaythroughStateForBranch(sourceState, { targetChatId, mode } = {}) {
    if (!["snapshot-copy", "clean-start"].includes(mode)) throw new Error("Branch mode must be snapshot-copy or clean-start.");
    if (!targetChatId) throw new Error("targetChatId is required.");
    const copy = clone(sourceState);
    if (mode === "clean-start") return {
        schemaVersion: copy.schemaVersion, blueprintId: copy.blueprintId, sourceFingerprint: copy.sourceFingerprint,
        chatId: String(targetChatId), currentStoryDate: null, discoveredIds: [],
        stateOverlay: { disabledIds: [], activeVariantIds: [], values: {}, variantSelectionEnabled: false },
        currentScene: null, currentLocation: null, activeCharacterIds: [], progressionFlags: {}, snapshots: []
    };
    return { ...copy, chatId: String(targetChatId), snapshots: [] };
}
function commitPatch(current, patch, blueprint) {
    if (!isObject(patch)) throw new Error("State patch must be an object.");
    const forbidden = ["schemaVersion", "blueprintId", "sourceFingerprint", "chatId", "snapshots"];
    for (const key of Object.keys(patch)) if (forbidden.includes(key)) throw new Error("State patch cannot change " + key + ".");
    const next = { ...clone(current), ...clone(patch), snapshots: clone(current.snapshots) };
    return normalizeState(next, blueprint, current.chatId);
}
export function applyPlaythroughStatePatch(currentState, patch, blueprint) {
    const current = normalizeState(currentState, blueprint, currentState?.chatId);
    const state = commitPatch(current, patch, blueprint);
    return { state: clone(state), changed: stable(state) !== stable(current) };
}
export function discoverPlaythroughId(currentState, id, discovered, blueprint) {
    if (typeof discovered !== "boolean") throw new Error("discovered must be boolean.");
    const current = normalizeState(currentState, blueprint, currentState?.chatId);
    const values = new Set(current.discoveredIds);
    if (discovered) values.add(String(id)); else values.delete(String(id));
    return applyPlaythroughStatePatch(current, { discoveredIds: [...values] }, blueprint).state;
}
export function setPlaythroughStoryDate(state, value, blueprint) { return applyPlaythroughStatePatch(state, { currentStoryDate: value }, blueprint).state; }
export function setPlaythroughVariants(state, ids, blueprint) {
    const current = normalizeState(state, blueprint, state?.chatId);
    const overlay = { ...current.stateOverlay, activeVariantIds: ids, variantSelectionEnabled: Array.isArray(ids) && ids.length > 0 };
    return applyPlaythroughStatePatch(current, { stateOverlay: overlay }, blueprint).state;
}
export function setActiveCharacters(state, ids, blueprint) { return applyPlaythroughStatePatch(state, { activeCharacterIds: ids }, blueprint).state; }
export function setPlaythroughSceneLocation(state, { scene = state.currentScene, location = state.currentLocation } = {}, blueprint) {
    return applyPlaythroughStatePatch(state, { currentScene: scene, currentLocation: location }, blueprint).state;
}
function snapshotPayload(state) {
    const { snapshots, ...payload } = state;
    return clone(payload);
}
export function createPlaythroughSnapshot(state, label = "Manual snapshot", now = new Date().toISOString()) {
    const current = clone(state);
    if (typeof label !== "string" || !label.trim()) throw new Error("Snapshot label is required.");
    const snapshot = { id: "snapshot-" + hashText(current.chatId + current.blueprintId + now + stable(current)), label: label.trim(), createdAt: now, chatId: current.chatId, blueprintId: current.blueprintId, sourceFingerprint: current.sourceFingerprint, state: snapshotPayload(current) };
    current.snapshots = [...(current.snapshots || []), snapshot].slice(-MAX_SNAPSHOTS);
    return { state: current, snapshot: clone(snapshot) };
}
export function restorePlaythroughSnapshot(state, snapshotId, blueprint) {
    const current = normalizeState(state, blueprint, state?.chatId);
    const snapshot = current.snapshots.find(item => item.id === snapshotId);
    if (!snapshot) throw new Error("Snapshot not found.");
    if (snapshot.chatId !== current.chatId || snapshot.blueprintId !== current.blueprintId || snapshot.sourceFingerprint !== current.sourceFingerprint) throw new Error("Snapshot belongs to another chat or blueprint.");
    const restored = normalizeState({ ...snapshot.state, snapshots: current.snapshots }, blueprint, current.chatId);
    return clone(restored);
}
export function resetPlaythroughState(state, blueprint, { confirm = false, label = "Pre-reset recovery" } = {}) {
    if (confirm !== true) throw new Error("Reset requires explicit confirmation: { confirm: true }.");
    const current = normalizeState(state, blueprint, state?.chatId);
    const saved = createPlaythroughSnapshot(current, label);
    const clean = createPlaythroughState(blueprint, current.chatId);
    clean.snapshots = clone(saved.state.snapshots);
    return { state: clean, snapshot: saved.snapshot };
}
export function migratePlaythroughState(rawState, blueprint, chatId = rawState?.chatId) {
    try {
        if (!isObject(rawState)) throw new Error("No recoverable playthrough metadata was supplied.");
        if (rawState.schemaVersion === SCHEMA_VERSION) return { ok: true, state: normalizeState(rawState, blueprint, chatId), migrated: false, errors: [] };
        if (rawState.schemaVersion != null && rawState.schemaVersion > SCHEMA_VERSION) throw new Error("Playthrough state schema is newer than this extension supports.");
        const identity = getBlueprintIdentity(blueprint);
        const rawBlueprintId = rawState.blueprintId ?? rawState.scenarioId ?? identity.blueprintId;
        const rawFingerprint = rawState.sourceFingerprint ?? rawState.contentHash ?? identity.sourceFingerprint;
        if (String(rawBlueprintId) !== identity.blueprintId || String(rawFingerprint) !== identity.sourceFingerprint) throw new Error("Legacy playthrough metadata is bound to a different blueprint.");
        const migrated = {
            schemaVersion: SCHEMA_VERSION, ...identity, chatId: String(chatId ?? rawState.chatId ?? ""),
            currentStoryDate: (() => {
                const value = Object.hasOwn(rawState, "currentStoryDate") ? rawState.currentStoryDate : rawState.storyDate;
                return value == null || value === "" ? null : value;
            })(),
            discoveredIds: rawState.discoveredIds ?? [],
            stateOverlay: rawState.stateOverlay ?? { disabledIds: [], activeVariantIds: rawState.activeVariants ?? [], values: {}, variantSelectionEnabled: (rawState.activeVariants ?? []).length > 0 },
            currentScene: rawState.currentScene ?? null, currentLocation: rawState.currentLocation ?? null,
            activeCharacterIds: rawState.activeCharacterIds ?? [], progressionFlags: rawState.progressionFlags ?? {}, snapshots: rawState.snapshots ?? []
        };
        for (const [key, value] of Object.entries(rawState)) if (!Object.hasOwn(migrated, key) && !LEGACY_KEYS.includes(key)) migrated[key] = clone(value);
        return { ok: true, state: normalizeState(migrated, blueprint, chatId), migrated: true, errors: [] };
    } catch (error) { return { ok: false, state: null, migrated: false, errors: [error.message], recoverableRaw: clone(rawState) }; }
}
export function validateStateProposal(proposal, blueprint, currentState, policy = {}) {
    const requireApproval = policy.trustedAutomaticApplication !== true || policy.requireApproval === true;
    try {
        const parsed = typeof proposal === "string" ? JSON.parse(proposal) : clone(proposal);
        if (!isObject(parsed)) throw new Error("Proposal must be a JSON object.");
        const patch = parsed.patch ?? parsed;
        if (!isObject(patch)) throw new Error("Proposal patch must be an object.");
        const allowed = new Set(["currentStoryDate", "discoveredIds", "stateOverlay", "currentScene", "currentLocation", "activeCharacterIds", "progressionFlags"]);
        for (const key of Object.keys(patch)) if (!allowed.has(key)) throw new Error("Unsupported proposed state field: " + key);
        const result = applyPlaythroughStatePatch(currentState, patch, blueprint);
        if (requireApproval) return { ok: true, approved: false, requiresApproval: true, patch: clone(patch), proposedState: result.state, state: clone(currentState), errors: [] };
        return { ok: true, approved: true, requiresApproval: false, patch: clone(patch), proposedState: result.state, state: result.state, errors: [] };
    } catch (error) { return { ok: false, approved: false, requiresApproval: requireApproval, patch: null, proposedState: null, state: clone(currentState), errors: [error.message] }; }
}
export const PLAYTHROUGH_STATE_SCHEMA_VERSION = SCHEMA_VERSION;
export const PLAYTHROUGH_STATE_MAX_SNAPSHOTS = MAX_SNAPSHOTS;
