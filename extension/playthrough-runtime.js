import {
    createPlaythroughState, validatePlaythroughState, migratePlaythroughState, getBlueprintIdentity,
    createPlaythroughSnapshot, restorePlaythroughSnapshot, resetPlaythroughState,
    buildEffectiveScenario, getScenarioEdits
} from "./playthrough-state.js";
import { createPlaythroughStateStore, resolvePlaythroughIdentity } from "./playthrough-store.js";

const store = createPlaythroughStateStore();
const sessions = new Map();
const runtimeMutationQueues = new Map();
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
    const identity = resolvePlaythroughIdentity(context);
    return identity.valid ? identity.chatId : "";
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

function enqueueRuntimeMutation(storageKey, operation) {
    const previous = runtimeMutationQueues.get(storageKey) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    runtimeMutationQueues.set(storageKey, current);
    current.finally(() => {
        if (runtimeMutationQueues.get(storageKey) === current) runtimeMutationQueues.delete(storageKey);
    }).catch(() => {});
    return current;
}

function supersedePendingMutations(session) {
    if (!session) return 0;
    session.mutationEpoch = (session.mutationEpoch || 0) + 1;
    session.mutationVersion = (session.mutationVersion || 0) + 1;
    return session.mutationVersion;
}

function replaceStateObject(target, source) {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, structuredClone(source));
}

function cacheSession(identity, blueprint, record, state, readOnly = false) {
    const session = {
        identity, blueprint, record, state: structuredClone(state),
        committedState: structuredClone(state), readOnly,
        mutationEpoch: 0, mutationVersion: 0
    };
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

    // Capture each caller's mutation synchronously, but select the revision only
    // after this operation reaches the per-chat runtime queue.
    const capturedState = structuredClone(session.state);
    const capturedEpoch = session.mutationEpoch || 0;
    const capturedVersion = (session.mutationVersion || 0) + 1;
    session.mutationVersion = capturedVersion;

    return enqueueRuntimeMutation(identity.storageKey, async () => {
        if (sessions.get(identity.storageKey) !== session || capturedEpoch !== (session.mutationEpoch || 0)) {
            return { superseded: true, revision: session.record?.revision || 0, generation: session.record?.generation || 0, state: session.state };
        }
        const rollbackIfUnchanged = () => {
            if (capturedEpoch === (session.mutationEpoch || 0) &&
                capturedVersion === (session.mutationVersion || 0) &&
                sameState(session.state, capturedState)) {
                replaceStateObject(session.state, session.committedState);
            }
        };
        if (options.signal?.aborted) {
            rollbackIfUnchanged();
            throw options.signal.reason instanceof Error ? options.signal.reason
                : Object.assign(new Error("Playthrough state persistence was cancelled."), { name: "AbortError" });
        }
        if (session.readOnly || !session.record) {
            rollbackIfUnchanged();
            throw new Error("Playthrough state is read-only because durable IndexedDB storage is unavailable.");
        }
        const checked = validatePlaythroughState(capturedState, session.blueprint, identity.chatId);
        if (!checked.valid) {
            rollbackIfUnchanged();
            throw new Error("Refusing to persist invalid playthrough state: " + checked.errors.join("; "));
        }

        let record;
        try {
            record = await activeStore.write(identity, {
                blueprintId: checked.state.blueprintId, state: checked.state,
                expectedRevision: session.record.revision, expectedGeneration: session.record.generation,
                incrementGeneration: options.incrementGeneration === true,
                rawRecovery: session.record.rawRecovery,
                signal: options.signal
            });
        } catch (error) {
            // Roll back only if no newer mutation has been captured or applied.
            rollbackIfUnchanged();
            throw error;
        }

        // The database commit is real even if reset/restore invalidated this
        // operation while IndexedDB was pending. Keep its revision for the
        // replacement queued behind it, but never project its state over newer
        // in-memory mutations.
        session.record = record;
        session.committedState = structuredClone(checked.state);
        if (capturedEpoch === (session.mutationEpoch || 0) &&
            capturedVersion === (session.mutationVersion || 0) &&
            sameState(session.state, capturedState) && context.chatMetadata) {
            context.chatMetadata.functionlabPlaythroughState = {
                ...structuredClone(checked.state), revision: record.revision, generation: record.generation
            };
        }
        return { revision: record.revision, generation: record.generation, state: session.state };
    });
}

