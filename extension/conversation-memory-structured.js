import { sha256Hex } from "./runtime-contract.js";
import { resolveCharacterRole } from "./conversation-memory-attribution.js";
import { normalizeClaimFieldsForId } from "./conversation-memory-shared.js";
export const MEMORY_MODEL_VERSION = 2;
export const MEMORY_CLAIM_KINDS = Object.freeze([
    "fact", "event", "decision", "promise", "relationship", "goal", "unresolved_thread"
]);
const CERTAINTY = new Set(["explicit", "reported", "inferred", "uncertain"]);
const POLARITY = new Set(["affirmative", "negative", "mixed", "unknown"]);
const RELATIONS = new Set(["none", "correction", "contradiction", "update"]);
const MAX_CLAIM_TEXT = 2000;
const MAX_SCENE_SUMMARY_CHARACTERS = 4000;
const MAX_CHAPTER_SUMMARY_CHARACTERS = 10000;
const MAX_VISIBILITY_FIELD = 240;
const MAX_EVIDENCE_QUOTE_LENGTH = 12000;
const VISIBILITY_VALUES = new Set(["public", "private", "rumor"]);
function visibilityCueMatches(value, quote) {
    if (typeof value !== "string" || typeof quote !== "string") return false;
    const patterns = {
        public: /\b(public(?:ly)?|common knowledge|open to (?:the )?public|everyone can access|publicly accessible)\b/i,
        private: /\b(private|secret|confidential|restricted|only (?:between|within|for)|not for public)\b/i,
        rumor: /\b(rumou?r|gossip|word is spreading|people are saying|heard that|unconfirmed report)\b/i
    };
    const match = patterns[value]?.exec(quote);
    if (!match) return false;
    const before = quote.slice(Math.max(0, match.index - 32), match.index);
                return !/(?:\bnot\b|\bnever\b|\bis not\b|\bno longer\b)[^.!?]{0,24}$/i.test(before);
}
function uniquelyQuoteGrounded(value, groups) {
    if (value == null) return true;
    if (typeof value !== "string" || !value.trim() || value.length > MAX_VISIBILITY_FIELD) return false;
    let occurrences = 0;
    for (const ref of (groups || []).flat()) {
        const quote = ref?.evidenceQuote;
        if (typeof quote !== "string") continue;
        let offset = 0;
        while ((offset = quote.indexOf(value, offset)) !== -1) {
            occurrences++;
            offset += Math.max(1, value.length);
        }
    }
    return occurrences === 1;
}
function normalizeVisibility(proposal, groups) {
    const visibility = proposal.visibility == null ? null : proposal.visibility;
    if (visibility !== null && !VISIBILITY_VALUES.has(visibility)) {
        return { valid: false, visibility: null, circulationOrigin: null, visibilityLocation: null };
    }
    let circulationOrigin = null;
    if (visibility === "rumor" && proposal.circulationOrigin != null && uniquelyQuoteGrounded(proposal.circulationOrigin, groups)) {
        circulationOrigin = proposal.circulationOrigin.trim();
    }
    let visibilityLocation = null;
    if (visibility === "private" && proposal.visibilityLocation != null && uniquelyQuoteGrounded(proposal.visibilityLocation, groups)) {
        visibilityLocation = proposal.visibilityLocation.trim();
    }
    const grounded = visibility !== null && groups.flat().some(ref =>
        visibilityCueMatches(visibility, ref.evidenceQuote));
    return {
        valid: true,
        visibility: grounded ? visibility : null,
        circulationOrigin: grounded && visibility === "rumor" ? circulationOrigin : null,
        visibilityLocation: grounded && visibility === "private" ? visibilityLocation : null
    };
}

function reject(index, id, message) {
    return { index, id, errors: [message] };
}
function boundedString(value, max, allowEmpty = false) {
    return typeof value === "string" && value.length <= max && (allowEmpty || Boolean(value.trim()));
}
function isUtf16Boundary(text, offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return false;
    if (offset === 0 || offset === text.length) return true;
    const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
    return !(before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF);
}
function normalizeEvidenceQuote(value) {
    return String(value ?? "").trim().normalize("NFKC")
        .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
        .replace(/\s+/gu, " ").trim();
}
export function evidenceQuoteCandidates(value) {
    const raw = normalizeEvidenceQuote(value);
    const candidates = [];
    // A symmetric pair can be provider-added quote punctuation. Try its
    // unwrapped content after the exact-source fast path above; asymmetric
    // source text such as '"How much?" Julian asked...' is never unwrapped.
    const pairs = { '"': '"', "'": "'", "“": "”", "‘": "’" };
    const first = String(value ?? "").trim()[0];
    const last = String(value ?? "").trim().at(-1);
    if (pairs[first] && last === pairs[first] && raw.length >= 2) {
        const unwrapped = normalizeEvidenceQuote(raw.slice(1, -1));
        if (unwrapped && unwrapped !== raw) candidates.push(unwrapped);
    }
    candidates.push(raw);
    return candidates;
}
export function normalizedSourceRange(text, start, end) {
    let normalized = "", starts = [], ends = [], pendingSpace = null;
    for (let offset = start; offset < end;) {
        const raw = String.fromCodePoint(text.codePointAt(offset));
        const next = offset + raw.length;
        const folded = raw.normalize("NFKC").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
        if (/^\s+$/u.test(folded)) {
            if (normalized.length && pendingSpace === null) pendingSpace = { start: offset, end: next };
            else if (pendingSpace) pendingSpace.end = next;
        } else {
            if (pendingSpace) {
                normalized += " ";
                starts.push(pendingSpace.start); ends.push(pendingSpace.end);
                pendingSpace = null;
            }
            normalized += folded;
            for (let i = 0; i < folded.length; i++) { starts.push(offset); ends.push(next); }
        }
        offset = next;
    }
    return { text: normalized, starts, ends };
}
function resolveProviderEvidenceRange(source, quote, ranges) {
    if (typeof quote !== "string" || !quote.trim() || quote.length > 12000) return null;
    const exactMatches = [];
    for (const range of ranges) {
        let offset = source.text.indexOf(quote, range.start);
        while (offset !== -1 && offset + quote.length <= range.end) {
            const end = offset + quote.length;
            if (isUtf16Boundary(source.text, offset) && isUtf16Boundary(source.text, end)) {
                exactMatches.push({ start: offset, end, evidenceQuote: source.text.slice(offset, end) });
                if (exactMatches.length > 1) return null;
            }
            offset = source.text.indexOf(quote, offset + 1);
        }
    }
    if (exactMatches.length === 1) return exactMatches[0];
    if (exactMatches.length > 1) return null;
    const candidates = evidenceQuoteCandidates(quote);
    const allMatches = new Map();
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
                    allMatches.set(key, { start, end, evidenceQuote: source.text.slice(start, end) });
                    if (allMatches.size > 1) return null;
                }
                offset = normalizedSource.text.indexOf(normalizedQuote, offset + 1);
            }
        }
        if (allMatches.size === 1) return [...allMatches.values()][0];
    }
    return null;
}
function summaryId(kind, key, part, parentId = null) {
    const base = "memory-summary:" + kind + ":" + encodeURIComponent(key) + ":";
    return parentId ? base + "parent:" + encodeURIComponent(parentId) + ":" + part : base + part;
}
function uniqueSourceRanges(claims) {
    const ranges = new Map();
    for (const claim of claims) for (const group of claim.supportGroups || []) for (const ref of group) {
        if (!Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end)) continue;
        const value = {
            messageId: ref.messageId, sourceHash: ref.sourceHash,
            chatId: ref.chatId, branchId: ref.branchId,
            start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal
        };
        ranges.set(JSON.stringify(value), value);
    }
    return [...ranges.values()].sort((a, b) =>
        a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end);
}

