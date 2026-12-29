const PLANNER_VERSION = "r4b-chunk-planner-v1";
const DEFAULT_MAX_PROMPT_CHARACTERS = 60000;
const PROMPT_PREFIX = "Extract evidence-grounded memory claims from these owned source ranges. Return JSON only.\n";
const PROMPT_SUFFIX = "\nOnly cite verbatim evidence wholly inside an owned range.";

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
function safeEnd(text, start, candidate) {
    let end = Math.min(candidate, text.length);
    if (end > start && end < text.length) {
        const unit = text.charCodeAt(end);
        if (unit >= 0xDC00 && unit <= 0xDFFF) end--;
    }
    return end;
}
function promptFor(ranges, sources, identity, fingerprint) {
    const byId = new Map(sources.map(source => [source.messageId, source]));
    const records = ranges.map(range => {
        const source = byId.get(range.messageId);
        return { messageId: source.messageId, sourceHash: source.sourceHash, chatId: source.chatId,
            branchId: source.branchId, role: source.role ?? "", speaker: source.speaker ?? "",
            text: source.text.slice(range.start, range.end), ownedStart: range.start, ownedEnd: range.end };
    });
    return PROMPT_PREFIX + JSON.stringify({ identity: { chatId: identity.chatId, branchId: identity.branchId },
        sourceFingerprint: fingerprint, sources: records }) + PROMPT_SUFFIX;
}
function validateSources(sources, identity) {
    if (!Array.isArray(sources)) fail("invalid-sources", "Sources must be an array.");
    const ids = new Set();
    for (const source of sources) {
        if (!source || typeof source.messageId !== "string" || !source.messageId ||
            typeof source.sourceHash !== "string" || !source.sourceHash || typeof source.text !== "string" ||
            typeof source.chatId !== "string" || typeof source.branchId !== "string" || ids.has(source.messageId)) {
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
    const chunks = [];
    let owned = [];
    const fits = ranges => promptFor(ranges, sources, identity, sourceFingerprint).length <= maxPromptCharacters;
    const flush = () => { if (owned.length) { chunks.push(owned); owned = []; } };
    for (const source of sources) {
        if (!source.text.length) continue;
        let offset = 0;
        while (offset < source.text.length) {
            const whole = { messageId: source.messageId, sourceHash: source.sourceHash, chatId: source.chatId,
                branchId: source.branchId, start: offset, end: source.text.length };
            if (fits([...owned, whole])) { owned.push(whole); offset = source.text.length; continue; }
            if (owned.length) { flush(); continue; }
            let low = offset + 1, high = source.text.length, best = -1;
            while (low <= high) {
                const mid = Math.floor((low + high) / 2);
                const end = safeEnd(source.text, offset, mid);
                if (end <= offset) { low = mid + 1; continue; }
                const candidate = { ...whole, end };
                if (fits([candidate])) { best = end; low = mid + 1; } else high = mid - 1;
            }
            if (best < 0) fail("message-too-large", "A single Unicode code point cannot fit within the serialized prompt bound.");
            owned.push({ ...whole, end: best });
            offset = best;
            flush();
        }
    }
    flush();
    const manifestChunks = [];
    const plannedChunks = [];
    for (let ordinal = 0; ordinal < chunks.length; ordinal++) {
        const ownedRanges = chunks[ordinal].map(range => ({ ...range }));
        const prompt = promptFor(ownedRanges, sources, identity, sourceFingerprint);
        const chunkDigest = await sha256(canonical({ plannerVersion, ordinal, ownedRanges }));
        const chunkId = "cmc-" + String(ordinal).padStart(6, "0") + "-" + chunkDigest.slice(0, 16);
        manifestChunks.push({ chunkId, ordinal, ownedRanges, contextRanges: [], promptCharacters: prompt.length });
        plannedChunks.push({ chunkId, ordinal, prompt, ownedRanges, contextRanges: [] });
    }
    const manifestBody = { plannerVersion, limits: { maxPromptCharacters }, identity: {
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
        const coverage = new Map(manifest.sources.map(source => [source.messageId, []]));
        for (let i = 0; i < manifest.chunks.length; i++) {
            const chunk = manifest.chunks[i];
            if (!chunk || chunk.ordinal !== i || typeof chunk.chunkId !== "string" ||
                !Array.isArray(chunk.ownedRanges) || !Array.isArray(chunk.contextRanges) || chunk.contextRanges.length ||
                !Number.isSafeInteger(chunk.promptCharacters) ||
                chunk.promptCharacters < PROMPT_PREFIX.length + PROMPT_SUFFIX.length + 2 ||
                chunk.promptCharacters > manifest.limits.maxPromptCharacters) return false;
            const expectedDigest = await sha256(canonical({ plannerVersion: manifest.plannerVersion,
                ordinal: chunk.ordinal, ownedRanges: chunk.ownedRanges }));
            const expectedId = "cmc-" + String(chunk.ordinal).padStart(6, "0") + "-" + expectedDigest.slice(0, 16);
            if (chunk.chunkId !== expectedId) return false;
            for (const range of chunk.ownedRanges) {
                const source = manifest.sources.find(item => item.messageId === range.messageId);
                if (!source || source.sourceHash !== range.sourceHash || source.chatId !== range.chatId ||
                    source.branchId !== range.branchId || !Number.isSafeInteger(range.start) ||
                    !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start ||
                    range.end > source.length) return false;
                coverage.get(range.messageId).push([range.start, range.end]);
            }
        }
        for (const source of manifest.sources) {
            const ranges = coverage.get(source.messageId).sort((a, b) => a[0] - b[0]);
            let cursor = 0;
            for (const [start, end] of ranges) { if (start !== cursor) return false; cursor = end; }
            if (cursor !== source.length) return false;
        }
        return true;
    } catch {
        return false;
    }
}
