const SCHEMA_VERSION = 1;
const MAX_SNAPSHOTS = 20;
const LEGACY_KEYS = ["storyDate", "discoveredIds", "activeVariants"];
const SCENARIO_EDITS_SCHEMA_VERSION = 1;

// Supported editable record types (mirrors runtime-contract FICTIONLAB_RECORD_TYPES).
export const SCENARIO_RECORD_TYPES = Object.freeze([
    "rule", "character", "intimacy", "location", "faction", "item", "lore",
    "secret", "monster", "starts", "event"
]);

function isPlainString(value) { return typeof value === "string"; }
function isPlainBoolean(value) { return typeof value === "boolean"; }
function isFiniteNumber(value) { return typeof value === "number" && Number.isFinite(value); }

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
        currentScene: null, currentLocation: null, activeCharacterIds: [], progressionFlags: {}, snapshots: [],
        scenarioEdits: defaultScenarioEdits()
    };
}
// ---------------------------------------------------------------------------
// Scenario edits (mutable per-chat scenario management)
// ---------------------------------------------------------------------------

/** Default empty scenario-edits structure for a chat. */
export function defaultScenarioEdits() {
    return {
        schemaVersion: SCENARIO_EDITS_SCHEMA_VERSION,
        overrides: {},
        added: [],
        deleted: [],
        metadata: {}
    };
}