async function replaceChatStateInQueue(identity, context, blueprint, nextState, options, activeStore) {
    const checked = validatePlaythroughState(nextState, blueprint, identity.chatId);
    if (!checked.valid) throw new Error("Replacement playthrough state is invalid: " + checked.errors.join("; "));

    // Read the authoritative revision only after all earlier runtime mutations
    // for this chat have completed. The store still enforces its own CAS check.
    const existing = await activeStore.read(identity);
    if (existing.status !== "valid" && existing.status !== "missing") {
        throw new Error(existing.error || "Cannot safely replace an unreadable playthrough record.");
    }
    const previousRecord = existing.record || null;
    const record = await activeStore.write(identity, {
        blueprintId: checked.state.blueprintId, state: checked.state,
        expectedRevision: previousRecord?.revision || 0,
        expectedGeneration: previousRecord?.generation || 0,
        incrementGeneration: options.incrementGeneration !== false,
        rawRecovery: [
            ...(previousRecord?.rawRecovery || []),
            ...(options.rawRecovery || []),
            { key: options.recoveryKey || "pre-replacement-state", raw: previousRecord?.state ?? null }
        ]
    });

    let session = sessions.get(identity.storageKey);
    if (!session) {
        session = cacheSession(identity, blueprint, record, checked.state);
    } else {
        session.blueprint = blueprint;
        session.record = record;
        session.readOnly = false;
        session.committedState = structuredClone(checked.state);
        replaceStateObject(session.state, checked.state);
        // Invalidate queued saves that captured the pre-replacement state,
        // including saves requested while this replacement was pending.
        session.mutationEpoch = (session.mutationEpoch || 0) + 1;
        session.mutationVersion = (session.mutationVersion || 0) + 1;
    }
    if (context.chatMetadata) context.chatMetadata.functionlabPlaythroughState = {
        ...structuredClone(session.state), revision: record.revision, generation: record.generation
    };
    return { state: session.state, revision: record.revision, generation: record.generation };
}

export async function replaceChatState(context = {}, blueprint, nextState, options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    if (!identity.valid) throw new Error(identity.error);
    const session = sessions.get(identity.storageKey);
    if (options.supersedePending) supersedePendingMutations(session);
    const replacementState = structuredClone(nextState);
    return enqueueRuntimeMutation(identity.storageKey, () =>
        replaceChatStateInQueue(identity, context, blueprint, replacementState, options, activeStore));
}

export async function createChatSnapshot(context = {}, label = "Manual snapshot", now = new Date().toISOString(), options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    return enqueueRuntimeMutation(identity.storageKey, async () => {
        const current = sessions.get(identity.storageKey);
        if (!current) throw new Error("Playthrough state has not been loaded.");
        const capturedState = structuredClone(current.state);
        const capturedVersion = current.mutationVersion || 0;
        const created = createPlaythroughSnapshot(capturedState, label, now);
        try {
            await replaceChatStateInQueue(identity, context, current.blueprint, created.state, {
                ...options, incrementGeneration: false, recoveryKey: "pre-snapshot-state",
                rawRecovery: [{ key: "pre-snapshot-state", raw: current.record?.state ?? current.state }]
            }, activeStore);
            return created.snapshot;
        } catch (error) {
            if (current.mutationVersion === capturedVersion && sameState(current.state, capturedState) &&
                !sameState(current.state, current.committedState)) {
                replaceStateObject(current.state, current.committedState);
                current.mutationEpoch = (current.mutationEpoch || 0) + 1;
                current.mutationVersion = (current.mutationVersion || 0) + 1;
            }
            throw error;
        }
    });
}

