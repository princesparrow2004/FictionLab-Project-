import { sha256Hex } from "./runtime-contract.js";
import { canonicalPromptFenceSerialization } from "./conversation-memory-prompt-fence.js";

export const AI_COMPACTED_SUMMARY_PREFIX =
    "[AI-compacted summary — derived prompt aid; source claims remain authoritative]";

function sameArray(left, right) {
    return canonicalPromptFenceSerialization(left) === canonicalPromptFenceSerialization(right);
}

function stableRef(ref) {
    return {
        messageId: ref.messageId, sourceHash: ref.sourceHash, chatId: ref.chatId,
        branchId: ref.branchId, start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal
    };
}

/**
 * Builds the provider-visible compaction payload from current validated
 * hierarchy-summary prose. Claim records remain attached as immutable
 * epistemic/provenance metadata; they are not substituted for the summary
 * material being compacted. Raw transcript text and evidence quotes are never
 * sent. Structural references do not establish semantic equivalence.
 */
export function buildValidatedCompactionInput(memory, retrieved, identity, sourceFingerprint) {
    if (!memory || !identity?.valid || memory.sourceFingerprint !== sourceFingerprint ||
        !Array.isArray(memory.claims) || !Array.isArray(memory.summaries) ||
        retrieved?.status !== "ok" || !Array.isArray(retrieved.claims) || !retrieved.claims.length ||
        !Array.isArray(retrieved.summaries) || !retrieved.summaries.length) {
        return { status: "rejected", reason: "invalid-memory-or-retrieval-snapshot", segments: [] };
    }
    if (!memory.identity || memory.identity.chatId !== identity.chatId || memory.identity.branchId !== identity.branchId ||
        (identity.scopeKind !== undefined && memory.identity.scopeKind !== identity.scopeKind) ||
        (identity.scopeId !== undefined && memory.identity.scopeId !== identity.scopeId)) {
        return { status: "rejected", reason: "memory-identity-mismatch", segments: [] };
    }
    const claims = new Map();
    for (const item of memory.claims) {
        if (!item || typeof item.id !== "string" || !item.id || claims.has(item.id)) {
            return { status: "rejected", reason: "duplicate-or-invalid-claim-id", segments: [] };
        }
        claims.set(item.id, item);
    }
    const rawSummaryIds = new Set();
    for (const item of memory.summaries) {
        if (!item || typeof item.id !== "string" || !item.id || rawSummaryIds.has(item.id)) {
            return { status: "rejected", reason: "duplicate-or-invalid-summary-id", segments: [] };
        }
        rawSummaryIds.add(item.id);
    }
    // Retrieval exposes summary prose only after the authoritative erasure
    // projection and schema validation. Never re-read raw persisted prose here:
    // it may contain material removed from the projected view by tombstones.
    const summaries = new Map();
    for (const item of retrieved.summaries) {
        if (!item || typeof item.id !== "string" || !item.id || summaries.has(item.id)) {
            return { status: "rejected", reason: "duplicate-or-invalid-projected-summary-id", segments: [] };
        }
        summaries.set(item.id, item);
    }
    const seenClaims = new Set();
    const segments = [];
    for (const selected of retrieved.claims) {
        const claim = claims.get(selected.claimId);
        if (!claim || seenClaims.has(selected.claimId) || claim.modelVersion !== 2 || claim.groundingStatus !== "verified" ||
            !Array.isArray(claim.supportGroups) || !claim.supportGroups.length ||
            !Number.isSafeInteger(claim.firstSourceOrdinal) || !Number.isSafeInteger(claim.firstSourceOffset)) {
            return { status: "rejected", reason: "claim-not-validated", segments: [] };
        }
        const summaryIds = (selected.summaryIds || []).slice();
        if (!summaryIds.length || new Set(summaryIds).size !== summaryIds.length || summaryIds.some(id => {
            const summary = summaries.get(id);
            if (!summary || summary.sourceFingerprint !== sourceFingerprint ||
                !Array.isArray(summary.claimIds) || !summary.claimIds.includes(claim.id) ||
                !Array.isArray(summary.sourceRanges) || !summary.sourceRanges.length ||
                !Number.isSafeInteger(summary.revision) || summary.revision < 1 ||
                typeof summary.text !== "string" || summary.text.length > 10000 ||
                !["scene", "chapter", "arc", "volume"].includes(summary.kind)) return true;
            const summaryClaims = summary.claimIds.map(claimId => claims.get(claimId));
            if (summaryClaims.some(item => !item || item.modelVersion !== 2 || item.groundingStatus !== "verified")) return true;
            const rangeOrder = (a, b) => a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end;
            const expectedRanges = [...new Map(summaryClaims.flatMap(item => item.supportGroups.flat().map(stableRef))
                .map(range => [canonicalPromptFenceSerialization(range), range])).values()].sort(rangeOrder);
            const actualRanges = summary.sourceRanges.map(stableRef).sort(rangeOrder);
            if (actualRanges.length !== summary.sourceRanges.length ||
                canonicalPromptFenceSerialization(actualRanges) !== canonicalPromptFenceSerialization(expectedRanges)) return true;
            const parentId = summary.parentId || null;
            const validHashes = [
                JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges }),
                JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId }),
                JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId,
                    kind: summary.kind, key: summary.key, partIndex: summary.partIndex })
            ];
            return !validHashes.includes(summary.contentHash);
        })) return { status: "rejected", reason: "summary-range-not-current-or-validated", segments: [] };
        const refs = claim.supportGroups.flat().map(stableRef).sort((a, b) =>
            a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.messageId.localeCompare(b.messageId));
        const summaryMaterial = summaryIds.map(id => {
            const summary = summaries.get(id);
            return { summaryId: summary.id, text: summary.text, revision: summary.revision,
                contentHash: summary.contentHash, kind: summary.kind, key: summary.key,
                partIndex: summary.partIndex, parentId: summary.parentId ?? null,
                sourceRefs: summary.sourceRanges.map(stableRef) };
        });
        if (summaryMaterial.some(item => typeof item.text !== "string" || !item.text.trim() ||
            !Array.isArray(item.sourceRefs) || item.sourceRefs.some(ref => ref.chatId !== identity.chatId ||
                ref.branchId !== identity.branchId || !/^[a-f0-9]{64}$/i.test(ref.sourceHash)))) {
            return { status: "rejected", reason: "summary-material-invalid", segments: [] };
        }
        seenClaims.add(claim.id);
        if (refs.some(ref => ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
            !/^[a-f0-9]{64}$/i.test(ref.sourceHash) || !Number.isSafeInteger(ref.start) ||
            !Number.isSafeInteger(ref.end) || ref.start < 0 || ref.end <= ref.start)) {
            return { status: "rejected", reason: "source-reference-invalid", segments: [] };
        }
        segments.push({
            claimId: claim.id, text: summaryMaterial.map(item => item.text).join("\n"),
            summaryMaterial, summaryIds, claimText: claim.text,
            sourceRefs: refs, chronology: { sourceOrdinal: claim.firstSourceOrdinal, sourceOffset: claim.firstSourceOffset },
            certainty: claim.certainty, polarity: claim.polarity,
            eventTime: claim.eventTime ?? null, temporalQualifier: claim.temporalQualifier ?? null,
            threadId: claim.threadId ?? null,
            sourceContentStatus: claim.sourceContentStatus || "source-attested-truth-not-established",
            relation: structuredClone(claim.relation),
            attribution: structuredClone(claim.attribution),
            subject: claim.subject ?? null, subjectCharacterId: claim.subjectCharacterId ?? null,
            subjectAttributionStatus: claim.subjectAttributionStatus ?? null,
            reportedSpeakerCandidate: claim.reportedSpeakerCandidate ?? null,
            reportedSpeakerCharacterId: claim.reportedSpeakerCharacterId ?? null,
            reportedSpeakerStatus: claim.reportedSpeakerStatus ?? null,
            addresseeCharacterId: claim.addresseeCharacterId ?? null,
            visibility: claim.visibility ?? null,
            circulationOrigin: claim.circulationOrigin ?? null,
            visibilityLocation: claim.visibilityLocation ?? null
        });
    }
    segments.sort((a, b) => a.chronology.sourceOrdinal - b.chronology.sourceOrdinal ||
        a.chronology.sourceOffset - b.chronology.sourceOffset || a.claimId.localeCompare(b.claimId));
    return { status: "ok", identity: { scopeKind: identity.scopeKind ?? null,
        scopeId: identity.scopeId ?? null, chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint, segments };
}

