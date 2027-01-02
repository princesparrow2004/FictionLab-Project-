// Shared helpers for the FictionLab conversation memory pipeline.
// Single source of truth for version strings, summary content hashing,
// diagnostic secret redaction, and claim ID normalization so that
// validateStructuredMemoryClaims and mapProviderKnowledgeClaimReferences
// can never diverge on canonical claim identifiers.

export const SUMMARY_PIPELINE_VERSION = "r4b-chunk-4-hierarchy-v5-slim";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const MAX_CLAIM_TEXT = 2000;
const MAX_VISIBILITY_FIELD = 240;
const VISIBILITY_VALUES = new Set(["public", "private", "rumor"]);
const CERTAINTY_VALUES = new Set(["explicit", "reported", "inferred", "uncertain"]);
const POLARITY_VALUES = new Set(["affirmative", "negative", "mixed", "unknown"]);
const RELATION_TYPES = new Set(["none", "correction", "contradiction", "update"]);

// Canonical ephemeral summary pipeline version. Import from here instead of
// hardcoding "-hierarchy-narrative-v3-no-participant-inventory" duplicates.

/**
 * Sanitizes a human-readable diagnostic message so it can never become a
 * storage channel for credentials, keys, tokens or raw provider output.
 *
 * - Strips ASCII control characters (except common whitespace handled by trim).
 * - Redacts Bearer / Authorization headers, OpenAI/Anthropic/OpenRouter/Google
 *   /GitHub key patterns, and query-/assignment-form secret parameters.
 * - Trims and truncates to maxLength with a trailing ellipsis.
 */
export function sanitizeDiagnosticText(value, fallback = "", maxLength = 220) {
    if (typeof value !== "string") return fallback;
    let text = value.replace(CONTROL_CHARS, "");
    // Bearer token and Authorization header redaction.
    text = text.replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
    text = text.replace(/Authorization\s*:\s*\S+/gi, "Authorization: [redacted]");
    // API key / secret family redaction (both `[:=]` and `[?&]` forms).
    text = text.replace(/(?:sk-or-v1-|gsk-|sk-)[A-Za-z0-9_-]{16,}/g, "[redacted]");
    text = text.replace(/AIza[A-Za-z0-9_-]{20,}/g, "[redacted]");
    text = text.replace(/gh[pousr]_[A-Za-z0-9_-]{16,}/g, "[redacted]");
    text = text.replace(/\b(api[_-]?key|apikey|access[_-]?token|secret|token|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]");
    text = text.replace(/[?&](api_key|apikey|access_token|secret|token|password)=[^&\s]+/gi, "$1=[redacted]");
    text = text.trim();
    if (!text) return fallback;
    if (text.length > maxLength) {
        text = text.slice(0, Math.max(1, maxLength - 1)).replace(/\s+$/, "") + "\u2026";
    }
    return text;
}

/**
 * Returns true for model-generated hierarchy summaries (id "memory-summary:*"
 * with origin "model", or legacy model-generated summaries with no origin and
 * no deterministic key/partIndex). Deterministic summaries (with a key and
 * partIndex) are intentionally not model-generated.
 */
export function isModelGeneratedSummary(summary) {
    return Boolean(
        summary && typeof summary.id === "string" && summary.id.startsWith("memory-summary:") &&
        summary.modelVersion === 2 &&
        (summary.origin === "model" || (summary.origin === undefined && summary.key === undefined))
    );
}

/**
 * Canonical content hash for a summary. Model-generated summaries hash only
 * text + sourceRanges + parentId; deterministic summaries additionally bind
 * kind, key and partIndex so identical deterministic content stays stable.
 */
export function computeSummaryContentHash(summary) {
    if (!summary || typeof summary.text !== "string" || !Array.isArray(summary.sourceRanges)) return null;
    const base = {
        text: summary.text,
        sourceRanges: summary.sourceRanges,
        parentId: summary.parentId || null
    };
    if (isModelGeneratedSummary(summary)) {
        return JSON.stringify(base);
    }
    return JSON.stringify({ ...base, kind: summary.kind, key: summary.key, partIndex: summary.partIndex });
}

/**
 * Accepts the canonical hash from computeSummaryContentHash(summary) plus the
 * existing legacy hash formats already accepted in conversation-memory.js so
 * that already-persisted v1/v2 records remain readable during read/validation.
 */
export function isValidSummaryContentHash(summary) {
    if (!summary || typeof summary.text !== "string" || !Array.isArray(summary.sourceRanges) ||
        typeof summary.contentHash !== "string") return false;
    const parentId = summary.parentId || null;
    const candidates = [
        JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges }),
        JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId }),
        JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId,
            kind: summary.kind, key: summary.key, partIndex: summary.partIndex })
    ];
    return candidates.includes(summary.contentHash) || summary.contentHash === computeSummaryContentHash(summary);
}