function validateTriggerValue(value) {
    if (typeof value === "string") return value.trim().length > 0 ? value.trim() : null;
    if (value && typeof value === "object") {
        const selected = value.value ?? value.trigger ?? value.text;
        return typeof selected === "string" && selected.trim().length > 0 ? selected.trim() : null;
    }
    return null;
}
function normalizeTriggers(value) {
    if (value === null || value === undefined) return [];
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed ? [trimmed] : [];
    }
    if (Array.isArray(value)) {
        const out = [];
        for (const item of value) {
            const t = validateTriggerValue(item);
            if (t) out.push(t);
        }
        return out;
    }
    throw new Error("triggers must be a string or an array of trigger strings/objects.");
}
function normalizeWeight(value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("weight must be a finite number.");
        return Math.max(-100, Math.min(100, Math.round(value)));
    }
    throw new Error("weight must be a finite number or null.");
}
function normalizeLinkedPieces(value, ids) {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value)) throw new Error("linkedPieces must be an array.");
    const out = [];
    for (const raw of value) {
        const id = typeof raw === "object" && raw !== null ? String(raw.id ?? "") : String(raw ?? "");
        const trimmed = id.trim();
        if (!trimmed) continue;
        if (!ids.has(trimmed)) throw new Error("linkedPieces references unknown record ID: " + trimmed);
        if (!out.includes(trimmed)) out.push(trimmed);
    }
    return out;
}
function validateRecordType(value) {
    if (!isPlainString(value) || !SCENARIO_RECORD_TYPES.includes(value)) {
        throw new Error("record type must be one of: " + SCENARIO_RECORD_TYPES.join(", "));
    }
    return value;
}
function normalizeEditableRecord(raw, blueprint, isNew = false, validIds = null) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("scenario record must be an object.");
    }
    checkUnsafeKeys(raw, "record");
    const ids = blueprintIds(blueprint);
    const allIds = new Set(ids.keys());
    if (validIds) for (const id of validIds) allIds.add(id);
    // For new records, the ID is generated; for edits, the ID must exist.
    const id = isNew ? String(raw.id ?? crypto.randomUUID?.() ?? fallbackUuid()).trim()
        : String(raw.id ?? "").trim();
    if (!id) throw new Error("scenario record must have a stable ID.");
    if (!isNew && !allIds.has(id)) throw new Error("unknown record ID: " + id);
    const title = String(raw.title ?? "Untitled record").trim();
    if (!title) throw new Error("record title is required.");
    validateRecordType(raw.type);
    const triggers = normalizeTriggers(raw.triggers);
    const weight = normalizeWeight(raw.weight);
    const pinned = raw.pinned === true;
    const hidden = raw.hidden === true;
    const smartActivation = raw.smartActivation === false ? false : true;
    const description = typeof raw.description === "string" ? raw.description : "";
    const content = typeof raw.content === "string" ? raw.content : "";
    const linkedPieces = normalizeLinkedPieces(raw.linkedPieces, allIds);
    const imageUrl = typeof raw.imageUrl === "string" ? raw.imageUrl : "";
    const avatar = typeof raw.avatar === "string" ? raw.avatar : "";
    const image = typeof raw.image === "string" ? raw.image : "";
    const avatarURL = typeof raw.avatarURL === "string" ? raw.avatarURL : "";
    const record = {
        id, title, type: raw.type, description, content, triggers, weight, pinned, hidden,
        smartActivation, linkedPieces, imageUrl, avatar, image, avatarURL
    };
    // Preserve unknown source properties (non-standard fields).
    const standard = new Set(["id","title","content","description","type","triggers","linkedPieces",
        "weight","pinned","hidden","smartActivation","color","traits","avatarURL","isPlayable",
        "isSceneBackground","areaNotification","isStartLocation","imageUrl","avatar","image"]);
    for (const [key, value] of Object.entries(raw)) {
        if (!standard.has(key)) {
            plainJson(value, "record." + key);
            record[key] = clone(value);
        }
    }
    return record;
}
function fallbackUuid() {
    return "fl-edit-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function checkUnsafeKeys(value, path) {
    if (value === null || typeof value !== "object") return;
    // Detect prototype pollution: a plain object whose prototype was altered.
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
        throw new Error(path + " has an altered prototype (possible prototype pollution).");
    }
    const keys = Reflect.ownKeys(value);
    for (const key of keys) {
        if (typeof key === "string" && UNSAFE_KEYS.has(key)) {
            throw new Error(path + " contains an unsafe key: " + key);
        }
        const item = value[key];
        if (item && typeof item === "object" && !Array.isArray(item)) {
            checkUnsafeKeys(item, path + "." + String(key));
        }
    }
}
function validateScenarioEdits(edits, blueprint) {
    if (!edits || typeof edits !== "object" || Array.isArray(edits)) {
        throw new Error("scenarioEdits must be an object.");
    }
    checkUnsafeKeys(edits, "scenarioEdits");
    if (edits.schemaVersion !== undefined && edits.schemaVersion !== SCENARIO_EDITS_SCHEMA_VERSION) {
        throw new Error("unsupported scenarioEdits schema version: " + edits.schemaVersion);
    }
    const ids = blueprintIds(blueprint);
    const addedIds = new Set((edits.added || []).map(item => String(item?.id ?? "")).filter(Boolean));
    const out = { schemaVersion: SCENARIO_EDITS_SCHEMA_VERSION, overrides: {}, added: [], deleted: [], metadata: {} };

    // Overrides: keyed by original record ID, partial modifications. Added
    // (custom) records may also carry overrides while they remain in `added`.
    const validOverrideIds = new Set([...ids.keys(), ...addedIds]);

    // Overrides: keyed by original record ID, partial modifications.
    if (edits.overrides !== undefined) {
        if (!isObject(edits.overrides)) throw new Error("scenarioEdits.overrides must be an object.");
        for (const [recordId, patch] of Object.entries(edits.overrides)) {
            if (!validOverrideIds.has(recordId)) throw new Error("scenarioEdits override references unknown record ID: " + recordId);
            if (patch && typeof patch === "object" && !Array.isArray(patch)) {
                const normalized = {};
                if (Object.hasOwn(patch, "title")) normalized.title = String(patch.title).trim();
                if (Object.hasOwn(patch, "type")) {
                    validateRecordType(patch.type);
                    normalized.type = patch.type;
                }
                if (Object.hasOwn(patch, "description")) normalized.description = String(patch.description);
                if (Object.hasOwn(patch, "content")) normalized.content = String(patch.content);
                if (Object.hasOwn(patch, "triggers")) normalized.triggers = normalizeTriggers(patch.triggers);
                if (Object.hasOwn(patch, "weight")) normalized.weight = normalizeWeight(patch.weight);
                if (Object.hasOwn(patch, "pinned")) normalized.pinned = patch.pinned === true;
                if (Object.hasOwn(patch, "hidden")) normalized.hidden = patch.hidden === true;
                if (Object.hasOwn(patch, "smartActivation")) normalized.smartActivation = patch.smartActivation !== false;
                if (Object.hasOwn(patch, "linkedPieces")) normalized.linkedPieces = normalizeLinkedPieces(patch.linkedPieces, ids);
                if (Object.hasOwn(patch, "imageUrl")) normalized.imageUrl = typeof patch.imageUrl === "string" ? patch.imageUrl : "";
                if (Object.hasOwn(patch, "avatar")) normalized.avatar = typeof patch.avatar === "string" ? patch.avatar : "";
                if (Object.hasOwn(patch, "image")) normalized.image = typeof patch.image === "string" ? patch.image : "";
                if (Object.hasOwn(patch, "avatarURL")) normalized.avatarURL = typeof patch.avatarURL === "string" ? patch.avatarURL : "";
                // Preserve unknown override properties.
                for (const [key, value] of Object.entries(patch)) {
                    if (!["id","title","type","description","content","triggers","weight","pinned","hidden",
                        "smartActivation","linkedPieces","imageUrl","avatar","image","avatarURL"].includes(key)) {
                        plainJson(value, "override." + recordId + "." + key);
                        normalized[key] = clone(value);
                    }
                }
                out.overrides[recordId] = normalized;
            }
        }
    }

    // Added records: complete new records.
    if (edits.added !== undefined) {
        if (!Array.isArray(edits.added)) throw new Error("scenarioEdits.added must be an array.");
        const newIds = new Set();
        for (const raw of edits.added) {
            const record = normalizeEditableRecord(raw, blueprint, true, addedIds);
            if (newIds.has(record.id)) throw new Error("scenarioEdits contains duplicate added record ID: " + record.id);
            newIds.add(record.id);
            out.added.push(record);
        }
    }

    // Deleted record IDs.
    if (edits.deleted !== undefined) {
        if (!Array.isArray(edits.deleted)) throw new Error("scenarioEdits.deleted must be an array.");
        const deletedSet = new Set();
        for (const rawId of edits.deleted) {
            const id = String(rawId).trim();
            if (!id) continue;
            if (!ids.has(id) && !addedIds.has(id)) throw new Error("scenarioEdits deleted references unknown record ID: " + id);
            if (deletedSet.has(id)) continue;
            deletedSet.add(id);
            out.deleted.push(id);
        }
    }

    // Modified scenario metadata.
    if (edits.metadata !== undefined) {
        if (!isObject(edits.metadata)) throw new Error("scenarioEdits.metadata must be an object.");
        for (const [key, value] of Object.entries(edits.metadata)) {
            plainJson(value, "scenarioEdits.metadata." + key);
            out.metadata[key] = clone(value);
        }
    }

    return out;
}

