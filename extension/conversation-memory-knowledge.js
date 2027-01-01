import { sha256Hex } from "./runtime-contract.js";
import { evidenceQuoteCandidates, normalizedSourceRange } from "./conversation-memory-structured.js";

export const KNOWLEDGE_PLANE_SCHEMA_VERSION = 1;
export const KNOWLEDGE_LIMITS = Object.freeze({
    maxObservations: 2000, maxDisclosures: 2000, maxTransitions: 4000,
    maxSupportGroups: 40, maxRefsPerGroup: 40, maxRecipients: 40,
    maxScopeLength: 1200, maxLimitationLength: 320, maxStringLength: 240, maxEvidenceQuoteLength: 2000, maxGenerationBytes: 8_000_000
});

const OBSERVATION_MODES = new Set(["saw", "heard", "overheard", "read", "participated", "explicitly-narrated"]);
const OBSERVATION_STATUSES = new Set(["source-grounded-review-required", "deterministically-established", "unresolved"]);
const DISCLOSURE_CHANNELS = new Set(["spoken", "written", "observed-action", "explicitly-narrated"]);
const DELIVERY_STATUSES = new Set(["delivered", "addressed-only", "read-confirmed", "unresolved"]);
const TRANSITION_STATES = new Set(["knows", "believes", "suspects", "mistaken", "unaware", "unknown"]);
const ADMISSION_STATUSES = new Set(["source-grounded-review-required", "deterministically-established", "unresolved"]);
const REASON_CODES = new Set([
    "validated-observation", "validated-disclosure", "address-only-no-delivery-proof",
    "model-semantics-review-required", "identity-unresolved", "acquisition-unresolved",
    "acquisition-not-deterministic", "contradiction-not-grounded", "explicit-unawareness-required",
    "unknown-grants-no-permission", "source-stale", "claim-missing", "erased"
]);
const IDENTITY_KEYS = ["scopeKind", "scopeId", "chatId", "branchId"];