function boundedString(value, max, allowEmpty = false) {
    return typeof value === "string" && value.length <= max && (allowEmpty || Boolean(value.trim()));
}

/**
 * Single canonical normalizer used by BOTH validateStructuredMemoryClaims and
 * mapProviderKnowledgeClaimReferences so provider claim-reference projections
 * stay byte-for-byte aligned with the claim IDs the structured validator emits.
 */
export function normalizeClaimFieldsForId(proposal, options = {}) {
    const {
        sceneKey: optionSceneKey,
        chapterKey: optionChapterKey,
        priorIds,
        visibility: optionVisibility
    } = options;

    const kind = typeof proposal.kind === "string" ? proposal.kind : null;
    const text = String(proposal.text ?? "").trim().normalize("NFKC").replace(/\s+/g, " ");

    const certainty = CERTAINTY_VALUES.has(proposal.certainty) ? proposal.certainty : "uncertain";
    const polarity = POLARITY_VALUES.has(proposal.polarity) ? proposal.polarity : "unknown";

    const eventTime = boundedString(proposal.eventTime, 80, true)
        ? String(proposal.eventTime).trim() : null;
    const temporalQualifier = boundedString(proposal.temporalQualifier, 120, true)
        ? String(proposal.temporalQualifier).trim() : null;

    // sceneKey / chapterKey: use the explicitly supplied option when present,
    // otherwise fall back to the proposal's own value.
    let sceneKey = null;
    if (optionSceneKey != null) {
        sceneKey = boundedString(optionSceneKey, 120) ? String(optionSceneKey).trim() : null;
    } else if (proposal.sceneKey != null) {
        sceneKey = boundedString(proposal.sceneKey, 120) ? String(proposal.sceneKey).trim() : null;
    }
    let chapterKey = null;
    if (optionChapterKey != null) {
        chapterKey = boundedString(optionChapterKey, 120) ? String(optionChapterKey).trim() : null;
    } else if (proposal.chapterKey != null) {
        chapterKey = boundedString(proposal.chapterKey, 120) ? String(proposal.chapterKey).trim() : null;
    }

    const arcKey = (proposal.arcKey === null || proposal.arcKey === undefined)
        ? null : (boundedString(proposal.arcKey, 120) ? String(proposal.arcKey).trim() : null);
    let volumeKey = (proposal.volumeKey === null || proposal.volumeKey === undefined)
        ? null : (boundedString(proposal.volumeKey, 120) ? String(proposal.volumeKey).trim() : null);
    if (volumeKey && !arcKey) volumeKey = null;

    // Relation: "assert" | "new" | "support" collapse to "none". Only keep a
    // targetClaimId when the relation is not "none" and (when priorIds is
    // provided) the target is a known prior claim ID.
    let relationType = "none";
    let relationTarget = null;
    const rawRelation = proposal.relation;
    if (rawRelation != null && typeof rawRelation === "object" && !Array.isArray(rawRelation)) {
        const rt = typeof rawRelation.type === "string" ? rawRelation.type.trim() : "none";
        if (RELATION_TYPES.has(rt) || rt === "assert" || rt === "new" || rt === "support") {
            relationType = RELATION_TYPES.has(rt) ? rt : "none";
        }
        const tc = rawRelation.targetClaimId;
        if (tc !== null && tc !== undefined && typeof tc === "string" && tc.trim() &&
            tc.length <= 160 && relationType !== "none") {
            const target = tc.trim();
            if (!priorIds || priorIds.has(target)) relationTarget = target;
        }
    } else if (typeof rawRelation === "string") {
        const rt = rawRelation.trim();
        if (rt === "assert" || rt === "new" || rt === "support") relationType = "none";
        else if (RELATION_TYPES.has(rt)) relationType = rt;
    }
    // An unresolved correction/contradiction/update target drops the
    // relationship but retains the underlying claim.
    if (RELATION_TYPES.has(relationType) && !relationTarget) relationType = "none";
    const relation = { type: relationType, targetClaimId: relationTarget };

    // Visibility: pass through the already quote-grounded option when present,
    // otherwise accept a raw value only if it is a known classification.
    let visibility = null;
    if (optionVisibility != null && VISIBILITY_VALUES.has(optionVisibility)) {
        visibility = optionVisibility;
    } else if (proposal.visibility != null && VISIBILITY_VALUES.has(proposal.visibility)) {
        visibility = proposal.visibility;
    }

    let circulationOrigin = null;
    let visibilityLocation = null;
    if (visibility === "rumor" &&
        typeof proposal.circulationOrigin === "string" && proposal.circulationOrigin.trim() &&
        boundedString(proposal.circulationOrigin, MAX_VISIBILITY_FIELD)) {
        circulationOrigin = proposal.circulationOrigin.trim();
    }
    if (visibility === "private" &&
        typeof proposal.visibilityLocation === "string" && proposal.visibilityLocation.trim() &&
        boundedString(proposal.visibilityLocation, MAX_VISIBILITY_FIELD)) {
        visibilityLocation = proposal.visibilityLocation.trim();
    }

    return {
        kind, text, certainty, polarity,
        eventTime, temporalQualifier,
        sceneKey, chapterKey, arcKey, volumeKey,
        relation, visibility, circulationOrigin, visibilityLocation
    };
}

