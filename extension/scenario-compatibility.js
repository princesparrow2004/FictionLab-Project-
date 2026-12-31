// FictionLab scenario export compatibility layer (R5B).
//
// Reads the actual FictionLab export envelope (the source-of-truth fixture at
// fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json),
// preserves every top-level field and nested record rather than silently dropping
// them, and maps image references to explicit, validated asset references.
//
// The immutable blueprint (source) produced here is handed to the existing
// runtime binding (bindScenarioBlueprint) and stored separately from mutable
// per-chat playthrough state. Nothing in this module mutates its input.

const IMAGE_CDN_PREFIX = "https://fictionlab.ai/image-cdn/";

// Top-level FictionLab export envelope keys that are preserved verbatim on the
// runtime blueprint so no authorized export data is silently lost.
const PRESERVED_ENVELOPE_KEYS = [
    "exportMeta", "scenarioRoot", "resolvedImages", "tabsData", "clickLog",
    "domSnapshot", "warnings", "openedModalLore", "streamedMessages",
    "domMessages", "domChatTurns", "apiPackets"
];

// Scenario metadata fields consumed from apiPackets[].data / scenarioRoot.
const SCENARIO_RENDERED_FIELDS = [
    "id", "displayName", "title", "description", "customGreeting",
    "customIntroduction", "backStory", "customInstructions",
    "mainImage", "avatarURL"
];

// Standard lore-piece fields that the runtime index and UI can consume.
const STANDARD_RECORD_FIELDS = new Set([
    "id", "title", "content", "description", "type", "triggers", "linkedPieces",
    "weight", "pinned", "hidden", "smartActivation", "color", "traits",
    "avatarURL", "isPlayable", "isSceneBackground", "areaNotification",
    "isStartLocation"
]);

const VALID_RECORD_TYPES = new Set([
    "rule", "character", "intimacy", "location", "faction", "item", "lore",
    "secret", "monster", "starts", "event"
]);

// A scheme-prefixed or absolute reference is not a safe relative package path.
const SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

// ---------------------------------------------------------------------------
// Website chrome / sidebar text sanitation (R5C).
//
// FictionLab tab snapshots (tabsData.*.rawText) and domSnapshot captures are
// recordings of the website UI, so they carry sidebar navigation and account
// chrome ("Home Page", "Log Out", "21 / 35", ...). These patterns are stripped
// from captured text during import/normalization so they can never leak into
// the Scenario View UI. Valid scenario content, resolvedImages and record data
// are left untouched.
// ---------------------------------------------------------------------------

// Standalone lines (case-insensitive, trimmed) that are website chrome, not
// scenario content. Generic words are only matched as whole lines so legitimate
// scenario text that merely contains the word mid-paragraph is preserved.
const CHROME_LINE_PATTERNS = [
    /^exported content\s*$/i,
    /^home page\s*$/i,
    /^my scenarios\s*$/i,
    /^create content\s*$/i,
    /^chat history\s*$/i,
    /^view all\s*$/i,
    /^today\s*$/i,
    /^try fictionlab\s*$/i,
    /^user profile\s*$/i,
    /^settings\s*$/i,
    /^log out\s*$/i,
    /^info #\d+\s*$/i,
    /^basic tier\s*$/i,
    /^terms of service\s*$/i,
    /^privacy policy\s*$/i,
    /^search\s*$/i,
    /^create\s*$/i,
    /^chats\s*$/i,
    /^profile\s*$/i,
    /^details\s*$/i,
    /^intro\s*$/i,
    /^story\s*$/i,
    /^lore\s*$/i,
    /^saves\s*$/i,
    /^main details\s*$/i,
    /^upload image file\s*$/i,
    /^generate image\s*$/i,
    /^scenario details\s*$/i,
    /^scenario name\s*$/i,
    /^scenario description\s*$/i,
    /^\d+\s*\/\s*\d+\s*$/i,                    // "21 / 35", "186 / 250"
    /^\(\d+\s*\/\s*\d+\)\s*slots?\s*used\s*$/i // "(5/5) Slots Used"
];

// Each alternative is independently anchored so a line matches only when it is
// chrome from edge to edge.
const CHROME_LINE_RE = new RegExp(CHROME_LINE_PATTERNS.map(p => `(${p.source})`).join("|"), "i");

