import { validateGroundedMemoryClaims } from "./conversation-memory.js";
import { validateStructuredMemoryClaims, computeStructuredClaimId } from "./conversation-memory-structured.js";
import { validateProposedKnowledgeRecords, KNOWLEDGE_LIMITS } from "./conversation-memory-knowledge.js";
import { sha256Hex } from "./runtime-contract.js";
import { normalizeClaimFieldsForId, sanitizeDiagnosticText } from "./conversation-memory-shared.js";

export const MEMORY_PROFILE_MIN_HOST_VERSION = "1.20.2";

export const DEFAULT_MEMORY_RUNTIME_SETTINGS = Object.freeze({
    workerConcurrency: 2,
    providerTimeoutMs: 180000,
    workerLeaseMs: 240000,
    maxPromptCharacters: 12000
});

function normalizeRuntimeSettings(input = {}) {
    const source = { ...DEFAULT_MEMORY_RUNTIME_SETTINGS, ...(input && typeof input === "object" ? input : {}) };
    const integer = (key, fallback, min, max) => {
        const value = Number(source[key]);
        return Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value))) : fallback;
    };
    const providerTimeoutMs = integer("providerTimeoutMs", DEFAULT_MEMORY_RUNTIME_SETTINGS.providerTimeoutMs, 1000, 300000);
    const workerLeaseMs = integer("workerLeaseMs", DEFAULT_MEMORY_RUNTIME_SETTINGS.workerLeaseMs, providerTimeoutMs + 1000, 3600000);
    return {
        workerConcurrency: integer("workerConcurrency", DEFAULT_MEMORY_RUNTIME_SETTINGS.workerConcurrency, 1, 6),
        providerTimeoutMs,
        workerLeaseMs: Math.max(providerTimeoutMs + 1000, workerLeaseMs),
        maxPromptCharacters: integer("maxPromptCharacters", DEFAULT_MEMORY_RUNTIME_SETTINGS.maxPromptCharacters, 1000, 250000)
    };
}

export const DEFAULT_MEMORY_GENERATION_SETTINGS = Object.freeze({
    temperature: 0.2,
    topP: 1,
    topK: 0,
    minP: 0,
    repetitionPenalty: 1,
    frequencyPenalty: 0,
    presencePenalty: 0,
    maxTokens: 8192,
    reasoningMode: "none",
    geminiSafetyMode: "default",
    useGenerationParameters: true
});

const CHAT_COMPLETION_SAMPLERS = Object.freeze({
    openai: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    openrouter: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    deepseek: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    mistralai: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    groq: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    xai: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    claude: ["temperature", "top_p", "top_k"],
    makersuite: ["temperature", "top_p"],
    vertexai: ["temperature", "top_p"],
    azure_openai: ["temperature", "top_p", "frequency_penalty", "presence_penalty"],
    // NanoGPT is an OpenAI-compatible chat-completion backend reached through a
    // fixed provider endpoint with a saved bearer key (no active-chat fallback).
    // Its sampler surface matches the general OpenAI path plus NanoGPT-specific
    // body parameters (min_p, repetition_penalty).
    nanogpt: ["temperature", "top_p", "top_k", "min_p", "repetition_penalty"]
});

const TEXT_COMPLETION_SAMPLERS = Object.freeze({
    koboldcpp: ["temperature", "top_p", "top_k", "min_p", "rep_pen"],
    ooba: ["temperature", "top_p", "top_k", "min_p", "repetition_penalty"],
    tabby: ["temperature", "top_p", "top_k", "min_p", "repetition_penalty"],
    aphrodite: ["temperature", "top_p", "top_k", "min_p", "repetition_penalty"],
    vllm: ["temperature", "top_p", "top_k", "min_p", "repetition_penalty"]
});

function normalizeGenerationSettings(input = {}) {
    const source = { ...DEFAULT_MEMORY_GENERATION_SETTINGS, ...(input && typeof input === "object" ? input : {}) };
    const number = (key, fallback, min, max, integer = false) => {
        const value = Number(source[key]);
        if (!Number.isFinite(value)) return fallback;
        const bounded = Math.min(max, Math.max(min, value));
        return integer ? Math.round(bounded) : bounded;
    };
    return {
        temperature: number("temperature", 0.2, 0, 2),
        topP: number("topP", 1, 0, 1),
        topK: number("topK", 0, 0, 1000, true),
        minP: number("minP", 0, 0, 1),
        repetitionPenalty: number("repetitionPenalty", 1, 0, 3),
        frequencyPenalty: number("frequencyPenalty", 0, -2, 2),
        presencePenalty: number("presencePenalty", 0, -2, 2),
        maxTokens: number("maxTokens", DEFAULT_MEMORY_GENERATION_SETTINGS.maxTokens, 16, 1000000, true),
        reasoningMode: ["auto", "none", "low", "medium", "high"].includes(String(source.reasoningMode).toLowerCase())
            ? String(source.reasoningMode).toLowerCase() : "auto",
        geminiSafetyMode: ["default", "block-none", "off"].includes(String(source.geminiSafetyMode).toLowerCase())
            ? String(source.geminiSafetyMode).toLowerCase() : "default",
        useGenerationParameters: source.useGenerationParameters !== false
    };
}

function profileFamily(profile, apiMap) {
    if (apiMap?.selected === "openai") {
        const source = apiMap.source;
        if (typeof source !== "string" || !source) {
            throw Object.assign(new Error("The saved profile has no supported Chat Completion source."), { code: "unsupported-profile" });
        }
        if (source === "custom") {
            const snapshot = profile["custom-connection"];
            const credential = snapshot?.credential;
            const credentialMode = credential?.mode;
            const authRequired = snapshot?.auth?.mode !== "none" && snapshot?.auth?.required === true;
            // SillyTavern deliberately downgrades legacy-custom credentials to
            // unbound when the provider requires authentication. Only a stored
            // endpoint-bound reference is safe for an authenticated profile.
            const hasBoundCredential = credentialMode === "reference" &&
                typeof credential.endpoint === "string" && credential.endpoint.trim() &&
                typeof credential.id === "string" && credential.id.trim();
            if (profile.api !== "custom" || !snapshot || snapshot.version !== 1 || snapshot.excluded === true ||
                !snapshot.settings || typeof snapshot.settings !== "object" ||
                typeof snapshot.settings.custom_url !== "string" || !snapshot.settings.custom_url.trim() ||
                typeof snapshot.settings.custom_model !== "string" || !snapshot.settings.custom_model.trim() ||
                !credential || !["none", "reference", "legacy-custom"].includes(credentialMode) ||
                authRequired && !hasBoundCredential) {
                throw Object.assign(new Error("Custom Memory profiles require a complete SillyTavern v1 Custom connection snapshot with an explicitly bound credential. Legacy or excluded Custom profiles are not isolated and cannot be used."), { code: "unsupported-profile" });
            }
            return { family: "chat-completion", source, allowed: ["temperature", "top_p", "frequency_penalty", "presence_penalty"] };
        }
        const allowed = CHAT_COMPLETION_SAMPLERS[source];
        if (!allowed) throw Object.assign(new Error("This Chat Completion provider has no verified Memory sampler compatibility map."), { code: "unsupported-profile" });
        if (["makersuite", "vertexai"].includes(source) && !/^gemini-/i.test(String(profile.model || ""))) {
            throw Object.assign(new Error("Google/Gemini Memory requests are restricted to Gemini model IDs; other model/endpoint combinations are not verified."), { code: "unsupported-profile" });
        }
        if (source === "claude" && !/^claude-/i.test(String(profile.model || ""))) {
            throw Object.assign(new Error("Anthropic Memory requests require a Claude model ID."), { code: "unsupported-profile" });
        }
        if (["vertexai", "azure_openai"].includes(source) &&
            (typeof profile["api-url"] !== "string" || !profile["api-url"].trim())) {
            throw Object.assign(new Error("This provider profile has no saved region/endpoint; using it could fall back to active chat connection settings."), { code: "unsupported-profile" });
        }
        if (source === "openrouter" && String(profile["openrouter-providers"] || "").trim()) {
            // OpenRouter provider-routing overrides can be passed through isolated
            // per-request without touching active chat settings, but they must be
            // a valid provider list. Malformed overrides are rejected fail-closed
            // at selection time so they are never silently discarded or applied.
            try {
                const providers = JSON.parse(String(profile["openrouter-providers"]));
                if (!Array.isArray(providers) || !providers.every(item => typeof item === "string" && item.trim())) {
                    throw new Error("invalid provider list");
                }
            } catch {
                throw Object.assign(new Error("OpenRouter provider-routing override is not a valid provider list; Memory requests cannot safely apply routing overrides."), { code: "unsupported-profile" });
            }
        }
        return { family: "chat-completion", source, allowed };
    }
    if (apiMap?.selected === "textgenerationwebui") {
        const type = apiMap.type;
        const allowed = TEXT_COMPLETION_SAMPLERS[type];
        if (!allowed) throw Object.assign(new Error("This Text Completion backend has no verified Memory sampler compatibility map."), { code: "unsupported-profile" });
        if (typeof profile["api-url"] !== "string" || !profile["api-url"].trim()) {
            throw Object.assign(new Error("This Text Completion profile has no saved endpoint; using it could fall back to the active chat backend URL."), { code: "unsupported-profile" });
        }
        return { family: "text-completion", source: type, allowed };
    }
    throw Object.assign(new Error("This saved profile family is not supported for Memory generation."), { code: "unsupported-profile" });
}