/**
 * Computes the deterministic stable claim ID from normalized fields using the
 * supplied SHA-256 function. Kept separate so tests can inject a deterministic
 * hash without depending on the web crypto subtle API.
 */
export function computeNormalizedClaimId(normalized, sha256Fn) {
    const subjectCandidate = normalized.subjectCandidate == null ? null : String(normalized.subjectCandidate).toLocaleLowerCase() || null;
    const reportedSpeakerCandidate = normalized.reportedSpeakerCandidate == null ? null : String(normalized.reportedSpeakerCandidate).toLocaleLowerCase() || null;
    return "memory-claim:" + sha256Fn(JSON.stringify({
        kind: normalized.kind, text: normalized.text,
        subjectCandidate, reportedSpeakerCandidate,
        certainty: normalized.certainty, polarity: normalized.polarity,
        eventTime: normalized.eventTime, temporalQualifier: normalized.temporalQualifier,
        ...(normalized.sceneKey != null ? { sceneKey: normalized.sceneKey } : {}),
        ...(normalized.chapterKey != null ? { chapterKey: normalized.chapterKey } : {}),
        arcKey: normalized.arcKey == null ? null : normalized.arcKey.trim(),
        volumeKey: normalized.volumeKey == null ? null : normalized.volumeKey.trim(),
        relation: { type: normalized.relation.type, targetClaimId: normalized.relation.targetClaimId ?? null },
        ...(normalized.visibility ? { visibility: normalized.visibility } : {}),
        ...(normalized.circulationOrigin ? { circulationOrigin: normalized.circulationOrigin } : {}),
        ...(normalized.visibilityLocation ? { visibilityLocation: normalized.visibilityLocation } : {})
    }));
}
