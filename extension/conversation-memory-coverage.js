import { sha256Hex } from "./runtime-contract.js";
import { verifyDialogueArchiveForRendering } from "./conversation-memory-dialogue.js";

const stableRange = ref => ({
    messageId: ref.messageId, sourceHash: ref.sourceHash, chatId: ref.chatId,
    branchId: ref.branchId, start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function isUtf16Boundary(value, offset) {
    if (offset <= 0 || offset >= value.length) return true;
    const before = value.charCodeAt(offset - 1), after = value.charCodeAt(offset);
    return !(before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF);
}

/**
 * Re-derives whole-message coverage from current canonical source and validated
 * claim/summary records. Coverage is never provider-authored or persisted.
 * Every UTF-16 code unit must belong to verified claim evidence, exact archived
 * dialogue, or whitespace formatting. Candidates and review items remain raw.
 */
export async function deriveWholeMessageCoverage({
    identity, sources, claims, summaries, sourceFingerprint, excludedMessageIds = [], dialoguePlane = null
} = {}) {
    const reject = reason => ({ status: "rejected", reason, messages: [] });
    if (!identity?.valid || !Array.isArray(sources) || !Array.isArray(claims) ||
        !Array.isArray(summaries) || !Array.isArray(excludedMessageIds) || typeof sourceFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/i.test(sourceFingerprint)) return reject("invalid-coverage-input");
    const bySource = new Map(), ordinals = new Set();
    for (const source of sources) {
        if (!source || typeof source.messageId !== "string" || !source.messageId ||
            bySource.has(source.messageId) || source.chatId !== identity.chatId ||
            source.branchId !== identity.branchId || typeof source.sourceHash !== "string" ||
            !/^[a-f0-9]{64}$/i.test(source.sourceHash) || typeof source.text !== "string" ||
            !Number.isSafeInteger(source.sourceOrdinal) || source.sourceOrdinal < 0 ||
            ordinals.has(source.sourceOrdinal)) return reject("invalid-or-duplicate-source");
        if (source.sourceOrdinal !== bySource.size) return reject("source-order-mismatch");
        bySource.set(source.messageId, source);
        ordinals.add(source.sourceOrdinal);
    }
    const currentFingerprint = await sha256Hex(sources.map(source =>
        source.messageId + ":" + source.sourceHash
    ).join("\n"));
    if (currentFingerprint !== sourceFingerprint) return reject("stale-source-fingerprint");
    const claimMap = new Map();
    for (const claim of claims) {
        if (!claim || typeof claim.id !== "string" || !claim.id || claimMap.has(claim.id)) return reject("invalid-or-duplicate-claim");
        claimMap.set(claim.id, claim);
    }
    const validSummaries = new Map(), seenSummaryIds = new Set();
    for (const summary of summaries) {
        if (!summary || typeof summary.id !== "string" || !summary.id || seenSummaryIds.has(summary.id)) {
            return reject("invalid-or-duplicate-summary");
        }
        seenSummaryIds.add(summary.id);
        if (summary.sourceFingerprint !== sourceFingerprint || !Array.isArray(summary.claimIds) ||
            !summary.claimIds.length || summary.claimIds.some(id => !claimMap.has(id)) ||
            typeof summary.text !== "string" || !summary.text || !Array.isArray(summary.sourceRanges) ||
            !summary.sourceRanges.length || !Number.isSafeInteger(summary.revision) || summary.revision < 1) continue;
        const memberClaims = summary.claimIds.map(id => claimMap.get(id));
        if (memberClaims.some(item => item.modelVersion !== 2 || item.groundingStatus !== "verified" ||
            !Array.isArray(item.supportGroups) || item.supportGroups.some(group => !Array.isArray(group) ||
                group.some(ref => !ref || typeof ref !== "object" || Array.isArray(ref))))) continue;
        if (summary.sourceRanges.some(ref => !ref || typeof ref !== "object" || Array.isArray(ref))) continue;
        const expected = [...new Map(memberClaims.flatMap(item => item.supportGroups.flat().map(stableRange))
            .map(ref => [JSON.stringify(ref), ref])).values()].sort((a, b) =>
            a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end || a.messageId.localeCompare(b.messageId));
        const actual = summary.sourceRanges.map(stableRange).sort((a, b) =>
            a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end || a.messageId.localeCompare(b.messageId));
        if (actual.length !== summary.sourceRanges.length || !same(actual, expected)) continue;
        const parentId = summary.parentId || null;
        const validHashes = [
            JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges }),
            JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId }),
            JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId,
                kind: summary.kind, key: summary.key, partIndex: summary.partIndex })
        ];
        if (validHashes.includes(summary.contentHash)) validSummaries.set(summary.id, summary);
    }
    const refsBySource = new Map();
    for (const claim of claims) {
        if (claim.modelVersion !== 2 || claim.groundingStatus !== "verified" || !Array.isArray(claim.supportGroups)) continue;
        const summaryIds = [...validSummaries.values()].filter(summary => summary.claimIds.includes(claim.id)).map(summary => summary.id);
        if (!summaryIds.length) continue;
        for (const group of claim.supportGroups) {
            if (!Array.isArray(group)) return reject("malformed-claim-support");
            for (const ref of group) {
                const source = bySource.get(ref?.messageId);
                if (!source || ref.sourceHash !== source.sourceHash || ref.chatId !== identity.chatId ||
                    ref.branchId !== identity.branchId || ref.sourceOrdinal !== source.sourceOrdinal ||
                    !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) ||
                    ref.start < 0 || ref.end <= ref.start || ref.end > source.text.length ||
                    !isUtf16Boundary(source.text, ref.start) || !isUtf16Boundary(source.text, ref.end) ||
                    typeof ref.evidenceQuote !== "string" || source.text.slice(ref.start, ref.end) !== ref.evidenceQuote) continue;
                const list = refsBySource.get(source.messageId) || [];
                list.push({ start: ref.start, end: ref.end, kind: "memory", claimId: claim.id, summaryIds });
                refsBySource.set(source.messageId, list);
            }
        }
    }
    const archive = dialoguePlane ? await verifyDialogueArchiveForRendering({ identity, plane: dialoguePlane, canonicalSources: sources }) : { status: "verified", entries: [] };
    if (archive.status !== "verified") return reject("dialogue-" + archive.reason);
    const excluded = new Set(excludedMessageIds);
    for (const item of [...(dialoguePlane?.candidates || []), ...(dialoguePlane?.reviewItems || [])]) {
        const id = item?.source?.messageId || item?.messageId;
        if (typeof id === "string") excluded.add(id);
    }
    const dialogueBySource = new Map();
    for (const entry of archive.entries) {
        const source = bySource.get(entry.messageId);
        if (!source || entry.chatId !== identity.chatId || entry.branchId !== identity.branchId || entry.sourceHash !== source.sourceHash || entry.sourceRevision !== source.sourceHash || entry.sourceOrdinal !== source.sourceOrdinal || source.text.slice(entry.startOffset, entry.endOffset) !== entry.exactText) return reject("dialogue-source-correspondence-failed");
        const list = dialogueBySource.get(entry.messageId) || []; list.push(entry); dialogueBySource.set(entry.messageId, list);
        const intervals = refsBySource.get(entry.messageId) || [];
        intervals.push({ start: entry.startOffset, end: entry.endOffset, kind: "dialogue", dialogueEntryId: entry.entryId, exactText: entry.exactText });
        refsBySource.set(entry.messageId, intervals);
    }
    const result = [];
    for (const source of sources) {
        if (!source.text.length || excluded.has(source.messageId)) continue;
        const intervals = (refsBySource.get(source.messageId) || []).sort((a, b) => a.start - b.start || a.end - b.end);
        if (!intervals.length) continue;
        const unique = [];
        for (const interval of intervals) {
            const prior = unique[unique.length - 1];
            if (prior && interval.start === prior.start && interval.end === prior.end &&
                interval.claimId === prior.claimId) continue;
            if (prior && interval.start < prior.end) return reject("overlapping-source-coverage");
            unique.push(interval);
        }
        let cursor = 0;
        const classified = [];
        for (const interval of unique) {
            if (interval.start > cursor) {
                const gap = source.text.slice(cursor, interval.start);
                if (!/^\s+$/u.test(gap)) { cursor = -1; break; }
                classified.push({ start: cursor, end: interval.start, kind: "ephemeral-formatting" });
            }
            classified.push(interval);
            cursor = interval.end;
        }
        if (cursor >= 0 && cursor < source.text.length) {
            const gap = source.text.slice(cursor);
            if (/^\s+$/u.test(gap)) classified.push({ start: cursor, end: source.text.length, kind: "ephemeral-formatting" });
            else cursor = -1;
        }
        if (cursor < 0 || classified[0]?.start !== 0 || classified.at(-1)?.end !== source.text.length) continue;
        const dialogueEntries = (dialogueBySource.get(source.messageId) || []).slice().sort((a,b)=>a.startOffset-b.startOffset||a.entryId.localeCompare(b.entryId));
        const usedClaimIds = [...new Set(unique.filter(item => item.kind === "memory").map(item => item.claimId))].sort();
        const usedSummaryIds = [...new Set(unique.filter(item => item.kind === "memory").flatMap(item => item.summaryIds))].sort();
        result.push({
            messageId: source.messageId, chatId: source.chatId, branchId: source.branchId,
            sourceHash: source.sourceHash, sourceRevision: source.sourceHash,
            dependencyFingerprint: sourceFingerprint, sourceOrdinal: source.sourceOrdinal, messageIndex: source.messageIndex,
            role: source.role, speaker: source.speaker, sourceLength: source.text.length,
            sourceText: source.text, intervals: classified,
            claimIds: usedClaimIds, summaryIds: usedSummaryIds, dialogueEntries, dialoguePreserved: dialogueEntries.length > 0
        });
    }
    return { status: "ok", messages: result };
}

