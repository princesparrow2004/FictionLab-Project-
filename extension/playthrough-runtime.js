import {
    createPlaythroughState, validatePlaythroughState, migratePlaythroughState, getBlueprintIdentity,
    createPlaythroughSnapshot, restorePlaythroughSnapshot, resetPlaythroughState
} from "./playthrough-state.js";
import { createPlaythroughStateStore, resolvePlaythroughIdentity } from "./playthrough-store.js";

const store = createPlaythroughStateStore();
const sessions = new Map();
const STATE_KEYS = ["functionlabPlaythroughState", "playthroughState"];
const ROOT_STATE_KEYS = new Set([
    "schemaVersion", "blueprintId", "sourceFingerprint", "chatId", "currentStoryDate",
    "storyDate", "discoveredIds", "stateOverlay", "activeVariants", "currentScene",
    "currentLocation", "activeCharacterIds", "progressionFlags", "snapshots"
]);
const ROOT_STATE_PAYLOAD_KEYS = new Set([
    "currentStoryDate", "storyDate", "discoveredIds", "stateOverlay", "activeVariants",
    "currentScene", "currentLocation", "activeCharacterIds", "progressionFlags", "snapshots"
]);

function chatIdOf(context) {
    const value = context?.chatId ?? context?.chatMetadata?.chatId;
    return value == null ? "" : String(value);
}

function metadataCandidates(metadata) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
    const candidates = [];
    for (let i = 0; i < STATE_KEYS.length; i++) {
        const key = STATE_KEYS[i];
        if (Object.hasOwn(metadata, key)) {
            const wrapper = metadata[key];
            const raw = wrapper?.state && typeof wrapper.state === "object" ? wrapper.state : wrapper;
            candidates.push({ key, priority: i, raw: structuredClone(raw), originalRaw: structuredClone(wrapper), revision: Number(wrapper?.revision ?? raw?.revision) || 0, generation: Number(wrapper?.generation ?? raw?.generation) || 0 });
        }
    }
    if ([...ROOT_STATE_PAYLOAD_KEYS].some(key => Object.hasOwn(metadata, key))) {
        const rawState = {};
        for (const key of ROOT_STATE_KEYS) if (Object.hasOwn(metadata, key)) rawState[key] = structuredClone(metadata[key]);
        candidates.push({ key: "$root", priority: 2, raw: rawState, originalRaw: structuredClone(metadata), revision: Number(metadata.revision) || 0, generation: Number(metadata.generation) || 0 });
    }
    return candidates;
}

function normalizeCandidate(candidate, blueprint, chatId) {
    const raw = candidate.raw;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, raw: candidate.raw, error: "Metadata candidate is not an object." };
    const sourceChatId = raw.chatId ?? candidate.originalRaw?.chatId;
    if (sourceChatId != null && String(sourceChatId) !== String(chatId)) {
        return { ok: false, foreignChat: true, raw: candidate.raw, error: "Metadata belongs to a different chat; it will not be copied implicitly." };
    }
    let result;
    if (raw.schemaVersion === 1) {
        const identity = getBlueprintIdentity(blueprint);
        const sourceBlueprintId = raw.blueprintId ?? candidate.originalRaw?.blueprintId;
        const sourceFingerprint = raw.sourceFingerprint ?? candidate.originalRaw?.sourceFingerprint;
        if ((sourceBlueprintId != null && String(sourceBlueprintId) !== identity.blueprintId) ||
            (sourceFingerprint != null && String(sourceFingerprint) !== identity.sourceFingerprint)) {
            return { ok: false, raw: candidate.raw, error: "Playthrough state identity does not match this blueprint." };
        }
        const legacyShape = Object.hasOwn(raw, "storyDate") || Object.hasOwn(raw, "activeVariants") || raw.currentStoryDate === "";
        result = legacyShape ? { valid: false, errors: ["Recognized legacy schema-v1 fields require migration."] }
            : validatePlaythroughState(raw, blueprint, chatId);
        if (!result.valid) {
            const legacy = structuredClone(raw);
            delete legacy.schemaVersion;
            const migrated = migratePlaythroughState(legacy, blueprint, chatId);
            if (migrated.ok) return { ok: true, state: migrated.state, migrated: true, raw: candidate.raw };
            return { ok: false, raw: candidate.raw, error: [...result.errors, ...migrated.errors].join("; ") };
        }
        return { ok: true, state: result.state, migrated: false, raw: candidate.raw };
    }
    result = migratePlaythroughState(raw, blueprint, chatId);
    return result.ok
        ? { ok: true, state: result.state, migrated: result.migrated, raw: candidate.raw }
        : { ok: false, raw: candidate.raw, error: result.errors.join("; ") };
}

