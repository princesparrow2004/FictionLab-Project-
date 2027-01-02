const PLANNER_VERSION = "r4b-structured-planner-v6";
const DEFAULT_MAX_PROMPT_CHARACTERS = 12000;
const PROMPT_PREFIX = "Extract narrative events, actions, dialogue, decisions, promises, relationships, goals, discoveries, corrections and unresolved threads. Return claims:[] only if no eligible narrative information exists. Detect scene changes (place, time, cast, situation); use stable sceneKey/chapterKey. Preserve speech and beliefs through natural attribution, never unverified/source-attested/rumour labels. Each claim needs a short verbatim evidenceQuote (1-2 sentences max, never a whole message). Do not extract static character-sheet/persona bios unless newly discovered, changed or acted upon. Identify messageId; do not calculate or return character offsets. Never invent facts. Return JSON only.\n";
const PROMPT_SUFFIX = "\nOnly cite verbatim evidence wholly inside an owned range.";
const STRUCTURED_SCHEMA = "claims:{id,kind,text,subject,certainty,polarity,eventTime,temporalQualifier,sceneKey,chapterKey,relation:{type,targetClaimId},supportGroups:[[{messageId,sourceHash,chatId,branchId,evidenceQuote}]]}; kinds=fact,event,decision,promise,relationship,goal,unresolved_thread; certainty=explicit,reported,inferred,uncertain; polarity=affirmative,negative,mixed,unknown; identity and speaker attribution are host-derived; preserve chronology, uncertainty, corrections and conflicts.";
const COMPACT_STRUCTURED_SCHEMA = "claims(id,kind,text,subject,certainty,polarity,sceneKey,chapterKey,relation,supportGroups); refs(messageId,sourceHash,evidenceQuote); kinds=fact,event,decision,promise,relationship,goal,unresolved_thread; host derives absolute UTF-16 offsets from exact source evidence.";

function fail(code, message) { throw Object.assign(new Error(message), { code }); }

function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
    return JSON.stringify(value);
}
async function sha256(value) {
    if (!globalThis.crypto?.subtle) fail("crypto-unavailable", "Web Crypto SHA-256 is required.");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// Exact JSON.stringify string length without creating an escaped copy or substring.
function jsonStringLength(text, start = 0, end = text.length) {
    let length = 2; // opening and closing quotes
    for (let i = start; i < end; i++) {
        const unit = text.charCodeAt(i);
        if (unit === 0x22 || unit === 0x5C || unit === 0x08 || unit === 0x0C ||
            unit === 0x0A || unit === 0x0D || unit === 0x09) {
            length += 2;
        } else if (unit < 0x20) {
            length += 6;
        } else if (unit >= 0xD800 && unit <= 0xDBFF) {
            const next = i + 1 < end ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xDC00 && next <= 0xDFFF) {
                length += 2; // JSON emits both UTF-16 code units of a valid pair
                i++;
            } else {
                length += 6; // JSON.stringify escapes an unpaired high surrogate
            }
        } else if (unit >= 0xDC00 && unit <= 0xDFFF) {
            length += 6; // JSON.stringify escapes an unpaired low surrogate
        } else {
            length++;
        }
    }
    return length;
}

function rangePromptLength(range, source) {
    return '{"messageId":'.length + jsonStringLength(source.messageId) +
        ',"sourceHash":'.length + jsonStringLength(source.sourceHash) +
        ',"text":'.length + jsonStringLength(source.text, range.start, range.end) +
        ',"ownedStart":'.length + String(range.start).length +
        ',"ownedEnd":'.length + String(range.end).length + 1;
}

// Measures the exact serialized prompt size. It scans source text in place and
// never creates candidate slices, escaped strings, or oversized prompt objects.
function serializedPromptLength(ranges, sourcesById, identity, fingerprint, priorClaimsJson, schema, extraSuffixCharacters = 0) {
    let length = PROMPT_PREFIX.length +
        '{"identity":{"chatId":'.length + jsonStringLength(identity.chatId) +
        ',"branchId":'.length + jsonStringLength(identity.branchId) +
        '},"priorClaims":'.length + priorClaimsJson.length +
        ',"schema":'.length + jsonStringLength(schema) +
        ',"sources":['.length + ']}'.length + PROMPT_SUFFIX.length +
        extraSuffixCharacters;
    for (let i = 0; i < ranges.length; i++) {
        const range = ranges[i];
        const source = sourcesById.get(range.messageId);
        if (!source) return Number.POSITIVE_INFINITY;
        if (i) length++;
        length += rangePromptLength(range, source);
        if (length > Number.MAX_SAFE_INTEGER) return Number.POSITIVE_INFINITY;
    }
    return length;
}