/** Pure reconstruction. The caller commits the returned array only after its final dependency fence. */
export function reconstructPromptMessages(messages, coverage, options = {}) {
    if (!Array.isArray(messages) || coverage?.status !== "ok" || !Array.isArray(coverage.messages)) {
        return { status: "rejected", messages };
    }
    const recentWindow = Number.isSafeInteger(options.recentWindow) ? Math.max(1, Math.min(100, options.recentWindow)) : 8;
    const boundary = Math.max(0, messages.length - recentWindow);
    if (boundary < 1) return { status: "unchanged", messages };
    const covered = new Map();
    for (const item of coverage.messages) {
        if (!item || typeof item.messageId !== "string" || covered.has(item.messageId)) {
            return { status: "rejected", messages };
        }
        covered.set(item.messageId, item);
    }
    const promptIds = new Set();
    for (const message of messages) {
        const id = message?.extra?.fictionlabMemorySourceId;
        if (typeof id === "string" && id) {
            if (promptIds.has(id)) return { status: "rejected", messages };
            promptIds.add(id);
        }
    }
    const runs = [];
    let run = [];
    for (let i = 0; i < boundary; i++) {
        const message = messages[i];
        const id = message?.extra?.fictionlabMemorySourceId;
        const proof = typeof id === "string" ? covered.get(id) : null;
        const original = typeof message?.original_mes === "string" ? message.original_mes : message?.mes;
        const promptRole = message?.is_user ? "user" : message?.is_system ? "system" : "assistant";
        const promptSpeaker = typeof message?.name === "string" ? message.name : "";
        if (proof && original === proof.sourceText &&
            (proof.messageIndex === undefined || message?.index === proof.messageIndex) &&
            (proof.role === undefined || proof.role === promptRole) &&
            (proof.speaker === undefined || proof.speaker === promptSpeaker) &&
            !message.is_system && !message.is_tool) run.push({ index: i, message, proof });
        else {
            if (run.length) runs.push(run);
            run = [];
        }
    }
    if (run.length) runs.push(run);
    const selected = runs.sort((a, b) => b.length - a.length || a[0].index - b[0].index)[0];
    if (!selected?.length) return { status: "unchanged", messages };
    const content = typeof options.content === "string" ? options.content : "";
    if (!content.trim()) return { status: "rejected", messages };
    const first = selected[0], last = selected[selected.length - 1];
    const dialogueEntries = selected.flatMap(item => item.proof.dialogueEntries || []).sort((a,b)=>a.sourceOrdinal-b.sourceOrdinal||a.startOffset-b.startOffset||a.entryId.localeCompare(b.entryId));
    const seenDialogueIds = new Set(), renderedDialogue = [];
    for (const entry of dialogueEntries) {
        if (!entry || typeof entry.entryId !== "string" || seenDialogueIds.has(entry.entryId) || typeof entry.exactText !== "string" || !entry.exactText || !Number.isSafeInteger(entry.startOffset) || !Number.isSafeInteger(entry.endOffset) || entry.endOffset <= entry.startOffset || entry.exactText.length !== entry.endOffset-entry.startOffset || !selected.some(item => item.proof.messageId === entry.messageId && item.proof.sourceText.slice(entry.startOffset,entry.endOffset) === entry.exactText)) return { status: "rejected", messages, reason: "dialogue-rendering-proof-invalid" };
        seenDialogueIds.add(entry.entryId);
        renderedDialogue.push("[Verbatim archived dialogue | source "+entry.messageId+" | speaker "+JSON.stringify(entry.speakerLabel||"unknown")+" | speech "+(entry.reportedSpeechStatus||"unresolved")+"]\n"+entry.exactText);
    }
    const replacementContent = content + (renderedDialogue.length ? "\n\n"+renderedDialogue.join("\n\n") : "");
    if (dialogueEntries.some(entry => !replacementContent.includes(entry.exactText))) return { status: "rejected", messages, reason: "dialogue-rendering-incomplete" };
    const replacement = {
        ...first.message, is_user: false, is_system: true, is_tool: false,
        name: "Conversation Memory", mes: replacementContent, original_mes: replacementContent,
        extra: { ...(first.message.extra || {}) }
    };
    const reconstructed = messages.slice();
    reconstructed.splice(first.index, last.index - first.index + 1, replacement);
    return { status: "ok", messages: reconstructed, replacedMessageIds: selected.map(item => item.proof.messageId), dialogueEntryIds: dialogueEntries.map(item => item.entryId) };
}