function sameState(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function cacheSession(identity, blueprint, record, state, readOnly = false) {
    const session = { identity, blueprint, record, state: structuredClone(state), committedState: structuredClone(state), readOnly };
    sessions.set(identity.storageKey, session);
    return session;
}

export function readChatState(context = {}) {
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) return null;
    const session = sessions.get(identity.storageKey);
    return session ? session.state : null;
}

export async function loadChatState(context = {}, blueprint, options = {}) {
    const activeStore = options.store || store;
    if (!blueprint || !Array.isArray(blueprint.lorePieces)) {
        return { status: "blueprint-unavailable", state: null, error: "A validated scenario blueprint is required to load playthrough state." };
    }
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) return { status: "identity-unavailable", state: null, error: identity.error };
    const stored = await activeStore.read(identity);
    const metadata = context.chatMetadata || {};
    const candidates = metadataCandidates(metadata).map(candidate => ({
        ...candidate, normalized: normalizeCandidate(candidate, blueprint, identity.chatId)
    }));
    const valid = candidates.filter(item => item.normalized.ok)
        .sort((a, b) => b.generation - a.generation || b.revision - a.revision || a.priority - b.priority);

    if (stored.status === "valid") {
        const checked = validatePlaythroughState(stored.record.state, blueprint, identity.chatId);
        if (!checked.valid || stored.record.blueprintId !== String(checked.state.blueprintId)) {
            const blueprintChanged = stored.record.chatId === identity.chatId &&
                stored.record.scopeKey === identity.scopeKey &&
                stored.record.state?.chatId === identity.chatId &&
                stored.record.state?.blueprintId !== String(blueprint.id ?? blueprint.displayName ?? "");
            if (!options.allowBlueprintReplacement || !blueprintChanged) {
                return { status: "recovery-required", state: null, error: "IndexedDB playthrough record failed schema or blueprint validation.", recoverableRaw: stored.record };
            }
            const fresh = createPlaythroughState(blueprint, identity.chatId);
            const replacement = await activeStore.write(identity, {
                blueprintId: fresh.blueprintId, state: fresh,
                expectedRevision: stored.record.revision, expectedGeneration: stored.record.generation,
                incrementGeneration: true,
                rawRecovery: [...(stored.record.rawRecovery || []), { key: "previous-blueprint-state", raw: stored.record }]
            });
            const replaced = cacheSession(identity, blueprint, replacement, fresh);
            metadata.functionlabPlaythroughState = { ...structuredClone(fresh), revision: replacement.revision, generation: replacement.generation };
            return { status: "blueprint-replaced-clean", state: replaced.state, revision: replacement.revision, generation: replacement.generation };
        }
        const session = cacheSession(identity, blueprint, stored.record, checked.state);
        metadata.functionlabPlaythroughState = { ...structuredClone(checked.state), revision: stored.record.revision, generation: stored.record.generation };
        return { status: "loaded", state: session.state, revision: stored.record.revision, generation: stored.record.generation };
    }
    if (stored.status === "corrupt") {
        return { status: "recovery-required", state: null, error: stored.error, recoverableRaw: stored.raw };
    }
    if (stored.status !== "missing") {
        if (valid.length) {
            const chosen = valid[0];
            if (valid.length > 1 && valid[1].revision === chosen.revision && valid[1].generation === chosen.generation &&
                !sameState(valid[1].normalized.state, chosen.normalized.state)) {
                return { status: "metadata-conflict", state: null, error: "Metadata candidates have equal revision and generation but conflicting values.", recoverableRaw: candidates.map(item => item.originalRaw) };
            }
            const session = cacheSession(identity, blueprint, null, chosen.normalized.state, true);
            return { status: "storage-unavailable-readonly", state: session.state, error: stored.error || "Durable storage is unavailable." };
        }
        return { status: stored.status, state: null, error: stored.error || "Durable playthrough storage is unavailable." };
    }
    if (valid.length > 1 && valid[1].revision === valid[0].revision && valid[1].generation === valid[0].generation &&
        !sameState(valid[1].normalized.state, valid[0].normalized.state)) {
        return { status: "metadata-conflict", state: null, error: "Metadata candidates have equal revision and generation but conflicting values.", recoverableRaw: candidates.map(item => item.raw) };
    }
    const meaningfulCandidates = candidates.filter(item => item.raw !== null && item.raw !== undefined);
    if (!valid.length && meaningfulCandidates.length && !options.allowBlueprintReplacement &&
        !meaningfulCandidates.every(item => item.normalized.foreignChat === true)) {
        return { status: "recovery-required", state: null, error: "All existing metadata candidates are malformed or incompatible; original values were preserved.", recoverableRaw: candidates.map(item => item.raw) };
    }
    const state = valid[0]?.normalized.state || createPlaythroughState(blueprint, identity.chatId);
    const rawRecovery = candidates.map(item => ({ key: item.key, raw: item.originalRaw }));
    try {
        const record = await activeStore.write(identity, {
            blueprintId: state.blueprintId, state, expectedRevision: 0, expectedGeneration: 0, rawRecovery
        });
        const session = cacheSession(identity, blueprint, record, state);
        metadata.functionlabPlaythroughState = { ...structuredClone(state), revision: record.revision, generation: record.generation };
        return { status: valid.length ? "migrated" : "initialized", state: session.state, revision: record.revision, generation: record.generation };
    } catch (error) {
        return { status: error?.code || "persistence-failed", state: null, error: error?.message || String(error), recoverableRaw: candidates.map(item => item.raw) };
    }
}