function buildSamplerPayload(family, settings, profile = undefined) {
    const payload = {};
    const keys = family.allowed;
    const values = {
        temperature: settings.temperature,
        top_p: settings.topP,
        top_k: settings.topK,
        min_p: settings.minP,
        repetition_penalty: settings.repetitionPenalty,
        rep_pen: settings.repetitionPenalty,
        frequency_penalty: settings.frequencyPenalty,
        presence_penalty: settings.presencePenalty
    };
    if (settings.useGenerationParameters) {
        for (const key of keys) {
            // Keep Mnemos-compatible defaults: top-k/min-p are disabled at zero,
            // and repetition penalty 1 is neutral, so omit them unless explicitly
            // changed. Providers that expose these controls can still opt in.
            if (key === "top_k" && settings.topK === 0) continue;
            if (key === "min_p" && settings.minP === 0) continue;
            if ((key === "repetition_penalty" || key === "rep_pen") && settings.repetitionPenalty === 1) continue;
            payload[key] = values[key];
        }
    }
    if (family.family === "chat-completion" && settings.useGenerationParameters) {
        // Match Mnemos' isolated Connection Profile controls. Auto is represented
        // by an empty reasoning_effort so no reasoning mode is forced.
        payload.reasoning_effort = settings.reasoningMode === "auto" ? "" : settings.reasoningMode;
        if (["makersuite", "vertexai"].includes(family.source) &&
            ["block-none", "off"].includes(settings.geminiSafetyMode)) {
            const threshold = settings.geminiSafetyMode === "block-none" ? "BLOCK_NONE" : "OFF";
            payload.safetySettings = [
                { category: "HARM_CATEGORY_HARASSMENT", threshold },
                { category: "HARM_CATEGORY_HATE_SPEECH", threshold },
                { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold },
                { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold }
            ];
        }
    }
    // Profile-saved additional parameters and prompt post-processing are merged
    // by the host after profile lookup. Explicit empty overrides clear both.
    if (family.family === "chat-completion") {
        payload.additional_parameters = {};
        payload.custom_prompt_post_processing = "";
        // Forward the user's selected reasoning mode to Custom Chat Completions
        // backends via the isolated additional_parameters bag. Reasoning effort
        // is never forced for other provider families through this path.
        if (family.source === "custom" && settings.reasoningMode !== "auto") {
            payload.additional_parameters.reasoning_effort = settings.reasoningMode;
        }
    }
    // OpenRouter provider-routing overrides are passed through isolated per
    // request. They come from the saved Memory profile only (validated at
    // selection time), never from active chat settings, and are not merged into
    // the host's active connection. `family.source` holds the isolated source
    // as returned by inspectProfile (validateProfile source).
    if (family.source === "openrouter" && profile) {
        const rawProviders = profile["openrouter-providers"];
        if (rawProviders !== undefined && rawProviders !== null && String(rawProviders).trim()) {
            try {
                const providers = JSON.parse(String(rawProviders));
                if (Array.isArray(providers) && providers.every(item => typeof item === "string" && item.trim())) {
                    payload.provider = providers.map(item => item.trim());
                }
            } catch { /* malformed overrides are rejected at selection time */ }
        }
    }
    return payload;
}

function responseFinishReason(result) {
    return [
        result?.finish_reason, result?.finishReason,
        result?.choices?.[0]?.finish_reason, result?.choices?.[0]?.finishReason,
        result?.data?.finish_reason, result?.data?.choices?.[0]?.finish_reason,
        result?.response?.finish_reason, result?.response?.choices?.[0]?.finish_reason,
        result?.candidates?.[0]?.finishReason
    ].find(value => typeof value === "string") || null;
}

function responseText(result, depth = 0) {
    if (depth > 4 || result == null) return null;
    if (typeof result === "string") return result;
    if (Array.isArray(result)) {
        const parts = result.map(item => typeof item === "string" ? item :
            typeof item?.text === "string" ? item.text : typeof item?.content === "string" ? item.content : "").filter(Boolean);
        return parts.length ? parts.join("\n") : null;
    }
    if (typeof result !== "object") return null;
    for (const candidate of [
        result.content, result.output_text, result.text,
        // Google AI Studio/Gemini returns candidate content as parts. Read only
        // each part's text; thoughtSignature and other metadata are not content.
        result.candidates?.[0]?.content?.parts,
        result.choices?.[0]?.message?.content, result.choices?.[0]?.text,
        result.data?.choices?.[0]?.message?.content, result.data?.choices?.[0]?.text,
        result.response?.choices?.[0]?.message?.content, result.response?.choices?.[0]?.text
    ]) {
        const extracted = responseText(candidate, depth + 1);
        if (extracted !== null) return extracted;
    }
    for (const nested of [result.response, result.data, result.result]) {
        const extracted = responseText(nested, depth + 1);
        if (extracted !== null) return extracted;
    }
    return null;
}

function extractJsonObject(raw) {
    const cleaned = raw.replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, "").trim();
    const start = cleaned.indexOf("{");
    if (start < 0) return null;
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) return cleaned.slice(start, i + 1);
    }
    return cleaned.slice(start);
}

function parseStructuredResponse(result) {
    const finishReason = responseFinishReason(result);
    if (["length", "max_tokens", "max-tokens", "maxtokens"].includes(finishReason?.toLowerCase())) {
        throw Object.assign(new Error("Memory response was truncated: provider finish_reason=" + finishReason + " (completion-token limit reached)."), { code: "invalid-response" });
    }
    const raw = responseText(result);
    if (typeof raw !== "string" || !raw.trim() || raw.length > 4_000_000) {
        throw Object.assign(new Error("Memory response parsing failed: empty, non-text or oversized provider content."), { code: "invalid-response" });
    }
    const candidate = extractJsonObject(raw);
    if (!candidate) {
        throw Object.assign(new Error("Memory response parsing failed: no JSON object was found in provider content."), { code: "invalid-response" });
    }
    let parsed;
    try { parsed = JSON.parse(candidate); }
    catch (error) {
        const position = Number(/position\s+(\d+)/i.exec(String(error?.message || ""))?.[1]);
        const detail = Number.isSafeInteger(position) ? " at character " + position : "";
        throw Object.assign(new Error("Memory response parsing failed: JSON syntax error" + detail + "; response may be malformed or truncated."), { code: "invalid-response" });
    }
    const knowledgeKeys = ["observations", "disclosures", "knowledgeTransitions"];
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw Object.assign(new Error("Memory response parsing failed: the JSON root must be an object."), { code: "invalid-response" });
    }
    if (!Array.isArray(parsed.claims)) {
        throw Object.assign(new Error("Memory response parsing failed: field 'claims' must be an array."), { code: "invalid-response" });
    }
    if (parsed.claims.length > 2000) {
        throw Object.assign(new Error("Memory response parsing failed: field 'claims' exceeds its 2,000-item limit."), { code: "invalid-response" });
    }
    for (const key of knowledgeKeys) {
        if (parsed[key] !== undefined && parsed[key] !== null && !Array.isArray(parsed[key])) {
            throw Object.assign(new Error("Memory response parsing failed: optional field '" + key + "' must be an array or null."), { code: "invalid-response" });
        }
        const limit = key === "observations" ? KNOWLEDGE_LIMITS.maxObservations :
            key === "disclosures" ? KNOWLEDGE_LIMITS.maxDisclosures : KNOWLEDGE_LIMITS.maxTransitions;
        if (Array.isArray(parsed[key]) && parsed[key].length > limit) {
            throw Object.assign(new Error("Memory response parsing failed: field '" + key + "' exceeds its " + limit + "-item limit."), { code: "invalid-response" });
        }
        if (parsed[key] == null) parsed[key] = [];
    }
    return parsed;
}