/**
 * Structural/provenance validation is deterministic. It does not claim to
 * mathematically prove natural-language entailment of arbitrary model prose.
 * Any missing or inconclusive preservation field rejects the whole proposal.
 */
export async function validateCompactionProposal(input, proposal, options = {}) {
    const reject = reason => ({ status: "rejected", reason, segments: [] });
    if (input?.status !== "ok" || !proposal || typeof proposal !== "object" ||
        !Array.isArray(proposal.segments) || proposal.segments.length !== input.segments.length ||
        typeof options.countTokens !== "function" || !Number.isSafeInteger(options.maxTokens) ||
        options.maxTokens < 1) return reject("malformed-or-incomplete-compaction");
    const accepted = [], seen = new Set();
    let sourceCharacters = 0, compactedCharacters = 0, sourceTokens = 0, compactedTokens = 0;
    for (let index = 0; index < input.segments.length; index++) {
        const source = input.segments[index], candidate = proposal.segments[index];
        if (!candidate || typeof candidate !== "object" || typeof candidate.text !== "string" ||
            !candidate.text.trim() || candidate.text.length > 4000 ||
            candidate.claimId !== source.claimId || seen.has(candidate.claimId) ||
            !sameArray(candidate.summaryIds, source.summaryIds) ||
            !sameArray(candidate.summaryMaterial, source.summaryMaterial) ||
            !sameArray(candidate.sourceRefs, source.sourceRefs) ||
            !sameArray(candidate.chronology, source.chronology) ||
            candidate.certainty !== source.certainty || candidate.polarity !== source.polarity ||
            candidate.eventTime !== source.eventTime || candidate.temporalQualifier !== source.temporalQualifier ||
            candidate.threadId !== source.threadId || candidate.sourceContentStatus !== source.sourceContentStatus ||
            !sameArray(candidate.relation, source.relation) ||
            !sameArray(candidate.attribution, source.attribution) ||
            candidate.visibility !== source.visibility ||
            candidate.circulationOrigin !== source.circulationOrigin ||
            candidate.visibilityLocation !== source.visibilityLocation) {
            return reject("claim-provenance-or-epistemic-preservation-failed");
        }
        seen.add(candidate.claimId);
        sourceCharacters += source.text.length;
        compactedCharacters += candidate.text.length;
        let sourceCount, tokens;
        try {
            [sourceCount, tokens] = await Promise.all([
                options.countTokens(source.text), options.countTokens(candidate.text)
            ]);
        } catch { return reject("compacted-token-count-failed"); }
        if (!Number.isFinite(sourceCount) || sourceCount < 0 || !Number.isFinite(tokens) || tokens < 0) {
            return reject("compacted-token-count-invalid");
        }
        sourceTokens += Math.ceil(sourceCount);
        compactedTokens += Math.ceil(tokens);
        accepted.push({
            claimId: source.claimId,
            text: candidate.text,
            summaryIds: source.summaryIds,
            summaryMaterial: source.summaryMaterial,
            sourceRefs: source.sourceRefs,
            chronology: source.chronology,
            certainty: source.certainty, polarity: source.polarity,
            eventTime: source.eventTime, temporalQualifier: source.temporalQualifier, threadId: source.threadId,
            sourceContentStatus: source.sourceContentStatus,
            relation: source.relation, attribution: source.attribution,
            visibility: source.visibility, circulationOrigin: source.circulationOrigin,
            visibilityLocation: source.visibilityLocation
        });
    }
    if (seen.size !== input.segments.length) return reject("claim-coverage-incomplete");
    if (compactedCharacters >= sourceCharacters) return reject("deterministic-contraction-not-achieved");
    if (compactedTokens > options.maxTokens) return reject("compacted-context-over-budget");
    if (compactedTokens >= sourceTokens) return reject("token-contraction-not-achieved");
    const serialized = accepted.map(segment => {
        const tag = segment.visibility === "public" ? "[public] " : segment.visibility === "private"
            ? "[private" + (segment.visibilityLocation ? " | location: " + segment.visibilityLocation : "") + "] "
            : segment.visibility === "rumor" ? "[rumor" + (segment.circulationOrigin ? " | origin: " + segment.circulationOrigin : "") + "] " : "";
        return tag + segment.text;
    }).join("\n");
    const content = AI_COMPACTED_SUMMARY_PREFIX + "\n" + serialized;
    let renderedTokens;
    try { renderedTokens = await options.countTokens(content); }
    catch { return reject("rendered-compacted-token-count-failed"); }
    if (!Number.isFinite(renderedTokens) || renderedTokens < 0) return reject("rendered-compacted-token-count-invalid");
    renderedTokens = Math.ceil(renderedTokens);
    if (renderedTokens > options.maxTokens) return reject("rendered-compacted-context-over-budget");
    const contentHash = await sha256Hex(canonicalPromptFenceSerialization({
        content, segments: accepted, sourceFingerprint: input.sourceFingerprint
    }));
    return { status: "ok", content, contentHash, segments: accepted,
        budget: { sourceCharacters, compactedCharacters, sourceTokens, compactedTokens,
            renderedTokens, maxTokens: options.maxTokens } };
}