export async function persistChatState(context = {}, options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) throw new Error(identity.error);
    const session = sessions.get(identity.storageKey);
    if (!session) throw new Error("Playthrough state has not been loaded for this chat.");
    if (session.readOnly || !session.record) {
        for (const key of Object.keys(session.state)) delete session.state[key];
        Object.assign(session.state, structuredClone(session.committedState));
        throw new Error("Playthrough state is read-only because durable IndexedDB storage is unavailable.");
    }
    const state = validatePlaythroughState(session.state, session.blueprint, identity.chatId);
    if (!state.valid) throw new Error("Refusing to persist invalid playthrough state: " + state.errors.join("; "));
    const previousState = structuredClone(session.record.state);
    let record;
    try {
        record = await activeStore.write(identity, {
            blueprintId: state.state.blueprintId, state: state.state,
            expectedRevision: session.record.revision, expectedGeneration: session.record.generation,
            incrementGeneration: options.incrementGeneration === true,
            rawRecovery: session.record.rawRecovery
        });
    } catch (error) {
        for (const key of Object.keys(session.state)) delete session.state[key];
        Object.assign(session.state, previousState);
        throw error;
    }
    session.record = record;
    for (const key of Object.keys(session.state)) delete session.state[key];
    Object.assign(session.state, structuredClone(state.state));
    session.committedState = structuredClone(state.state);
    const mappedSession = sessions.get(identity.storageKey);
    if (!mappedSession || (mappedSession.record?.revision || 0) < record.revision) sessions.set(identity.storageKey, session);
    if (context.chatMetadata && resolvePlaythroughIdentity(context).storageKey === identity.storageKey) {
        context.chatMetadata.functionlabPlaythroughState = {
            ...structuredClone(session.state), revision: record.revision, generation: record.generation
        };
    }
    return { revision: record.revision, generation: record.generation, state: session.state };
}


export async function replaceChatState(context = {}, blueprint, nextState, options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) throw new Error(identity.error);
    const checked = validatePlaythroughState(nextState, blueprint, identity.chatId);
    if (!checked.valid) throw new Error("Replacement playthrough state is invalid: " + checked.errors.join("; "));
    const existing = await activeStore.read(identity);
    if (existing.status !== "valid" && existing.status !== "missing") throw new Error(existing.error || "Cannot safely replace an unreadable playthrough record.");
    const record = await activeStore.write(identity, {
        blueprintId: checked.state.blueprintId, state: checked.state,
        expectedRevision: existing.record?.revision || 0,
        expectedGeneration: existing.record?.generation || 0,
        incrementGeneration: options.incrementGeneration !== false,
        rawRecovery: [...(existing.record?.rawRecovery || []), ...(options.rawRecovery || []), { key: "pre-restore-state", raw: existing.record?.state ?? null }]
    });
    const session = cacheSession(identity, blueprint, record, checked.state);
    if (context.chatMetadata) context.chatMetadata.functionlabPlaythroughState = {
        ...structuredClone(session.state), revision: record.revision, generation: record.generation
    };
    return { state: session.state, revision: record.revision, generation: record.generation };
}