const KNOWLEDGE_RESPONSE_INSTRUCTIONS = `
Return one JSON object with exactly these top-level arrays: claims, observations, disclosures, knowledgeTransitions. Return all four arrays even when empty. Do not omit an array or return null.

Knowledge proposals are evidence-linked candidates only. Never infer that a character knows, witnessed, read, heard, received or acquired information from presence, role, speaker labels, addressee/recipient metadata, group membership, adjacency, chronology alone or model confidence. Never propose state "knows" or "unaware". Preserve uncertainty.

Claim proposal shape:
{"id":"provider-assigned temporary reference (unique within this response)","kind":"fact|event|decision|promise|relationship|goal|unresolved_thread","text":"the claim text","subject":"optional known/named character or null","reportedSpeaker":"optional known/named speaker or null","certainty":"explicit|reported|inferred|uncertain","polarity":"affirmative|negative|mixed|unknown","eventTime":"optional timestamp or null","temporalQualifier":"optional qualifier or null","sceneKey":"required stable key for the automatically detected scene","chapterKey":"required stable key for the broader narrative chapter","arcKey":"optional arc key or null","volumeKey":"optional volume key (requires arcKey) or null","relation":{"type":"none|correction|contradiction|update","targetClaimId":"optional referenced claim id or null"},"visibility":"optional public|private|rumor or null","supportGroups":[{"messageId":"source message ID","evidenceQuote":"short verbatim 1-2 sentence exact substring supporting this claim"}]}

Extraction rules:
- Do NOT extract static character-sheet/persona bios (age, height, build, hair/eye color, starting items/coins, static skill lists, personality trait lists, pre-story backstory) as episodic claims unless newly revealed, changed, or acted upon in dialogue/action during the scene. If a static attribute must be recorded at all, set "isStaticProfile": true on the claim.
- Optional claim fields: "location": "current physical location where the action occurs (NOT a destination) or null", "namedCharacters": ["explicitly named characters active here, no generic crowds"].
- Every evidenceQuote must be a short contiguous verbatim substring (1-2 sentences) of the cited source message, not a whole message.

Observation proposal shape:
{"claimId":"the matching claims[].id from this same response whose kind is \"event\" (temporary reference)","characterCandidate":"known/named character appearing in evidence (omit generic unnamed background roles such as Attendant or Porter)","mode":"saw|heard|overheard|read|participated|explicitly-narrated","scope":"supported content summary","limitations":["supported limitation"],"supportGroups":[{"messageId":"source message ID"}]}

Disclosure proposal shape:
{"claimId":"the matching claims[].id from this same response (temporary reference)","providerCandidate":"known/named speaker appearing in evidence (do not emit generic unnamed background roles such as Attendant or Porter)","recipientCandidates":["one explicit known/named recipient name"],"channel":"spoken|written|observed-action|explicitly-narrated","supportGroups":[{"messageId":"source message ID"}]}

Knowledge transition proposal shape:
{"claimId":"the matching claims[].id from this same response (temporary reference)","characterCandidate":"character name appearing in evidence","state":"believes|suspects|mistaken|unknown","acquisition":{"kind":"observation|disclosure","characterCandidate":"the acquisition character name","supportGroups":[{"messageId":"source message ID"}]},"supportGroups":[{"messageId":"source message ID"}]}

Every claimId must identify a claim in this same response. The acquisition descriptor may cite source evidence from any message in the canonical source snapshot, including earlier chunks; it only identifies a persisted candidate and does not prove acquisition or grant knowledge. Support groups are optional provider metadata listing source message IDs; the adapter derives all identity and provenance fields, including canonical message-level provenance anchors. Do not emit provider IDs, character IDs, record IDs, hashes, chronology, ordinals, statuses, verification flags, receipts, permission flags or delivery/read assertions. Optional hierarchy grouping may be proposed on claims with bounded arcKey and volumeKey strings (maximum 120 characters each). A volumeKey requires an arcKey. These are model-proposed organizational boundaries, not facts; do not infer them from timestamps, chapter names, message counts or arbitrary grouping rules. Omit both keys when no explicit grouping proposal is supported.
`;

export const KNOWLEDGE_RESPONSE_INSTRUCTIONS_LENGTH = KNOWLEDGE_RESPONSE_INSTRUCTIONS.length + 2;

// Keep this stable-ID projection byte-for-byte aligned with
// validateStructuredMemoryClaims via the shared computeStructuredClaimId helper.
// When a providerIdMap from validateStructuredMemoryClaims is supplied it is
// used directly so the two functions can never diverge on claim identifiers.
async function mapProviderKnowledgeClaimReferences(knowledge, proposals, acceptedClaims, providerIdMap = null) {
    const providerToStable = new Map();
    const acceptedIds = new Set(acceptedClaims.map(claim => claim.id));
    for (const proposal of proposals) {
        // Safely skip malformed or rejected proposals instead of throwing a
        // TypeError and aborting the whole chunk.
        if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) continue;
        if (typeof proposal.id !== "string" || !proposal.id) continue;
        if (typeof proposal.text !== "string") continue;
        if (proposal.subject != null && typeof proposal.subject !== "string") continue;
        if (proposal.reportedSpeaker != null && typeof proposal.reportedSpeaker !== "string") continue;
        if (proposal.arcKey != null && typeof proposal.arcKey !== "string") continue;
        if (proposal.volumeKey != null && typeof proposal.volumeKey !== "string") continue;
        if (proposal.sceneKey != null && typeof proposal.sceneKey !== "string") continue;
        if (proposal.chapterKey != null && typeof proposal.chapterKey !== "string") continue;
        let stableId = null;
        if (providerIdMap && providerIdMap.has(proposal.id)) {
            stableId = providerIdMap.get(proposal.id);
        } else {
            const normalized = normalizeClaimFieldsForId(proposal, {
                sceneKey: typeof proposal.sceneKey === "string" && proposal.sceneKey.length <= 120
                    ? proposal.sceneKey.trim() : null,
                chapterKey: typeof proposal.chapterKey === "string" && proposal.chapterKey.length <= 120
                    ? proposal.chapterKey.trim() : null,
                visibility: proposal.visibility === "public" || proposal.visibility === "private" ||
                    proposal.visibility === "rumor" ? proposal.visibility : null
            });
            const relation = proposal.relation == null ||
                (typeof proposal.relation === "string" && !proposal.relation.trim())
                ? { type: "none", targetClaimId: null }
                : (typeof proposal.relation === "string"
                    ? { type: proposal.relation, targetClaimId: proposal.targetClaimId ?? null }
                    : proposal.relation);
            stableId = await computeStructuredClaimId(proposal, {
                ...normalized,
                relation: { type: relation.type, targetClaimId: relation.targetClaimId ?? null },
                visibility: normalized.visibility,
                circulationOrigin: typeof proposal.circulationOrigin === "string" ? proposal.circulationOrigin : null,
                visibilityLocation: typeof proposal.visibilityLocation === "string" ? proposal.visibilityLocation : null
            });
        }
        if (!acceptedIds.has(stableId)) continue;
        if (providerToStable.has(proposal.id) ||
            (acceptedIds.has(proposal.id) && proposal.id !== stableId)) {
            throw Object.assign(new Error("Provider claim reference mapping is ambiguous or inconsistent."), { code: "invalid-response" });
        }
        providerToStable.set(proposal.id, stableId);
    }
    const resolve = record => {
        if (!record || typeof record !== "object" || typeof record.claimId !== "string") return record;
        const claimId = providerToStable.get(record.claimId) || (acceptedIds.has(record.claimId) ? record.claimId : null);
        return { ...record, claimId };
    };
    return {
        observations: knowledge.observations.map(resolve),
        disclosures: knowledge.disclosures.map(resolve),
        knowledgeTransitions: knowledge.knowledgeTransitions.map(resolve)
    };
}