/**
 * Strip FictionLab website chrome lines from captured UI text.
 * Chrome-only lines are removed; every other line (including blank lines
 * between content blocks) is preserved verbatim.
 */
export function sanitizeFictionLabChrome(text) {
    if (typeof text !== "string") return text;
    return String(text)
        .split(/\r?\n/)
        .filter(line => !CHROME_LINE_RE.test(line.trim()))
        .join("\n");
}

/**
 * Sanitize captured tab snapshots: remove chrome lines from each tab's
 * rawText while preserving the tab structure (images, inputs, textareas,
 * richEditors) and every other field untouched.
 */
export function sanitizeTabsData(tabsData) {
    if (!tabsData || typeof tabsData !== "object" || Array.isArray(tabsData)) return tabsData;
    const sanitized = {};
    for (const [tab, value] of Object.entries(tabsData)) {
        if (!value || typeof value !== "object") {
            sanitized[tab] = value;
            continue;
        }
        const copy = { ...value };
        if (typeof copy.rawText === "string") copy.rawText = sanitizeFictionLabChrome(copy.rawText);
        sanitized[tab] = copy;
    }
    return sanitized;
}

/**
 * Deep-sanitize a captured DOM snapshot: every leaf string is scrubbed of
 * chrome lines while the object/array structure is preserved.
 */
export function sanitizeSnapshot(value) {
    if (typeof value === "string") return sanitizeFictionLabChrome(value);
    if (Array.isArray(value)) return value.map(sanitizeSnapshot);
    if (value && typeof value === "object") {
        const out = {};
        for (const key of Object.keys(value)) out[key] = sanitizeSnapshot(value[key]);
        return out;
    }
    return value;
}

export const FICTIONLAB_SOURCE_FORMAT = "fictionlab-export-v1";

// ---------------------------------------------------------------------------
// Asset path validation (R5B)
// ---------------------------------------------------------------------------

/**
 * Validate a relative asset path referenced by FictionLab source data.
 * Rejects absolute paths, path traversal (encoded, double-encoded and mixed
 * separator forms), URL schemes (http/https/data/blob/...), Windows drive
 * letters, backslashes, control characters and "." / ".." segments.
 * Returns the normalized path when safe, otherwise null.
 */
export function validateAssetPath(path) {
    if (typeof path !== "string" || path === "" || path !== path.trim()) return null;
    if (/[\x00-\x1f]/.test(path)) return null;
    // Reject URI schemes (data:, blob:, https:, javascript:, ...) and absolute /
    // or Windows drive references before any segment processing.
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return null;
    if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return null;
    if (SCHEME_PATTERN.test(path)) return null;
    if (path.includes("\\")) return null;
    const segments = path.split("/");
    for (const segment of segments) {
        let decoded = segment;
        try { decoded = decodeURIComponent(segment); } catch { return null; }
        if (decoded !== decoded.trim()) return null;
        if (/[\x00-\x1f]/.test(decoded)) return null;
        if (decoded === "" || decoded === "." || decoded === "..") return null;
        if (decoded.includes("/") || decoded.includes("\\")) return null;
    }
    return path;
}

/**
 * Resolve a relative image reference (for example a record avatarURL or a
 * scenario mainImage/avatarURL) to an explicit, validated asset reference.
 *
 * The reference is only considered valid when it is a safe relative path AND
 * the fully-qualified CDN URL is present in the export's resolvedImages
 * catalogue. Missing, invalid and unsafe references are reported with a
 * deterministic status and reason rather than being silently dropped.
 *
 * @returns {Object} { path, url, kind, status, reason }
 *   status: "valid" | "missing" | "invalid"
 */
export function resolveAssetReference(relativePath, resolvedImages = [], kind = "other") {
    const entry = { path: relativePath || null, url: null, kind, status: "invalid", reason: null };
    if (typeof relativePath !== "string" || relativePath === "") {
        entry.reason = "asset reference is empty or not a string";
        return entry;
    }
    const safe = validateAssetPath(relativePath);
    if (!safe) {
        entry.status = "invalid";
        entry.reason = "unsafe or unsupported asset path (absolute, traversal, scheme or invalid segment)";
        return entry;
    }
    const url = IMAGE_CDN_PREFIX + safe;
    const urls = new Set((Array.isArray(resolvedImages) ? resolvedImages : []).map(img => String(img && img.url ? img.url : "")));
    if (!urls.has(url)) {
        entry.status = "missing";
        entry.reason = "no resolved image reference in the export catalogue";
        return entry;
    }
    entry.url = url;
    entry.status = "valid";
    return entry;
}