function quoteMentions(quote, alias) {
    if (typeof quote !== "string" || typeof alias !== "string" || !alias.trim()) return false;
    const normalize = value => " " + value.toLocaleLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}_]+/gu, " ").trim() + " ";
    return normalize(quote).includes(normalize(alias));
}
function resolveAcrossSupportGroups(candidate, groups, sourceMap, role, claimText = null) {
    if (typeof candidate !== "string" || !candidate.trim()) return { id: null, name: null, status: "unresolved", evidence: [] };
    const results = (groups || []).map(group => resolveCharacterRole(candidate, group, sourceMap, role, claimText));
    const resolved = results.filter(result => result.id);
    if (!resolved.length) {
        const statuses = results.map(result => result.status);
        const mentioned = (groups || []).flat().some(ref => quoteMentions(ref.evidenceQuote, candidate));
        const inClaim = role !== "subject" || (typeof claimText === "string" && quoteMentions(claimText, candidate));
        const status = statuses.includes("ambiguous") ? "ambiguous" :
            !mentioned ? "not-mentioned-in-evidence" :
            !inClaim ? "not-named-in-claim" :
            statuses.includes("reported-speech-not-established") ? "reported-speech-not-established" :
            statuses.includes("role-not-established") ? "role-not-established" : "unresolved";
        return { id: null, name: null, status, evidence: [] };
    }
    if (new Set(resolved.map(result => result.id)).size !== 1) return { id: null, name: null, status: "ambiguous", evidence: [] };
    if (role === "subject" && typeof claimText === "string" && !quoteMentions(claimText, candidate)) {
        return { id: null, name: null, status: "not-named-in-claim", evidence: [] };
    }
    return { ...resolved[0], evidence: resolved.flatMap(result => result.evidence) };
}


export function reconcileStructuredClaimAttribution(claim, sources) {
    if (claim?.attribution?.schemaVersion !== 2) return claim;
    const sourceMap = new Map((Array.isArray(sources) ? sources : []).map(source => [source.messageId, source]));
    const groups = Array.isArray(claim.supportGroups) ? claim.supportGroups : [];
    const subject = resolveAcrossSupportGroups(claim.subjectCandidate, groups, sourceMap, "subject", claim.text);
    const reported = resolveAcrossSupportGroups(claim.reportedSpeakerCandidate, groups, sourceMap, "reported-speaker");
    const refs = groups.flat();
    const sourceSpeakers = [...new Set(refs.map(ref => ref.sourceSpeaker).filter(Boolean))].sort();
    const speakerCharacterIds = [...new Set(refs.map(ref => ref.sourceSpeakerId).filter(Boolean))].sort();
    const speakerIdentityStatuses = [...new Set(refs.map(ref => ref.sourceSpeakerStatus).filter(Boolean))].sort();
    const recipientIds = [...new Set(refs.map(ref => ref.recipientId).filter(Boolean))];
    const mentioned = new Set();
    for (const ref of refs) for (const character of sourceMap.get(ref.messageId)?.characterRegistry || []) {
        if ((character.aliases || []).some(alias => quoteMentions(ref.evidenceQuote, alias))) mentioned.add(character.id);
    }
    const mentionedCharacterIds = [...mentioned].sort();
    const addresseeCharacterId = recipientIds.length === 1 ? recipientIds[0] : null;
    return {
        ...claim, subject: subject.name, subjectCharacterId: subject.id, subjectAttributionStatus: subject.status,
        subjectAttributionEvidence: subject.evidence, reportedSpeakerCharacterId: reported.id,
        reportedSpeakerStatus: reported.status, reportedSpeakerAttributionEvidence: reported.evidence,
        addresseeCharacterId, mentionedCharacterIds, participantCharacterIds: [],
        participantAttributionStatus: "unresolved", witnessCharacterIds: [],
        attribution: { ...claim.attribution, sourceSpeakers, speakerCharacterIds, speakerIdentityStatuses,
            subject: subject.name, subjectCharacterId: subject.id, subjectStatus: subject.status,
            subjectEvidence: subject.evidence, reportedSpeakerCharacterId: reported.id,
            reportedSpeakerStatus: reported.status, reportedSpeakerEvidence: reported.evidence,
            addresseeCharacterId, addresseeStatus: addresseeCharacterId ? "host-recipient-metadata" : "unresolved",
            mentionedCharacterIds, participantCharacterIds: [], participantStatus: "unresolved", witnessCharacterIds: [] }
    };
}

/**
 * Deterministic, shared stable claim identifier. Used by
 * validateStructuredMemoryClaims and conversation-memory-profile.js so that
 * provider claim-reference projections stay byte-for-byte aligned with the
 * claim IDs the structured validator emits.
 */