// Finds the largest Unicode-safe end offset in one pass, without candidate strings.
function largestFittingEnd(source, start, maxPromptCharacters, sourcesById, identity, fingerprint, priorClaimsJson, schema, extraSuffixCharacters = 0, maxEnd = source.text.length) {
    const emptyRange = { messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId, start, end: start };
    const baseLength = serializedPromptLength([emptyRange], sourcesById, identity, fingerprint, priorClaimsJson, schema, extraSuffixCharacters);
    // Reserve the maximum possible digit width for ownedEnd; its final value can
    // have more digits than the empty-range placeholder used for the base length.
    const endDigitAllowance = Math.max(0, String(maxEnd).length - String(start).length);
    const available = maxPromptCharacters - baseLength - endDigitAllowance;
    let used = 0;
    let end = start;
    while (end < maxEnd) {
        const unit = source.text.charCodeAt(end);
        let cost = 1;
        let width = 1;
        if (unit === 0x22 || unit === 0x5C || unit === 0x08 || unit === 0x0C ||
            unit === 0x0A || unit === 0x0D || unit === 0x09) {
            cost = 2;
        } else if (unit < 0x20) {
            cost = 6;
        } else if (unit >= 0xD800 && unit <= 0xDBFF) {
            cost = 2;
            width = 2;
        }
        if (used + cost > available) break;
        used += cost;
        end += width;
    }
    return end;
}