// ---------------------------------------------------------------------------
// Envelope detection and preservation
// ---------------------------------------------------------------------------

function isFictionLabEnvelope(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
    return (
        Array.isArray(payload.fullLoreAndCharacters) ||
        Object.hasOwn(payload, "exportMeta") ||
        Object.hasOwn(payload, "resolvedImages") ||
        Object.hasOwn(payload, "scenarioRoot") ||
        Object.hasOwn(payload, "tabsData") ||
        (Array.isArray(payload.apiPackets) && payload.apiPackets.some(packet =>
            packet && packet.data && packet.data.lorePieces && Array.isArray(packet.data.lorePieces)))
    );
}

function extractScenarioId(payload) {
    const exportMeta = payload.exportMeta || {};
    const url = typeof exportMeta.url === "string" ? exportMeta.url : "";
    const match = url.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
    if (match) return match[0];
    const scenarioRoot = payload.scenarioRoot || {};
    if (typeof scenarioRoot.title === "string" && scenarioRoot.title.trim()) return scenarioRoot.title.trim();
    const displayName = payload.displayName || (payload.apiPackets && Array.isArray(payload.apiPackets)
        ? payload.apiPackets.find(p => p && p.data && p.data.displayName)?.data?.displayName : undefined);
    if (typeof displayName === "string" && displayName.trim()) return displayName.trim();
    return "";
}

function pickScenarioFields(payload) {
    // Prefer the authoritative scenario packet (apiPackets[].data containing lorePieces),
    // falling back to scenarioRoot / envelope fields. Every field is accounted for.
    let packet = null;
    if (Array.isArray(payload.apiPackets)) {
        for (const p of payload.apiPackets) {
            if (p && p.data && p.data.lorePieces && Array.isArray(p.data.lorePieces)) { packet = p.data; break; }
        }
    }
    const scenarioRoot = payload.scenarioRoot || {};
    const source = packet || {};
    const fields = {};
    for (const key of SCENARIO_RENDERED_FIELDS) {
        if (Object.hasOwn(source, key)) fields[key] = source[key];
        else if (Object.hasOwn(scenarioRoot, key)) fields[key] = scenarioRoot[key];
        else if (key === "id" && Object.hasOwn(payload, "id")) fields[key] = payload.id;
    }
    if (!fields.id) fields.id = extractScenarioId(payload);
    if (!fields.displayName) fields.displayName = fields.title || fields.id || "Untitled scenario";
    return { fields, packet };
}

function enrichRecord(record, resolvedImages) {
    const source = structuredClone(record);
    const id = String(source.id ?? "").trim();
    const title = String(source.title ?? source.name ?? "Untitled record");
    const type = typeof source.type === "string" ? source.type : "unknown";
    const asset = typeof source.avatarURL === "string" && source.avatarURL !== ""
        ? resolveAssetReference(source.avatarURL, resolvedImages, "portrait")
        : null;
    return { id, title, type, source, asset };
}

/**
 * Resolve the best available validated image asset for a record by inspecting
 * every supported source representation in priority order: avatarURL, image,
 * avatar, imageUrl. Falls back to a catalogue match in resolvedImages when a
 * record field names an asset that exists in the catalogue but none of the
 * per-record URL fields are set. Only references that pass the existing
 * validated FictionLab asset/CDN mapping are returned.
 *
 * Returns { asset: { path, url, kind, status, reason } | null, sourceField: string | null }
 * where `url` is null when no valid image could be resolved. The original image
 * reference is preserved on the source record; it is never silently replaced.
 */
