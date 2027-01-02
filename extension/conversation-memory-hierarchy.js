import { sha256Hex } from "./runtime-contract.js";
import { MEMORY_MODEL_VERSION } from "./conversation-memory-structured.js";
import { computeSummaryContentHash } from "./conversation-memory-shared.js";
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const fail = m => { throw Object.assign(new Error(m), { code: "invalid-response" }); };
const rangeKey = r => JSON.stringify([r.messageId, r.sourceHash, r.chatId, r.branchId, r.start, r.end]);
const strings = (v, max = 120) => Array.isArray(v) && v.length <= max && v.every(x => typeof x === "string" && x.length > 0 && x.length <= 300 && x.trim() === x);
const CROWD_WORDS = new Set(["porters", "newsboys", "students", "passengers", "crowd", "guards", "villagers", "attendants", "servants"]);
function rangesOf(claims) {
    const map = new Map();
    for (const c of claims) for (const g of c.supportGroups || []) for (const r of g || [])
        map.set(rangeKey(r), {
            messageId: r.messageId, sourceHash: r.sourceHash, chatId: r.chatId, branchId: r.branchId,
            start: r.start, end: r.end,
            sourceOrdinal: r.sourceOrdinal, sourceRole: r.sourceRole ?? "", sourceSpeaker: r.sourceSpeaker ?? "",
            sourceSpeakerId: r.sourceSpeakerId ?? null, sourceSpeakerStatus: r.sourceSpeakerStatus ?? "unknown"
        });
    return [...map.values()].sort((a, b) => a.sourceOrdinal - b.sourceOrdinal || a.start - b.start || a.end - b.end);
}
function normalizeRange(r) {
    return { messageId: r.messageId, sourceHash: r.sourceHash, chatId: r.chatId, branchId: r.branchId, start: r.start, end: r.end, sourceOrdinal: r.sourceOrdinal };
}
function stripBoilerplate(text) {
    return String(text || "").replace(/\n\s*(Other explicitly present:|Present in scene:|Scene participants are not identified by the available speaker metadata\.)[^\n]*/gi, "").trim();
}
/**
 * Validates the slim LLM hierarchy response and attaches all provenance
 * deterministically on the host side. The LLM never emits claimIds,
 * childIds, sourceRanges, chronology, speakerAttribution or dialogueReferences.
 */