export async function createChatSnapshot(context = {}, label = "Manual snapshot", now = new Date().toISOString(), options = {}) {
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    const created = createPlaythroughSnapshot(session.state, label, now);
    await replaceChatState(context, session.blueprint, created.state, {
        ...options, incrementGeneration: false, rawRecovery: [{ key: "pre-snapshot-state", raw: session.record?.state ?? session.state }]
    });
    return created.snapshot;
}

export async function restoreChatSnapshot(context = {}, snapshotId, options = {}) {
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    const restored = restorePlaythroughSnapshot(session.state, snapshotId, session.blueprint);
    return replaceChatState(context, session.blueprint, restored, {
        ...options, rawRecovery: [{ key: "pre-snapshot-restore-state", raw: session.record?.state ?? session.state }]
    });
}

export async function resetChatState(context = {}, options = {}) {
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    const reset = resetPlaythroughState(session.state, session.blueprint, options);
    const committed = await replaceChatState(context, session.blueprint, reset.state, {
        ...options, rawRecovery: [{ key: "pre-reset-state", raw: session.record?.state ?? session.state }]
    });
    return { ...committed, snapshot: reset.snapshot };
}

export function buildDynamicPlaythroughPromptSource(blueprint, state) {
    const checked = validatePlaythroughState(state, blueprint, state?.chatId);
    if (!checked.valid) throw new Error("Cannot build prompt state from invalid playthrough data: " + checked.errors.join("; "));
    const current = checked.state;
    const discovered = new Set(current.discoveredIds || []);
    const visibleIds = new Set((blueprint.lorePieces || [])
        .filter(piece => piece?.hidden !== true || discovered.has(String(piece?.id)))
        .map(piece => String(piece?.id)));
    const activeCharacters = (current.activeCharacterIds || []).filter(id => visibleIds.has(String(id))).map(id =>
        blueprint.lorePieces.find(piece => String(piece?.id) === String(id) &&
            String(piece?.type || "").toLowerCase() === "character")
    ).filter(Boolean).map(piece => structuredClone(piece));
    const usedIds = new Set((blueprint.lorePieces || []).map(piece => String(piece?.id ?? "")));
    let stateRecordId = "__fictionlab_runtime_state__";
    while (usedIds.has(stateRecordId)) stateRecordId += "_";
    const previousStateSection = Array.isArray(blueprint.playthroughState)
        ? blueprint.playthroughState[0] : blueprint.playthroughState;
    const statePrompt = [{
        ...(["placement", "role", "depth", "pinned", "order"].reduce((out, key) => {
            if (previousStateSection && Object.hasOwn(previousStateSection, key)) out[key] = previousStateSection[key];
            return out;
        }, {})),
        id: stateRecordId,
        title: "Current Playthrough State",
        content: JSON.stringify({
            currentStoryDate: current.currentStoryDate,
            currentScene: current.currentScene,
            currentLocation: current.currentLocation,
            activeCharacterIds: activeCharacters.map(piece => String(piece.id)),
            discoveredIds: current.discoveredIds,
            activeVariantIds: (current.stateOverlay?.activeVariantIds || []).filter(id => visibleIds.has(String(id))),
            progressionFlags: current.progressionFlags
        }, null, 2)
    }];
    return { ...blueprint, playthroughState: statePrompt, activeCharacters };
}

export function getPlaythroughSessionStatus(context = {}) {
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) return { status: "identity-unavailable", error: identity.error };
    const session = sessions.get(identity.storageKey);
    if (!session) return { status: "not-loaded" };
    return { status: session.readOnly ? "read-only" : "ready", revision: session.record?.revision || 0, generation: session.record?.generation || 0 };
}

export function invalidateChatState(context = {}) {
    const identity = resolvePlaythroughIdentity(context);
    if (identity.valid) sessions.delete(identity.storageKey);
}