export function resolveRecordImageAssets(record, resolvedImages = []) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
        return { asset: { path: null, url: null, kind: "portrait", status: "invalid", reason: "record is not an object" }, sourceField: null };
    }
    const source = record.source || record;
    const imageFields = ["avatarURL", "image", "avatar", "imageUrl"];
    for (const field of imageFields) {
        const value = source[field];
        if (typeof value === "string" && value !== "") {
            const ref = resolveAssetReference(value, resolvedImages, "portrait");
            // Return the first field-level resolution (valid, missing, or invalid).
            return { asset: ref, sourceField: field };
        }
    }
    // No per-record URL field is set. Check the catalogue for a match by title
    // or ID without inventing associations.
    const id = String(source.id ?? "").trim();
    const title = String(source.title ?? source.name ?? "").trim();
    for (const img of (Array.isArray(resolvedImages) ? resolvedImages : [])) {
        const label = String(img && img.label ? img.label : "");
        const path = String(img && img.path ? img.path : "");
        const url = String(img && img.url ? img.url : "");
        if (!url) continue;
        const safe = validateAssetPath(path);
        if (!safe) continue;
        const ref = resolveAssetReference(path, resolvedImages, "portrait");
        if (ref.status === "valid" && (label === title || path.includes(id) || label.includes(id))) {
            return { asset: ref, sourceField: "resolvedImages" };
        }
    }
    // No image reference found at all.
    return { asset: { path: null, url: null, kind: "portrait", status: "invalid", reason: "no valid image reference found on this record" }, sourceField: null };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse a FictionLab export payload and return a runtime-ready source object
 * that preserves the complete envelope. The returned source is safe to pass to
 * bindScenarioBlueprint; nothing in the input payload is mutated.
 *
 * @returns {Object} { ok, errors, warnings, source, scenario, records, images,
 *   envelope, accounting }
 */