export function validateGeneratedHierarchyRecord(raw, expected, identity, claims, children, fingerprint) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("Hierarchy response must be an object.");
    if (typeof raw.summary !== "string" || !raw.summary.trim() || raw.summary.length > 6000) fail("Hierarchy response must include a non-empty summary.");
    let summary = stripBoilerplate(raw.summary.trim());
    if (!summary.length) fail("Hierarchy response summary is empty after stripping boilerplate.");
    const title = (raw.title === null || raw.title === undefined) ? null : (typeof raw.title === "string" ? raw.title.trim() : null);
    if (title != null && (!title.length || title.length > 120)) fail("Invalid title.");
    const location = (raw.location === null || raw.location === undefined) ? null : (typeof raw.location === "string" ? raw.location.trim() : null);
    if (location != null && (!location.length || location.length > 120)) fail("Invalid location.");
    let namedCharacters = [];
    if (Array.isArray(raw.namedCharacters)) {
        const seen = new Set();
        for (const name of raw.namedCharacters) {
            if (typeof name !== "string") continue;
            const trimmed = name.trim();
            if (!trimmed.length || trimmed.length > 100) continue;
            const lower = trimmed.toLowerCase();
            if (CROWD_WORDS.has(lower) || seen.has(lower)) continue;
            seen.add(lower);
            namedCharacters.push(trimmed);
        }
        if (namedCharacters.length > 30) fail("Too many named characters.");
    } else if (raw.namedCharacters != null) fail("Invalid named characters.");
    let unresolvedThreads = [];
    if (Array.isArray(raw.unresolvedThreads)) {
        for (const t of raw.unresolvedThreads) { if (typeof t === "string" && t.trim()) unresolvedThreads.push(t.trim()); }
        if (unresolvedThreads.length > 40) fail("Too many unresolved threads.");
    } else if (raw.unresolvedThreads != null) fail("Invalid unresolved threads.");
    let contradictions = [];
    if (Array.isArray(raw.contradictions)) {
        for (const c of raw.contradictions) {
            if (!c || typeof c !== "object" || Array.isArray(c)) continue;
            if (!Array.isArray(c.claimIds) || c.claimIds.length < 2 || c.claimIds.some(id => typeof id !== "string" || !expected.claimIds.includes(id))) continue;
            if (typeof c.description !== "string" || !c.description.trim() || c.description.length > 1000) continue;
            const supported = c.claimIds.some(id => { const claim = claims.get(id); return claim && claim.relation && claim.relation.type === "contradiction" && c.claimIds.includes(claim.relation.targetClaimId); });
            if (!supported) continue;
            contradictions.push({ claimIds: [...new Set(c.claimIds)], description: c.description.trim() });
        }
    } else if (raw.contradictions != null) fail("Invalid contradictions.");
    const ord = expected.sourceRanges.map(r => r.sourceOrdinal);
    const claimIds = [...expected.claimIds];
    const childIds = [...expected.childIds];
    const sourceRanges = expected.sourceRanges.map(normalizeRange);
    const chronology = { startOrdinal: Math.min(...ord), endOrdinal: Math.max(...ord) };
    const trusted = ["known", "host-message-id", "unique-host-name", "host-active-character"];
    const speakerAttribution = [];
    const seenSpeaker = new Set();
    for (const r of expected.sourceRanges) {
        if (!trusted.includes(r.sourceSpeakerStatus) || !r.sourceSpeakerId || !r.sourceSpeaker) continue;
        const skey = String(r.sourceSpeakerId) + "|" + rangeKey(r);
        if (seenSpeaker.has(skey)) continue;
        seenSpeaker.add(skey);
        const claim = [...claims.values()].find(c => expected.claimIds.includes(c.id) && (c.supportGroups || []).flat().some(rg => rangeKey(rg) === rangeKey(r)));
        if (claim) speakerAttribution.push({ claimId: claim.id, speakerId: r.sourceSpeakerId, speakerLabel: r.sourceSpeaker, sourceRange: { ...normalizeRange(r), sourceSpeakerStatus: r.sourceSpeakerStatus, sourceSpeaker: r.sourceSpeaker, sourceSpeakerId: r.sourceSpeakerId } });
    }
    const record = {
        id: expected.id, kind: expected.kind, parentId: null, childIds, claimIds, sourceRanges,
        summary, text: summary, chronology, unresolvedThreads, uncertainty: [], speakerAttribution,
        contradictions, dialogueReferences: [], sourceFingerprint: fingerprint,
        chatId: identity.chatId, branchId: identity.branchId, pipelineVersion: expected.pipelineVersion,
        modelVersion: MEMORY_MODEL_VERSION, schemaVersion: 1,
        origin: "model", groupingKey: expected.key, partIndex: expected.partIndex,
        title, location, namedCharacters, compressionWarning: false
    };
    record.contentHash = computeSummaryContentHash(record);
    return record;
}
export async function buildModelGeneratedHierarchy({ claims, identity, sourceFingerprint, profileAdapter, signal, previousSummaries = [], pipelineVersion = "r4b-hierarchy-1", forceRegenerate = false } = {}) {
    if (!identity?.valid || !Array.isArray(claims) || !profileAdapter?.requestHierarchy || typeof sourceFingerprint !== "string") return { status: "unavailable", summaries: [] };
    const accepted = new Map(claims.map(c => [c.id, c]));
    if (accepted.size !== claims.length) return { status: "invalid-response", summaries: [] };
    const groups = new Map();
    for (const c of claims) { const k = String(c.chapterKey || c.sceneKey || "unassigned").slice(0, 120); const a = groups.get(k) || []; a.push(c); groups.set(k, a); }
    const ordered = [...groups].sort((a, b) => Math.min(...a[1].map(c => c.firstSourceOrdinal)) - Math.min(...b[1].map(c => c.firstSourceOrdinal)) || a[0].localeCompare(b[0]));
    const summaries = [], chapters = [];
    const previousById = new Map((Array.isArray(previousSummaries) ? previousSummaries : []).map(item => [item.id, item]));
    const partition = (items, maxItems, maxChars, sizeOf) => {
        const out = [];
        let batch = [], size = 0;
        for (const item of items) {
            const n = sizeOf(item);
            if (batch.length && (batch.length >= maxItems || size + n > maxChars)) { out.push(batch); batch = []; size = 0; }
            if (n > maxChars) fail("A hierarchy input item exceeds the bounded request size.");
            batch.push(item); size += n;
        }
        if (batch.length) out.push(batch);
        return out;
    };
    const leanClaim = c => ({
        id: c.id, kind: c.kind, text: c.text, subject: c.subject, reportedSpeaker: c.reportedSpeaker,
        certainty: c.certainty, polarity: c.polarity, eventTime: c.eventTime, temporalQualifier: c.temporalQualifier,
        location: c.location, namedCharacters: c.namedCharacters, relation: c.relation
    });
    const childDigest = c => ({ id: c.id, title: c.title, summary: c.summary, location: c.location, namedCharacters: c.namedCharacters, unresolvedThreads: c.unresolvedThreads, chronology: c.chronology });
    async function make(kind, key, children, rows, partIndex) {
        const sourceRanges = rangesOf(rows);
        const storedRanges = sourceRanges.map(normalizeRange);
        const childIds = children.map(c => c.id);
        const id = "memory-summary:" + kind + ":" + await sha256Hex(JSON.stringify([identity.chatId, identity.branchId, key, childIds, rows.map(c => c.id), pipelineVersion]));
        const expected = { id, kind, childIds, claimIds: rows.map(c => c.id), sourceRanges, pipelineVersion, key, partIndex };
        const previous = previousById.get(id);
        if (!forceRegenerate && previous && previous.kind === kind && previous.chatId === identity.chatId && previous.branchId === identity.branchId &&
            previous.pipelineVersion === pipelineVersion &&
            JSON.stringify(previous.claimIds) === JSON.stringify(expected.claimIds) &&
            JSON.stringify(previous.childIds) === JSON.stringify(expected.childIds) &&
            JSON.stringify(previous.sourceRanges) === JSON.stringify(storedRanges) &&
            typeof previous.text === "string" && previous.text.length > 0 && previous.text.length <= 6000) {
            return { ...previous, sourceFingerprint, parentId: null, updatedAt: new Date().toISOString() };
        }
        let input;
        if (kind === "scene") {
            input = { schemaVersion: 1, kind, key, identity: { chatId: identity.chatId, branchId: identity.branchId }, sourceFingerprint,
                expectedClaimIds: expected.claimIds, expectedChildIds: childIds, claims: rows.map(leanClaim), sourceRanges: storedRanges };
        } else if (kind === "chapter") {
            const contradictionClaims = rows.filter(c => c.relation && (c.relation.type === "contradiction" || c.relation.type === "correction")).map(leanClaim);
            input = { schemaVersion: 1, kind, key, identity: { chatId: identity.chatId, branchId: identity.branchId }, sourceFingerprint,
                expectedClaimIds: expected.claimIds, expectedChildIds: childIds, children: children.map(childDigest), claims: contradictionClaims };
        } else {
            input = { schemaVersion: 1, kind, key, identity: { chatId: identity.chatId, branchId: identity.branchId }, sourceFingerprint,
                expectedClaimIds: expected.claimIds, expectedChildIds: childIds, children: children.map(childDigest) };
        }
        const response = await profileAdapter.requestHierarchy({ kind, input, identity, sourceFingerprint, signal });
        if (response?.status !== "success") throw Object.assign(new Error("Hierarchy provider failed for " + kind + ": " + String(response?.status || "missing-status") + (response?.error ? ": " + response.error : "")), { code: response?.status || "provider-error" });
        const validated = validateGeneratedHierarchyRecord(response.record, expected, identity, accepted, new Map(children.map(c => [c.id, c])), sourceFingerprint);
        let final = validated;
        let compressionWarning = false;
        if (kind !== "scene" && children.length >= 2) {
            const childChars = children.reduce((sum, c) => sum + (c.text || c.summary || "").length, 0);
            const maxTarget = Math.max(400, Math.floor(childChars * 0.7));
            if (validated.summary.length >= childChars) {
                const retryResponse = await profileAdapter.requestHierarchy({ kind, input: { ...input, condenseTargetChars: maxTarget }, identity, sourceFingerprint, signal, condenseTargetChars: maxTarget });
                if (retryResponse?.status === "success") {
                    const retryValidated = validateGeneratedHierarchyRecord(retryResponse.record, expected, identity, accepted, new Map(children.map(c => [c.id, c])), sourceFingerprint);
                    if (retryValidated.summary.length < validated.summary.length) {
                        final = retryValidated;
                    } else {
                        compressionWarning = true;
                    }
                } else {
                    compressionWarning = true;
                }
            }
        }
        const record = {
            ...final,
            revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), boundaryStatus: "model-proposed",
            compressionWarning: kind !== "scene" && children.length >= 2 ? compressionWarning : false
        };
        return record;
    }
    try {
        const sceneGroups = new Map();
        for (const claim of claims) {
            const key = String(claim.sceneKey || claim.chapterKey || "unassigned").slice(0, 120);
            const rows = sceneGroups.get(key) || [];
            rows.push(claim);
            sceneGroups.set(key, rows);
        }
        const scenes = [];
        for (const [key, rows] of [...sceneGroups].sort((a, b) => Math.min(...a[1].map(x => x.firstSourceOrdinal)) - Math.min(...b[1].map(x => x.firstSourceOrdinal)) || a[0].localeCompare(b[0]))) {
            rows.sort((a, b) => a.firstSourceOrdinal - b.firstSourceOrdinal || a.firstSourceOffset - b.firstSourceOffset || a.id.localeCompare(b.id));
            // Exclude static-profile claims from episodic scene prose. A scene made
            // solely of static profile claims emits no episodic Scene summary;
            // those claims remain in the Facts/Claims layer (nothing is deleted).
            const episodicRows = rows.filter(c => c.isStaticProfile !== true);
            if (!episodicRows.length) continue;
            const parts = partition(episodicRows, 40, 24000, c => JSON.stringify(c).length);
            for (let i = 0; i < parts.length; i++) {
                const c = await make("scene", key + (parts.length > 1 ? ":part:" + i : ""), [], parts[i], i);
                scenes.push(c); summaries.push(c);
            }
        }
        const chapterGroups = new Map();
        for (const scene of scenes) {
            const first = accepted.get(scene.claimIds[0]);
            const key = String(first?.chapterKey || first?.sceneKey || scene.id).slice(0, 120);
            const rows = chapterGroups.get(key) || [];
            rows.push(scene);
            chapterGroups.set(key, rows);
        }
        for (const [key, children] of [...chapterGroups].sort((a, b) => Math.min(...a[1].map(x => x.chronology.startOrdinal)) - Math.min(...b[1].map(x => x.chronology.startOrdinal)) || a[0].localeCompare(b[0]))) {
            const parts = partition(children, 8, 200000, c => JSON.stringify(c).length);
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                const ids = [...new Set(part.flatMap(c => c.claimIds))];
                const c = await make("chapter", key + (parts.length > 1 ? ":part:" + i : ""), part, ids.map(id => accepted.get(id)), i);
                for (const child of part) child.parentId = c.id;
                chapters.push(c); summaries.push(c);
            }
        }
        const arcGroups = new Map();
        for (const c of chapters) {
            const rows = c.claimIds.map(id => accepted.get(id));
            const keys = [...new Set(rows.map(x => x?.arcKey).filter(x => typeof x === "string" && x))];
            if (keys.length !== 1 || rows.some(x => x?.arcKey !== keys[0])) continue;
            const key = keys[0].slice(0, 120);
            const a = arcGroups.get(key) || [];
            a.push(c);
            arcGroups.set(key, a);
        }
        const arcs = [];
        for (const [key, children] of [...arcGroups].sort((a, b) => Math.min(...a[1].map(x => x.chronology.startOrdinal)) - Math.min(...b[1].map(x => x.chronology.startOrdinal)) || a[0].localeCompare(b[0]))) {
            const parts = partition(children, 8, 200000, c => JSON.stringify(c).length);
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                const ids = [...new Set(part.flatMap(c => c.claimIds))];
                const a = await make("arc", key + (parts.length > 1 ? ":part:" + i : ""), part, ids.map(id => accepted.get(id)), i);
                for (const c of part) c.parentId = a.id;
                arcs.push(a); summaries.push(a);
            }
        }
        const volumes = new Map();
        for (const a of arcs) {
            const rows = a.claimIds.map(id => accepted.get(id));
            const keys = [...new Set(rows.map(x => x?.volumeKey).filter(x => typeof x === "string" && x))];
            if (keys.length !== 1 || rows.some(x => x?.volumeKey !== keys[0])) continue;
            const key = keys[0].slice(0, 120);
            const v = volumes.get(key) || [];
            v.push(a);
            volumes.set(key, v);
        }
        for (const [key, children] of [...volumes].sort((a, b) => Math.min(...a[1].map(x => x.chronology.startOrdinal)) - Math.min(...b[1].map(x => x.chronology.startOrdinal)) || a[0].localeCompare(b[0]))) {
            const parts = partition(children, 8, 200000, c => JSON.stringify(c).length);
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                const ids = [...new Set(part.flatMap(c => c.claimIds))];
                const v = await make("volume", key + (parts.length > 1 ? ":part:" + i : ""), part, ids.map(id => accepted.get(id)), i);
                for (const c of part) c.parentId = v.id;
                summaries.push(v);
            }
        }
        for (const s of summaries) {
            s.contentHash = JSON.stringify({ text: s.text, sourceRanges: s.sourceRanges, parentId: s.parentId || null });
            if (previousById.has(s.id)) {
                const old = previousById.get(s.id);
                s.revision = (old.revision || 1) + (old.contentHash === s.contentHash && old.parentId === s.parentId ? 0 : 1);
                s.createdAt = old.createdAt || s.createdAt;
            }
        }
        return { status: "success", summaries };
    } catch (error) {
        console.warn("[FictionLab] Hierarchy generation rejected", error?.message || error?.code || "unknown");
        return { status: signal?.aborted ? "cancelled" : error?.code || "invalid-response", summaries: [], error: error?.message || error?.code || "unknown" };
    }
}