/** Merge scenario edits over a blueprint to produce the effective scenario source. */
export function buildEffectiveScenario(blueprint, state) {
    if (!blueprint || !Array.isArray(blueprint.lorePieces)) {
        throw new Error("A validated scenario blueprint is required to build the effective scenario.");
    }
    const edits = getScenarioEdits(state, blueprint);
    const deleted = new Set(edits.deleted || []);
    const overrides = edits.overrides || {};
    const added = Array.isArray(edits.added) ? edits.added : [];

    const effectivePieces = [];
    for (const piece of blueprint.lorePieces) {
        const id = String(piece.id ?? "");
        if (!id || deleted.has(id)) continue;
        const override = overrides[id];
        if (override && typeof override === "object" && !Array.isArray(override)) {
            const merged = { ...structuredClone(piece), ...override };
            // Re-validate weight if present.
            if (Object.hasOwn(override, "weight")) {
                merged.weight = normalizeWeight(override.weight);
            }
            if (Object.hasOwn(override, "triggers")) {
                merged.triggers = normalizeTriggers(override.triggers);
            }
            if (Object.hasOwn(override, "linkedPieces")) {
                merged.linkedPieces = normalizeLinkedPieces(override.linkedPieces, blueprintIds(blueprint));
            }
            effectivePieces.push(merged);
        } else {
            effectivePieces.push(structuredClone(piece));
        }
    }
    for (const addedRecord of added) {
        if (!addedRecord.id || deleted.has(String(addedRecord.id))) continue;
        effectivePieces.push(structuredClone(addedRecord));
    }

    const source = { ...structuredClone(blueprint), lorePieces: effectivePieces };
    if (edits.metadata && typeof edits.metadata === "object") {
        for (const [key, value] of Object.entries(edits.metadata)) {
            source[key] = clone(value);
        }
    }
    return Object.freeze(source);
}