export async function restoreChatSnapshot(context = {}, snapshotId, options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    supersedePendingMutations(session);
    const supersedeVersion = session.mutationVersion;
    return enqueueRuntimeMutation(identity.storageKey, async () => {
        const current = sessions.get(identity.storageKey);
        if (!current) throw new Error("Playthrough state has not been loaded.");
        try {
            const restored = restorePlaythroughSnapshot(current.state, snapshotId, current.blueprint);
            return await replaceChatStateInQueue(identity, context, current.blueprint, restored, {
                ...options, recoveryKey: "pre-snapshot-restore-state",
                rawRecovery: [{ key: "pre-snapshot-restore-state", raw: current.record?.state ?? current.state }]
            }, activeStore);
        } catch (error) {
            if (current.mutationVersion === supersedeVersion &&
                !sameState(current.state, current.committedState)) {
                replaceStateObject(current.state, current.committedState);
                current.mutationEpoch = (current.mutationEpoch || 0) + 1;
                current.mutationVersion = (current.mutationVersion || 0) + 1;
            }
            throw error;
        }
    });
}

export async function resetChatState(context = {}, options = {}) {
    const activeStore = options.store || store;
    const identity = resolvePlaythroughIdentity(context);
    const session = identity.valid ? sessions.get(identity.storageKey) : null;
    if (!session) throw new Error(identity.error || "Playthrough state has not been loaded.");
    const supersedeVersion = supersedePendingMutations(session);
    return enqueueRuntimeMutation(identity.storageKey, async () => {
        const current = sessions.get(identity.storageKey);
        if (!current) throw new Error("Playthrough state has not been loaded.");
        const reset = resetPlaythroughState(current.state, current.blueprint, options);
        try {
            const committed = await replaceChatStateInQueue(identity, context, current.blueprint, reset.state, {
                ...options, recoveryKey: "pre-reset-state",
                rawRecovery: [{ key: "pre-reset-state", raw: current.record?.state ?? current.state }]
            }, activeStore);
            return { ...committed, snapshot: reset.snapshot };
        } catch (error) {
            // A failed destructive operation must not leave an uncommitted
            // proposal visible as though it were durable.
            if (current.mutationVersion === supersedeVersion &&
                sameState(current.state, current.committedState) === false) {
                replaceStateObject(current.state, current.committedState);
                current.mutationEpoch = (current.mutationEpoch || 0) + 1;
                current.mutationVersion = (current.mutationVersion || 0) + 1;
            }
            throw error;
        }
    });
}

export function buildDynamicPlaythroughPromptSource(blueprint, state) {
    const checked = validatePlaythroughState(state, blueprint, state?.chatId);
    if (!checked.valid) throw new Error("Cannot build prompt state from invalid playthrough data: " + checked.errors.join("; "));
    const current = checked.state;
    // The effective scenario merges immutable blueprint lore with per-chat edits
    // (overrides, additions, deletions) so generation sees exactly what the UI displays.
    const effectiveSource = buildEffectiveScenario(blueprint, current);
    const effectivePieces = Array.isArray(effectiveSource.lorePieces) ? effectiveSource.lorePieces : [];
    const discovered = new Set(current.discoveredIds || []);
    const visibleIds = new Set(effectivePieces
        .filter(piece => piece?.hidden !== true || discovered.has(String(piece?.id)))
        .map(piece => String(piece?.id)));
    const activeCharacters = (current.activeCharacterIds || []).filter(id => visibleIds.has(String(id))).map(id =>
        effectivePieces.find(piece => String(piece?.id) === String(id) &&
            String(piece?.type || "").toLowerCase() === "character")
    ).filter(Boolean).map(piece => structuredClone(piece));
    const usedIds = new Set(effectivePieces.map(piece => String(piece?.id ?? "")));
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
    return { ...effectiveSource, playthroughState: statePrompt, activeCharacters };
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
