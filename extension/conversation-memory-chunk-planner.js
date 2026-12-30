const PLANNER_VERSION = "r4b-structured-planner-v2";
const DEFAULT_MAX_PROMPT_CHARACTERS = 60000;
const PROMPT_PREFIX = "Extract structured, durable conversation memories from the supplied source ranges. Return JSON only.\n" +
    "Each claim must use kind fact|event|decision|promise|relationship|goal|unresolved_thread; text; subject (string or null); certainty explicit|reported|inferred|uncertain; polarity affirmative|negative|mixed|unknown; eventTime and temporalQualifier (string or null); stable sceneKey and chapterKey; relation {type:none|correction|contradiction|update,targetClaimId:string|null}; and supportGroups.\n" +
    "Each evidence ref must contain messageId, sourceHash, chatId, branchId, evidenceQuote, start and end. start/end are absolute UTF-16 offsets in the original message, and evidenceQuote must equal message.text.slice(start,end). Cite only text wholly inside the supplied ownedStart/ownedEnd.\n" +
    "Use priorClaims only to identify explicit corrections, contradictions or updates; targetClaimId must be one of their IDs. Preserve opposing claims, uncertainty, chronology and user corrections. Speaker attribution is derived from source messages. Use stable sceneKey/chapterKey values consistently.\n";
const PROMPT_SUFFIX = "\nDo not output summaries or source text outside the claims array. An empty claims array is valid.";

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
    const role = source.role ?? "";
    const speaker = source.speaker ?? "";
    return '{"messageId":'.length + jsonStringLength(source.messageId) +
        ',"sourceHash":'.length + jsonStringLength(source.sourceHash) +
        ',"chatId":'.length + jsonStringLength(source.chatId) +
        ',"branchId":'.length + jsonStringLength(source.branchId) +
        ',"role":'.length + jsonStringLength(role) +
        ',"speaker":'.length + jsonStringLength(speaker) +
        ',"text":'.length + jsonStringLength(source.text, range.start, range.end) +
        ',"ownedStart":'.length + String(range.start).length +
        ',"ownedEnd":'.length + String(range.end).length + 1;
}

// Measures the exact serialized prompt size. It scans source text in place and
// never creates candidate slices, escaped strings, or oversized prompt objects.
function serializedPromptLength(ranges, sourcesById, identity, fingerprint, priorClaimsJson) {
    let length = PROMPT_PREFIX.length +
        '{"identity":{"chatId":'.length + jsonStringLength(identity.chatId) +
        ',"branchId":'.length + jsonStringLength(identity.branchId) +
        '},"sourceFingerprint":'.length + jsonStringLength(fingerprint) +
        ',"priorClaims":'.length + priorClaimsJson.length +
        ',"sources":['.length + ']}'.length + PROMPT_SUFFIX.length;
    for (let i = 0; i < ranges.length; i++) {
        const range = ranges[i];
        const source = sourcesById.get(range.messageId);
        if (!source) return Number.POSITIVE_INFINITY;
        if (i) length++; // comma between source records
        length += rangePromptLength(range, source);
        if (length > Number.MAX_SAFE_INTEGER) return Number.POSITIVE_INFINITY;
    }
    return length;
}