/** Return the scenario-edits sub-state, initializing defaults if absent. */
export function getScenarioEdits(state, blueprint) {
    if (!isObject(state)) return defaultScenarioEdits();
    if (state.scenarioEdits && isObject(state.scenarioEdits)) {
        // Validate and normalize stored edits against the current blueprint.
        try { return validateScenarioEdits(state.scenarioEdits, blueprint); }
        catch { return defaultScenarioEdits(); }
    }
    return defaultScenarioEdits();
}

/** Add a new lore entry to the per-chat scenario edits. */
export function addScenarioEntry(state, entry, blueprint) {
    if (!isObject(state)) throw new Error("A playthrough state is required.");
    if (!blueprint || !Array.isArray(blueprint.lorePieces)) throw new Error("A validated scenario blueprint is required.");
    const edits = getScenarioEdits(state, blueprint);
    const record = normalizeEditableRecord(entry, blueprint, true);
    const next = { ...clone(state), scenarioEdits: clone(edits) };
    next.scenarioEdits.overrides = clone(next.scenarioEdits.overrides);
    next.scenarioEdits.added = clone(next.scenarioEdits.added);
    next.scenarioEdits.deleted = clone(next.scenarioEdits.deleted);
    next.scenarioEdits.metadata = clone(next.scenarioEdits.metadata);
    next.scenarioEdits.added.push(record);
    return applyPlaythroughStatePatch(next, { scenarioEdits: next.scenarioEdits }, blueprint).state;
}

/** Edit an existing lore entry's per-chat override. Preserves the original ID. */
export function editScenarioEntry(state, recordId, changes, blueprint) {
    if (!isObject(state)) throw new Error("A playthrough state is required.");
    const id = String(recordId).trim();
    if (!id) throw new Error("A record ID is required.");
    const edits = getScenarioEdits(state, blueprint);
    const ids = blueprintIds(blueprint);
    const addedIds = new Set((edits.added || []).map(p => String(p.id)).filter(Boolean));
    const validIds = new Set([...ids.keys(), ...addedIds]);
    // Added (custom) records are maintained directly in scenarioEdits.added.
    const addedIndex = (edits.added || []).findIndex(p => String(p.id) === id);
    if (addedIndex >= 0) {
        checkUnsafeKeys(changes, "edit changes");
        const merged = { ...edits.added[addedIndex], ...changes };
        if (merged.id && String(merged.id) !== id) throw new Error("Record ID is immutable and cannot be changed.");
        const normalized = normalizeEditableRecord(merged, blueprint, false, validIds);
        const next = { ...clone(state), scenarioEdits: clone(edits) };
        next.scenarioEdits.added = clone(next.scenarioEdits.added);
        next.scenarioEdits.added[addedIndex] = normalized;
        return applyPlaythroughStatePatch(next, { scenarioEdits: next.scenarioEdits }, blueprint).state;
    }
    if (!ids.has(id)) throw new Error("Unknown record ID: " + id);
    // If the record was deleted, un-delete it first.
    next: for (let i = 0; i < (edits.deleted || []).length; i++) {
        if ((edits.deleted)[i] === id) { edits.deleted.splice(i, 1); break next; }
    }
    const existingOverride = edits.overrides[id] || {};
    checkUnsafeKeys(changes, "edit changes");
    const merged = { ...existingOverride, ...changes };
    if (merged.id && String(merged.id) !== id) throw new Error("Record ID is immutable and cannot be changed.");
    delete merged.id;
    const normalized = validateScenarioEdits({ overrides: { [id]: merged } }, blueprint).overrides[id];
    const next = { ...clone(state), scenarioEdits: clone(edits) };
    next.scenarioEdits.overrides = clone(next.scenarioEdits.overrides);
    next.scenarioEdits.overrides[id] = normalized;
    return applyPlaythroughStatePatch(next, { scenarioEdits: next.scenarioEdits }, blueprint).state;
}