function profileAvailabilityStatus(error) {
    return /Connection Manager is not available/i.test(error?.message || "") ? "manager-disabled" : "profile-unavailable";
}

const escapeHtmlDiagnostic = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

// Maximum length of a human-readable diagnostic message. Keeps diagnostics
// bounded and prevents them from becoming a storage channel for large payloads.
const DIAGNOSTIC_MESSAGE_MAX = 220;

// Provider names surfaced in diagnostics are safe, host-derived classifications,
// never raw provider output or conversation content.
const PROVIDER_DISPLAY_NAMES = Object.freeze({
    openai: "OpenAI", openrouter: "OpenRouter", deepseek: "DeepSeek", mistralai: "Mistral AI",
    groq: "Groq", xai: "xAI", claude: "Anthropic Claude", makersuite: "Google AI Studio",
    vertexai: "Google Vertex AI", azure_openai: "Azure OpenAI", nanogpt: "NanoGPT"
});

function providerDisplayName(source) {
    if (!source || typeof source !== "string") return null;
    return Object.prototype.hasOwnProperty.call(PROVIDER_DISPLAY_NAMES, source)
        ? PROVIDER_DISPLAY_NAMES[source] : String(source);
}

// Returns a safe, derived human-readable message for a classified error. Raw
// provider messages are never propagated: they can contain credentials, keys or
// private content, and the host does not attach HTTP status codes to the errors
// it throws (see R6F root-cause notes). A derived message is actionable without
// exposing provider output.
function diagnosticMessage(code, httpStatus, provider) {
    const providerName = provider ? ` ${provider}` : "";
    const statusText = Number.isFinite(httpStatus) ? ` (HTTP ${httpStatus})` : "";
    switch (code) {
        case "authentication-failed": return `Authentication failed${providerName}: the provider rejected the saved credentials.`;
        case "authorization-failed": return `Authorization failed${providerName}: the provider refused the request.`;
        case "invalid-request": return `Invalid request${providerName}: the provider could not process the request.`;
        case "unsupported-model": return `Unsupported model${providerName}: the provider does not recognize the requested model.`;
        case "rate-limited": return `Rate limited${providerName}: the provider is throttling requests. Try again later.`;
        case "provider-server-error": return `Provider server error${providerName}${statusText}.`;
        case "network-error": return `Network error: could not reach the provider${providerName}.`;
        case "timeout": return "The provider request timed out.";
        case "cancelled": return "The provider request was cancelled.";
        case "invalid-response": return "The provider returned an invalid or unparseable response.";
        case "post-response-validation-error": return "Post-response validation failed.";
        case "missing-profile": return "No Memory profile is selected.";
        case "unsupported-profile": return "The selected Memory profile is not supported for Memory generation.";
        case "manager-disabled": return "SillyTavern Connection Manager is not available.";
        case "profile-unavailable": return "Saved Memory profiles are unavailable.";
        case "unsupported-host-api": return "The host request service is unavailable or has an incompatible contract.";
        default: return `Provider request failed${providerName}${statusText}. No safe diagnostic information was available.`;
    }
}

// Bounded, structured diagnostic representation. Safe to propagate from the
// provider adapter through the worker to the UI and to persist. Never contains
// API keys, bearer tokens, authorization headers, credential URLs, raw request
// payloads or unbounded raw response bodies.
function sanitizeDiagnosticString(value) {
    if (value === null || value === undefined) return "";
    return sanitizeDiagnosticText(value, "", DIAGNOSTIC_MESSAGE_MAX);
}

const RETRYABLE_CODES = new Set(["timeout", "network-error", "rate-limited", "provider-server-error"]);

function phaseLabel(phase) {
    return ["before-dispatch", "transport", "parsing", "extraction"].includes(phase) ? phase : "transport";
}

/**
 * Builds a structured, machine-readable + human-readable diagnostic for a
 * provider/host failure. Keeps stable codes separate from human messages.
 * The host (ConnectionManagerRequestService -> ChatCompletionService) throws
 * plain Error objects on provider HTTP failures without attaching an HTTP
 * status code, so httpStatus is null unless the caller or a future host
 * attaches one; classification then falls back to the error code/message.
 * @param {Error} error
 * @param {boolean} timedOut
 * @param {AbortSignal|undefined} externalSignal
 * @param {string} phase - before-dispatch | transport | parsing | extraction
 * @param {string|undefined} providerSource - isolated saved profile provider
 * @returns {{code:string, httpStatus:number|null, httpStatusText:string|null, phase:string, provider:string|null, message:string, retryable:boolean}}
 */
function buildDiagnostic(error, timedOut, externalSignal, phase, providerSource) {
    const provider = providerDisplayName(providerSource);
    const currentPhase = phaseLabel(phase);
    if (timedOut || error?.code === "memory-timeout") {
        return { code: "timeout", httpStatus: null, httpStatusText: null, phase: currentPhase, provider,
            message: diagnosticMessage("timeout", null, provider), retryable: true };
    }
    if (externalSignal?.aborted || error?.code === "cancelled") {
        return { code: "cancelled", httpStatus: null, httpStatusText: null, phase: currentPhase, provider,
            message: diagnosticMessage("cancelled", null, provider), retryable: false };
    }
    const abortMessage = String(error?.message || "").trim();
    const hostServerAbort = error?.name === "AbortError" || error?.code === "ABORT_ERR" ||
        /generation failed\s*[:：-]?\s*(?:the )?operation was aborted/i.test(abortMessage);
    if (hostServerAbort) {
        return { code: "provider-aborted", httpStatus: null, httpStatusText: null, phase: currentPhase, provider,
            message: sanitizeDiagnosticString(abortMessage) || "Provider request was aborted by the host server.",
            details: { cause: "host-server-abort" }, retryable: false };
    }
    if (/^(?:the )?operation was aborted\.?$/i.test(abortMessage) || /^(?:the )?request was aborted\.?$/i.test(abortMessage)) {
        return { code: "cancelled", httpStatus: null, httpStatusText: null, phase: currentPhase, provider,
            message: diagnosticMessage("cancelled", null, provider), retryable: false };
    }
    const rawStatus = error?.status ?? error?.statusCode ?? error?.response?.status ?? error?.error?.status;
    const status = rawStatus === null || rawStatus === undefined || rawStatus === "" ? NaN : Number(rawStatus);
    const rawCode = String(error?.code || error?.error?.code || "").toLowerCase();
    const message = sanitizeDiagnosticString(error?.message);

    let code;
    if (rawCode === "missing-profile") code = "missing-profile";
    else if (rawCode === "unsupported-profile") code = "unsupported-profile";
    else if (rawCode === "manager-disabled" || /Connection Manager is not available/i.test(error?.message || "")) code = "manager-disabled";
    else if (rawCode === "unsupported-host-api") code = "unsupported-host-api";
    else if (rawCode === "invalid-response") code = "invalid-response";
    else if (rawCode === "profile-unavailable") code = "profile-unavailable";
    else if (currentPhase === "parsing") code = "invalid-response";
    else if (currentPhase === "extraction") code = "post-response-validation-error";
    else if (status === 401 || /invalid[_ -]?api[_ -]?key|unauthorized|authentication/i.test(rawCode)
        || /invalid[_ -]?api[_ -]?key|unauthorized|authentication|credential/i.test(message)) code = "authentication-failed";
    else if (status === 403 || /forbidden|permission[_ -]?denied|not[_ -]?authorized/i.test(rawCode)
        || /forbidden|permission[_ -]?denied|not[_ -]?authorized/i.test(message)) code = "authorization-failed";
    else if ([400, 404, 405, 413, 422].includes(status)
        || /invalid[_ -]?request|bad[_ -]?request|model[_ -]?not[_ -]?found|unsupported[_ -]?model|context[_ -]?length/i.test(rawCode)
        || /invalid[_ -]?request|bad[_ -]?request|model[_ -]?not[_ -]?found|unsupported[_ -]?model|context[_ -]?length/i.test(message)) {
        code = (/model[_ -]?not[_ -]?found|unsupported[_ -]?model/i.test(rawCode)
            || /model[_ -]?not[_ -]?found|unsupported[_ -]?model/i.test(message)) ? "unsupported-model" : "invalid-request";
    }
    else if (status === 429 || /rate[_ -]?limit|too[_ -]?many[_ -]?requests/i.test(rawCode)
        || /rate[_ -]?limit|too[_ -]?many[_ -]?requests/i.test(message)) code = "rate-limited";
    else if (Number.isFinite(status) && status >= 500 && status <= 599) code = "provider-server-error";
    else if (/econnreset|econnrefused|etimedout|enotfound|eai_again|networkerror|fetch[_ -]?failed|socket[_ -]?hang[_ -]?up/i.test(rawCode)
        || /econnreset|econnrefused|etimedout|enotfound|eai_again|networkerror|fetch[_ -]?failed|socket[_ -]?hang[_ -]?up/i.test(message)) code = "network-error";
    else if (error?.name === "TypeError" && /fetch|network|socket/i.test(error?.message || "")) code = "network-error";
    else code = "unknown-provider-error";

    const details = ["claim-source-evidence", "knowledge-plane"].includes(error?.details?.validation)
        ? error.details
        : ((currentPhase === "parsing" || currentPhase === "extraction")
            ? {
                validation: currentPhase === "extraction" ? "post-response-extraction" : "post-response-parsing",
                errorName: sanitizeDiagnosticString(error?.name || "Error"),
                ...(rawCode ? { errorCode: sanitizeDiagnosticString(rawCode) } : {})
            }
            : null);

    return {
        code,
        httpStatus: Number.isFinite(status) ? status : null,
        httpStatusText: null,
        phase: currentPhase,
        provider,
        message: sanitizeDiagnosticString(diagnosticMessage(code, status, provider) +
            ((code === "invalid-response" || code === "post-response-validation-error") && message ? " " + message : "")),
        details,
        retryable: RETRYABLE_CODES.has(code)
    };
}