export function parseAndPreserveFictionLabExport(payload) {
    const result = {
        ok: false,
        errors: [],
        warnings: [],
        source: null,
        scenario: null,
        records: [],
        images: [],
        envelope: {},
        accounting: {
            topLevel: { total: 0, rendered: [], preserved: [], rejected: [] },
            scenario: { rendered: [], preserved: [], rejected: [] },
            records: { total: 0, rendered: 0, preserved: 0, rejected: [] },
            images: { total: 0, mapped: 0, missing: 0, invalid: 0, duplicate: 0 },
            relationships: { linkedPiecesTotal: 0, linkedResolved: 0, dangling: [] }
        }
    };

    if (!isFictionLabEnvelope(payload)) {
        result.errors.push("Payload is not a recognized FictionLab scenario export envelope.");
        return result;
    }

    const topLevelKeys = Object.keys(payload);
    result.accounting.topLevel.total = topLevelKeys.length;

    const rawRecordSource = Array.isArray(payload.apiPackets)
        ? payload.apiPackets.find(p => p && p.data && p.data.lorePieces && Array.isArray(p.data.lorePieces))?.data
        : null;
    const recordsRaw = Array.isArray(payload.fullLoreAndCharacters)
        ? payload.fullLoreAndCharacters
        : (rawRecordSource && Array.isArray(rawRecordSource.lorePieces) ? rawRecordSource.lorePieces : []);
    const resolvedImages = Array.isArray(payload.resolvedImages) ? payload.resolvedImages : [];

    // Strip website chrome/sidebar text from captured tab snapshots and the DOM
    // snapshot so it never leaks into the Scenario View UI.
    const tabsData = sanitizeTabsData(payload.tabsData);
    const domSnapshot = sanitizeSnapshot(payload.domSnapshot);

    // --- Scenario metadata -----------------------------------------------
    const { fields: scenarioFields, packet } = pickScenarioFields(payload);
    const scenarioSource = packet || {};
    const scenarioRootKeys = Object.keys(scenarioRootOrEmpty(payload));
    const renderedScenarioKeys = new Set(SCENARIO_RENDERED_FIELDS.filter(key =>
        Object.hasOwn(scenarioFields, key)));
    const scenarioPreserved = [];
    for (const key of Object.keys(scenarioSource)) {
        if (!renderedScenarioKeys.has(key)) scenarioPreserved.push(key);
    }
    for (const key of scenarioRootKeys) {
        if (!renderedScenarioKeys.has(key) && !Object.hasOwn(scenarioSource, key)) {
            scenarioPreserved.push(key);
        }
    }
    result.scenario = { ...scenarioFields, sourceFormat: FICTIONLAB_SOURCE_FORMAT };
    result.accounting.scenario.rendered = [...renderedScenarioKeys];
    result.accounting.scenario.preserved = scenarioPreserved;

    // --- Records ---------------------------------------------------------
    const seenIds = new Set();
    const recordEntries = [];
    for (const raw of recordsRaw) {
        result.accounting.records.total += 1;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            result.accounting.records.rejected.push({ id: "(unknown)", reason: "record is not an object" });
            continue;
        }
        const id = String(raw.id ?? "").trim();
        if (!id) {
            result.accounting.records.rejected.push({ id: "(unknown)", reason: "record has no stable ID" });
            continue;
        }
        if (seenIds.has(id)) {
            result.accounting.records.rejected.push({ id, reason: "duplicate lore ID" });
            continue;
        }
        seenIds.add(id);
        if (raw.type !== undefined && !VALID_RECORD_TYPES.has(raw.type)) {
            result.accounting.records.rejected.push({ id, reason: `unsupported record type "${raw.type}"` });
            continue;
        }
        const entry = enrichRecord(raw, resolvedImages);
        recordEntries.push(entry);
        result.accounting.records.rendered += 1;
        // Unknown / non-standard record fields are preserved on entry.source.
        const unknownFields = Object.keys(raw).filter(key => !STANDARD_RECORD_FIELDS.has(key));
        if (unknownFields.length) result.accounting.records.preserved += 1;
    }
    result.records = recordEntries;

    // --- Relationship integrity -----------------------------------------
    const recordIds = new Set(recordEntries.map(entry => entry.id));
    for (const entry of recordEntries) {
        const links = Array.isArray(entry.source.linkedPieces) ? entry.source.linkedPieces : [];
        for (const link of links) {
            result.accounting.relationships.linkedPiecesTotal += 1;
            const target = String(link && typeof link === "object" ? link.id : link);
            if (!target) continue;
            if (recordIds.has(target)) result.accounting.relationships.linkedResolved += 1;
            else result.accounting.relationships.dangling.push({ sourceId: entry.id, target });
        }
    }

    // --- Image / asset catalogue ----------------------------------------
    const imageCatalog = [];
    const seenUrls = new Set();
    const addCatalog = (path, kind, label) => {
        const ref = resolveAssetReference(path, resolvedImages, kind);
        imageCatalog.push({ path, url: ref.url, kind, label: label || "", status: ref.status, reason: ref.reason });
        if (ref.status === "valid") {
            result.accounting.images.mapped += 1;
            if (seenUrls.has(ref.url)) result.accounting.images.duplicate += 1;
            seenUrls.add(ref.url);
        } else if (ref.status === "missing") result.accounting.images.missing += 1;
        else result.accounting.images.invalid += 1;
    };
    // Scenario-level images.
    if (scenarioFields.mainImage) addCatalog(scenarioFields.mainImage, "scenario-cover", "Scenario cover");
    if (scenarioFields.avatarURL) addCatalog(scenarioFields.avatarURL, "scenario-avatar", "Scenario avatar");
    // Record-level images.
    for (const entry of recordEntries) {
        if (entry.source.avatarURL) {
            addCatalog(entry.source.avatarURL, "portrait", entry.title);
        }
    }
    // Every resolved image in the export catalogue is accounted for.
    result.accounting.images.total = resolvedImages.length;
    for (const img of resolvedImages) {
        const url = String(img && img.url ? img.url : "");
        const label = String(img && img.label ? img.label : "");
        if (!url) {
            result.accounting.images.invalid += 1;
            imageCatalog.push({ path: null, url: null, kind: "catalogue", label, status: "invalid", reason: "catalogue image has no URL" });
            continue;
        }
        // Mark catalogue images that are not referenced by any source record/scenario.
        const referenced = imageCatalog.some(cat => cat.url === url);
        if (!referenced) {
            imageCatalog.push({ path: null, url, kind: "catalogue", label, status: "valid", reason: "catalogue image preserved, not directly referenced by a source record" });
        }
    }
    result.images = imageCatalog;

    // --- Preserved envelope ---------------------------------------------
    const envelope = {};
    const preservedTopLevel = [];
    const renderedTopLevel = ["fullLoreAndCharacters", "resolvedImages"];
    const rejectedTopLevel = [];
    const renderedSet = new Set(renderedTopLevel);
    for (const key of topLevelKeys) {
        if (renderedSet.has(key)) {
            // Consumed by the runtime (records) or used for asset mapping (images).
            continue;
        }
        if (PRESERVED_ENVELOPE_KEYS.includes(key)) {
            envelope[key] = structuredClone(payload[key]);
            preservedTopLevel.push(key);
        } else {
            // Unknown top-level keys are preserved rather than dropped.
            envelope[key] = structuredClone(payload[key]);
            preservedTopLevel.push(key);
        }
    }
    result.envelope = envelope;
    result.accounting.topLevel.rendered = renderedTopLevel;
    result.accounting.topLevel.preserved = preservedTopLevel;
    result.accounting.topLevel.rejected = rejectedTopLevel;

    // --- Build immutable runtime source ---------------------------------
    const source = structuredClone(rawRecordSource || {});
    // Carry forward envelope fields so they are stored with the blueprint.
    source.sourceFormat = FICTIONLAB_SOURCE_FORMAT;
    source.exportMeta = envelope.exportMeta ?? null;
    source.scenarioRoot = envelope.scenarioRoot ?? null;
    source.resolvedImages = resolvedImages;
    source.tabsData = tabsData ?? null;
    source.clickLog = envelope.clickLog ?? null;
    source.domSnapshot = domSnapshot ?? null;
    source.warnings = envelope.warnings ?? null;
    source.apiPackets = envelope.apiPackets ?? null;
    source.openedModalLore = envelope.openedModalLore ?? null;
    source.streamedMessages = envelope.streamedMessages ?? null;
    source.domMessages = envelope.domMessages ?? null;
    source.domChatTurns = envelope.domChatTurns ?? null;
    // Stable scenario identity.
    source.id = scenarioFields.id;
    if (!source.displayName) source.displayName = scenarioFields.displayName;
    if (!source.title) source.title = scenarioFields.title;
    if (!source.description) source.description = scenarioFields.description;
    if (!source.customGreeting) source.customGreeting = scenarioFields.customGreeting;

    // Preserve any remaining top-level export fields (including unknown keys)
    // on the source so nothing is silently dropped. lorePieces is already
    // present from the scenario packet.
    const alreadyOnSource = new Set(Object.keys(source));
    for (const key of topLevelKeys) {
        if (key === "lorePieces" || alreadyOnSource.has(key)) continue;
        source[key] = structuredClone(payload[key]);
    }

    result.source = Object.freeze(source);
    result.ok = result.errors.length === 0;
    return result;
}