// Finds the largest Unicode-safe end offset in one pass, without candidate strings.
function largestFittingEnd(source, start, maxPromptCharacters, sourcesById, identity, fingerprint, priorClaimsJson) {
    const emptyRange = { messageId: source.messageId, sourceHash: source.sourceHash,
        chatId: source.chatId, branchId: source.branchId, start, end: start };
    const baseLength = serializedPromptLength([emptyRange], sourcesById, identity, fingerprint, priorClaimsJson);
    // Reserve the maximum possible digit width for ownedEnd; its final value can
    // have more digits than the empty-range placeholder used for the base length.
    const endDigitAllowance = Math.max(0, String(source.text.length).length - String(start).length);
    const available = maxPromptCharacters - baseLength - endDigitAllowance;
    let used = 0;
    let end = start;
    while (end < source.text.length) {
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

function promptFor(ranges, sources, identity, fingerprint, priorClaims) {
    const byId = new Map(sources.map(source => [source.messageId, source]));
    const records = ranges.map(range => {
        const source = byId.get(range.messageId);
        return { messageId: source.messageId, sourceHash: source.sourceHash, chatId: source.chatId,
            branchId: source.branchId, role: source.role ?? "", speaker: source.speaker ?? "",
            text: source.text.slice(range.start, range.end), ownedStart: range.start, ownedEnd: range.end };
    });
    return PROMPT_PREFIX + JSON.stringify({ identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: fingerprint, priorClaims, sources: records }) + PROMPT_SUFFIX;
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
    if (!Number.isSafeInteger(maxPromptCharacters) || maxPromptCharacters < PROMPT_PREFIX.length + PROMPT_SUFFIX.length + 2) {
        fail("invalid-limit", "Prompt character limit is invalid.");
    }
    const plannerVersion = options.plannerVersion ?? PLANNER_VERSION;
    if (typeof plannerVersion !== "string" || !plannerVersion) fail("invalid-version", "Planner version is required.");
    const priorInput = Array.isArray(options.priorClaims) ? options.priorClaims : [];
    const priorClaims = priorInput.slice(-80).map(claim => ({
        id: String(claim.id || "").slice(0, 160), kind: String(claim.kind || "fact").slice(0, 40),
        text: String(claim.text || "").slice(0, 500), sceneKey: String(claim.sceneKey || "").slice(0, 120),
        chapterKey: String(claim.chapterKey || "").slice(0, 120)
    })).filter(claim => claim.id && claim.text);
    const priorClaimsJson = JSON.stringify(priorClaims);
    const priorClaimsHash = await sha256(canonical(priorClaims));
    const sourcesById = new Map(sources.map(source => [source.messageId, source]));
    const chunks = [];
    let owned = [];
    const fits = ranges => serializedPromptLength(ranges, sourcesById, identity, sourceFingerprint, priorClaimsJson) <= maxPromptCharacters;
    const flush = () => { if (owned.length) { chunks.push(owned); owned = []; } };
    for (const source of sources) {
        if (!source.text.length) continue;
        let offset = 0;
        while (offset < source.text.length) {
            const whole = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: source.chatId,
                branchId: source.branchId, start: offset, end: source.text.length };
            if (fits([...owned, whole])) { owned.push(whole); offset = source.text.length; continue; }
            if (owned.length) { flush(); continue; }
            const end = largestFittingEnd(source, offset, maxPromptCharacters, sourcesById, identity, sourceFingerprint, priorClaimsJson);
            if (end <= offset) fail("message-too-large", "A single Unicode code point cannot fit within the serialized prompt bound.");
            owned.push({ ...whole, end });
            offset = end;
            flush();
        }
    }
    flush();
    const manifestChunks = [];
    const plannedChunks = [];
    for (let ordinal = 0; ordinal < chunks.length; ordinal++) {
        const ownedRanges = chunks[ordinal].map(range => ({ ...range }));
        const prompt = promptFor(ownedRanges, sources, identity, sourceFingerprint, priorClaims);
        if (prompt.length > maxPromptCharacters) fail("planner-size-invariant", "Final serialized prompt exceeded the configured bound.");
        const chunkDigest = await sha256(canonical({ plannerVersion, ordinal, ownedRanges }));
        const chunkId = "cmc-" + String(ordinal).padStart(6, "0") + "-" + chunkDigest.slice(0, 16);
        manifestChunks.push({ chunkId, ordinal, ownedRanges, contextRanges: [], promptCharacters: prompt.length });
        plannedChunks.push({ chunkId, ordinal, prompt, ownedRanges, contextRanges: [] });
    }
    const manifestBody = { plannerVersion, limits: { maxPromptCharacters }, priorClaimsHash, identity: {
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

        // Walk the manifest's original source order and the actual chunk/range order
        // together. Sorting coverage would conceal reordered but complete partitions.
        let sourceIndex = 0;
        let cursor = 0;
        const advanceEmptySources = () => {
            while (sourceIndex < manifest.sources.length && manifest.sources[sourceIndex].length === 0) {
                sourceIndex++;
                cursor = 0;
            }
        };
        advanceEmptySources();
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
                advanceEmptySources();
                const source = manifest.sources[sourceIndex];
                if (!source || range.messageId !== source.messageId ||
                    source.sourceHash !== range.sourceHash || source.chatId !== range.chatId ||
                    source.branchId !== range.branchId || !Number.isSafeInteger(range.start) ||
                    !Number.isSafeInteger(range.end) || range.start !== cursor ||
                    range.end <= range.start || range.end > source.length) return false;
                cursor = range.end;
                if (cursor === source.length) {
                    sourceIndex++;
                    cursor = 0;
                    advanceEmptySources();
                }
            }
        }
        advanceEmptySources();
        return sourceIndex === manifest.sources.length && cursor === 0;
    } catch {
        return false;
    }
}