function promptFor(ranges, sources, identity, fingerprint, priorClaims, schema) {
    const byId = new Map(sources.map(source => [source.messageId, source]));
    const records = ranges.map(range => {
        const source = byId.get(range.messageId);
        return { messageId: source.messageId, sourceHash: source.sourceHash,
            text: source.text.slice(range.start, range.end), ownedStart: range.start, ownedEnd: range.end };
    });
    return PROMPT_PREFIX + JSON.stringify({ identity: { chatId: identity.chatId, branchId: identity.branchId },
        priorClaims, schema, sources: records }) + PROMPT_SUFFIX;
}
function validateSources(sources, identity) {
    if (!Array.isArray(sources)) fail("invalid-sources", "Sources must be an array.");
    const ids = new Set();
    for (const source of sources) {
        if (!source || typeof source.messageId !== "string" || !source.messageId ||
            typeof source.sourceHash !== "string" || !source.sourceHash || typeof source.text !== "string" ||
            typeof source.chatId !== "string" || typeof source.branchId !== "string" ||
            (source.role != null && typeof source.role !== "string") ||
            (source.speaker != null && typeof source.speaker !== "string") || ids.has(source.messageId)) {
            fail("invalid-source", "Every source requires unique identity, hash, and string text.");
        }
        if (identity && (source.chatId !== identity.chatId || source.branchId !== identity.branchId)) {
            fail("source-identity-mismatch", "Source chat/branch identity differs from generation identity.");
        }
        ids.add(source.messageId);
        for (let i = 0; i < source.text.length; i++) {
            const unit = source.text.charCodeAt(i);
            if (unit >= 0xD800 && unit <= 0xDBFF) {
                const next = source.text.charCodeAt(i + 1);
                if (!(next >= 0xDC00 && next <= 0xDFFF)) fail("invalid-unicode", "Source contains an unpaired UTF-16 surrogate.");
                i++;
            } else if (unit >= 0xDC00 && unit <= 0xDFFF) {
                fail("invalid-unicode", "Source contains an unpaired UTF-16 surrogate.");
            }
        }
    }
}
export async function planConversationMemoryChunks(sources, identity, sourceFingerprint, options = {}) {
    if (!identity || typeof identity.chatId !== "string" || !identity.chatId ||
        typeof identity.branchId !== "string" || !identity.branchId ||
        typeof sourceFingerprint !== "string" || !sourceFingerprint) fail("invalid-identity", "Chat identity and source fingerprint are required.");
    validateSources(sources, identity);
    const maxPromptCharacters = options.maxPromptCharacters ?? DEFAULT_MAX_PROMPT_CHARACTERS;
    if (!Number.isSafeInteger(maxPromptCharacters) || maxPromptCharacters < 100) {
        fail("invalid-limit", "Prompt character limit is invalid.");
    }
    const plannerVersion = options.plannerVersion ?? PLANNER_VERSION;
    if (typeof plannerVersion !== "string" || !plannerVersion) fail("invalid-version", "Planner version is required.");
    const extraSuffixCharacters = options.extraSuffixCharacters ?? 0;
    if (!Number.isSafeInteger(extraSuffixCharacters) || extraSuffixCharacters < 0) {
        fail("invalid-limit", "Extra suffix characters is invalid.");
    }
    const ignoreReusedRanges = options.ignoreReusedRanges === true;
    const priorInput = Array.isArray(options.priorClaims) ? options.priorClaims : [];
    let priorClaims = priorInput.slice(-80).map(claim => ({
        id: String(claim.id || "").slice(0, 160), kind: String(claim.kind || "fact").slice(0, 40),
        text: String(claim.text || "").slice(0, 500), sceneKey: String(claim.sceneKey || "").slice(0, 120),
        chapterKey: String(claim.chapterKey || "").slice(0, 120)
    })).filter(claim => claim.id && claim.text);
    const schema = maxPromptCharacters <= 1200 ? COMPACT_STRUCTURED_SCHEMA : STRUCTURED_SCHEMA;
    const schemaHash = await sha256(schema);
    // Cap serialized prior claims to a safe fraction of the prompt budget so chats
    // with many retained claims cannot permanently exceed the limit. Oldest claims
    // are trimmed first; priorClaimsJson and priorClaimsHash always reflect the
    // exact trimmed priorClaims embedded in every chunk prompt.
    const priorClaimsBudget = Math.floor(maxPromptCharacters / 2);
    let priorClaimsJson = JSON.stringify(priorClaims);
    while (priorClaims.length > 0 && priorClaimsJson.length > priorClaimsBudget) {
        priorClaims.shift();
        priorClaimsJson = JSON.stringify(priorClaims);
    }
    const priorClaimsHash = await sha256(canonical(priorClaims));
    // Source text is already canonicalized and hashed at transcript capture.
    // Never sanitize a second time here: owned offsets and evidence hashes refer
    // to this exact canonical snapshot.
    const sourcesById = new Map(sources.map(source => [source.messageId, source]));
    const originalSourcesById = new Map(sources.map(source => [source.messageId, source]));
    const chunks = [];
    let owned = [];
    const fits = ranges => serializedPromptLength(ranges, sourcesById, identity, sourceFingerprint, priorClaimsJson, schema, extraSuffixCharacters) <= maxPromptCharacters;
    const flush = () => { if (owned.length) { chunks.push(owned); owned = []; } };
    const reusable = [];
    const reusedBySource = new Map();
    for (const candidate of Array.isArray(options.reusedRanges) && !ignoreReusedRanges ? options.reusedRanges : []) {
        const source = sourcesById.get(candidate?.messageId);
        if (!source || candidate.sourceHash !== source.sourceHash || candidate.chatId !== identity.chatId ||
            candidate.branchId !== identity.branchId || candidate.schemaHash !== schemaHash ||
            candidate.plannerVersion !== plannerVersion || !Number.isSafeInteger(candidate.start) ||
            !Number.isSafeInteger(candidate.end) || candidate.start < 0 || candidate.end <= candidate.start ||
            candidate.end > source.text.length) continue;
        const range = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: identity.chatId,
            branchId: identity.branchId, start: candidate.start, end: candidate.end };
        reusable.push(range);
        const list = reusedBySource.get(source.messageId) || [];
        list.push(range);
        reusedBySource.set(source.messageId, list);
    }
    for (const list of reusedBySource.values()) {
        list.sort((a, b) => a.start - b.start || a.end - b.end);
        for (let i = 1; i < list.length; i++) if (list[i].start < list[i - 1].end) {
            fail("overlapping-reused-ranges", "Previously extracted source ranges overlap.");
        }
    }
    for (const source of sources) {
        const promptSource = source;
        if (!source.text.length) continue;
        const skip = reusedBySource.get(source.messageId) || [];
        let offset = 0, skipIndex = 0;
        while (offset < source.text.length) {
            const reusableRange = skip[skipIndex];
            if (reusableRange && reusableRange.start === offset) {
                offset = reusableRange.end;
                skipIndex++;
                continue;
            }
            const segmentEnd = reusableRange ? reusableRange.start : source.text.length;
            if (segmentEnd <= offset) fail("invalid-reused-ranges", "Reusable source coverage is not ordered.");
            const whole = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: source.chatId,
                branchId: source.branchId, start: offset, end: segmentEnd };
            if (fits([...owned, whole])) { owned.push(whole); offset = segmentEnd; continue; }
            if (owned.length) { flush(); continue; }
            const end = largestFittingEnd(source, offset, maxPromptCharacters, sourcesById, identity,
                sourceFingerprint, priorClaimsJson, schema, extraSuffixCharacters, segmentEnd);
            if (end <= offset) fail("message-too-large", "A single Unicode code point cannot fit within the serialized prompt bound.");
            owned.push({ ...whole, end });
            offset = end;
            flush();
        }
    }
    flush();
    reusable.sort((a, b) => sources.findIndex(item => item.messageId === a.messageId) -
        sources.findIndex(item => item.messageId === b.messageId) || a.start - b.start);
    const manifestChunks = [];
    const plannedChunks = [];
    for (let ordinal = 0; ordinal < chunks.length; ordinal++) {
        const ownedRanges = chunks[ordinal].map(range => ({ ...range }));
        const prompt = promptFor(ownedRanges, sources, identity, sourceFingerprint, priorClaims, schema);
        if (prompt.length > maxPromptCharacters) fail("planner-size-invariant", "Final serialized prompt exceeded the configured bound.");
        const chunkDigest = await sha256(canonical({ plannerVersion, ordinal, ownedRanges }));
        const chunkId = "cmc-" + String(ordinal).padStart(6, "0") + "-" + chunkDigest.slice(0, 16);
        manifestChunks.push({ chunkId, ordinal, ownedRanges, contextRanges: [], promptCharacters: prompt.length });
        plannedChunks.push({ chunkId, ordinal, prompt, ownedRanges, contextRanges: [] });
    }
    const manifestBody = { plannerVersion, limits: { maxPromptCharacters }, priorClaimsHash, schemaHash, reusedRanges: reusable, identity: {
        chatId: identity.chatId, branchId: identity.branchId }, sourceFingerprint,
        sources: sources.map(source => ({ messageId: source.messageId, sourceHash: source.sourceHash,
            chatId: source.chatId, branchId: source.branchId, length: source.text.length })),
        expectedChunkCount: manifestChunks.length, chunks: manifestChunks };
    const manifestHash = await sha256(canonical(manifestBody));
    return { manifest: { ...manifestBody, manifestHash }, chunks: plannedChunks };
}
export async function validateConversationMemoryManifest(manifest) {
    try {
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
            typeof manifest.plannerVersion !== "string" || !manifest.plannerVersion ||
            typeof manifest.sourceFingerprint !== "string" || !manifest.sourceFingerprint ||
            (manifest.priorClaimsHash !== undefined && !/^[a-f0-9]{64}$/.test(manifest.priorClaimsHash)) ||
            (manifest.schemaHash !== undefined && !/^[a-f0-9]{64}$/.test(manifest.schemaHash)) ||
            !manifest.identity || typeof manifest.identity.chatId !== "string" || !manifest.identity.chatId ||
            typeof manifest.identity.branchId !== "string" || !manifest.identity.branchId ||
            !manifest.limits || !Number.isSafeInteger(manifest.limits.maxPromptCharacters) ||
            manifest.limits.maxPromptCharacters < PROMPT_PREFIX.length + PROMPT_SUFFIX.length + 2 ||
            !Array.isArray(manifest.sources) || !Array.isArray(manifest.chunks) ||
            !Number.isSafeInteger(manifest.expectedChunkCount) || manifest.expectedChunkCount !== manifest.chunks.length ||
            typeof manifest.manifestHash !== "string" || !/^[a-f0-9]{64}$/.test(manifest.manifestHash)) return false;
        const ids = new Set();
        for (const source of manifest.sources) {
            if (!source || typeof source.messageId !== "string" || !source.messageId || ids.has(source.messageId) ||
                typeof source.sourceHash !== "string" || !source.sourceHash ||
                source.chatId !== manifest.identity.chatId || source.branchId !== manifest.identity.branchId ||
                !Number.isSafeInteger(source.length) || source.length < 0) return false;
            ids.add(source.messageId);
        }
        const { manifestHash, ...body } = manifest;
        if (await sha256(canonical(body)) !== manifestHash) return false;

        const reusedRanges = manifest.reusedRanges === undefined ? [] : manifest.reusedRanges;
        if (!Array.isArray(reusedRanges)) return false;
        const allCoverage = [], ownedSequence = [];
        for (let i = 0; i < manifest.chunks.length; i++) {
            const chunk = manifest.chunks[i];
            if (!chunk || chunk.ordinal !== i || typeof chunk.chunkId !== "string" ||
                !Array.isArray(chunk.ownedRanges) || !chunk.ownedRanges.length ||
                !Array.isArray(chunk.contextRanges) || chunk.contextRanges.length ||
                !Number.isSafeInteger(chunk.promptCharacters) ||
                chunk.promptCharacters < PROMPT_PREFIX.length + PROMPT_SUFFIX.length + 2 ||
                chunk.promptCharacters > manifest.limits.maxPromptCharacters) return false;
            const expectedDigest = await sha256(canonical({ plannerVersion: manifest.plannerVersion,
                ordinal: chunk.ordinal, ownedRanges: chunk.ownedRanges }));
            const expectedId = "cmc-" + String(chunk.ordinal).padStart(6, "0") + "-" + expectedDigest.slice(0, 16);
            if (chunk.chunkId !== expectedId) return false;
            for (const range of chunk.ownedRanges) {
                allCoverage.push({ ...range, reused: false });
                ownedSequence.push({ messageId: range.messageId, start: range.start, end: range.end });
            }
        }
        for (const range of reusedRanges) {
            if (!range || typeof range.messageId !== "string" || !range.messageId ||
                typeof range.sourceHash !== "string" || !range.sourceHash ||
                range.chatId !== manifest.identity.chatId || range.branchId !== manifest.identity.branchId ||
                !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
                range.start < 0 || range.end <= range.start) return false;
            allCoverage.push({ ...range, reused: true });
        }
        const sourceOrder = new Map(manifest.sources.map((source, index) => [source.messageId, index]));
        if (allCoverage.some(range => !sourceOrder.has(range.messageId))) return false;
        allCoverage.sort((a, b) => sourceOrder.get(a.messageId) - sourceOrder.get(b.messageId) ||
            a.start - b.start || a.end - b.end);
        const orderedOwned = allCoverage.filter(range => !range.reused).map(range => ({
            messageId: range.messageId, start: range.start, end: range.end
        }));
        if (JSON.stringify(ownedSequence) !== JSON.stringify(orderedOwned)) return false;
        let currentSource = 0, cursor = 0;
        const advanceEmpty = () => {
            while (currentSource < manifest.sources.length && manifest.sources[currentSource].length === 0) {
                currentSource++;
                cursor = 0;
            }
        };
        advanceEmpty();
        for (const range of allCoverage) {
            advanceEmpty();
            const source = manifest.sources[currentSource];
            if (!source || source.messageId !== range.messageId || source.sourceHash !== range.sourceHash ||
                source.chatId !== range.chatId || source.branchId !== range.branchId ||
                range.start !== cursor || range.end > source.length) return false;
            cursor = range.end;
            if (cursor === source.length) {
                currentSource++;
                cursor = 0;
                advanceEmpty();
            }
        }
        advanceEmpty();
        return currentSource === manifest.sources.length && cursor === 0;
    } catch {
        return false;
    }
}