export async function computeStructuredClaimId(proposal, {
    certainty = "uncertain", polarity = "unknown",
    eventTime = null, temporalQualifier = null,
    sceneKey = null, chapterKey = null, arcKey = null, volumeKey = null,
    relation = { type: "none", targetClaimId: null },
    visibility = null, circulationOrigin = null, visibilityLocation = null
} = {}) {
    const normalized = normalizeClaimFieldsForId(proposal, {
        sceneKey, chapterKey,
        visibility,
        priorIds: new Set()
    });
    const subjectRaw = proposal.subject == null ? null : String(proposal.subject).trim();
    const subjectCandidate = subjectRaw == null ? null : subjectRaw.toLocaleLowerCase() || null;
    const reportedSpeakerRaw = proposal.reportedSpeaker == null ? null : String(proposal.reportedSpeaker).trim();
    const reportedSpeakerCandidate = reportedSpeakerRaw == null ? null : reportedSpeakerRaw.toLocaleLowerCase() || null;
    return "memory-claim:" + await sha256Hex(JSON.stringify({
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

/**
 * Forgiving structured-output normalization for the chunked R4B pipeline.
 * Claims are processed independently: missing or malformed optional fields are
 * normalized to safe defaults instead of rejecting the record. Only claims
 * missing required fields (id, kind, text) are rejected. Canonical message-level
 * provenance is generated when supportGroups is absent or cites unrecognized
 * messages. Evidence verification (exact quote spans) is distinguished from
 * message-level provenance anchoring.
 */
export async function validateStructuredMemoryClaims(proposals, sources, identity, ownedRanges, priorClaims = []) {
    if (!identity?.valid || !Array.isArray(proposals) || !Array.isArray(sources)) {
        return { accepted: [], rejected: [{ index: -1, id: null, errors: ["Structured claims require a valid identity and source snapshot."] }] };
    }
    const sourceMap = new Map(sources.map((source, index) => [source.messageId, { ...source,
        sourceOrdinal: Number.isSafeInteger(source.sourceOrdinal) ? source.sourceOrdinal : index }]));
    // Build a lookup of owned ranges by source message ID for provenance anchoring.
    const ownedBySource = new Map();
    if (Array.isArray(ownedRanges)) {
        for (const range of ownedRanges) {
            const list = ownedBySource.get(range.messageId) || [];
            list.push(range);
            ownedBySource.set(range.messageId, list);
        }
    }
    // Validate owned ranges for safety: overlapping ranges or cross-chat/branch
    // references are rejected before any claim is accepted.
    if (Array.isArray(ownedRanges)) {
        const rangesBySource = new Map();
        for (const range of ownedRanges) {
            const source = sources.find(item => item?.messageId === range?.messageId);
            if (!range || typeof range.messageId !== "string" || !range.messageId || !source ||
                range.sourceHash !== source.sourceHash || range.end > source.text.length ||
                !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
                range.start < 0 || range.end <= range.start || range.chatId !== identity.chatId ||
                range.branchId !== identity.branchId || typeof range.sourceHash !== "string") {
                return { accepted: [], rejected: [{ index: -1, id: null, errors: ["Owned source ranges are malformed."] }] };
            }
            const list = rangesBySource.get(range.messageId) || [];
            list.push(range);
            rangesBySource.set(range.messageId, list);
        }
        for (const list of rangesBySource.values()) {
            list.sort((a, b) => a.start - b.start || a.end - b.end);
            for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].end) {
                return { accepted: [], rejected: [{ index: -1, id: null, errors: ["Owned source ranges overlap."] }] };
            }
        }
    }
    // Resolves canonical provenance within owned ranges. Returns [0, fullLength]
    // when no owned range covers the message, or the owned range bounds otherwise.
    function ownedBounds(source) {
        const ranges = ownedBySource.get(source.messageId) || [];
        if (ranges.length === 0) return { start: 0, end: source.text.length };
        // Use the first owned range's bounds; the caller ensures ranges are valid.
        const r = ranges[0];
        return { start: Math.max(0, r.start), end: Math.min(source.text.length, r.end) };
    }
    const priorIds = new Set((Array.isArray(priorClaims) ? priorClaims : [])
        .filter(claim => claim && typeof claim.id === "string").map(claim => claim.id));
    // The primary source message is the first owned source message in this
    // chunk with non-empty text inside an owned range. Used as provenance
    // fallback when the provider cites no valid owned message. Never falls
    // back across chats, branches or revisions.
    const primarySource = Array.isArray(sources) ? sources.find(source => {
        const ranges = ownedBySource.get(source.messageId) || [];
        return ranges.some(range => String(source.text.slice(range.start, range.end)).trim().length > 0);
    }) : null;
    const accepted = [], rejected = [], seen = new Set(), providerIds = new Set(), providerIdMap = new Map();
    for (let index = 0; index < proposals.length; index++) {
        const proposal = proposals[index];
        const errors = [];
        if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
            rejected.push(reject(index, null, "Claim must be an object."));
            continue;
        }
        if (!boundedString(proposal.id, 160) || providerIds.has(proposal.id)) {
            rejected.push(reject(index, null, "Claim ID is missing or duplicated."));
            continue;
        }
        if (!MEMORY_CLAIM_KINDS.includes(proposal.kind)) {
            rejected.push(reject(index, proposal.id, "Claim kind is not a supported memory type."));
            continue;
        }
        if (!boundedString(proposal.text, MAX_CLAIM_TEXT)) {
            rejected.push(reject(index, proposal.id, "Claim text is missing or exceeds its bound."));
            continue;
        }
        providerIds.add(proposal.id);

        // Normalize optional fields through the single shared canonicalizer so
        // validateStructuredMemoryClaims and mapProviderKnowledgeClaimReferences
        // can never diverge on claim identifiers. Visibility is deliberately
        // grounded below (after exact-span evidence quotes are resolved) and
        // re-fed into the claim ID computation with its final grounded value.
        const normalized = normalizeClaimFieldsForId(proposal, {
            sceneKey: proposal.sceneKey, chapterKey: proposal.chapterKey,
            priorIds, visibility: proposal.visibility
        });
        const { kind: normalizedKind, text: normalizedText, certainty, polarity,
            eventTime, temporalQualifier,
            sceneKey, chapterKey, arcKey, volumeKey,
            relation, visibility: rawVisibility, circulationOrigin: rawCirculationOrigin,
            visibilityLocation: rawVisibilityLocation } = normalized;
        const relationType = relation.type;
        const relationTarget = relation.targetClaimId;
        const subject = (proposal.subject === null || proposal.subject === undefined)
            ? null : (boundedString(proposal.subject, 240, true) ? proposal.subject.trim() : null);
        const reportedSpeaker = (proposal.reportedSpeaker === null || proposal.reportedSpeaker === undefined)
            ? null : (boundedString(proposal.reportedSpeaker, 240, true) ? proposal.reportedSpeaker.trim() : null);

        // Optional claim metadata.
        const location = boundedString(proposal.location, 120, true)
            ? String(proposal.location).trim() : null;
        const namedCharacters = (() => {
            if (!Array.isArray(proposal.namedCharacters)) return null;
            const seen = new Set();
            const out = [];
            const crowd = new Set(["porters","newsboys","students","passengers","crowd","villagers","guards","servants","people"]);
            for (const value of proposal.namedCharacters) {
                if (typeof value !== "string") continue;
                const name = value.trim();
                if (!name || crowd.has(name.toLocaleLowerCase())) continue;
                if (seen.has(name)) continue;
                seen.add(name);
                if (name.length > 100) continue;
                out.push(name);
                if (out.length >= 20) break;
            }
            return out.length ? out : null;
        })();
        const isStaticProfile = proposal.isStaticProfile === true;

        // Build canonical message-level provenance. supportGroups is optional
        // provider metadata; when absent or citing unrecognized messages, fall
        // back to the chunk's primary source message anchored at [0, length].
        const validGroups = [];
        const rawSupportGroups = Array.isArray(proposal.supportGroups) ? proposal.supportGroups : [];
        // The provider contract uses a flat list of message references for one
        // conjunctive AND-group. Retain legacy nested OR-of-AND groups as well.
        const providerSupportGroups = rawSupportGroups.length && rawSupportGroups.every(ref =>
            ref && typeof ref === "object" && !Array.isArray(ref)) ? [rawSupportGroups] : rawSupportGroups;
        const hasSupportGroups = providerSupportGroups.length > 0;
        // Resolve exact-span evidence quotes. When the provider supplies a
        // non-empty evidenceQuote that uniquely matches inside an owned range,
        // store the exact span (evidenceAnchor: "exact-span"). Otherwise fall
        // back to bounded message-level anchoring (evidenceAnchor:
        // "message-fallback") with the evidenceQuote capped to <= 600 chars such
        // that source.text.slice(start, end) === evidenceQuote ALWAYS holds.
        function capEvidenceQuote(source, rangeStart, rangeEnd) {
            const start = rangeStart;
            const end = Math.min(rangeEnd, rangeStart + 600);
            return { start, end, evidenceQuote: source.text.slice(start, end) };
        }
        if (providerSupportGroups.length > 0) {
            for (const group of providerSupportGroups) {
                const refs = [];
                if (!Array.isArray(group) || !group.length || group.length > 40) continue;
                let groupValid = true;
                for (const ref of group) {
                    if (!ref || typeof ref !== "object" || Array.isArray(ref)) { groupValid = false; break; }
                    const source = sourceMap.get(ref.messageId);
                    const ranges = ownedBySource.get(ref.messageId) || [];
                    if (!source || !ranges.length) {
                        groupValid = false; break;
                    }
                    if (source.chatId !== identity.chatId || source.branchId !== identity.branchId) {
                        groupValid = false; break;
                    }
                    if (ref.sourceHash !== undefined && ref.sourceHash !== source.sourceHash) {
                        groupValid = false; break;
                    }
                    const ownedRange = ranges[0];
                    const rangeStart = Math.max(0, ownedRange.start);
                    const rangeEnd = Math.min(source.text.length, ownedRange.end);
                    const speaker = source.speaker || (source.role === "user" ? "user" :
                        source.role === "assistant" ? "assistant" : "system");
                    const quote = typeof ref.evidenceQuote === "string" ? ref.evidenceQuote.trim() : "";
                    const resolved = quote && quote.length <= 12000
                        ? resolveProviderEvidenceRange(source, quote, ranges) : null;
                    if (resolved) {
                        // Exact-span match inside an owned range.
                        refs.push({
                            messageId: source.messageId, sourceHash: source.sourceHash,
                            chatId: identity.chatId, branchId: identity.branchId,
                            start: resolved.start, end: resolved.end, sourceOrdinal: source.sourceOrdinal,
                            sourceRole: source.role || "unknown", sourceSpeaker: speaker,
                            sourceSpeakerId: source.speakerId || (source.role === "user" ? "host:user" : source.role === "system" ? "host:system" : null),
                            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
                            recipientId: source.recipientId || null,
                            evidenceQuote: resolved.evidenceQuote, evidenceAnchor: "exact-span"
                        });
                    } else if (quote) {
                        // Provider supplied a quote but it does not uniquely match:
                        // cap the fallback preview to <= 600 chars so an oversized
                        // owned range never copies thousands of chars onto a claim.
                        const capped = capEvidenceQuote(source, rangeStart, rangeEnd);
                        refs.push({
                            messageId: source.messageId, sourceHash: source.sourceHash,
                            chatId: identity.chatId, branchId: identity.branchId,
                            start: capped.start, end: capped.end, sourceOrdinal: source.sourceOrdinal,
                            sourceRole: source.role || "unknown", sourceSpeaker: speaker,
                            sourceSpeakerId: source.speakerId || (source.role === "user" ? "host:user" : source.role === "system" ? "host:system" : null),
                            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
                            recipientId: source.recipientId || null,
                            evidenceQuote: capped.evidenceQuote, evidenceAnchor: "message-fallback"
                        });
                    } else {
                        // Message-ID-only provenance: anchor to the complete bounded
                        // owned range so the evidenceQuote is the actual source slice.
                        refs.push({
                            messageId: source.messageId, sourceHash: source.sourceHash,
                            chatId: identity.chatId, branchId: identity.branchId,
                            start: rangeStart, end: rangeEnd, sourceOrdinal: source.sourceOrdinal,
                            sourceRole: source.role || "unknown", sourceSpeaker: speaker,
                            sourceSpeakerId: source.speakerId || (source.role === "user" ? "host:user" : source.role === "system" ? "host:system" : null),
                            sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
                            recipientId: source.recipientId || null,
                            evidenceQuote: source.text.slice(rangeStart, rangeEnd), evidenceAnchor: "message-fallback"
                        });
                    }
                }
                if (groupValid && refs.length === group.length) validGroups.push(refs);
            }
        }
        // Ground visibility, circulation origin and visibility location against
        // the exact-span evidence quotes: drop ungrounded fields rather than
        // rejecting the whole claim.
        let visibility = null, circulationOrigin = null, visibilityLocation = null;
        const normalizedVisibility = normalizeVisibility(proposal, validGroups);
        visibility = normalizedVisibility.visibility;
        circulationOrigin = normalizedVisibility.circulationOrigin;
        visibilityLocation = normalizedVisibility.visibilityLocation;
        if (!validGroups.length && primarySource) {
            const { start, end } = ownedBounds(primarySource);
            const speaker = primarySource.speaker || (primarySource.role === "user" ? "user" :
                primarySource.role === "assistant" ? "assistant" : "system");
            validGroups.push([{
                messageId: primarySource.messageId, sourceHash: primarySource.sourceHash,
                chatId: identity.chatId, branchId: identity.branchId,
                start, end, sourceOrdinal: primarySource.sourceOrdinal,
                sourceRole: primarySource.role || "unknown", sourceSpeaker: speaker,
                sourceSpeakerId: primarySource.speakerId || (primarySource.role === "user" ? "host:user" : primarySource.role === "system" ? "host:system" : null),
                sourceSpeakerStatus: primarySource.speakerStatus || "unresolved-host-identity",
                recipientId: primarySource.recipientId || null,
                evidenceQuote: primarySource.text.slice(start, end), evidenceAnchor: "message-fallback"
            }]);
        }
        if (!validGroups.length) {
            rejected.push(reject(index, proposal.id, "No owned source range available for claim provenance."));
            continue;
        }

        const orderedRefs = validGroups.flat().sort((a, b) =>
            a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
        const first = orderedRefs[0] || { sourceOrdinal: 0, start: 0 };
        const recipientIds = [...new Set(orderedRefs.map(ref => ref.recipientId).filter(Boolean))];
        const addresseeCharacterId = recipientIds.length === 1 ? recipientIds[0] : null;
        const addresseeStatus = recipientIds.length === 1 ? "host-recipient-metadata" : "unresolved";

        const subjectResolution = resolveAcrossSupportGroups(subject, validGroups, sourceMap, "subject", proposal.text);
        const reportedResolution = resolveAcrossSupportGroups(reportedSpeaker, validGroups, sourceMap, "reported-speaker");
        const subjectCandidate = subject == null ? null : subject.trim();
        const reportedSpeakerCandidate = reportedSpeaker == null ? null : reportedSpeaker.trim();
        const stableClaimId = await computeStructuredClaimId(proposal, {
            certainty, polarity,
            eventTime, temporalQualifier,
            sceneKey, chapterKey, arcKey, volumeKey,
            relation: { type: relationType, targetClaimId: relationTarget },
            visibility, circulationOrigin, visibilityLocation
        });
        if (seen.has(stableClaimId)) {
            rejected.push(reject(index, proposal.id, "Duplicate semantic claim in one chunk."));
            continue;
        }
        seen.add(stableClaimId);
        providerIdMap.set(proposal.id, stableClaimId);
        const mentioned = new Set();
        for (const ref of orderedRefs) {
            const registry = sourceMap.get(ref.messageId)?.characterRegistry || [];
            for (const character of registry) if (character.aliases.some(alias => quoteMentions(ref.evidenceQuote, alias))) {
                mentioned.add(character.id);
            }
        }
        const attribution = {
            schemaVersion: 2,
            sourceSpeakers: [...new Set(orderedRefs.map(ref => ref.sourceSpeaker).filter(Boolean))].sort(),
            speakerCharacterIds: [...new Set(orderedRefs.map(ref => ref.sourceSpeakerId).filter(Boolean))].sort(),
            speakerIdentityStatuses: [...new Set(orderedRefs.map(ref => ref.sourceSpeakerStatus))].sort(),
            subject: subjectResolution.name, subjectCharacterId: subjectResolution.id,
            subjectStatus: subjectResolution.status, subjectEvidence: subjectResolution.evidence,
            reportedSpeakerCharacterId: reportedResolution.id, reportedSpeakerStatus: reportedResolution.status,
            reportedSpeakerEvidence: reportedResolution.evidence,
            addresseeCharacterId, addresseeStatus,
            mentionedCharacterIds: [...mentioned].sort(), participantCharacterIds: [],
            participantStatus: "unresolved", witnessCharacterIds: []
        };
        accepted.push({
            modelVersion: MEMORY_MODEL_VERSION,
            id: stableClaimId,
            kind: proposal.kind,
            text: proposal.text.trim(),
            subject: subjectResolution.name,
            subjectCandidate: subject == null ? null : subject.trim(),
            subjectCharacterId: subjectResolution.id,
            subjectAttributionStatus: subjectResolution.status,
            subjectAttributionEvidence: subjectResolution.evidence,
            attribution,
            reportedSpeakerCandidate: reportedSpeaker == null ? null : reportedSpeaker.trim(),
            reportedSpeakerCharacterId: reportedResolution.id,
            reportedSpeakerStatus: reportedResolution.status,
            reportedSpeakerAttributionEvidence: reportedResolution.evidence,
            addresseeCharacterId,
            mentionedCharacterIds: [...mentioned].sort(),
            participantCharacterIds: [],
            participantAttributionStatus: "unresolved",
            witnessCharacterIds: [],
            sourceContentStatus: "source-attested-truth-not-established",
            visibility,
            ...(circulationOrigin ? { circulationOrigin } : {}),
            ...(visibilityLocation ? { visibilityLocation } : {}),
            ...(location != null ? { location } : {}),
            ...(namedCharacters ? { namedCharacters } : {}),
            ...(isStaticProfile ? { isStaticProfile: true } : {}),
            certainty,
            polarity,
            eventTime,
            temporalQualifier,
            sceneKey: sceneKey || "",
            chapterKey: chapterKey || "",
            ...(arcKey != null ? { arcKey, groupingStatus: "model-proposed" } : {}),
            ...(volumeKey != null ? { volumeKey, groupingStatus: "model-proposed" } : {}),
            relation: { type: relationType, targetClaimId: relationTarget },
            firstSourceOrdinal: first.sourceOrdinal,
            firstSourceOffset: first.start,
            supportGroups: validGroups,
            groundingStatus: "verified"
        });
    }
    return { accepted, rejected, providerIdMap };
}

/**
 * Deterministically derives bounded scene and chapter summaries from validated
 * structured claims. Each summary is traceable to claim IDs and exact original
 * message ranges. Unchanged summary content keeps its revision; changed groups
 * alone receive a new revision. Contradictions/corrections are retained in
 * source chronology rather than collapsed into a single asserted fact.
 */
export function buildIncrementalMemorySummaries(previousSummaries, claims, options = {}) {
    const previous = new Map((Array.isArray(previousSummaries) ? previousSummaries : [])
        .filter(item => item && typeof item.id === "string").map(item => [item.id, item]));
    const structured = (Array.isArray(claims) ? claims : []).filter(claim =>
        claim?.modelVersion === MEMORY_MODEL_VERSION && typeof claim.sceneKey === "string" &&
        typeof claim.chapterKey === "string" && Array.isArray(claim.supportGroups) &&
        claim.supportGroups.some(group => group.some(ref =>
            Number.isSafeInteger(ref.start) && Number.isSafeInteger(ref.end))));
    const chronological = (a, b) => a.firstSourceOrdinal - b.firstSourceOrdinal ||
        a.firstSourceOffset - b.firstSourceOffset || a.id.localeCompare(b.id);
    const specs = [];
    const chapters = new Map();
    for (const claim of structured) {
        const items = chapters.get(claim.chapterKey) || [];
        items.push(claim); chapters.set(claim.chapterKey, items);
    }
    // A parent is assigned only when every claim in its immediate grouping
    // agrees. Mixed/missing proposals stay at the lower validated level.
    const chapterArc = new Map();
    for (const [key, items] of chapters) {
        const assignments = [...new Set(items.map(item => item.arcKey).filter(Boolean))].sort();
        chapterArc.set(key, assignments.length === 1 && items.every(item => item.arcKey === assignments[0])
            ? assignments[0] : null);
    }
    const arcClaims = new Map();
    for (const [chapterKey, items] of chapters) {
        const arcKey = chapterArc.get(chapterKey);
        if (!arcKey) continue;
        const group = arcClaims.get(arcKey) || [];
        group.push(...items);
        arcClaims.set(arcKey, group);
    }
    const arcVolume = new Map();
    for (const [key, items] of arcClaims) {
        const assignments = [...new Set(items.map(item => item.volumeKey).filter(Boolean))].sort();
        arcVolume.set(key, assignments.length === 1 && items.every(item => item.volumeKey === assignments[0])
            ? assignments[0] : null);
    }
    const volumeClaims = new Map();
    for (const [arcKey, items] of arcClaims) {
        const volumeKey = arcVolume.get(arcKey);
        if (!volumeKey) continue;
        const group = volumeClaims.get(volumeKey) || [];
        group.push(...items);
        volumeClaims.set(volumeKey, group);
    }

    function emitParts(kind, key, items, limit, parentId = null, metadata = {}, parentByClaim = null) {
        const parts = []; let part = [], length = 0;
        const renderLine = claim => claim.text;
        const flush = () => {
            if (!part.length) return;
            const partIndex = parts.length;
            const id = summaryId(kind, key, partIndex, parentId);
            const text = part.map(renderLine).join("\n");
            const sourceRanges = uniqueSourceRanges(part);
            const claimIds = part.map(claim => claim.id);
            const contentHash = JSON.stringify({ text, sourceRanges, parentId, kind, key, partIndex });
            const old = previous.get(id);
            const unchanged = old?.contentHash === contentHash && (old?.parentId || null) === parentId;
            const timestamp = options.now?.() || new Date().toISOString();
            const summary = {
                id, kind, key, groupingKey: key, part: partIndex, partIndex,
                boundaryStatus: metadata.boundaryStatus || "model-proposed",
                chapterKey: kind === "chapter" ? key : (metadata.chapterKey || null),
                sceneKey: kind === "scene" ? key : null,
                arcKey: metadata.arcKey || (kind === "arc" ? key : null),
                volumeKey: metadata.volumeKey || (kind === "volume" ? key : null),
                parentId, text, claimIds, sourceRanges,
                sourceFingerprint: options.sourceFingerprint || "",
                modelVersion: MEMORY_MODEL_VERSION, schemaVersion: 1, contentHash,
                revision: unchanged ? old.revision || 1 : (old?.revision || 0) + 1,
                createdAt: old?.createdAt || timestamp,
                updatedAt: unchanged ? old.updatedAt : timestamp
            };
            parts.push(summary); specs.push(summary);
            if (parentByClaim) for (const claim of part) parentByClaim.set(claim.id, id);
            part = []; length = 0;
        };
        for (const claim of items) {
            const rendered = renderLine(claim);
            const line = rendered.length > limit
                ? "[Claim " + claim.id + " exceeds the summary display limit; source evidence remains available.]"
                : rendered;
            const added = line.length + (part.length ? 1 : 0);
            if (part.length && length + added > limit) flush();
            part.push(claim); length += line.length + (part.length > 1 ? 1 : 0);
        }
        flush(); return parts;
    }

    // Parent-scoped part IDs keep sibling summaries stable when another parent grows.
    // Every part is independently addressable. Child parts are grouped by the
    // exact parent part that contains their claims, so oversized parents do not
    // create dangling or orphaned hierarchy relationships.
    const volumeByClaim = new Map();
    for (const [key, items] of [...volumeClaims].sort(([a],[b]) => a.localeCompare(b))) {
        emitParts("volume", key, items.slice().sort(chronological), MAX_CHAPTER_SUMMARY_CHARACTERS,
            null, { boundaryStatus: "model-proposed", volumeKey: key }, volumeByClaim);
    }
    const arcByClaim = new Map();
    for (const [key, items] of [...arcClaims].sort(([a],[b]) => a.localeCompare(b))) {
        const byParent = new Map();
        for (const claim of items) {
            const parentId = arcVolume.get(key) ? volumeByClaim.get(claim.id) || null : null;
            const group = byParent.get(parentId) || []; group.push(claim); byParent.set(parentId, group);
        }
        for (const [parentId, group] of [...byParent].sort(([a],[b]) => String(a).localeCompare(String(b)))) {
            emitParts("arc", key, group.sort(chronological), MAX_CHAPTER_SUMMARY_CHARACTERS,
                parentId, { boundaryStatus: "model-proposed", arcKey: key, volumeKey: arcVolume.get(key) },
                arcByClaim);
        }
    }
    const chapterByClaim = new Map();
    for (const [key, items] of [...chapters].sort(([a],[b]) => a.localeCompare(b))) {
        const arcKey = chapterArc.get(key);
        const byParent = new Map();
        for (const claim of items) {
            const parentId = arcKey ? arcByClaim.get(claim.id) || null : null;
            const group = byParent.get(parentId) || []; group.push(claim); byParent.set(parentId, group);
        }
        for (const [parentId, group] of [...byParent].sort(([a],[b]) => String(a).localeCompare(String(b)))) {
            emitParts("chapter", key, group.sort(chronological), MAX_CHAPTER_SUMMARY_CHARACTERS,
                parentId, { boundaryStatus: arcKey ? "model-proposed" : "unassigned",
                    arcKey, volumeKey: arcKey ? arcVolume.get(arcKey) : null }, chapterByClaim);
        }
    }
    const scenes = new Map();
    for (const claim of structured) {
        const items = scenes.get(claim.sceneKey) || []; items.push(claim); scenes.set(claim.sceneKey, items);
    }
    for (const [key, sceneClaims] of [...scenes].sort(([a],[b]) => a.localeCompare(b))) {
        const byParent = new Map();
        for (const claim of sceneClaims) {
            const parentId = chapterByClaim.get(claim.id);
            if (!parentId) continue;
            const group = byParent.get(parentId) || []; group.push(claim); byParent.set(parentId, group);
        }
        for (const [parentId, group] of [...byParent].sort(([a],[b]) => a.localeCompare(b))) {
            emitParts("scene", key, group.sort(chronological), MAX_SCENE_SUMMARY_CHARACTERS,
                parentId, { boundaryStatus: "model-proposed" });
        }
    }
    const summaries = specs.sort((a,b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key) ||
        String(a.parentId || "").localeCompare(String(b.parentId || "")) || a.partIndex-b.partIndex);
    const ids = new Set(summaries.map(item => item.id));
    const removedIds = [...previous.keys()].filter(id =>
        (previous.get(id)?.modelVersion === MEMORY_MODEL_VERSION || id.startsWith("memory-summary:")) && !ids.has(id));
    const changedIds = summaries.filter(item => {
        const old = previous.get(item.id);
        return old?.contentHash !== item.contentHash || (old?.parentId || null) !== item.parentId;
    }).map(item => item.id);
    return { summaries, changedIds, removedIds };
}

/**
 * Combines independently owned, fully validated chunk support groups. Groups
 * remain alternatives (OR); each group is internally conjunctive (AND). The
 * caller must run the full generation completion barrier before publication.
 */
export function mergeStructuredChunkClaims(chunkClaimSets) {
    const merged = new Map(), conflicts = [];
    const union = (...arrays) => [...new Set(arrays.flat().filter(value => typeof value === "string" && value))].sort();
    for (const claims of Array.isArray(chunkClaimSets) ? chunkClaimSets : []) {
        if (!Array.isArray(claims)) {
            conflicts.push({ id: null, reason: "invalid-chunk-claim-set" });
            continue;
        }
        for (const claim of claims) {
            const current = merged.get(claim.id);
            if (!current) {
                merged.set(claim.id, structuredClone(claim));
                continue;
            }
            const sameMeaning = ["kind", "text", "subjectCandidate", "reportedSpeakerCandidate", "certainty",
                "polarity", "eventTime", "temporalQualifier", "sceneKey", "chapterKey", "arcKey", "volumeKey", "visibility", "circulationOrigin", "visibilityLocation", "location", "isStaticProfile"].every(key =>
                (current[key] ?? null) === (claim[key] ?? null)) &&
                JSON.stringify(current.relation) === JSON.stringify(claim.relation) &&
                JSON.stringify(current.namedCharacters ?? null) === JSON.stringify(claim.namedCharacters ?? null);
            if (!sameMeaning ||
                (current.subjectCharacterId && claim.subjectCharacterId && current.subjectCharacterId !== claim.subjectCharacterId) ||
                (current.reportedSpeakerCharacterId && claim.reportedSpeakerCharacterId &&
                    current.reportedSpeakerCharacterId !== claim.reportedSpeakerCharacterId)) {
                conflicts.push({ id: claim.id, reason: "conflicting-cross-chunk-claim" });
                continue;
            }
            const combinedGroups = [];
            for (const leftGroup of current.supportGroups) for (const rightGroup of claim.supportGroups) {
                const refsByOwner = new Map();
                for (const ref of [...leftGroup, ...rightGroup]) {
                    const key = [ref.ownerChunkId || "", ref.messageId, ref.start, ref.end, ref.sourceHash].join(":");
                    refsByOwner.set(key, ref);
                }
                const combined = [...refsByOwner.values()].sort((a, b) =>
                    a.sourceOrdinal - b.sourceOrdinal || a.start - b.start ||
                    String(a.ownerChunkId || "").localeCompare(String(b.ownerChunkId || "")));
                if (combined.length > 40) {
                    conflicts.push({ id: claim.id, reason: "cross-chunk-support-group-limit" });
                    continue;
                }
                combinedGroups.push(combined);
            }
            if (!combinedGroups.length || combinedGroups.length > 40) {
                conflicts.push({ id: claim.id, reason: "cross-chunk-support-alternative-limit" });
                continue;
            }
            const speakerIds = union(current.attribution?.speakerCharacterIds || [], claim.attribution?.speakerCharacterIds || []);
            const sourceSpeakers = union(current.attribution?.sourceSpeakers || [], claim.attribution?.sourceSpeakers || []);
            const mentioned = union(current.mentionedCharacterIds || [], claim.mentionedCharacterIds || []);
            const recipientIds = union(
                current.supportGroups.flat().map(ref => ref.recipientId).filter(Boolean),
                claim.supportGroups.flat().map(ref => ref.recipientId).filter(Boolean)
            );
            const refs = combinedGroups.flat().sort((a, b) =>
                a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
            const subjectCharacterId = current.subjectCharacterId && current.subjectCharacterId === claim.subjectCharacterId
                ? current.subjectCharacterId : null;
            const subject = subjectCharacterId ? (current.subject || claim.subject || null) : null;
            const reportedSpeakerCharacterId = current.reportedSpeakerCharacterId &&
                current.reportedSpeakerCharacterId === claim.reportedSpeakerCharacterId
                ? current.reportedSpeakerCharacterId : null;
            const mergedLocation = claim.location != null ? claim.location : current.location;
            const mergedNamedChars = union(current.namedCharacters || [], claim.namedCharacters || []);
            merged.set(claim.id, {
                ...current,
                subject, subjectCharacterId,
                subjectAttributionEvidence: subjectCharacterId ? [...(current.subjectAttributionEvidence || []), ...(claim.subjectAttributionEvidence || [])] : [],
                reportedSpeakerAttributionEvidence: reportedSpeakerCharacterId ? [...(current.reportedSpeakerAttributionEvidence || []), ...(claim.reportedSpeakerAttributionEvidence || [])] : [],
                subjectAttributionStatus: subjectCharacterId ? "resolved-from-host-registry-and-role-evidence" :
                    (current.subjectAttributionStatus === "ambiguous" || claim.subjectAttributionStatus === "ambiguous" ? "ambiguous" :
                        current.subjectAttributionStatus === "not-mentioned-in-evidence" || claim.subjectAttributionStatus === "not-mentioned-in-evidence"
                            ? "not-mentioned-in-evidence" : current.subjectAttributionStatus === "not-named-in-claim" ||
                                claim.subjectAttributionStatus === "not-named-in-claim" ? "not-named-in-claim" :
                            current.subjectAttributionStatus === "role-not-established" || claim.subjectAttributionStatus === "role-not-established"
                                ? "role-not-established" : "unresolved"),
                reportedSpeakerCharacterId,
                reportedSpeakerStatus: reportedSpeakerCharacterId ? "resolved-from-host-registry-and-role-evidence" :
                    (current.reportedSpeakerStatus === "ambiguous" || claim.reportedSpeakerStatus === "ambiguous" ? "ambiguous" :
                        current.reportedSpeakerStatus === "not-mentioned-in-evidence" || claim.reportedSpeakerStatus === "not-mentioned-in-evidence"
                            ? "not-mentioned-in-evidence" :
                        current.reportedSpeakerStatus === "reported-speech-not-established" || claim.reportedSpeakerStatus === "reported-speech-not-established"
                            ? "reported-speech-not-established" : "unresolved"),
                addresseeCharacterId: recipientIds.length === 1 ? recipientIds[0] : null,
                mentionedCharacterIds: mentioned,
                participantCharacterIds: [], participantAttributionStatus: "unresolved",
                attribution: {
                    ...current.attribution,
                    sourceSpeakers,
                    speakerCharacterIds: speakerIds,
                    speakerIdentityStatuses: union(current.attribution?.speakerIdentityStatuses || [],
                        claim.attribution?.speakerIdentityStatuses || []),
                    subject, subjectCharacterId,
                    subjectEvidence: subjectCharacterId ? [...(current.attribution?.subjectEvidence || []), ...(claim.attribution?.subjectEvidence || [])] : [],
                    subjectStatus: subjectCharacterId ? "resolved-from-host-registry-and-role-evidence" :
                        (current.subjectAttributionStatus === "ambiguous" || claim.subjectAttributionStatus === "ambiguous" ? "ambiguous" :
                            current.subjectAttributionStatus === "not-mentioned-in-evidence" || claim.subjectAttributionStatus === "not-mentioned-in-evidence"
                                ? "not-mentioned-in-evidence" : current.subjectAttributionStatus === "not-named-in-claim" ||
                                    claim.subjectAttributionStatus === "not-named-in-claim" ? "not-named-in-claim" :
                                current.subjectAttributionStatus === "role-not-established" || claim.subjectAttributionStatus === "role-not-established"
                                    ? "role-not-established" : "unresolved"),
                    reportedSpeakerCharacterId,
                    reportedSpeakerEvidence: reportedSpeakerCharacterId ? [...(current.attribution?.reportedSpeakerEvidence || []), ...(claim.attribution?.reportedSpeakerEvidence || [])] : [],
                    reportedSpeakerStatus: reportedSpeakerCharacterId ? "resolved-from-host-registry-and-role-evidence" :
                        (current.reportedSpeakerStatus === "ambiguous" || claim.reportedSpeakerStatus === "ambiguous" ? "ambiguous" :
                            current.reportedSpeakerStatus === "not-mentioned-in-evidence" || claim.reportedSpeakerStatus === "not-mentioned-in-evidence"
                                ? "not-mentioned-in-evidence" :
                            current.reportedSpeakerStatus === "reported-speech-not-established" || claim.reportedSpeakerStatus === "reported-speech-not-established"
                                ? "reported-speech-not-established" : "unresolved"),
                    addresseeCharacterId: recipientIds.length === 1 ? recipientIds[0] : null,
                    addresseeStatus: recipientIds.length === 1 ? "host-recipient-metadata" : "unresolved",
                    mentionedCharacterIds: mentioned,
                    participantCharacterIds: [], participantStatus: "unresolved",
                    witnessCharacterIds: []
                },
                supportGroups: combinedGroups,
                firstSourceOrdinal: refs[0]?.sourceOrdinal ?? current.firstSourceOrdinal,
                firstSourceOffset: refs[0]?.start ?? current.firstSourceOffset,
                ...(mergedLocation != null ? { location: mergedLocation } : {}),
                ...(mergedNamedChars.length ? { namedCharacters: mergedNamedChars } : {}),
                ...(current.isStaticProfile || claim.isStaticProfile ? { isStaticProfile: true } : {})
            });
        }
    }
    return { claims: [...merged.values()], conflicts };
}
