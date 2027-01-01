import { sha256Hex } from "./runtime-contract.js";
import { resolveCharacterRole } from "./conversation-memory-attribution.js";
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
    if (visibility !== null && !VISIBILITY_VALUES.has(visibility)) return { valid: false };
    for (const key of ["circulationOrigin", "visibilityLocation"]) {
        if (proposal[key] != null && !uniquelyQuoteGrounded(proposal[key], groups)) return { valid: false };
    }
    const grounded = visibility !== null && groups.flat().some(ref =>
        visibilityCueMatches(visibility, ref.evidenceQuote));
    return {
        valid: true,
        visibility: grounded ? visibility : null,
        circulationOrigin: grounded && visibility === "rumor" ? (proposal.circulationOrigin ?? null) : null,
        visibilityLocation: grounded && visibility === "private" ? (proposal.visibilityLocation ?? null) : null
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
 * Strict structured-output gate for the chunked R4B pipeline. Evidence offsets
 * are absolute UTF-16 offsets into the immutable message revision and must be
 * wholly inside the chunk's owned ranges. Speaker attribution is derived from
 * the source message metadata, never invented by the provider.
 */
export async function validateStructuredMemoryClaims(proposals, sources, identity, ownedRanges, priorClaims = []) {
    if (!identity?.valid || !Array.isArray(proposals) || !Array.isArray(sources) || !Array.isArray(ownedRanges)) {
        return { accepted: [], rejected: [{ index: -1, id: null, errors: ["Structured claims require a valid identity, source snapshot and owned ranges."] }] };
    }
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
    const sourceMap = new Map(sources.map((source, index) => [source.messageId, { ...source,
        sourceOrdinal: Number.isSafeInteger(source.sourceOrdinal) ? source.sourceOrdinal : index }]));
    const priorIds = new Set((Array.isArray(priorClaims) ? priorClaims : [])
        .filter(claim => claim && typeof claim.id === "string").map(claim => claim.id));
    const accepted = [], rejected = [], seen = new Set(), providerIds = new Set();
    for (let index = 0; index < proposals.length; index++) {
        const proposal = proposals[index];
        const errors = [];
        if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
            rejected.push(reject(index, null, "Claim must be an object."));
            continue;
        }
        if (!boundedString(proposal.id, 160) || providerIds.has(proposal.id)) errors.push("Claim ID is missing or duplicated.");
        if (!MEMORY_CLAIM_KINDS.includes(proposal.kind)) errors.push("Claim kind is not a supported memory type.");
        if (!boundedString(proposal.text, MAX_CLAIM_TEXT)) errors.push("Claim text is missing or exceeds its bound.");
        if (!CERTAINTY.has(proposal.certainty)) errors.push("Claim certainty is missing or invalid.");
        if (!POLARITY.has(proposal.polarity)) errors.push("Claim polarity is missing or invalid.");
        if (!boundedString(proposal.sceneKey, 120) || !boundedString(proposal.chapterKey, 120)) {
            errors.push("Stable sceneKey and chapterKey are required.");
        }
        for (const key of ["arcKey", "volumeKey"]) {
            if (proposal[key] !== null && proposal[key] !== undefined && !boundedString(proposal[key], 120)) {
                errors.push("Optional hierarchy grouping key is malformed.");
            }
        }
        if (proposal.volumeKey && !proposal.arcKey) errors.push("A volume grouping requires an arc grouping.");
        if (proposal.subject !== null && proposal.subject !== undefined && !boundedString(proposal.subject, 240, true)) {
            errors.push("Claim subject is malformed.");
        }
        if (proposal.reportedSpeaker !== null && proposal.reportedSpeaker !== undefined &&
            !boundedString(proposal.reportedSpeaker, 240, true)) errors.push("Reported speaker candidate is malformed.");
        if (proposal.eventTime !== null && proposal.eventTime !== undefined && !boundedString(proposal.eventTime, 80, true)) {
            errors.push("Claim eventTime is malformed.");
        }
        if (proposal.temporalQualifier !== null && proposal.temporalQualifier !== undefined &&
            !boundedString(proposal.temporalQualifier, 120, true)) errors.push("Claim temporal qualifier is malformed.");
        const relation = proposal.relation == null ||
            (typeof proposal.relation === "string" && !proposal.relation.trim())
            ? { type: "none", targetClaimId: null }
            : (typeof proposal.relation === "string"
                ? { type: proposal.relation, targetClaimId: proposal.targetClaimId ?? null }
                : proposal.relation);
        if (!relation || typeof relation !== "object" || Array.isArray(relation) ||
            !RELATIONS.has(relation.type) ||
            (relation.targetClaimId !== null && relation.targetClaimId !== undefined &&
                (!boundedString(relation.targetClaimId, 160) || !priorIds.has(relation.targetClaimId))) ||
            (relation.type === "none" && relation.targetClaimId != null)) {
            errors.push("Claim correction/contradiction relationship is malformed or targets an unknown prior claim.");
        }
        if (!Array.isArray(proposal.supportGroups) || !proposal.supportGroups.length || proposal.supportGroups.length > 40) {
            errors.push("Claim requires one or more bounded evidence support groups.");
        }
        if (errors.length) {
            rejected.push({ index, id: proposal.id, errors });
            continue;
        }
        providerIds.add(proposal.id);
        const validGroups = [];
        const sourceSpeakers = new Set();
        for (let groupIndex = 0; groupIndex < proposal.supportGroups.length; groupIndex++) {
            const group = proposal.supportGroups[groupIndex];
            const groupErrors = [], refs = [];
            if (!Array.isArray(group) || !group.length || group.length > 40) {
                rejected.push({ index, id: proposal.id, errors: ["Evidence support group is malformed."] });
                continue;
            }
            for (const ref of group) {
                if (!ref || typeof ref !== "object" || Array.isArray(ref)) {
                    groupErrors.push("Evidence reference is malformed.");
                    continue;
                }
                const source = sourceMap.get(ref.messageId);
                const sourceRanges = rangesBySource.get(ref.messageId) || [];
                const messageLabel = String(ref.messageId ?? "(missing)").slice(0, 120);
                if (!source) {
                    groupErrors.push("Evidence messageId '" + messageLabel + "' is not present in the canonical source snapshot.");
                    continue;
                }
                if (source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
                    (ref.chatId !== undefined && ref.chatId !== identity.chatId) ||
                    (ref.branchId !== undefined && ref.branchId !== identity.branchId)) {
                    groupErrors.push("Evidence messageId '" + messageLabel + "' belongs to a different chat or branch.");
                    continue;
                }
                if (ref.sourceHash !== undefined && ref.sourceHash !== source.sourceHash) {
                    groupErrors.push("Evidence sourceHash does not match the current canonical revision for messageId '" + messageLabel + "'.");
                    continue;
                }
                if (!boundedString(ref.evidenceQuote, 12000)) {
                    groupErrors.push("Evidence evidenceQuote must be a non-empty string within the 12,000-character bound.");
                    continue;
                }
                const located = resolveProviderEvidenceRange(source, ref.evidenceQuote, sourceRanges);
                if (!located) {
                    groupErrors.push("Evidence evidenceQuote for messageId '" + messageLabel +
                        "' has no unique exact or normalized match inside this chunk's owned ranges (missing or ambiguous).");
                    continue;
                }
                const { start, end, evidenceQuote } = located;
                const owned = sourceRanges.some(range => start >= range.start && end <= range.end);
                if (!owned) {
                    groupErrors.push("Evidence range is outside this chunk's owned source ranges.");
                    continue;
                }
                const speaker = source.speaker || (source.role === "user" ? "user" :
                    source.role === "assistant" ? "assistant" : "system");
                sourceSpeakers.add(speaker);
                refs.push({
                    messageId: source.messageId, sourceHash: source.sourceHash,
                    chatId: identity.chatId, branchId: identity.branchId,
                    start, end, sourceOrdinal: source.sourceOrdinal,
                    sourceRole: source.role || "unknown", sourceSpeaker: speaker,
                    sourceSpeakerId: source.speakerId || (source.role === "user" ? "host:user" : source.role === "system" ? "host:system" : null),
                    sourceSpeakerStatus: source.speakerStatus || "unresolved-host-identity",
                    recipientId: source.recipientId || null,
                    evidenceQuote
                });
            }
            if (!groupErrors.length && refs.length === group.length) validGroups.push(refs);
            else rejected.push({ index, id: proposal.id, errors: groupErrors.length ? groupErrors : ["Evidence group is incomplete."] });
        }
        if (!validGroups.length) {
            if (!rejected.some(item => item.index === index)) rejected.push(reject(index, proposal.id, "No complete evidence group passed structured grounding."));
            continue;
        }
        const visibility = normalizeVisibility(proposal, validGroups);
        if (!visibility.valid) {
            rejected.push(reject(index, proposal.id, "Visibility metadata is malformed or not uniquely quote-grounded."));
            continue;
        }
        const orderedRefs = validGroups.flat().sort((a, b) =>
            a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
        const first = orderedRefs[0];
        const subjectResolution = resolveAcrossSupportGroups(proposal.subject, validGroups, sourceMap, "subject", proposal.text);
        const reportedResolution = resolveAcrossSupportGroups(proposal.reportedSpeaker, validGroups, sourceMap, "reported-speaker");
        const speakerIds = [...new Set(orderedRefs.map(ref => ref.sourceSpeakerId).filter(Boolean))].sort();
        const recipientIds = [...new Set(orderedRefs.map(ref => ref.recipientId).filter(Boolean))];
        const mentioned = new Set();
        for (const ref of orderedRefs) {
            const registry = sourceMap.get(ref.messageId)?.characterRegistry || [];
            for (const character of registry) if (character.aliases.some(alias => quoteMentions(ref.evidenceQuote, alias))) {
                mentioned.add(character.id);
            }
        }
        const subjectCandidate = proposal.subject == null ? null : proposal.subject.trim();
        const reportedSpeakerCandidate = proposal.reportedSpeaker == null ? null : proposal.reportedSpeaker.trim();
        const stableClaimId = "memory-claim:" + await sha256Hex(JSON.stringify({
            kind: proposal.kind, text: proposal.text.trim().normalize("NFKC").replace(/\s+/g, " "),
            subjectCandidate: subjectCandidate?.toLocaleLowerCase() || null,
            reportedSpeakerCandidate: reportedSpeakerCandidate?.toLocaleLowerCase() || null,
            certainty: proposal.certainty, polarity: proposal.polarity,
            eventTime: proposal.eventTime ?? null, temporalQualifier: proposal.temporalQualifier ?? null,
            sceneKey: proposal.sceneKey.trim(), chapterKey: proposal.chapterKey.trim(),
            arcKey: proposal.arcKey == null ? null : proposal.arcKey.trim(),
            volumeKey: proposal.volumeKey == null ? null : proposal.volumeKey.trim(),
            relation: { type: relation.type, targetClaimId: relation.targetClaimId ?? null },
            ...(visibility.visibility ? { visibility: visibility.visibility } : {}),
            ...(visibility.circulationOrigin ? { circulationOrigin: visibility.circulationOrigin } : {}),
            ...(visibility.visibilityLocation ? { visibilityLocation: visibility.visibilityLocation } : {})
        }));
        if (seen.has(stableClaimId)) {
            rejected.push(reject(index, proposal.id, "Duplicate semantic claim in one chunk."));
            continue;
        }
        seen.add(stableClaimId);
        accepted.push({
            modelVersion: MEMORY_MODEL_VERSION,
            id: stableClaimId,
            kind: proposal.kind,
            text: proposal.text.trim(),
            subject: subjectResolution.name,
            subjectCandidate,
            subjectCharacterId: subjectResolution.id,
            subjectAttributionStatus: subjectResolution.status,
            subjectAttributionEvidence: subjectResolution.evidence,
            attribution: {
                schemaVersion: 2,
                sourceSpeakers: [...sourceSpeakers].sort(),
                speakerCharacterIds: speakerIds,
                speakerIdentityStatuses: [...new Set(orderedRefs.map(ref => ref.sourceSpeakerStatus))].sort(),
                subject: subjectResolution.name,
                subjectCharacterId: subjectResolution.id,
                subjectStatus: subjectResolution.status,
                subjectEvidence: subjectResolution.evidence,
                reportedSpeakerCharacterId: reportedResolution.id,
                reportedSpeakerStatus: reportedResolution.status,
                reportedSpeakerEvidence: reportedResolution.evidence,
                addresseeCharacterId: recipientIds.length === 1 ? recipientIds[0] : null,
                addresseeStatus: recipientIds.length === 1 ? "host-recipient-metadata" : "unresolved",
                mentionedCharacterIds: [...mentioned].sort(),
                participantCharacterIds: [], participantStatus: "unresolved",
                witnessCharacterIds: []
            },
            reportedSpeakerCandidate,
            reportedSpeakerCharacterId: reportedResolution.id,
            reportedSpeakerStatus: reportedResolution.status,
            reportedSpeakerAttributionEvidence: reportedResolution.evidence,
            addresseeCharacterId: recipientIds.length === 1 ? recipientIds[0] : null,
            mentionedCharacterIds: [...mentioned].sort(),
            participantCharacterIds: [], participantAttributionStatus: "unresolved",
            witnessCharacterIds: [],
            sourceContentStatus: "source-attested-truth-not-established",
            ...(visibility.visibility ? { visibility: visibility.visibility } : {}),
            ...(visibility.circulationOrigin ? { circulationOrigin: visibility.circulationOrigin } : {}),
            ...(visibility.visibilityLocation ? { visibilityLocation: visibility.visibilityLocation } : {}),
            certainty: proposal.certainty,
            polarity: proposal.polarity,
            eventTime: proposal.eventTime == null ? null : proposal.eventTime.trim(),
            temporalQualifier: proposal.temporalQualifier == null ? null : proposal.temporalQualifier.trim(),
            sceneKey: proposal.sceneKey.trim(),
            chapterKey: proposal.chapterKey.trim(),
            ...(proposal.arcKey != null ? { arcKey: proposal.arcKey.trim(), groupingStatus: "model-proposed" } : {}),
            ...(proposal.volumeKey != null ? { volumeKey: proposal.volumeKey.trim(), groupingStatus: "model-proposed" } : {}),
            relation: {
                type: relation.type,
                targetClaimId: relation.targetClaimId == null ? null : relation.targetClaimId
            },
            firstSourceOrdinal: first.sourceOrdinal,
            firstSourceOffset: first.start,
            supportGroups: validGroups,
            groundingStatus: "verified"
        });
    }
    return { accepted, rejected };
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
        const renderLine = claim => {
            const speakers = claim.attribution?.sourceSpeakers || [];
            const attribution = speakers.length ? "[" + speakers.join(", ") + "] " : "";
            const qualifier = claim.certainty === "uncertain" || claim.certainty === "inferred"
                ? "[" + claim.certainty + "] " : claim.certainty === "reported" ? "[reported] " : "";
            const relation = claim.relation?.type && claim.relation.type !== "none"
                ? "[" + claim.relation.type + "] " : "";
            const visibility = claim.visibility === "public" ? "[public] " : claim.visibility === "private"
                ? "[private" + (claim.visibilityLocation ? " | location: " + claim.visibilityLocation : "") + "] "
                : claim.visibility === "rumor" ? "[rumor" + (claim.circulationOrigin ? " | origin: " + claim.circulationOrigin : "") + "] " : "";
            const epistemic = claim.sourceContentStatus === "source-attested-truth-not-established"
                ? "[source-attested; truth unverified] " : "";
            const polarity = claim.polarity && claim.polarity !== "affirmative" ? "[" + claim.polarity + "] " : "";
            const temporal = claim.eventTime || claim.temporalQualifier
                ? "[" + (claim.eventTime || claim.temporalQualifier) + "] " : "";
            return visibility + attribution + epistemic + qualifier + temporal + polarity + relation + claim.text;
        };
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
                "polarity", "eventTime", "temporalQualifier", "sceneKey", "chapterKey", "arcKey", "volumeKey", "visibility", "circulationOrigin", "visibilityLocation"].every(key =>
                (current[key] ?? null) === (claim[key] ?? null)) &&
                JSON.stringify(current.relation) === JSON.stringify(claim.relation);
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
                                    claim.subjectAttributionStatus === "not-named-in-claim" ? "not-named-in-claim" : "unresolved"),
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
                firstSourceOffset: refs[0]?.start ?? current.firstSourceOffset
            });
        }
    }
    return { claims: [...merged.values()], conflicts };
}