function scenarioRootOrEmpty(payload) {
    return (payload && payload.scenarioRoot && typeof payload.scenarioRoot === "object" && !Array.isArray(payload.scenarioRoot))
        ? payload.scenarioRoot : {};
}

/**
 * Build a shallow, serializable summary of the accounting result for logs and
 * diagnostics. Private URLs and local paths are not expanded beyond what the
 * caller already supplied; only labels, statuses and reasons are reported.
 */
export function summarizeAccounting(accounting) {
    return {
        topLevel: {
            total: accounting.topLevel.total,
            rendered: [...accounting.topLevel.rendered],
            preserved: [...accounting.topLevel.preserved],
            rejected: accounting.topLevel.rejected.map(r => ({ key: r.key, reason: r.reason }))
        },
        scenario: {
            rendered: [...accounting.scenario.rendered],
            preserved: [...accounting.scenario.preserved],
            rejected: accounting.scenario.rejected.map(r => ({ field: r.field, reason: r.reason }))
        },
        records: {
            total: accounting.records.total,
            rendered: accounting.records.rendered,
            preserved: accounting.records.preserved,
            rejected: accounting.records.rejected.map(r => ({ id: r.id, reason: r.reason }))
        },
        images: { ...accounting.images },
        relationships: {
            linkedPiecesTotal: accounting.relationships.linkedPiecesTotal,
            linkedResolved: accounting.relationships.linkedResolved,
            dangling: accounting.relationships.dangling.map(d => ({ sourceId: d.sourceId, target: d.target }))
        }
    };
}