/** Mark a record as deleted in per-chat state (not the blueprint). */
export function deleteScenarioEntry(state, recordId, blueprint) {
    if (!isObject(state)) throw new Error("A playthrough state is required.");
    const id = String(recordId).trim();
    if (!id) throw new Error("A record ID is required.");
    const edits = getScenarioEdits(state, blueprint);
    const ids = blueprintIds(blueprint);
    const addedIds = new Set((edits.added || []).map(p => String(p.id)).filter(Boolean));
    if (!ids.has(id) && !addedIds.has(id)) throw new Error("Unknown record ID: " + id);
    const next = { ...clone(state), scenarioEdits: clone(edits) };
    next.scenarioEdits.overrides = clone(next.scenarioEdits.overrides);
    next.scenarioEdits.added = clone(next.scenarioEdits.added);
    next.scenarioEdits.deleted = clone(next.scenarioEdits.deleted);
    next.scenarioEdits.metadata = clone(next.scenarioEdits.metadata);
    if (!next.scenarioEdits.deleted.includes(id)) next.scenarioEdits.deleted.push(id);
    // Remove any override and any added record with this ID.
    delete next.scenarioEdits.overrides[id];
    next.scenarioEdits.added = next.scenarioEdits.added.filter(r => String(r.id) !== id);
    return applyPlaythroughStatePatch(next, { scenarioEdits: next.scenarioEdits }, blueprint).state;
}

/** Set the pinned state of a record. */
export function pinScenarioEntry(state, recordId, pinned, blueprint) {
    return editScenarioEntry(state, recordId, { pinned: pinned === true }, blueprint);
}

/** Set the hidden state of a record. */
export function hideScenarioEntry(state, recordId, hidden, blueprint) {
    return editScenarioEntry(state, recordId, { hidden: hidden === true }, blueprint);
}

/** Set the triggers of a record. */
export function setScenarioTriggers(state, recordId, triggers, blueprint) {
    return editScenarioEntry(state, recordId, { triggers }, blueprint);
}

/** Set the weight of a record. */
export function setScenarioWeight(state, recordId, weight, blueprint) {
    return editScenarioEntry(state, recordId, { weight }, blueprint);
}

/** Set smartActivation of a record. */
export function setScenarioSmartActivation(state, recordId, smartActivation, blueprint) {
    return editScenarioEntry(state, recordId, { smartActivation: smartActivation !== false }, blueprint);
}

/** Set linkedPieces of a record. */
export function setScenarioLinkedPieces(state, recordId, linkedPieces, blueprint) {
    return editScenarioEntry(state, recordId, { linkedPieces }, blueprint);
}

/** Bulk pin or unpin multiple records. */
export function bulkPinScenarioEntries(state, recordIds, pinned, blueprint) {
    if (!isObject(state)) throw new Error("A playthrough state is required.");
    if (!Array.isArray(recordIds)) throw new Error("recordIds must be an array.");
    let next = state;
    for (const id of recordIds) {
        next = pinScenarioEntry(next, id, pinned, blueprint);
    }
    return next;
}

/** Reset all scenario edits for the current chat back to the blueprint. */
export function resetScenarioEdits(state, blueprint) {
    if (!isObject(state)) throw new Error("A playthrough state is required.");
    const next = { ...clone(state), scenarioEdits: defaultScenarioEdits() };
    return applyPlaythroughStatePatch(next, { scenarioEdits: next.scenarioEdits }, blueprint).state;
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
    const scenarioEdits = raw.scenarioEdits !== undefined
        ? validateScenarioEdits(raw.scenarioEdits, blueprint)
        : defaultScenarioEdits();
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
        }),
        scenarioEdits
    };
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(state, key) && !["schemaVersion", "blueprintId", "sourceFingerprint", "chatId", "scenarioEdits"].includes(key)) {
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
        currentScene: null, currentLocation: null, activeCharacterIds: [], progressionFlags: {}, snapshots: [],
        scenarioEdits: defaultScenarioEdits()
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