/**
 * Backward-compatible machine-readable code only. Callers that need the full
 * structured diagnostic should use buildDiagnostic directly.
 */
function errorStatus(error, timedOut, externalSignal) {
    return buildDiagnostic(error, timedOut, externalSignal, "transport", undefined).code;
}

/**
 * Isolated saved-profile request adapter. It persists only a profile ID and
 * FictionLab-owned sampler settings. It never writes memory records; callers
 * must validate and commit accepted claims through the memory store separately.
 */
export function createMemoryProfileAdapter({
    getContext = () => globalThis.SillyTavern?.getContext?.() || {},
    loadService = () => import("../../../shared.js"),
    timeoutMs = 180000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    onSelectionChanged = () => {}
} = {}) {
    let servicePromise = null;
    const inFlight = new Map();

    function settingsRoot() {
        const context = getContext() || {};
        context.extensionSettings ||= {};
        context.extensionSettings.fictionlab ||= {};
        return context.extensionSettings.fictionlab;
    }

    function saveSettings({ required = false } = {}) {
        const context = getContext() || {};
        const save = context.saveSettingsDebounced || globalThis.saveSettingsDebounced;
        if (typeof save !== "function") {
            if (required) {
                throw Object.assign(new Error("SillyTavern settings persistence is unavailable; Memory settings remain in memory only."), {
                    code: "settings-save-unavailable"
                });
            }
            return false;
        }
        save.call(context);
        return true;
    }

    async function getService() {
        if (!servicePromise) servicePromise = Promise.resolve().then(loadService).then(module => {
            const api = module?.ConnectionManagerRequestService;
            if (!api || typeof api.getSupportedProfiles !== "function" ||
                typeof api.getProfile !== "function" || typeof api.validateProfile !== "function" ||
                typeof api.sendRequest !== "function") {
                throw Object.assign(new Error("SillyTavern ConnectionManagerRequestService is unavailable or has an incompatible contract."), { code: "unsupported-host-api" });
            }
            return api;
        }).catch(error => {
            servicePromise = null;
            if (error?.code) throw error;
            throw Object.assign(new Error("SillyTavern's shared Connection Manager request module could not be loaded."), { code: "unsupported-host-api", cause: error });
        });
        return servicePromise;
    }

    function inspectProfile(profile, service) {
        let apiMap;
        try { apiMap = service.validateProfile(profile); }
        catch (error) { throw Object.assign(new Error(error?.message || "Saved profile is unsupported."), { code: "unsupported-profile", cause: error }); }
        const family = profileFamily(profile, apiMap);
        return {
            id: String(profile.id),
            name: String(profile.name || profile.label || profile.id),
            model: String(profile.model || ""),
            family: family.family,
            source: family.source,
            provider: family.source,
            providerLabel: family.source === "custom"
                ? String(profile["custom-connection"]?.provider?.label || "Custom provider")
                : family.source,
            allowed: family.allowed,
            allowedSamplers: [...family.allowed]
        };
    }

    async function listProfiles() {
        const service = await getService();
        let profiles;
        try { profiles = service.getSupportedProfiles(); }
        catch (error) {
            const status = profileAvailabilityStatus(error);
            throw Object.assign(new Error(error?.message || "Saved profiles are unavailable."), { code: status, cause: error });
        }
        if (!Array.isArray(profiles)) throw Object.assign(new Error("Saved profile enumeration returned an invalid result."), { code: "profile-unavailable" });
        return profiles.map(profile => {
            try { return { ...inspectProfile(profile, service), supported: true }; }
            catch (error) { return { id: String(profile?.id || ""), name: String(profile?.name || profile?.id || "Unsupported profile"), supported: false, reason: error.message }; }
        }).filter(profile => profile.id);
    }

    async function selectProfile(profileId) {
        if (typeof profileId !== "string" || !profileId.trim()) {
            settingsRoot().memoryProfileId = "";
            saveSettings();
            try { onSelectionChanged(null); } catch { /* profile UI must remain usable */ }
            return { status: "cleared" };
        }
        const service = await getService();
        let profiles;
        try { profiles = service.getSupportedProfiles(); }
        catch (error) {
            const status = profileAvailabilityStatus(error);
            throw Object.assign(new Error(error?.message || "Saved profiles are unavailable."), { code: status, cause: error });
        }
        if (!Array.isArray(profiles)) throw Object.assign(new Error("Saved profile enumeration returned an invalid result."), { code: "profile-unavailable" });
        let profile;
        try { profile = service.getProfile(profileId); }
        catch (error) { throw Object.assign(new Error("Selected Memory profile no longer exists."), { code: "missing-profile", cause: error }); }
        if (!profiles.some(item => item?.id === profileId)) {
            throw Object.assign(new Error("Selected profile is no longer supported by the host Connection Manager."), { code: "unsupported-profile" });
        }
        const summary = inspectProfile(profile, service);
        settingsRoot().memoryProfileId = summary.id;
        saveSettings();
        try { onSelectionChanged(summary); } catch { /* selection persistence must remain independent */ }
        return { status: "selected", profile: summary };
    }

    function getSelection() {
        const id = settingsRoot().memoryProfileId;
        return typeof id === "string" && id ? id : "";
    }

    function getGenerationSettings() {
        return normalizeGenerationSettings(settingsRoot().memoryGeneration || {});
    }

    function getRuntimeSettings() {
        return normalizeRuntimeSettings(settingsRoot().memoryRuntime || {});
    }

    function updateRuntimeSettings(values) {
        settingsRoot().memoryRuntime = normalizeRuntimeSettings({ ...getRuntimeSettings(), ...values });
        saveSettings();
        return getRuntimeSettings();
    }

    function saveRuntimeSettings(values = undefined) {
        const settings = normalizeRuntimeSettings({ ...getRuntimeSettings(), ...(values && typeof values === "object" ? values : {}) });
        settingsRoot().memoryRuntime = settings;
        saveSettings({ required: true });
        return settings;
    }

    function updateGenerationSettings(values) {
        settingsRoot().memoryGeneration = normalizeGenerationSettings({ ...getGenerationSettings(), ...values });
        saveSettings();
        return getGenerationSettings();
    }

    // Explicit Save action: re-write the complete normalized settings snapshot
    // before asking SillyTavern to persist extensionSettings. This also catches
    // hosts where the debounced save hook is unavailable instead of reporting a
    // misleading "saved" status.
    function saveGenerationSettings(values = undefined) {
        const settings = normalizeGenerationSettings({
            ...getGenerationSettings(),
            ...(values && typeof values === "object" ? values : {})
        });
        settingsRoot().memoryGeneration = settings;
        saveSettings({ required: true });
        return settings;
    }

    /**
     * Derives deterministic, conversation-scoped, chunk-context-derived fallback
     * hierarchy keys for claims the provider did not populate. Fallback keys are
     * generated here from the chat/branch identity plus the chunk's owned source
     * ranges, so they are retry-stable and collision-resistant across
     * conversations and retries. Never trusts LLM-invented IDs: explicitly
     * supplied (even malformed) hierarchy values are left untouched for
     * downstream validation to accept or reject.
     */
    async function deriveFallbackHierarchyKeys(identity, { chunkId, chunkOrdinal, ownedRanges = [] } = {}) {
        const conversationScope = [
            String(identity?.chatId ?? ""),
            String(identity?.branchId ?? "")
        ].join("::");
        const chunkContext = [
            String(chunkId ?? ""),
            String(Number.isSafeInteger(chunkOrdinal) ? chunkOrdinal : 0)
        ].join(":");
        const owned = (Array.isArray(ownedRanges) ? ownedRanges : [])
            .map(range => [String(range?.messageId ?? ""), String(range?.start ?? ""), String(range?.end ?? "")].join(":"))
            .join("|");
        const digest = await sha256Hex([conversationScope, chunkContext, owned].join("::"));
        return {
            sceneKey: "fl-scene:" + digest.slice(0, 32),
            chapterKey: "fl-chapter:" + digest.slice(32, 64)
        };
    }

    async function requestMemory({ prompt, identity, sources, sourceFingerprint, signal, generationId, chunkId, chunkOrdinal, chunkLeaseToken, timeoutMs: requestTimeoutMs, structured = false, ownedRanges = [], priorClaims = [] } = {}) {
        if (!identity?.valid || typeof identity.chatId !== "string" || typeof sourceFingerprint !== "string" || !Array.isArray(sources)) {
            return { status: "invalid-request", error: "A valid chat identity, source fingerprint and source snapshot are required." };
        }
        const profileId = getSelection();
        if (!profileId) return { status: "missing-profile", error: "Select a saved Memory profile first." };
        if (signal?.aborted) return { status: "cancelled", error: "Memory request was cancelled." };
        const requestScope = chunkId ? [generationId || "", chunkId, chunkLeaseToken || ""].join(":") : "legacy";
        const key = identity.storageKey + ":" + sourceFingerprint + ":" + requestScope;
        if (inFlight.has(key)) return inFlight.get(key);

        const effectiveTimeoutMs = Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs > 0
            ? Math.min(300000, Math.max(1000, requestTimeoutMs)) : timeoutMs;
        const task = (async () => {
            let timer = null, timedOut = false;
            const controller = new AbortController();
            const abortFromCaller = () => controller.abort(signal?.reason || "cancelled");
            signal?.addEventListener?.("abort", abortFromCaller, { once: true });
            let abortListener = null;
            const aborted = new Promise((_, reject) => {
                abortListener = () => reject(Object.assign(new Error("Memory provider request was cancelled."), {
                    name: "AbortError", code: "cancelled"
                }));
                if (controller.signal.aborted) abortListener();
                else controller.signal.addEventListener("abort", abortListener, { once: true });
            });
            const timeout = new Promise((_, reject) => {
                timer = setTimer(() => {
                    timedOut = true;
                    controller.abort("memory-timeout");
                    reject(Object.assign(new Error("Memory provider request timed out."), { code: "memory-timeout" }));
                }, effectiveTimeoutMs);
            });
            // The service module may still be loading when cancellation/timeout fires.
            // Attach handlers now so an early rejection is never unhandled.
            void aborted.catch(() => {});
            void timeout.catch(() => {});
            let family = null;
            // Tracks where in the request lifecycle a failure occurred, so the
            // diagnostic can distinguish before-dispatch, transport, parsing and
            // extraction failures (R6G.2).
            let phase = "before-dispatch";
            try {
                const service = await getService();
                let profiles;
                try { profiles = service.getSupportedProfiles(); }
                catch (error) {
                    const status = profileAvailabilityStatus(error);
                    throw Object.assign(new Error(error?.message || "Saved profiles are unavailable."), { code: status, cause: error });
                }
                if (!Array.isArray(profiles)) throw Object.assign(new Error("Saved profile enumeration returned an invalid result."), { code: "profile-unavailable" });
                let profile;
                try { profile = service.getProfile(profileId); }
                catch (error) { throw Object.assign(new Error("Selected Memory profile was deleted or is unavailable."), { code: "missing-profile", cause: error }); }
                if (!profiles.some(item => item?.id === profileId)) {
                    throw Object.assign(new Error("Selected profile is no longer supported by the host Connection Manager."), { code: "unsupported-profile" });
                }
                const family_ = inspectProfile(profile, service);
                family = family_;
                if (controller.signal.aborted) throw Object.assign(new Error("Memory request was cancelled before provider dispatch."), { name: "AbortError" });
                const generation = getGenerationSettings();
                const payload = buildSamplerPayload(family, generation, profile);
                phase = "transport";
                const response = await Promise.race([
                    service.sendRequest(profileId, structured ? String(prompt || "") + "\n\n" + KNOWLEDGE_RESPONSE_INSTRUCTIONS : prompt, generation.maxTokens, {
                        stream: false,
                        signal: controller.signal,
                        extractData: false,
                        includePreset: false,
                        includeInstruct: false,
                        instructSettings: {}
                    }, payload),
                    timeout,
                    aborted
                ]);
                phase = "parsing";
                const parsed = parseStructuredResponse(response, structured);
                if (!structured && (parsed.observations.length || parsed.disclosures.length || parsed.knowledgeTransitions.length)) {
                    throw Object.assign(new Error("Legacy claim-only requests cannot publish knowledge-plane records."), { code: "invalid-response" });
                }
                phase = "extraction";
                // Generate deterministic, conversation-scoped, chunk-context-derived
                // fallback hierarchy keys at the trusted adapter boundary for any
                // claim the provider did not populate. Explicitly supplied hierarchy
                // values are preserved; only missing/empty keys receive a fallback.
                const fallbackKeys = await deriveFallbackHierarchyKeys(identity, { chunkId, chunkOrdinal, ownedRanges });
                const hasExplicitKey = value => typeof value === "string" && value.trim().length > 0;
                const proposals = parsed.claims.map(proposal => ({
                    ...proposal,
                    sceneKey: hasExplicitKey(proposal.sceneKey) ? proposal.sceneKey : fallbackKeys.sceneKey,
                    chapterKey: hasExplicitKey(proposal.chapterKey) ? proposal.chapterKey : fallbackKeys.chapterKey
                }));
                const grounded = structured
                    ? await validateStructuredMemoryClaims(proposals, sources, identity, ownedRanges, priorClaims)
                    : await validateGroundedMemoryClaims(parsed.claims, sources, identity);

                // Extract skipped claim diagnostics from the forgiving validator.
                const claimSkipped = Array.isArray(grounded.rejected) ? grounded.rejected.map(item => ({
                    kind: "claim", index: item.index, id: typeof item.id === "string" ? item.id : null,
                    reason: Array.isArray(item.errors) ? item.errors.join("; ") : String(item.errors)
                })) : [];

                const normalizedKnowledge = structured
                    ? await mapProviderKnowledgeClaimReferences({
                        observations: Array.isArray(parsed.observations) ? parsed.observations : [],
                        disclosures: Array.isArray(parsed.disclosures) ? parsed.disclosures : [],
                        knowledgeTransitions: Array.isArray(parsed.knowledgeTransitions) ? parsed.knowledgeTransitions : []
                    }, proposals, grounded.accepted, grounded.providerIdMap)
                    : { observations: [], disclosures: [], knowledgeTransitions: [] };
                const knowledge = await validateProposedKnowledgeRecords(normalizedKnowledge,
                    grounded.accepted, identity, sources, ownedRanges);

                // Extract skipped/record diagnostics from the forgiving validator.
                const knowledgeRejected = Array.isArray(knowledge.rejected) ? knowledge.rejected.map(item => ({
                    kind: item.kind || "knowledge", index: item.index,
                    reason: item.reason || "knowledge-record-rejected"
                })) : [];
                const knowledgeSkipped = Array.isArray(knowledge.skipped) ? knowledge.skipped.map(item => ({
                    kind: item.kind || "knowledge", index: item.index,
                    reason: item.reason || "knowledge-record-skipped",
                    ...(item.candidate ? { candidate: item.candidate } : {}),
                    ...(item.disambiguation ? { disambiguation: item.disambiguation } : {}),
                    ...(item.matchedCandidates ? { matchedCandidates: item.matchedCandidates } : {}),
                    ...(item.diagnosticReason ? { diagnosticReason: item.diagnosticReason } : {})
                })) : [];

                const allSkipped = [...claimSkipped, ...knowledgeRejected, ...knowledgeSkipped];
                const usableCount = grounded.accepted.length + knowledge.accepted.observations.length +
                    knowledge.accepted.disclosures.length + knowledge.accepted.transitions.length;

                const totalProviderRecords = parsed.claims.length +
                    (Array.isArray(parsed.observations) ? parsed.observations.length : 0) +
                    (Array.isArray(parsed.disclosures) ? parsed.disclosures.length : 0) +
                    (Array.isArray(parsed.knowledgeTransitions) ? parsed.knowledgeTransitions.length : 0);

                // Only classify as invalid-response when the response is genuinely
                // unparseable or contains provider records but zero usable extraction records.
                // An empty extraction (no claims and no knowledge records) is valid.
                if (totalProviderRecords > 0 && usableCount === 0) {
                    throw Object.assign(new Error("Memory response contained no usable extraction records."), {
                        code: "invalid-response",
                        details: { validation: "empty-extraction", skipped: allSkipped.slice(0, 20) }
                    });
                }

                const skippedDetail = allSkipped.slice(0, 20).map(item => {
                    const base = item.kind + "[" + item.index + "]: " + String(item.reason || "record-skipped");
                    const extra = [
                        item.candidate ? "candidate=" + JSON.stringify(item.candidate) : "",
                        item.diagnosticReason ? "reason=" + item.diagnosticReason : "",
                        item.id ? "id=" + String(item.id).slice(0, 100) : ""
                    ].filter(Boolean).join(", ");
                    return extra ? base + " (" + extra + ")" : base;
                }).join(" | ");
                if (skippedDetail) {
                    console.warn("[FictionLab] Extraction records skipped (valid records still publish): " + skippedDetail);
                }

                return { status: "success", profileId, sourceFingerprint, claims: grounded.accepted,
                    knowledge: knowledge.accepted,
                    ...(knowledgeSkipped.length ? { knowledgeSkipped } : {}),
                    ...(allSkipped.length ? { extractionSkipped: allSkipped } : {}),
                    ...(usableCount < parsed.claims.length +
                        (Array.isArray(parsed.observations) ? parsed.observations.length : 0) +
                        (Array.isArray(parsed.disclosures) ? parsed.disclosures.length : 0) +
                        (Array.isArray(parsed.knowledgeTransitions) ? parsed.knowledgeTransitions.length : 0)
                        ? { extractionPartial: true } : {}) };
            } catch (error) {
                const diagnostic = buildDiagnostic(error, timedOut, signal, phase, family?.source);
                return {
                    status: diagnostic.code,
                    error: diagnostic.message,
                    code: diagnostic.code,
                    // Bounded structured diagnostic, safe to surface in the UI and persist.
                    diagnostic: {
                        code: diagnostic.code,
                        details: diagnostic.details || null,
                        httpStatus: diagnostic.httpStatus,
                        httpStatusText: diagnostic.httpStatusText,
                        phase: diagnostic.phase,
                        provider: diagnostic.provider,
                        message: diagnostic.message,
                        retryable: diagnostic.retryable
                    }
                };
            } finally {
                if (timer !== null) clearTimer(timer);
                if (abortListener) controller.signal.removeEventListener("abort", abortListener);
                signal?.removeEventListener?.("abort", abortFromCaller);
            }
        })();
        inFlight.set(key, task);
        try { return await task; }
        finally { if (inFlight.get(key) === task) inFlight.delete(key); }
    }


    async function requestHierarchy({kind,input,identity,sourceFingerprint,signal,timeoutMs: requestTimeoutMs}={}) {
        if(!["scene","chapter","arc","volume"].includes(kind)||!identity?.valid||typeof sourceFingerprint!=="string"||!input||typeof input!=="object")return{status:"invalid-request"};
        if(signal?.aborted)return{status:"cancelled"};const profileId=getSelection();if(!profileId)return{status:"missing-profile"};
        const key=identity.storageKey+":"+sourceFingerprint+":hierarchy:"+kind+":"+(input.expectedChildIds||input.expectedClaimIds||[]).join(",");
        if(inFlight.has(key))return inFlight.get(key);
        const task=(async()=>{
            let timer=null, timedOut=false, family=null;
            const controller=new AbortController();const abort=()=>controller.abort(signal?.reason||"cancelled");signal?.addEventListener?.("abort",abort,{once:true});
            const effectiveTimeoutMs = Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs > 0
                ? Math.min(300000, Math.max(1000, requestTimeoutMs)) : timeoutMs;
            const timeout = new Promise((_, reject) => {
                timer = setTimer(() => {
                    timedOut = true;
                    controller.abort("memory-timeout");
                    reject(Object.assign(new Error("Memory provider request timed out."), { code: "memory-timeout" }));
                }, effectiveTimeoutMs);
            });
            const aborted = new Promise((_, reject) => {
                const abortListener = () => reject(Object.assign(new Error("Memory provider request was cancelled."), { name: "AbortError", code: "cancelled" }));
                if (controller.signal.aborted) abortListener();
                else controller.signal.addEventListener("abort", abortListener, { once: true });
            });
            void aborted.catch(() => {}); void timeout.catch(() => {});
            try {
                const service=await getService();const profiles=service.getSupportedProfiles();if(!Array.isArray(profiles)||!profiles.some(p=>p?.id===profileId))return{status:"missing-profile"};
                family=inspectProfile(service.getProfile(profileId),service);if (controller.signal.aborted) throw Object.assign(new Error("Memory provider request was cancelled before provider dispatch."), { name: "AbortError" });
                const settings=getGenerationSettings();
                let instructions = "Generate one grounded "+kind+" summary. Return ONE JSON object only with exactly these fields: title (short 3-6 word evocative title, no 'Scene N' prefix, or null); summary (concise narrative prose only, no static character sheets, appearance specs, stats, skill inventories, starting money, or pre-story bio lists unless newly revealed, changed, or acted upon); location (exact current physical location where this takes place, or null, never a destination being traveled toward); namedCharacters (only specifically named characters active here, no generic crowds such as porters, newsboys, students, guards); unresolvedThreads (short open goal/question/thread, or empty array); contradictions ([{ claimIds: [\"id1\",\"id2\"], description: \"Brief description\" }] or []). Never output claimIds, childIds, sourceRanges, chronology, speakerAttribution, or dialogueReferences; the host attaches those deterministically. Forbidden in summary prose: \"Present in scene:\", \"Other explicitly present:\", \"Scene participants are not identified\", \"speaker metadata\", \"source-attested\", \"unverified\", \"reported\", \"rumour\"/\"rumor\", \"claim\". Do not list unnamed background crowds in namedCharacters. Do not list a destination or organization as location.";
                if (kind === "scene") instructions += " Write 2-5 concise sentences (target under 700 characters, hard max 1,200 unless the scene is unusually dense) summarizing what happened, what changed, key dialogue, promises, decisions, discoveries, and unresolved threads.";
                else if (kind === "chapter") instructions += " You are receiving child scene summaries ONLY, not raw claims. Synthesize them into 1 cohesive paragraph that compresses upward, targeting 40-60% of the combined child summary length and strictly shorter than the sum of children when there are 2 or more children. Keep turning points, outcomes, relationship shifts, promises, contradictions, and open threads. Strip micro-details and repeated physical descriptions. Do not copy-paste child scene paragraphs back-to-back.";
                else instructions += " Synthesize child chapter/arc summaries ONLY into a concise high-level synthesis targeting under 50% of the combined child length, focusing on major trajectory, stakes, resolved versus open threads, and character shifts.";
                if (input && typeof input.condenseTargetChars === "number") instructions += " IMPORTANT: Your previous draft exceeded the compression target. Rewrite in under " + Number(input.condenseTargetChars) + " characters while preserving all key events, outcomes, contradictions, and open threads.";
                const prompt = instructions + "\n" + JSON.stringify(input);
                const response=await Promise.race([
                    service.sendRequest(profileId,prompt,settings.maxTokens,
                        {stream:false,signal:controller.signal,extractData: false,includePreset:false,includeInstruct:false,instructSettings:{}},
                        buildSamplerPayload(family,settings,service.getProfile(profileId))),
                    timeout, aborted
                ]);
                const finishReason = responseFinishReason(response);
                if (["length","max_tokens","max-tokens","maxtokens"].includes(String(finishReason || "").toLowerCase())) {
                    const message = "Hierarchy response was truncated: provider finish_reason=" + finishReason + " (completion-token limit reached).";
                    return { status: "invalid-response", error: message, code: "invalid-response",
                        diagnostic: { code: "invalid-response", message: sanitizeDiagnosticText(message), phase: "transport", provider: family?.source || null, httpStatus: null, httpStatusText: null, retryable: false, details: null } };
                }
                const raw=responseText(response);if(typeof raw!=="string"||!raw.trim()||raw.length>250000)return{status:"invalid-response",error:"Hierarchy response parsing failed: empty, non-text or oversized provider content."};
                const candidate=extractJsonObject(raw);if(!candidate)return{status:"invalid-response",error:"Hierarchy response parsing failed: no JSON object found in provider content."};
                let record;try{record=JSON.parse(candidate);}catch(error){return{status:"invalid-response",error:"Hierarchy response parsing failed: JSON syntax error; response may be malformed or truncated."};}
                return{status:"success",record};
            }catch(error){const diagnostic=buildDiagnostic(error,timedOut,signal,"transport",family?.source);return{status:diagnostic.code,error:diagnostic.message,code:diagnostic.code,diagnostic:{code:diagnostic.code,httpStatus:diagnostic.httpStatus,httpStatusText:diagnostic.httpStatusText,phase:diagnostic.phase,provider:diagnostic.provider,message:diagnostic.message,retryable:diagnostic.retryable}};}finally{
                if (timer !== null) clearTimer(timer);
                signal?.removeEventListener?.("abort",abort);
            }
        })();inFlight.set(key,task);try{return await task;}finally{if(inFlight.get(key)===task)inFlight.delete(key);}
    }

    async function getCompactionProfileIdentity() {
        const profileId = getSelection();
        if (!profileId) return null;
        try {
            const service = await getService();
            const profiles = service.getSupportedProfiles();
            if (!Array.isArray(profiles) || !profiles.some(item => item?.id === profileId)) return null;
            const profile = service.getProfile(profileId);
            const family = inspectProfile(profile, service);
            return {
                profileId, model: String(profile.model || ""),
                providerFamily: family.family, provider: family.source,
                endpointHash: await sha256Hex(String(profile["api-url"] || "")),
                generationSettings: getGenerationSettings()
            };
        } catch { return null; }
    }

    async function requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation, signal, timeoutMs: requestTimeoutMs } = {}) {
        if (!identity?.valid || typeof sourceFingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(sourceFingerprint) ||
            typeof fenceHash !== "string" || !/^[a-f0-9]{64}$/i.test(fenceHash) ||
            !Number.isSafeInteger(generation) || generation < 1 || input?.status !== "ok" ||
            !Array.isArray(input.segments) || !input.segments.length || input.sourceFingerprint !== sourceFingerprint ||
            input.identity?.chatId !== identity.chatId || input.identity?.branchId !== identity.branchId) {
            return { status: "invalid-request" };
        }
        if (signal?.aborted) return { status: "cancelled" };
        const profileId = getSelection();
        if (!profileId) return { status: "missing-profile" };
        const key = identity.storageKey + ":" + sourceFingerprint + ":r4c:" + generation + ":" + fenceHash;
        if (inFlight.has(key)) return inFlight.get(key);
        const task = (async () => {
            let timer = null, timedOut = false, family = null;
            const controller = new AbortController();
            const abort = () => controller.abort(signal?.reason || "cancelled");
            signal?.addEventListener?.("abort", abort, { once: true });
            const effectiveTimeoutMs = Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs > 0
                ? Math.min(300000, Math.max(1000, requestTimeoutMs)) : timeoutMs;
            const timeout = new Promise((_, reject) => {
                timer = setTimer(() => {
                    timedOut = true;
                    controller.abort("memory-timeout");
                    reject(Object.assign(new Error("Memory provider request timed out."), { code: "memory-timeout" }));
                }, effectiveTimeoutMs);
            });
            const aborted = new Promise((_, reject) => {
                const abortListener = () => reject(Object.assign(new Error("Memory provider request was cancelled."), { name: "AbortError", code: "cancelled" }));
                if (controller.signal.aborted) abortListener();
                else controller.signal.addEventListener("abort", abortListener, { once: true });
            });
            void aborted.catch(() => {}); void timeout.catch(() => {});
            try {
                const service = await getService();
                const profiles = service.getSupportedProfiles();
                if (!Array.isArray(profiles) || !profiles.some(item => item?.id === profileId)) return { status: "missing-profile" };
                family = inspectProfile(service.getProfile(profileId), service);
                if (controller.signal.aborted) throw Object.assign(new Error("Memory provider request was cancelled before provider dispatch."), { name: "AbortError" });
                const settings = getGenerationSettings();
                const prompt = [
                    "Compact only the supplied validated claim segments. Return JSON only with a segments array.",
                    "Return exactly one segment for each input claim, in the same order. Do not add, omit, merge, split or reorder claims.",
                    "Each output segment must echo claimId, summaryIds, summaryMaterial, sourceRefs, chronology, certainty, polarity, eventTime, temporalQualifier, threadId, sourceContentStatus, relation, attribution, visibility, circulationOrigin and visibilityLocation exactly.",
                    "Only shorten the text field. Do not add facts, causality, chronology, participants, locations, origins, certainty or awareness.",
                    "Do not rewrite verbatim dialogue. No source transcript or evidence quote is supplied.",
                    "Fence: " + fenceHash + " | generation: " + generation,
                    JSON.stringify(input)
                ].join("\n");
                const response = await Promise.race([
                    service.sendRequest(profileId, prompt, settings.maxTokens,
                        { stream: false, signal: controller.signal, extractData: false,
                            includePreset: false, includeInstruct: false, instructSettings: {} },
                        buildSamplerPayload(family, settings, service.getProfile(profileId))),
                    timeout, aborted
                ]);
                const finishReason = responseFinishReason(response);
                if (["length","max_tokens","max-tokens","maxtokens"].includes(String(finishReason || "").toLowerCase())) {
                    const message = "Compaction response was truncated: provider finish_reason=" + finishReason + " (completion-token limit reached).";
                    return { status: "invalid-response", error: message, code: "invalid-response",
                        diagnostic: { code: "invalid-response", message: sanitizeDiagnosticText(message), phase: "transport", provider: family?.source || null, httpStatus: null, httpStatusText: null, retryable: false, details: null } };
                }
                const raw = responseText(response);
                if (typeof raw !== "string" || !raw.trim() || raw.length > 250000) return { status: "invalid-response", error: "Compaction response parsing failed: empty, non-text or oversized provider content." };
                const candidate = extractJsonObject(raw);
                if (!candidate) return { status: "invalid-response", error: "Compaction response parsing failed: no JSON object was found in provider content." };
                let record;
                try { record = JSON.parse(candidate); }
                catch (error) { return { status: "invalid-response", error: "Compaction response parsing failed: JSON syntax error; response may be malformed or truncated." }; }
                return { status: "success", record };
            } catch (error) {
                const diagnostic = buildDiagnostic(error, timedOut, signal, "transport", family?.source);
                return { status: diagnostic.code, error: diagnostic.message, code: diagnostic.code,
                    diagnostic: { code: diagnostic.code, httpStatus: diagnostic.httpStatus,
                        httpStatusText: diagnostic.httpStatusText, phase: diagnostic.phase,
                        provider: diagnostic.provider, message: diagnostic.message, retryable: diagnostic.retryable } };
            } finally {
                if (timer !== null) clearTimer(timer);
                signal?.removeEventListener?.("abort", abort);
            }
        })();
        inFlight.set(key, task);
        try { return await task; }
        finally { if (inFlight.get(key) === task) inFlight.delete(key); }
    }

    return Object.freeze({
        listProfiles, selectProfile, getSelection, getGenerationSettings,
        updateGenerationSettings, saveGenerationSettings, getRuntimeSettings, updateRuntimeSettings, saveRuntimeSettings, requestMemory, requestHierarchy, requestCompaction, getCompactionProfileIdentity
    });
}