function sameIdentity(a, b) {
    return Boolean(a && b && IDENTITY_KEYS.every(key => a[key] === b[key]));
}
function bounded(value, max = KNOWLEDGE_LIMITS.maxStringLength) {
    return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;
}
function isUtf16Boundary(value, offset) {
    if (offset <= 0 || offset >= value.length) return true;
    const before = value.charCodeAt(offset - 1), after = value.charCodeAt(offset);
    return !(before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF);
}
function hasUnpairedSurrogate(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
            const next = value.charCodeAt(++i);
            if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
        } else if (code >= 0xDC00 && code <= 0xDFFF) return true;
    }
    return false;
}
function normalizeAlias(value) {
    return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").trim();
}
function aliasOccurs(text, alias) {
    const needle = normalizeAlias(alias);
    return Boolean(needle && (" " + normalizeAlias(text) + " ").includes(" " + needle + " "));
}
function isClaimedCanonicalCharacterId(value) {
    return typeof value === "string" && /^(?:char|character)[_:][a-z0-9:_-]+$/i.test(value.trim());
}
function uniqueRegistry(source) {
    if (!Array.isArray(source?.characterRegistry) || source.characterRegistryTrusted !== true) return null;
    const byId = new Map();
    for (const item of source.characterRegistry) {
        if (!item || !bounded(item.id, 300) || !Array.isArray(item.aliases) ||
            item.aliases.some(alias => !bounded(alias, 240))) return null;
        if (byId.has(item.id)) return null;
        byId.set(item.id, item);
    }
    const aliasOwners = new Map();
    for (const item of byId.values()) for (const alias of item.aliases) {
        const key = normalizeAlias(alias);
        if (!key) continue;
        const owners = aliasOwners.get(key) || new Set();
        owners.add(item.id);
        aliasOwners.set(key, owners);
    }
    return { byId, aliasOwners };
}
function buildUnambiguousMentionKeys(registry, candidateKey) {
    const keyOwners = new Map();
    const addOwner = (rawKey, id) => {
        const key = normalizeAlias(rawKey);
        if (!key) return;
        const owners = keyOwners.get(key) || new Set();
        owners.add(id);
        keyOwners.set(key, owners);
    };
    for (const item of registry.byId.values()) {
        if (bounded(item.name, 240)) {
            addOwner(item.name, item.id);
            const nameTokens = normalizeAlias(item.name).split(" ").filter(Boolean);
            if (nameTokens.length >= 2) {
                const surname = nameTokens[nameTokens.length - 1];
                if (surname.length >= 2) addOwner(surname, item.id);
            }
        }
        for (const alias of item.aliases) {
            addOwner(alias, item.id);
            const tokens = normalizeAlias(alias).split(" ").filter(Boolean);
            if (tokens.length === 2 && tokens[0] === candidateKey && tokens[1].length >= 2) {
                addOwner(tokens[1], item.id);
            }
        }
    }
    const byOwner = new Map();
    for (const [key, owners] of keyOwners) {
        if (owners.size !== 1) continue;
        const ownerId = [...owners][0];
        const list = byOwner.get(ownerId) || [];
        list.push(key);
        byOwner.set(ownerId, list);
    }
    return byOwner;
}
function buildOrderedSources(sourceMap) {
    const byOrdinal = new Map();
    for (const source of sourceMap.values()) {
        if (Number.isSafeInteger(source?.sourceOrdinal) && source.sourceOrdinal >= 0) {
            byOrdinal.set(source.sourceOrdinal, source);
        }
    }
    return byOrdinal;
}
function disambiguateAliasBackward(candidateKey, candidateIds, currentOrdinal, sourcesByOrdinal, registry, normalizedTextCache) {
    const candidates = [...candidateIds].sort();
    const mentionKeysByOwner = buildUnambiguousMentionKeys(registry, candidateKey);
    const candidateKeys = candidates
        .map(id => [id, mentionKeysByOwner.get(id) || []])
        .filter(([, keys]) => keys.length > 0);
    if (!candidateKeys.length || !Number.isSafeInteger(currentOrdinal) || currentOrdinal < 0) {
        return { id: null, status: "ambiguous", reason: "ambiguous-no-prior-mention", candidates };
    }
    for (let ordinal = currentOrdinal; ordinal >= 0; ordinal--) {
        const src = sourcesByOrdinal.get(ordinal);
        if (!src || typeof src.text !== "string" || !src.text.length) continue;
        let padded = normalizedTextCache.get(ordinal);
        if (padded === undefined) {
            padded = " " + normalizeAlias(src.text) + " ";
            normalizedTextCache.set(ordinal, padded);
        }
        const matched = [];
        for (const [id, keys] of candidateKeys) {
            if (keys.some(key => padded.includes(" " + key + " "))) matched.push(id);
        }
        if (matched.length === 1) {
            return { id: matched[0], status: "resolved", disambiguated: true, disambiguatedAtOrdinal: ordinal, candidates };
        }
        if (matched.length > 1) {
            return { id: null, status: "ambiguous", reason: "ambiguous-same-turn-tie", candidates, matchedCandidates: matched.sort(), ordinal };
        }
    }
    return { id: null, status: "ambiguous", reason: "ambiguous-no-prior-mention", candidates };
}
function maxGroupOrdinal(groups) {
    let max = -1;
    for (const group of groups) for (const ref of group) {
        if (Number.isSafeInteger(ref?.sourceOrdinal) && ref.sourceOrdinal > max) max = ref.sourceOrdinal;
    }
    return max;
}
function resolveCandidate(candidate, groups, sourceMap, context = null) {
    if (!bounded(candidate, 240) || !Array.isArray(groups) || !groups.length) return { id: null, status: "unresolved" };
    const resolvedByGroup = [], key = normalizeAlias(candidate);
    const currentOrdinal = maxGroupOrdinal(groups);
    const sourcesByOrdinal = context?.sourcesByOrdinal || buildOrderedSources(sourceMap);
    const normalizedTextCache = context?.normalizedTextCache || new Map();
    let disambiguated = false;
    let disambiguatedAtOrdinal = null;
    for (const group of groups) {
        const resolved = new Set();
        for (const ref of group) {
            const registry = uniqueRegistry(sourceMap.get(ref.messageId));
            if (!registry) return { id: null, status: "unresolved" };
            const owners = registry.aliasOwners.get(key);
            if (owners?.size > 1) {
                if (!aliasOccurs(ref.evidenceQuote, candidate)) continue;
                const backward = disambiguateAliasBackward(key, owners, currentOrdinal, sourcesByOrdinal, registry, normalizedTextCache);
                if (!backward.id) return backward;
                disambiguated = true;
                disambiguatedAtOrdinal = backward.disambiguatedAtOrdinal;
                resolved.add(backward.id);
                continue;
            }
            if (owners?.size === 1 && aliasOccurs(ref.evidenceQuote, candidate)) resolved.add([...owners][0]);
        }
        if (resolved.size !== 1) return { id: null, status: resolved.size > 1 ? "ambiguous" : "unresolved" };
        resolvedByGroup.push([...resolved][0]);
    }
    if (new Set(resolvedByGroup).size !== 1) return { id: null, status: "ambiguous" };
    const id = resolvedByGroup[0];
    for (const group of groups) for (const ref of group) {
        const registry = uniqueRegistry(sourceMap.get(ref.messageId));
        if (!registry?.byId.has(id) || !registry.byId.get(id).aliases.some(alias => normalizeAlias(alias) === key)) {
            return { id: null, status: "unresolved" };
        }
    }
    return disambiguated ? { id, status: "resolved", disambiguated: true, disambiguatedAtOrdinal } : { id, status: "resolved" };
}
function resolveRecipientCandidate(candidate, groups, sourceMap, context = null) {
    if (!bounded(candidate, 240)) return { id: null, status: "unresolved" };
    const key = normalizeAlias(candidate), ids = new Set();
    const currentOrdinal = maxGroupOrdinal(groups);
    const sourcesByOrdinal = context?.sourcesByOrdinal || buildOrderedSources(sourceMap);
    const normalizedTextCache = context?.normalizedTextCache || new Map();
    let disambiguated = false;
    let disambiguatedAtOrdinal = null;
    for (const group of groups) for (const ref of group) {
        const registry = uniqueRegistry(sourceMap.get(ref.messageId));
        if (!registry) return { id: null, status: "unresolved" };
        const owners = registry.aliasOwners.get(key);
        if (owners?.size > 1) {
            const backward = disambiguateAliasBackward(key, owners, currentOrdinal, sourcesByOrdinal, registry, normalizedTextCache);
            if (!backward.id) return backward;
            if (ref.recipientId === backward.id) {
                disambiguated = true;
                disambiguatedAtOrdinal = backward.disambiguatedAtOrdinal;
                ids.add(backward.id);
            }
            continue;
        }
        if (owners?.size === 1 && ref.recipientId === [...owners][0]) ids.add([...owners][0]);
    }
    if (ids.size !== 1) return { id: null, status: "unresolved" };
    const id = [...ids][0];
    return disambiguated ? { id, status: "resolved", disambiguated: true, disambiguatedAtOrdinal } : { id, status: "resolved" };
}
function sourceIndex(sources, identity) {
    if (!Array.isArray(sources) || !identity?.valid) return null;
    const byId = new Map(), ordinals = new Set();
    for (let index = 0; index < sources.length; index++) {
        const source = sources[index];
        if (!source || !bounded(source.messageId, 300) || byId.has(source.messageId) ||
            source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
            !bounded(source.sourceHash, 300) || !Number.isSafeInteger(source.sourceOrdinal) ||
            source.sourceOrdinal !== index || ordinals.has(source.sourceOrdinal) || typeof source.text !== "string" ||
            hasUnpairedSurrogate(source.text)) return null;
        byId.set(source.messageId, source);
        ordinals.add(source.sourceOrdinal);
    }
    return byId;
}
function ownedRangeIndex(ownedRanges, identity, sources) {
    if (!Array.isArray(ownedRanges)) return null;
    const byId = new Map();
    for (const range of ownedRanges) {
        const source = sources.get(range?.messageId);
        if (!range || !source || range.chatId !== identity.chatId || range.branchId !== identity.branchId ||
            range.sourceHash !== source.sourceHash || !Number.isSafeInteger(range.start) ||
            !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start ||
            range.end > source.text.length || !isUtf16Boundary(source.text, range.start) ||
            !isUtf16Boundary(source.text, range.end)) return null;
        const list = byId.get(range.messageId) || [];
        list.push(range);
        byId.set(range.messageId, list);
    }
    for (const list of byId.values()) {
        list.sort((a, b) => a.start - b.start || a.end - b.end);
        for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].end) return null;
    }
    return byId;
}
function validateSupportGroups(groups, identity, sources, owned, persisted = false) {
    // Provider prompts specify a flat list of message references. Interpret it
    // as one conjunctive AND-group; persisted records must retain the canonical
    // nested OR-of-AND representation and are never implicitly reshaped.
    const candidateGroups = !persisted && Array.isArray(groups) && groups.length > 0 &&
        groups.every(ref => ref && typeof ref === "object" && !Array.isArray(ref)) ? [groups] : groups;
    if (!Array.isArray(candidateGroups) || candidateGroups.length < 1 || candidateGroups.length > KNOWLEDGE_LIMITS.maxSupportGroups) {
        return { valid: false, groups: [], error: "support-groups-invalid" };
    }
    const normalized = [];
    const proposalKeys = new Set(["messageId", "evidenceQuote"]);
    const persistedKeys = new Set(["messageId", "sourceHash", "chatId", "branchId", "start", "end",
        "sourceOrdinal", "sourceRole", "sourceSpeaker", "sourceSpeakerId", "sourceSpeakerStatus",
        "recipientId", "evidenceQuote"]);
    for (const group of candidateGroups) {
        if (!Array.isArray(group) || group.length < 1 || group.length > KNOWLEDGE_LIMITS.maxRefsPerGroup) {
            return { valid: false, groups: [], error: "support-group-invalid" };
        }
        const refs = [], seen = new Set();
        for (const proposed of group) {
            const allowed = persisted ? persistedKeys : proposalKeys;
            const hasEvidenceQuote = typeof proposed?.evidenceQuote === "string";
            const quoteOmitted = !persisted && proposed?.evidenceQuote == null;
            if (!proposed || typeof proposed !== "object" || Array.isArray(proposed) ||
                Object.keys(proposed).some(key => !allowed.has(key)) ||
                !bounded(proposed.messageId, 300) || (!hasEvidenceQuote && !quoteOmitted) ||
                (persisted && !hasEvidenceQuote) ||
                (hasEvidenceQuote && (!proposed.evidenceQuote.length ||
                    proposed.evidenceQuote.length > KNOWLEDGE_LIMITS.maxEvidenceQuoteLength ||
                    hasUnpairedSurrogate(proposed.evidenceQuote)))) {
                return { valid: false, groups: [], error: "support-reference-invalid" };
            }
            const source = sources.get(proposed.messageId);
            const ranges = owned.get(proposed.messageId) || [];
            if (!source || !ranges.length) return { valid: false, groups: [], error: "support-reference-outside-owned-range" };
            let start, end;
            if (persisted) {
                start = proposed.start;
                end = proposed.end;
                if (!bounded(proposed.sourceHash, 300) || proposed.sourceHash !== source.sourceHash ||
                    proposed.chatId !== identity.chatId || proposed.branchId !== identity.branchId ||
                    proposed.sourceOrdinal !== source.sourceOrdinal || !Number.isSafeInteger(start) ||
                    !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.text.length ||
                    !isUtf16Boundary(source.text, start) || !isUtf16Boundary(source.text, end) ||
                    source.text.slice(start, end) !== proposed.evidenceQuote ||
                    !ranges.some(range => start >= range.start && end <= range.end)) {
                    return { valid: false, groups: [], error: "persisted-support-reference-invalid" };
                }
            } else if (!hasEvidenceQuote) {
                // Message-ID-only proposals are anchored to the exact owned range.
                // This records provenance, not proof of knowledge: observations
                // remain source-grounded and review-required; transitions still
                // cannot grant "knows" from this anchor.
                const range = ranges[0];
                start = range.start;
                end = range.end;
                if (end - start > KNOWLEDGE_LIMITS.maxEvidenceQuoteLength) {
                    return { valid: false, groups: [], error: "support-reference-owned-range-too-large" };
                }
            } else {
                // Provider offsets are never authoritative or persisted. Resolve an
                // exact quote to one unique occurrence inside the chunk-owned ranges.
                // Falls back to NFKC/whitespace/smart-quote normalization so provider
                // evidence quotes with \r\n vs \n, curly quotes, or other
                // normalization differences still match the canonical source.
                let matches = [];
                for (const range of ranges) {
                    let offset = source.text.indexOf(proposed.evidenceQuote, range.start);
                    while (offset !== -1 && offset + proposed.evidenceQuote.length <= range.end) {
                        if (isUtf16Boundary(source.text, offset) &&
                            isUtf16Boundary(source.text, offset + proposed.evidenceQuote.length)) {
                            matches.push({ start: offset, end: offset + proposed.evidenceQuote.length });
                            if (matches.length > 1) return { valid: false, groups: [], error: "support-reference-ambiguous-exact-quote" };
                        }
                        offset = source.text.indexOf(proposed.evidenceQuote, offset + 1);
                    }
                }
                if (matches.length === 0) {
                    const candidates = evidenceQuoteCandidates(proposed.evidenceQuote);
                    const normalizedMatches = new Map();
                    for (const normalizedQuote of candidates) {
                        if (!normalizedQuote) continue;
                        for (const range of ranges) {
                            const normalizedSource = normalizedSourceRange(source.text, range.start, range.end);
                            let offset = normalizedSource.text.indexOf(normalizedQuote);
                            while (offset !== -1) {
                                const last = offset + normalizedQuote.length - 1;
                                const start = normalizedSource.starts[offset], end = normalizedSource.ends[last];
                                if (Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
                                    isUtf16Boundary(source.text, start) && isUtf16Boundary(source.text, end)) {
                                    const key = start + ":" + end;
                                    normalizedMatches.set(key, { start, end, evidenceQuote: source.text.slice(start, end) });
                                    if (normalizedMatches.size > 1) return { valid: false, groups: [], error: "support-reference-ambiguous-normalized-quote" };
                                }
                                offset = normalizedSource.text.indexOf(normalizedQuote, offset + 1);
                            }
                        }
                        if (normalizedMatches.size === 1) break;
                    }
                    if (normalizedMatches.size === 1) {
                        matches = [...normalizedMatches.values()];
                    } else if (normalizedMatches.size > 1) {
                        return { valid: false, groups: [], error: "support-reference-ambiguous-normalized-quote" };
                    } else {
                        return { valid: false, groups: [], error: "support-reference-missing-or-ambiguous" };
                    }
                }
                if (matches.length !== 1) return { valid: false, groups: [], error: "support-reference-missing-or-ambiguous" };
                ({ start, end } = matches[0]);
            }
            const key = proposed.messageId + ":" + start + ":" + end;
            if (seen.has(key)) return { valid: false, groups: [], error: "support-reference-duplicate" };
            seen.add(key);
            refs.push({
                messageId: source.messageId, sourceHash: source.sourceHash,
                chatId: identity.chatId, branchId: identity.branchId,
                start, end, sourceOrdinal: source.sourceOrdinal,
                sourceRole: typeof source.role === "string" ? source.role : "unknown",
                sourceSpeaker: typeof source.speaker === "string" ? source.speaker : "",
                sourceSpeakerId: typeof source.speakerId === "string" ? source.speakerId : null,
                sourceSpeakerStatus: typeof source.speakerStatus === "string" ? source.speakerStatus : "unresolved-host-identity",
                recipientId: typeof source.recipientId === "string" ? source.recipientId : null,
                evidenceQuote: source.text.slice(start, end)
            });
        }
        refs.sort((a, b) => a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end);
        normalized.push(refs);
    }
    normalized.sort((a, b) => supportGroupKey(a).localeCompare(supportGroupKey(b)));
    return { valid: true, groups: normalized, error: null };
}
function chronology(groups) {
    const refs = groups.flat().slice().sort((a, b) => a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
    const first = refs[0], last = refs[refs.length - 1];
    return {
        firstSourceOrdinal: first.sourceOrdinal, firstSourceOffset: first.start,
        lastSourceOrdinal: last.sourceOrdinal, lastSourceOffset: last.end
    };
}
async function stableKey(prefix, value) {
    return prefix + await sha256Hex(JSON.stringify(value));
}
function claimMap(claims) {
    if (!Array.isArray(claims)) return null;
    const map = new Map();
    for (const claim of claims) {
        if (!claim || !bounded(claim.id, 300) || map.has(claim.id) ||
            !Array.isArray(claim.supportGroups) || !claim.supportGroups.length) return null;
        map.set(claim.id, claim);
    }
    return map;
}
function supportReferenceKey(ref) {
    if (!ref || typeof ref !== "object" || Array.isArray(ref) ||
        !bounded(ref.messageId, 300) || !bounded(ref.sourceHash, 300) ||
        typeof ref.chatId !== "string" || typeof ref.branchId !== "string" ||
        !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
        ref.start < 0 || ref.end <= ref.start ||
        typeof ref.evidenceQuote !== "string" || !ref.evidenceQuote.length) return null;
    return JSON.stringify([
        ref.messageId, ref.sourceHash, ref.chatId, ref.branchId,
        ref.start, ref.end, ref.evidenceQuote
    ]);
}
function supportGroupKey(group) {
    if (!Array.isArray(group) || !group.length || group.length > KNOWLEDGE_LIMITS.maxRefsPerGroup) return null;
    const keys = group.map(supportReferenceKey);
    if (keys.some(key => key === null) || new Set(keys).size !== keys.length) return null;
    return JSON.stringify(keys.sort());
}
function exactClaimSupport(claim, groups) {
    if (!Array.isArray(claim?.supportGroups) || !claim.supportGroups.length ||
        claim.supportGroups.length > KNOWLEDGE_LIMITS.maxSupportGroups ||
        !Array.isArray(groups) || !groups.length || groups.length > claim.supportGroups.length) return false;
    const acceptedKeys = claim.supportGroups.map(supportGroupKey);
    const proposedKeys = groups.map(supportGroupKey);
    if (acceptedKeys.some(key => key === null) || proposedKeys.some(key => key === null)) return false;
    // Duplicate or ambiguous alternatives are rejected instead of silently collapsing them.
    if (new Set(acceptedKeys).size !== acceptedKeys.length ||
        new Set(proposedKeys).size !== proposedKeys.length) return false;
    const accepted = new Set(acceptedKeys);
    // Each proposed alternative must equal one whole accepted AND-group. Selecting
    // fewer complete alternatives is safe; splitting or merging a group is not.
    return proposedKeys.every(key => accepted.has(key));
}

// A persisted observation/disclosure may retain the evidence that established it
// in its original chunk after the corresponding claim is merged across chunks.
// Its complete original AND-group must remain a subset of one merged claim AND-group.
function claimContainsSupport(claim, groups) {
    if (!Array.isArray(claim?.supportGroups) || !claim.supportGroups.length ||
        claim.supportGroups.length > KNOWLEDGE_LIMITS.maxSupportGroups ||
        !Array.isArray(groups) || !groups.length || groups.length > KNOWLEDGE_LIMITS.maxSupportGroups) return false;
    const acceptedKeys = claim.supportGroups.map(supportGroupKey);
    if (acceptedKeys.some(key => key === null) || new Set(acceptedKeys).size !== acceptedKeys.length) return false;
    const proposedKeys = groups.map(supportGroupKey);
    if (proposedKeys.some(key => key === null) || new Set(proposedKeys).size !== proposedKeys.length) return false;

    const completeChunkGroups = [];
    for (const acceptedGroup of claim.supportGroups) {
        const hasOwner = acceptedGroup.some(ref => typeof ref.ownerChunkId === "string" && ref.ownerChunkId.length > 0);
        if (!hasOwner) {
            // Unmerged claims have no chunk-owner metadata; preserve the original
            // exact whole-AND-group rule for those records.
            completeChunkGroups.push(supportGroupKey(acceptedGroup));
            continue;
        }
        if (acceptedGroup.some(ref => typeof ref.ownerChunkId !== "string" || !ref.ownerChunkId.length)) return false;
        const byOwner = new Map();
        for (const ref of acceptedGroup) {
            const ownerRefs = byOwner.get(ref.ownerChunkId) || [];
            ownerRefs.push(ref);
            byOwner.set(ref.ownerChunkId, ownerRefs);
        }
        for (const ownerRefs of byOwner.values()) {
            const key = supportGroupKey(ownerRefs);
            if (key === null) return false;
            completeChunkGroups.push(key);
        }
    }
    if (new Set(completeChunkGroups).size !== completeChunkGroups.length) return false;
    return proposedKeys.every(key => completeChunkGroups.includes(key));
}
function validRecordId(id) { return bounded(id, 180) && /^[a-z0-9][a-z0-9:_-]{7,179}$/i.test(id); }
function recordEvidenceHash(ref) {
    return sha256Hex(String(ref.evidenceQuote || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase());
}
function sourcePosition(ordinal, offset) {
    return Number.isSafeInteger(ordinal) && ordinal >= 0 && Number.isSafeInteger(offset) && offset >= 0;
}

/** Creates the additive, empty v1 character-knowledge plane for one chat/branch. */
export function createEmptyKnowledgePlane(identity) {
    if (!identity?.valid) throw new Error("A valid chat and branch identity is required.");
    return {
        schemaVersion: KNOWLEDGE_PLANE_SCHEMA_VERSION, revision: 0,
        identity: Object.fromEntries(IDENTITY_KEYS.map(key => [key, identity[key]])),
        observations: [], disclosures: [], transitions: []
    };
}

/**
 * Validates untrusted proposals against accepted stable claims, a canonical source
 * snapshot and chunk-owned ranges. Provider IDs, identities, hashes, offsets,
 * chronology, statuses and verification booleans are ignored; record IDs and all
 * provenance fields are deterministically reconstructed here.
 */
/**
 * @param {object} proposals Untrusted {observations, disclosures, knowledgeTransitions} proposals.
 * @param {object[]} acceptedClaims Claims already admitted by the structured-claim validator.
 * @param {object} identity Canonical active chat/branch identity.
 * @param {object[]} sources Canonical source snapshot returned by collectConversationSources().
 * @param {object[]} ownedRanges Absolute UTF-16 ranges owned by this extraction chunk.
 * Transition acquisition uses {kind, characterCandidate, supportGroups}; Phase A
 * persists a canonical descriptor and Phase B resolves it against all validated candidates.
 */
export async function validateProposedKnowledgeRecords(proposals, acceptedClaims, identity, sources, ownedRanges) {
    const rejected = [], skipped = [], observations = [], disclosures = [], transitions = [];
    const claims = claimMap(acceptedClaims), sourceMap = sourceIndex(sources, identity);
    const owned = sourceMap && ownedRangeIndex(ownedRanges, identity, sourceMap);
    const descriptorRanges = sourceMap ? [...sourceMap.values()].filter(source => source.text.length > 0).map(source => ({
        messageId: source.messageId, chatId: identity.chatId, branchId: identity.branchId,
        sourceHash: source.sourceHash, start: 0, end: source.text.length
    })) : [];
    const descriptorOwned = sourceMap && ownedRangeIndex(descriptorRanges, identity, sourceMap);
    if (!identity?.valid || !claims || !sourceMap || !owned || !descriptorOwned ||
        !proposals || typeof proposals !== "object" || Array.isArray(proposals)) {
        return { accepted: { observations, disclosures, transitions }, rejected: [{ index: -1, kind: "batch", reason: "invalid-context" }], skipped };
    }
    const disambiguationContext = {
        sourcesByOrdinal: buildOrderedSources(sourceMap),
        normalizedTextCache: new Map()
    };
    const buildSkippedIdentityWarning = (kind, index, reason, candidate, resolution) => ({
        kind,
        index,
        reason,
        diagnosticReason: resolution?.status === "ambiguous" ? "ambiguous_character_candidate" : "unresolved_character_candidate",
        skippable: true,
        ...(bounded(candidate, 240) ? { candidate } : {}),
        ...(resolution?.reason ? { disambiguation: resolution.reason } : {}),
        ...(Array.isArray(resolution?.candidates) && resolution.candidates.length ? { candidates: resolution.candidates } : {}),
        ...(Array.isArray(resolution?.matchedCandidates) && resolution.matchedCandidates.length ? { matchedCandidates: resolution.matchedCandidates } : {}),
        ...(Number.isSafeInteger(resolution?.ordinal) ? { matchedAtOrdinal: resolution.ordinal } : {})
    });
    const seen = new Set();
    const reject = (kind, index, reason) => rejected.push({ kind, index, reason });
    const rawObservations = Array.isArray(proposals.observations) ? proposals.observations : [];
    const rawDisclosures = Array.isArray(proposals.disclosures) ? proposals.disclosures : [];
    const rawTransitions = Array.isArray(proposals.knowledgeTransitions) ? proposals.knowledgeTransitions : [];
    if (rawObservations.length > KNOWLEDGE_LIMITS.maxObservations ||
        rawDisclosures.length > KNOWLEDGE_LIMITS.maxDisclosures || rawTransitions.length > KNOWLEDGE_LIMITS.maxTransitions) {
        return { accepted: { observations, disclosures, transitions }, rejected: [{ index: -1, kind: "batch", reason: "record-limit-exceeded" }], skipped };
    }
    for (let index = 0; index < rawObservations.length; index++) {
        const item = rawObservations[index], claim = claims.get(item?.claimId);
        if (!item || !claim || !OBSERVATION_MODES.has(item.mode) ||
            !bounded(item.scope, KNOWLEDGE_LIMITS.maxScopeLength) ||
            (item.limitations !== undefined && (!Array.isArray(item.limitations) ||
                item.limitations.length > 20 || item.limitations.some(value => !bounded(value, KNOWLEDGE_LIMITS.maxLimitationLength)) ||
                new Set(item.limitations).size !== item.limitations.length))) {
            reject("observation", index, "observation-shape-or-event-reference-invalid"); continue;
        }
        if (claim.kind !== "event") {
            skipped.push({ index, kind: "observation", reason: "observation-claim-not-event", diagnosticReason: "observation_claim_not_event", skippable: true });
            continue;
        }
        const checked = validateSupportGroups(item.supportGroups, identity, sourceMap, owned);
        if (!checked.valid || !exactClaimSupport(claim, checked.groups)) { reject("observation", index, checked.error || "support-not-linked-to-claim"); continue; }
        // The cited evidenceQuote has already been verified against the exact
        // source message (validateSupportGroups). A perceived scope is a
        // model summary of that evidence, not a verbatim quote, so it must not
        // be rejected merely for not being character-for-character present in
        // the evidenceQuote. Fabricated/unsupported scopes are already excluded
        // because they cannot cite verified evidence.
        if ((item.limitations || []).some(value => !checked.groups.flat().some(ref => ref.evidenceQuote.includes(value)))) {
            reject("observation", index, "limitation-not-exactly-source-supported"); continue;
        }
        const character = resolveCandidate(item.characterCandidate, checked.groups, sourceMap, disambiguationContext);
        if (!character.id) {
            if (isClaimedCanonicalCharacterId(item.characterCandidate)) {
                reject("observation", index, "observation-character-identity-mismatch"); continue;
            }
            // An unresolvable ambiguous alias (zero prior unambiguous mentions
            // or a same-turn tie) or a genuinely unresolved candidate (unnamed
            // background NPC) skips ONLY this record as a structured warning
            // instead of aborting the chunk and discarding valid core claims.
            skipped.push(buildSkippedIdentityWarning(
                "observation", index, "observation-character-identity-unresolved",
                item.characterCandidate, character
            ));
            continue;
        }
        const status = "source-grounded-review-required";
        const record = {
            claimId: claim.id, characterId: character.id, mode: item.mode,
            scope: item.scope, limitations: [...(item.limitations || [])].sort(),
            supportGroups: checked.groups, chronology: chronology(checked.groups),
            admissionStatus: status,
            reasonCode: character.id ? "model-semantics-review-required" : "identity-unresolved"
        };
        const id = await stableKey("knowledge-observation:", record);
        if (seen.has(id)) { reject("observation", index, "duplicate-record"); continue; }
        seen.add(id); observations.push({ id, ...record });
    }
    for (let index = 0; index < rawDisclosures.length; index++) {
        const item = rawDisclosures[index], claim = claims.get(item?.claimId);
        if (!item || !claim || !DISCLOSURE_CHANNELS.has(item.channel) ||
            !Array.isArray(item.recipientCandidates) || !item.recipientCandidates.length ||
            item.recipientCandidates.length > KNOWLEDGE_LIMITS.maxRecipients) {
            reject("disclosure", index, "disclosure-shape-or-claim-reference-invalid"); continue;
        }
        const checked = validateSupportGroups(item.supportGroups, identity, sourceMap, owned);
        if (!checked.valid || !exactClaimSupport(claim, checked.groups)) { reject("disclosure", index, checked.error || "support-not-linked-to-claim"); continue; }
        const resolvedProvider = resolveCandidate(item.providerCandidate, checked.groups, sourceMap, disambiguationContext);
        const providerKnown = resolvedProvider.status === "resolved";
        const provider = providerKnown && claim.reportedSpeakerCharacterId === resolvedProvider.id &&
            typeof claim.reportedSpeakerStatus === "string" && claim.reportedSpeakerStatus.startsWith("resolved-from-host-registry")
            ? resolvedProvider : { id: null, status: "unresolved" };
        const recipients = item.recipientCandidates.map(candidate =>
            resolveRecipientCandidate(candidate, checked.groups, sourceMap, disambiguationContext));
        const recipientIds = [...new Set(recipients.map(result => result.id).filter(Boolean))].sort();
        const allRecipientsResolved = recipients.every(result => Boolean(result.id));
        const uniqueRecipients = allRecipientsResolved &&
            recipientIds.length === recipients.length &&
            recipientIds.length === item.recipientCandidates.length;
        if (!provider.id) {
            // If backward disambiguation resolved an ambiguous alias, but the
            // claim itself had no resolved speaker ID (null/undefined), skip
            // rather than falsely classifying it as a fabricated ID mismatch.
            if (providerKnown && resolvedProvider.disambiguated && claim.reportedSpeakerCharacterId == null) {
                skipped.push(buildSkippedIdentityWarning(
                    "disclosure", index, "provider-or-recipient-identity-unresolved",
                    item.providerCandidate, { reason: "disambiguated-claim-speaker-unresolved" }
                ));
                continue;
            }
            // Claimed a known or canonical character ID that does not exist or
            // does not match the claim's reported speaker → fail closed.
            if (providerKnown || isClaimedCanonicalCharacterId(item.providerCandidate)) {
                reject("disclosure", index, "provider-or-recipient-identity-mismatch"); continue;
            }
            // Unresolvable ambiguous alias (no prior mention or same-turn tie)
            // or genuinely unresolved candidate (unnamed background NPC) →
            // skip ONLY this record as a structured warning, keep the chunk.
            skipped.push(buildSkippedIdentityWarning(
                "disclosure", index, "provider-or-recipient-identity-unresolved",
                item.providerCandidate, resolvedProvider
            ));
            continue;
        }
        if (!uniqueRecipients) {
            if (!allRecipientsResolved) {
                const unresolvedIndex = recipients.findIndex(result => !result.id);
                const unresolvedCandidate = unresolvedIndex >= 0 ? item.recipientCandidates[unresolvedIndex] : undefined;
                const unresolvedResult = unresolvedIndex >= 0 ? recipients[unresolvedIndex] : null;
                if (isClaimedCanonicalCharacterId(unresolvedCandidate)) {
                    reject("disclosure", index, "provider-or-recipient-identity-mismatch"); continue;
                }
                // Unresolvable ambiguous alias or unnamed background NPC → skip.
                skipped.push(buildSkippedIdentityWarning(
                    "disclosure", index, "provider-or-recipient-identity-unresolved",
                    unresolvedCandidate, unresolvedResult
                ));
                continue;
            }
            // All recipients resolved but not unique (duplicate addressee) → fail closed.
            reject("disclosure", index, "provider-or-recipient-identity-mismatch"); continue;
        }
        const hostRecipients = new Set(checked.groups.flat().map(ref => ref.recipientId).filter(Boolean));
        const addressedOnly = uniqueRecipients && recipientIds.length === 1 && hostRecipients.has(recipientIds[0]);
        const record = {
            claimId: claim.id, providerCharacterId: provider.id,
            recipientCharacterIds: uniqueRecipients ? recipientIds : [],
            channel: item.channel,
            deliveryStatus: addressedOnly ? "addressed-only" : "unresolved",
            supportGroups: checked.groups, chronology: chronology(checked.groups),
            admissionStatus: provider.id && uniqueRecipients ? "source-grounded-review-required" : "unresolved",
            reasonCode: addressedOnly ? "address-only-no-delivery-proof" :
                (provider.id && uniqueRecipients ? "model-semantics-review-required" : "identity-unresolved")
        };
        const id = await stableKey("knowledge-disclosure:", record);
        if (seen.has(id)) { reject("disclosure", index, "duplicate-record"); continue; }
        seen.add(id); disclosures.push({ id, ...record });
    }
    for (let index = 0; index < rawTransitions.length; index++) {
        const item = rawTransitions[index], claim = claims.get(item?.claimId);
        const acquisition = item?.acquisition;
        if (!item || !claim || !TRANSITION_STATES.has(item.state) || !acquisition ||
            !["observation", "disclosure"].includes(acquisition.kind) ||
            !bounded(acquisition.characterCandidate, 240)) {
            reject("transition", index, "transition-acquisition-descriptor-invalid"); continue;
        }
        const acquiredSupport = validateSupportGroups(acquisition.supportGroups, identity, sourceMap, descriptorOwned);
        if (!acquiredSupport.valid) {
            reject("transition", index, acquiredSupport.error || "acquisition-support-invalid"); continue;
        }
        const acquiredIdentity = acquisition.kind === "observation"
            ? resolveCandidate(acquisition.characterCandidate, acquiredSupport.groups, sourceMap, disambiguationContext)
            : resolveRecipientCandidate(acquisition.characterCandidate, acquiredSupport.groups, sourceMap, disambiguationContext);
        if (!acquiredIdentity.id) { reject("transition", index, "acquisition-character-identity-unresolved"); continue; }
        const checked = validateSupportGroups(item.supportGroups, identity, sourceMap, owned);
        if (!checked.valid || !exactClaimSupport(claim, checked.groups)) {
            reject("transition", index, checked.error || "transition-support-not-linked-to-claim"); continue;
        }
        const character = item.characterCandidate == null
            ? { id: acquiredIdentity.id }
            : resolveCandidate(item.characterCandidate, checked.groups, sourceMap, disambiguationContext);
        if (!character.id || character.id !== acquiredIdentity.id) {
            reject("transition", index, "transition-character-does-not-match-acquisition"); continue;
        }
        const position = chronology(checked.groups);
        const effectivePosition = { ordinal: position.firstSourceOrdinal, offset: position.firstSourceOffset };
        const acquisitionChronology = chronology(acquiredSupport.groups);
        if (effectivePosition.ordinal < acquisitionChronology.lastSourceOrdinal ||
            (effectivePosition.ordinal === acquisitionChronology.lastSourceOrdinal &&
                effectivePosition.offset < acquisitionChronology.lastSourceOffset)) {
            reject("transition", index, "transition-backdates-acquisition"); continue;
        }
        if (item.state === "knows") {
            reject("transition", index, "knows-requires-trusted-deterministic-acquisition"); continue;
        }
        let admissionStatus = "source-grounded-review-required", reasonCode = "model-semantics-review-required";
        if (item.state === "mistaken") {
            const contradiction = claim.relation && ["contradiction", "correction"].includes(claim.relation.type) &&
                claims.has(claim.relation.targetClaimId);
            if (!contradiction) { reject("transition", index, "mistaken-requires-grounded-contradiction"); continue; }
        } else if (item.state === "unaware") {
            reject("transition", index, "unaware-requires-explicit-deterministic-evidence"); continue;
        } else if (item.state === "unknown") {
            admissionStatus = "unresolved"; reasonCode = "unknown-grants-no-permission";
        }
        const acquisitionDescriptor = {
            kind: acquisition.kind, claimId: claim.id, characterId: acquiredIdentity.id,
            supportGroups: acquiredSupport.groups
        };
        const record = {
            claimId: claim.id, characterId: character.id, state: item.state,
            acquisitionDescriptor, supportGroups: checked.groups, chronology: chronology(checked.groups),
            effectivePosition, admissionStatus, reasonCode
        };
        const id = await stableKey("knowledge-transition:", record);
        if (seen.has(id)) { reject("transition", index, "duplicate-record"); continue; }
        seen.add(id); transitions.push({ id, ...record });
    }
    return { accepted: { observations, disclosures, transitions }, rejected, skipped };
}

/** Validates normalized chunk-local knowledge records again at the durable storage boundary. */
export function validateKnowledgeChunkRecords(records, acceptedClaims, identity, sources, ownedRanges) {
    const errors = [];
    if (!records || !Array.isArray(records.observations) || !Array.isArray(records.disclosures) ||
        !Array.isArray(records.transitions)) return { valid: false, errors: ["Chunk knowledge arrays are malformed."] };
    const plane = {
        schemaVersion: KNOWLEDGE_PLANE_SCHEMA_VERSION, revision: 0,
        identity: Object.fromEntries(IDENTITY_KEYS.map(key => [key, identity?.[key]])),
        observations: records.observations, disclosures: records.disclosures, transitions: []
    };
    const base = validateKnowledgePlane(plane, acceptedClaims, identity, sources, ownedRanges);
    if (!base.valid) return { valid: false, errors: base.errors };
    const claims = claimMap(acceptedClaims);
    const sourceMap = sourceIndex(sources, identity);
    const owned = sourceMap && ownedRangeIndex(ownedRanges, identity, sourceMap);
    if (!claims || records.observations.some(item => !exactClaimSupport(claims.get(item.claimId), item.supportGroups)) ||
        records.disclosures.some(item => !exactClaimSupport(claims.get(item.claimId), item.supportGroups))) {
        return { valid: false, errors: ["Chunk observation or disclosure evidence is not an exact chunk-local claim support group."] };
    }
    const descriptorRanges = sourceMap ? [...sourceMap.values()].filter(source => source.text.length > 0).map(source => ({
        messageId: source.messageId, chatId: identity.chatId, branchId: identity.branchId,
        sourceHash: source.sourceHash, start: 0, end: source.text.length
    })) : [];
    const descriptorOwned = sourceMap && ownedRangeIndex(descriptorRanges, identity, sourceMap);
    const observationKeys = new Set(["id", "claimId", "characterId", "mode", "scope", "limitations",
        "supportGroups", "chronology", "admissionStatus", "reasonCode"]);
    const disclosureKeys = new Set(["id", "claimId", "providerCharacterId", "recipientCharacterIds", "channel",
        "deliveryStatus", "supportGroups", "chronology", "admissionStatus", "reasonCode"]);
    if (records.observations.some(item => !item || Object.keys(item).some(key => !observationKeys.has(key))) ||
        records.disclosures.some(item => !item || Object.keys(item).some(key => !disclosureKeys.has(key)))) {
        return { valid: false, errors: ["Chunk knowledge record contains provider-controlled or unsupported fields."] };
    }
    const ids = new Set([...records.observations, ...records.disclosures].map(item => item?.id));
    for (const item of records.transitions) {
        const claim = claims?.get(item?.claimId), descriptor = item?.acquisitionDescriptor;
        const allowedKeys = new Set(["id", "claimId", "characterId", "state", "acquisitionDescriptor",
            "supportGroups", "chronology", "effectivePosition", "admissionStatus", "reasonCode"]);
        const descriptorKeys = new Set(["kind", "claimId", "characterId", "supportGroups"]);
        if (!item || Object.keys(item).some(key => !allowedKeys.has(key)) || !validRecordId(item.id) ||
            ids.has(item.id) || !claim || !bounded(item.characterId, 300) ||
            !TRANSITION_STATES.has(item.state) || item.state === "knows" || item.state === "unaware" ||
            !descriptor || Object.keys(descriptor).some(key => !descriptorKeys.has(key)) ||
            !["observation", "disclosure"].includes(descriptor.kind) ||
            descriptor.claimId !== claim.id || descriptor.characterId !== item.characterId ||
            !Array.isArray(item.supportGroups) || !Array.isArray(descriptor.supportGroups) ||
            !ADMISSION_STATUSES.has(item.admissionStatus) || item.admissionStatus === "deterministically-established" ||
            !REASON_CODES.has(item.reasonCode) || !item.chronology ||
            !sourcePosition(item.chronology.firstSourceOrdinal, item.chronology.firstSourceOffset) ||
            !sourcePosition(item.chronology.lastSourceOrdinal, item.chronology.lastSourceOffset) ||
            !item.chronology || !sourcePosition(item.chronology.firstSourceOrdinal, item.chronology.firstSourceOffset) ||
            !item.effectivePosition || !sourcePosition(item.effectivePosition.ordinal, item.effectivePosition.offset)) {
            errors.push("Chunk transition is malformed or asserts unsupported admission.");
            continue;
        }
        ids.add(item.id);
        const transitionGroups = validateSupportGroups(item.supportGroups, identity, sourceMap, owned, true);
        const acquisitionGroups = validateSupportGroups(descriptor.supportGroups, identity, sourceMap, descriptorOwned, true);
        if (!transitionGroups.valid || !acquisitionGroups.valid ||
            JSON.stringify(transitionGroups.groups) !== JSON.stringify(item.supportGroups) ||
            JSON.stringify(acquisitionGroups.groups) !== JSON.stringify(descriptor.supportGroups) ||
            !exactClaimSupport(claim, transitionGroups.groups)) {
            errors.push("Chunk transition evidence is invalid or not linked to its accepted claim.");
            continue;
        }
        const expected = chronology(transitionGroups.groups);
        const acquired = chronology(acquisitionGroups.groups);
        const descriptorIdentityValid = acquisitionGroups.groups.flat().every(ref => {
            const registry = uniqueRegistry(sourceMap.get(ref.messageId));
            const character = registry?.byId.get(descriptor.characterId);
            return Boolean(character && (descriptor.kind !== "observation" ||
                character.aliases.some(alias => aliasOccurs(ref.evidenceQuote, alias))) &&
                (descriptor.kind !== "disclosure" || ref.recipientId === descriptor.characterId));
        });
        if (!descriptorIdentityValid || JSON.stringify(expected) !== JSON.stringify(item.chronology) ||
            item.effectivePosition.ordinal !== expected.firstSourceOrdinal ||
            item.effectivePosition.offset !== expected.firstSourceOffset ||
            item.effectivePosition.ordinal < acquired.lastSourceOrdinal ||
            (item.effectivePosition.ordinal === acquired.lastSourceOrdinal &&
                item.effectivePosition.offset < acquired.lastSourceOffset)) {
            errors.push("Chunk transition chronology is invalid.");
        }
        if (item.state === "mistaken" && !(claim.relation &&
            ["contradiction", "correction"].includes(claim.relation.type) && claims.has(claim.relation.targetClaimId))) {
            errors.push("Mistaken transition lacks a grounded contradiction.");
        }
        if (item.state === "unknown" && (item.admissionStatus !== "unresolved" ||
            item.reasonCode !== "unknown-grants-no-permission")) errors.push("Unknown transition grants unsupported permission.");
    }
    return { valid: errors.length === 0, errors };
}

/**
 * Resolves chunk-local acquisition descriptors against the complete persisted
 * candidate set. Matching is structural and exact; no ordering or first-match
 * behavior is used. A failure rejects the entire resolution batch.
 */
export function resolveKnowledgeAcquisitionReferences(observations, disclosures, transitions, {
    maxCandidates = KNOWLEDGE_LIMITS.maxObservations + KNOWLEDGE_LIMITS.maxDisclosures
} = {}) {
    const fail = reason => ({ valid: false, reason, transitions: [] });
    if (!Array.isArray(observations) || !Array.isArray(disclosures) || !Array.isArray(transitions) ||
        !Number.isSafeInteger(maxCandidates) || maxCandidates < 1 ||
        observations.length + disclosures.length > maxCandidates ||
        observations.length > KNOWLEDGE_LIMITS.maxObservations ||
        disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures ||
        transitions.length > KNOWLEDGE_LIMITS.maxTransitions) return fail("candidate-bound-exceeded");
    const candidates = [...observations.map(record => ({ kind: "observation", record })),
        ...disclosures.map(record => ({ kind: "disclosure", record }))];
    const ids = new Set();
    for (const { record } of candidates) {
        if (!record || !validRecordId(record.id) || ids.has(record.id) ||
            !bounded(record.claimId, 300) || !bounded(record.characterId || record.providerCharacterId, 300) ||
            !Array.isArray(record.supportGroups) || !record.chronology ||
            !sourcePosition(record.chronology.lastSourceOrdinal, record.chronology.lastSourceOffset)) {
            return fail("malformed-or-duplicate-candidate");
        }
        ids.add(record.id);
    }
    const groupSetKey = groups => {
        if (!Array.isArray(groups) || !groups.length || groups.length > KNOWLEDGE_LIMITS.maxSupportGroups) return null;
        const keys = groups.map(supportGroupKey);
        return keys.some(key => key === null) || new Set(keys).size !== keys.length
            ? null : JSON.stringify(keys.sort());
    };
    const resolved = [];
    for (const transition of transitions) {
        const descriptor = transition?.acquisitionDescriptor;
        if (!transition || !validRecordId(transition.id) || !descriptor ||
            !["observation", "disclosure"].includes(descriptor.kind) ||
            !bounded(descriptor.claimId, 300) || !bounded(descriptor.characterId, 300)) {
            return fail("malformed-acquisition-descriptor");
        }
        const wanted = groupSetKey(descriptor.supportGroups);
        if (!wanted) return fail("malformed-acquisition-evidence");
        const matches = candidates.filter(({ kind, record }) => {
            const characterId = kind === "observation" ? record.characterId :
                (Array.isArray(record.recipientCharacterIds) && record.recipientCharacterIds.length === 1
                    ? record.recipientCharacterIds[0] : null);
            return kind === descriptor.kind && record.claimId === descriptor.claimId &&
                characterId === descriptor.characterId && groupSetKey(record.supportGroups) === wanted;
        });
        if (matches.length !== 1) return fail(matches.length ? "ambiguous-acquisition-reference" : "missing-acquisition-reference");
        const acquired = matches[0].record;
        if (transition.claimId !== acquired.claimId || transition.characterId !== descriptor.characterId ||
            !transition.effectivePosition ||
            !sourcePosition(transition.effectivePosition.ordinal, transition.effectivePosition.offset) ||
            transition.effectivePosition.ordinal < acquired.chronology.lastSourceOrdinal ||
            (transition.effectivePosition.ordinal === acquired.chronology.lastSourceOrdinal &&
                transition.effectivePosition.offset < acquired.chronology.lastSourceOffset)) {
            return fail("invalid-acquisition-chronology");
        }
        const { acquisitionDescriptor, ...persistedTransition } = transition;
        resolved.push({ ...persistedTransition, acquisition: { kind: descriptor.kind, recordId: acquired.id } });
    }
    return { valid: true, reason: null, transitions: resolved };
}

/** Strict structural and referential validation; optional source inputs enable full current-revision evidence checks. */
export function validateKnowledgePlane(plane, acceptedClaims, identity, sources = null, ownedRanges = null) {
    const errors = [], claims = claimMap(acceptedClaims);
    if (!plane || plane.schemaVersion !== KNOWLEDGE_PLANE_SCHEMA_VERSION ||
        !Number.isSafeInteger(plane.revision) || plane.revision < 0 || !sameIdentity(plane.identity, identity) ||
        !Array.isArray(plane.observations) || !Array.isArray(plane.disclosures) || !Array.isArray(plane.transitions) ||
        plane.observations.length > KNOWLEDGE_LIMITS.maxObservations ||
        plane.disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures ||
        plane.transitions.length > KNOWLEDGE_LIMITS.maxTransitions || !claims) {
        return { valid: false, errors: ["Knowledge plane schema, identity, bounds or claim set is invalid."] };
    }
    const sourceMap = sources === null ? null : sourceIndex(sources, identity);
    const owned = sources === null ? null : sourceMap && ownedRangeIndex(ownedRanges, identity, sourceMap);
    if (sources !== null && (!sourceMap || !owned)) errors.push("Knowledge plane canonical source or owned-range snapshot is invalid.");
    const all = [...plane.observations, ...plane.disclosures, ...plane.transitions];
    const ids = new Set(), observations = new Map(), disclosures = new Map();
    for (const item of all) {
        if (!item || !validRecordId(item.id) || ids.has(item.id)) errors.push("Knowledge plane contains a malformed or duplicate record ID.");
        else ids.add(item.id);
    }
    const checkCommon = (item, claim, kind, supportMode = "exact") => {
        if (!claim || !Array.isArray(item.supportGroups) || item.supportGroups.length < 1 ||
            item.supportGroups.length > KNOWLEDGE_LIMITS.maxSupportGroups ||
            item.supportGroups.some(group => !Array.isArray(group) || group.length < 1 ||
                group.length > KNOWLEDGE_LIMITS.maxRefsPerGroup || group.some(ref =>
                    !ref || !bounded(ref.messageId, 300) || !bounded(ref.sourceHash, 300) ||
                    ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
                    !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
                    ref.start < 0 || ref.end <= ref.start || !Number.isSafeInteger(ref.sourceOrdinal) ||
                    typeof ref.evidenceQuote !== "string" || !ref.evidenceQuote.length)) ||
            (supportMode === "exact" && !exactClaimSupport(claim, item.supportGroups)) ||
            (supportMode === "contained" && !claimContainsSupport(claim, item.supportGroups)) || !item.chronology ||
            !sourcePosition(item.chronology.firstSourceOrdinal, item.chronology.firstSourceOffset) ||
            !sourcePosition(item.chronology.lastSourceOrdinal, item.chronology.lastSourceOffset) ||
            item.chronology.lastSourceOrdinal < item.chronology.firstSourceOrdinal ||
            (item.chronology.lastSourceOrdinal === item.chronology.firstSourceOrdinal &&
                item.chronology.lastSourceOffset < item.chronology.firstSourceOffset)) {
            errors.push("Knowledge " + kind + " has a dangling claim, invalid support or chronology.");
            return;
        }
        if (!ADMISSION_STATUSES.has(item.admissionStatus) || !REASON_CODES.has(item.reasonCode)) {
            errors.push("Knowledge " + kind + " admission metadata is invalid.");
        }
        if (sourceMap) {
            const checked = validateSupportGroups(item.supportGroups, identity, sourceMap, owned, true);
            if (!checked.valid || JSON.stringify(checked.groups) !== JSON.stringify(item.supportGroups)) {
                errors.push("Knowledge " + kind + " contains stale or non-canonical evidence.");
            }
        } else {
            for (const group of item.supportGroups) {
                if (!Array.isArray(group) || !group.length || group.some(ref =>
                    !ref || !bounded(ref.messageId, 300) || !bounded(ref.sourceHash, 300) ||
                    ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
                    !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
                    ref.start < 0 || ref.end <= ref.start || !Number.isSafeInteger(ref.sourceOrdinal) ||
                    typeof ref.evidenceQuote !== "string" || !ref.evidenceQuote.length)) {
                    errors.push("Knowledge " + kind + " contains malformed or foreign evidence references.");
                    break;
                }
            }
        }
        const expectedChronology = chronology(item.supportGroups);
        if (item.chronology.firstSourceOrdinal !== expectedChronology.firstSourceOrdinal ||
            item.chronology.firstSourceOffset !== expectedChronology.firstSourceOffset ||
            item.chronology.lastSourceOrdinal !== expectedChronology.lastSourceOrdinal ||
            item.chronology.lastSourceOffset !== expectedChronology.lastSourceOffset) {
            errors.push("Knowledge " + kind + " chronology does not match its evidence.");
        }
    };
    const observationKeys = new Set(["id", "claimId", "characterId", "mode", "scope", "limitations",
        "supportGroups", "chronology", "admissionStatus", "reasonCode"]);
    const disclosureKeys = new Set(["id", "claimId", "providerCharacterId", "recipientCharacterIds", "channel",
        "deliveryStatus", "supportGroups", "chronology", "admissionStatus", "reasonCode"]);
    const transitionKeys = new Set(["id", "claimId", "characterId", "state", "acquisition",
        "supportGroups", "chronology", "effectivePosition", "admissionStatus", "reasonCode"]);
    for (const item of plane.observations) {
        const claim = claims.get(item?.claimId);
        if (!item || Object.keys(item).some(key => !observationKeys.has(key))) {
            errors.push("Observation contains unsupported or provider-controlled fields.");
            continue;
        }
        if (!item || !claim || claim.kind !== "event" || !bounded(item.characterId, 300) ||
            !OBSERVATION_MODES.has(item.mode) || !bounded(item.scope, KNOWLEDGE_LIMITS.maxScopeLength) ||
            !Array.isArray(item.limitations) || item.limitations.length > 20 ||
            item.limitations.some(value => !bounded(value, KNOWLEDGE_LIMITS.maxLimitationLength)) ||
            !OBSERVATION_STATUSES.has(item.admissionStatus) || item.admissionStatus === "deterministically-established") {
            errors.push("Observation record is malformed or asserts unsupported deterministic admission.");
        }
        if (item) {
            checkCommon(item, claim, "observation", "contained");
            if (sourceMap && Array.isArray(item.supportGroups) && Array.isArray(item.limitations) &&
                (!item.supportGroups.flat().every(ref => {
                    const registry = uniqueRegistry(sourceMap.get(ref.messageId));
                    const character = registry?.byId.get(item.characterId);
                    return Boolean(character && character.aliases.some(alias => aliasOccurs(ref.evidenceQuote, alias)));
                }) ||
                item.limitations.some(value => !item.supportGroups.flat().some(ref => ref.evidenceQuote.includes(value))))) {
                errors.push("Observation identity or limitation is not supported by its canonical evidence.");
            }
            observations.set(item.id, item);
        }
    }
    for (const item of plane.disclosures) {
        const claim = claims.get(item?.claimId);
        if (!item || Object.keys(item).some(key => !disclosureKeys.has(key))) {
            errors.push("Disclosure contains unsupported or provider-controlled fields.");
            continue;
        }
        if (!item || !claim || !bounded(item.providerCharacterId, 300) ||
            !Array.isArray(item.recipientCharacterIds) || !item.recipientCharacterIds.length ||
            item.recipientCharacterIds.length > KNOWLEDGE_LIMITS.maxRecipients ||
            item.recipientCharacterIds.some(id => !bounded(id, 300)) ||
            new Set(item.recipientCharacterIds).size !== item.recipientCharacterIds.length ||
            !DISCLOSURE_CHANNELS.has(item.channel) || !["addressed-only", "unresolved"].includes(item.deliveryStatus) ||
            item.admissionStatus === "deterministically-established") {
            errors.push("Disclosure record is malformed.");
        }
        if (item) {
            checkCommon(item, claim, "disclosure", "contained");
            const refs = Array.isArray(item.supportGroups) ? item.supportGroups.flat() : [];
            if (item.providerCharacterId !== claim?.reportedSpeakerCharacterId ||
                !claim?.reportedSpeakerStatus?.startsWith("resolved-from-host-registry") ||
                (!Array.isArray(item.recipientCharacterIds) || item.recipientCharacterIds.some(id => !refs.some(ref => ref.recipientId === id))) ||
                (item.deliveryStatus === "addressed-only" && (!Array.isArray(item.recipientCharacterIds) || !item.recipientCharacterIds.some(id => refs.some(ref => ref.recipientId === id)))) ||
                (sourceMap && !refs.every(ref => {
                    const registry = uniqueRegistry(sourceMap.get(ref.messageId));
                    const provider = registry?.byId.get(item.providerCharacterId);
                    return Boolean(provider && provider.aliases.some(alias => aliasOccurs(ref.evidenceQuote, alias)) &&
                        item.recipientCharacterIds.every(id => registry.byId.has(id)));
                }))) {
                errors.push("Disclosure provider or recipient identity is not source-grounded.");
            }
            disclosures.set(item.id, item);
        }
    }
    const previousByCharacterClaim = new Map();
    for (const item of plane.transitions) {
        const claim = claims.get(item?.claimId), acquisition = item?.acquisition;
        if (!item || Object.keys(item).some(key => !transitionKeys.has(key)) ||
            !acquisition || Object.keys(acquisition).some(key => !["kind", "recordId"].includes(key))) {
            errors.push("Transition contains unsupported or unresolved acquisition fields.");
            continue;
        }
        const acquired = acquisition?.kind === "observation" ? observations.get(acquisition.recordId) :
            acquisition?.kind === "disclosure" ? disclosures.get(acquisition.recordId) : null;
        if (!item || !claim || !bounded(item.characterId, 300) || !TRANSITION_STATES.has(item.state) ||
            !acquired || acquired.claimId !== item.claimId ||
            !["observation", "disclosure"].includes(acquisition?.kind) ||
            !item.effectivePosition || !sourcePosition(item.effectivePosition.ordinal, item.effectivePosition.offset)) {
            errors.push("Knowledge transition has a dangling or invalid acquisition path.");
        } else {
            const acquiredCharacter = acquisition.kind === "observation" ? acquired.characterId :
                Array.isArray(acquired.recipientCharacterIds) && acquired.recipientCharacterIds.length === 1
                    ? acquired.recipientCharacterIds[0] : null;
            if (acquiredCharacter !== item.characterId ||
                item.effectivePosition.ordinal !== item.chronology.firstSourceOrdinal ||
                item.effectivePosition.offset !== item.chronology.firstSourceOffset ||
                item.effectivePosition.ordinal < acquired.chronology.lastSourceOrdinal ||
                (item.effectivePosition.ordinal === acquired.chronology.lastSourceOrdinal &&
                    item.effectivePosition.offset < acquired.chronology.lastSourceOffset)) {
                errors.push("Knowledge transition character or chronology conflicts with its acquisition.");
            }
            if (item.state === "mistaken" && !(claim.relation &&
                ["contradiction", "correction"].includes(claim.relation.type) && claims.has(claim.relation.targetClaimId))) {
                errors.push("Mistaken transition lacks a grounded contradictory claim.");
            }
            if (item.state === "unaware") errors.push("Unaware transition requires an explicit deterministic evidence rule.");
            if (item.state === "unknown" && (item.admissionStatus !== "unresolved" ||
                item.reasonCode !== "unknown-grants-no-permission")) {
                errors.push("Unknown transition must remain unresolved and grant no permission.");
            }
            if (["believes", "suspects", "mistaken"].includes(item.state) &&
                item.admissionStatus === "deterministically-established") {
                errors.push("Attributed belief, suspicion or mistake cannot be admitted as world truth.");
            }
            if (item.state === "knows" && (item.admissionStatus !== "deterministically-established" ||
                (acquisition.kind === "observation" && acquired.admissionStatus !== "deterministically-established") ||
                (acquisition.kind === "disclosure" && (acquired.admissionStatus !== "deterministically-established" ||
                    !["delivered", "read-confirmed"].includes(acquired.deliveryStatus))))) {
                errors.push("Knowledge transition claims knowledge without deterministic acquisition.");
            }
            const key = item.characterId + "\u0000" + item.claimId;
            const prior = previousByCharacterClaim.get(key);
            if (prior && (item.effectivePosition.ordinal < prior.ordinal ||
                (item.effectivePosition.ordinal === prior.ordinal && item.effectivePosition.offset < prior.offset))) {
                errors.push("Knowledge transition history is not chronological.");
            }
            previousByCharacterClaim.set(key, item.effectivePosition);
        }
        if (item) checkCommon(item, claim, "transition", false);
    }
    return { valid: errors.length === 0, errors };
}

/** Invalidates complete records on any source revision, deletion or reorder; never shifts offsets. */
export function reconcileKnowledgePlane(plane, acceptedClaims, currentSources, identity) {
    const validation = validateKnowledgePlane(plane, acceptedClaims, identity);
    if (!validation.valid) return { plane, invalid: true, errors: validation.errors, removedObservationIds: [], removedDisclosureIds: [], removedTransitionIds: [] };
    const current = sourceIndex(currentSources, identity);
    if (!current) return { plane, invalid: true, errors: ["Current source snapshot is invalid."], removedObservationIds: [], removedDisclosureIds: [], removedTransitionIds: [] };
    const claims = claimMap(acceptedClaims);
    const retainGroups = record => record.supportGroups.filter(group => group.every(ref => {
        const source = current.get(ref.messageId);
        return Boolean(source && source.sourceHash === ref.sourceHash && source.sourceOrdinal === ref.sourceOrdinal &&
            source.chatId === ref.chatId && source.branchId === ref.branchId &&
            (typeof source.role === "string" ? source.role : "unknown") === ref.sourceRole &&
            (typeof source.speaker === "string" ? source.speaker : "") === ref.sourceSpeaker &&
            (typeof source.speakerId === "string" ? source.speakerId : null) === ref.sourceSpeakerId &&
            (typeof source.speakerStatus === "string" ? source.speakerStatus : "unresolved-host-identity") === ref.sourceSpeakerStatus &&
            (typeof source.recipientId === "string" ? source.recipientId : null) === ref.recipientId &&
            ref.end <= source.text.length && isUtf16Boundary(source.text, ref.start) &&
            isUtf16Boundary(source.text, ref.end) && source.text.slice(ref.start, ref.end) === ref.evidenceQuote);
    }));
    const refresh = record => {
        const groups = retainGroups(record);
        // Evidence alternatives are part of the deterministic record identity.
        // Never retain a subset under an ID derived from the original complete set.
        return groups.length === record.supportGroups.length
            ? { ...record, supportGroups: groups, chronology: chronology(groups) } : null;
    };
    const observations = plane.observations.map(item => claims.has(item.claimId) ? refresh(item) : null).filter(Boolean);
    const disclosures = plane.disclosures.map(item => claims.has(item.claimId) ? refresh(item) : null).filter(Boolean);
    const obsIds = new Set(observations.map(item => item.id)), disIds = new Set(disclosures.map(item => item.id));
    const transitions = plane.transitions.map(item => {
        if (!claims.has(item.claimId)) return null;
        const refreshed = refresh(item);
        return refreshed && (item.acquisition.kind === "observation" ? obsIds.has(item.acquisition.recordId) :
            disIds.has(item.acquisition.recordId)) ? refreshed : null;
    }).filter(Boolean);
    const kept = { ...plane, revision: plane.revision +
        (observations.length !== plane.observations.length || disclosures.length !== plane.disclosures.length ||
            transitions.length !== plane.transitions.length ? 1 : 0),
        observations, disclosures, transitions };
    return {
        plane: kept, invalid: false,
        removedObservationIds: plane.observations.filter(item => !obsIds.has(item.id)).map(item => item.id),
        removedDisclosureIds: plane.disclosures.filter(item => !disIds.has(item.id)).map(item => item.id),
        removedTransitionIds: plane.transitions.filter(item => !transitions.some(next => next.id === item.id)).map(item => item.id)
    };
}

/** Erases selected claims/records and dependent transitions; tombstones contain hashes only. */
export async function eraseKnowledgeRecords(plane, options = {}) {
    if (!plane || !Array.isArray(plane.observations) || !Array.isArray(plane.disclosures) || !Array.isArray(plane.transitions)) {
        throw new Error("A valid knowledge plane is required.");
    }
    const claimIds = new Set(Array.isArray(options.claimIds) ? options.claimIds : []);
    const recordIds = new Set(Array.isArray(options.recordIds) ? options.recordIds : []);
    const evidenceHashes = new Set(Array.isArray(options.evidenceHashes) ? options.evidenceHashes : []);
    const sourceHashes = new Set(Array.isArray(options.sourceHashes) ? options.sourceHashes : []);
    const all = [...plane.observations, ...plane.disclosures, ...plane.transitions];
    const shouldErase = async item => {
        if (claimIds.has(item.claimId) || recordIds.has(item.id)) return true;
        for (const ref of item.supportGroups.flat()) {
            if (sourceHashes.has(ref.sourceHash) || evidenceHashes.has(await recordEvidenceHash(ref))) return true;
        }
        return false;
    };
    const erasedIds = new Set();
    for (const item of all) if (await shouldErase(item)) erasedIds.add(item.id);
    let changed = true;
    while (changed) {
        changed = false;
        for (const item of plane.transitions) {
            if (!erasedIds.has(item.id) && erasedIds.has(item.acquisition?.recordId)) {
                erasedIds.add(item.id);
                changed = true;
            }
        }
    }
    // Record/claim erasure is deliberately record-scoped. Shared source evidence
    // is not a deletion instruction unless the caller explicitly supplied hashes.
    const tombstones = [];
    for (const item of all) if (erasedIds.has(item.id)) {
        tombstones.push({
            claimHash: "knowledge-record:" + await sha256Hex(item.id),
            sourceHashes: [],
            evidenceHashes: []
        });
    }
    for (const hash of sourceHashes) {
        if (typeof hash === "string" && hash.length) {
            tombstones.push({ claimHash: "knowledge-source:" + await sha256Hex(hash),
                knowledgeScope: "source", sourceHashes: [hash], evidenceHashes: [] });
        }
    }
    for (const hash of evidenceHashes) {
        if (typeof hash === "string" && hash.length) {
            tombstones.push({ claimHash: "knowledge-evidence:" + await sha256Hex(hash),
                knowledgeScope: "evidence", sourceHashes: [], evidenceHashes: [hash] });
        }
    }
    const observations = plane.observations.filter(item => !erasedIds.has(item.id));
    const disclosures = plane.disclosures.filter(item => !erasedIds.has(item.id));
    const transitions = plane.transitions.filter(item => !erasedIds.has(item.id) &&
        (item.acquisition.kind === "observation" ? observations.some(parent => parent.id === item.acquisition.recordId) :
            disclosures.some(parent => parent.id === item.acquisition.recordId)));
    return {
        plane: { ...plane, revision: plane.revision + (erasedIds.size ? 1 : 0), observations, disclosures, transitions },
        tombstones
    };
}
/** Applies durable erasure tombstones to a knowledge plane; safe to call on restore and retry. */
export async function applyKnowledgeErasureLedger(plane, ledger) {
    if (!plane) return plane;
    const tombstones = Array.isArray(ledger?.tombstones) ? ledger.tombstones : [];
    const erasedRecordHashes = new Set(tombstones
        .filter(item => typeof item?.claimHash === "string" && item.claimHash.startsWith("knowledge-record:"))
        .map(item => item.claimHash));
    // Shared-evidence deletion requires a typed SHA-256 tombstone whose digest
    // binds every supplied content hash. Never infer broad scope from record tombstones.
    const erasedSourceHashes = new Set();
    const erasedEvidenceHashes = new Set();
    const validContentHash = value => typeof value === "string" && value.length > 0 &&
        value.length <= 300 && value.trim() === value;
    const matchesTypedDigest = async (claimHash, prefix, hash) =>
        validContentHash(hash) && typeof claimHash === "string" &&
        claimHash === prefix + await sha256Hex(hash);
    for (const item of tombstones) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const sourceValues = Array.isArray(item.sourceHashes) ? item.sourceHashes : [];
        const evidenceValues = Array.isArray(item.evidenceHashes) ? item.evidenceHashes : [];
        const legacyUnscoped = item.knowledgeScope === undefined;
        const sourceAuthorized = item.knowledgeScope === "source" ||
            (legacyUnscoped && typeof item.claimHash === "string" &&
                item.claimHash.startsWith("knowledge-source:"));
        const evidenceAuthorized = item.knowledgeScope === "evidence" ||
            (legacyUnscoped && typeof item.claimHash === "string" &&
                item.claimHash.startsWith("knowledge-evidence:"));
        if (sourceAuthorized) {
            for (const hash of sourceValues) {
                if (await matchesTypedDigest(item.claimHash, "knowledge-source:", hash)) {
                    erasedSourceHashes.add(hash);
                }
            }
        }
        if (evidenceAuthorized) {
            for (const hash of evidenceValues) {
                if (await matchesTypedDigest(item.claimHash, "knowledge-evidence:", hash)) {
                    erasedEvidenceHashes.add(hash);
                }
            }
        }
    }
    const records = [...plane.observations, ...plane.disclosures, ...plane.transitions];
    const erasedIds = new Set();
    for (const item of records) {
        let erased = erasedRecordHashes.has("knowledge-record:" + await sha256Hex(item.id));
        if (!erased) for (const ref of item.supportGroups.flat()) {
            if (erasedSourceHashes.has(ref.sourceHash) || erasedEvidenceHashes.has(await recordEvidenceHash(ref))) {
                erased = true;
                break;
            }
        }
        if (erased) erasedIds.add(item.id);
    }
    let changed = true;
    while (changed) {
        changed = false;
        for (const item of plane.transitions) if (!erasedIds.has(item.id) && erasedIds.has(item.acquisition?.recordId)) {
            erasedIds.add(item.id);
            changed = true;
        }
    }
    const observations = plane.observations.filter(item => !erasedIds.has(item.id));
    const disclosures = plane.disclosures.filter(item => !erasedIds.has(item.id));
    const transitions = plane.transitions.filter(item => !erasedIds.has(item.id) &&
        (item.acquisition.kind === "observation" ? observations.some(parent => parent.id === item.acquisition.recordId) :
            disclosures.some(parent => parent.id === item.acquisition.recordId)));
    if (!erasedIds.size) return plane;
    return { ...plane, revision: plane.revision + 1, observations, disclosures, transitions };
}
