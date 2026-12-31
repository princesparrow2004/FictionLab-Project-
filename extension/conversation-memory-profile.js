import { validateGroundedMemoryClaims } from "./conversation-memory.js";
import { validateStructuredMemoryClaims } from "./conversation-memory-structured.js";
import { validateProposedKnowledgeRecords, KNOWLEDGE_LIMITS } from "./conversation-memory-knowledge.js";
import { sha256Hex } from "./runtime-contract.js";

export const MEMORY_PROFILE_MIN_HOST_VERSION = "1.20.2";

export const DEFAULT_MEMORY_GENERATION_SETTINGS = Object.freeze({
    temperature: 0.2,
    topP: 0.9,
    topK: 40,
    minP: 0,
    repetitionPenalty: 1,
    frequencyPenalty: 0,
    presencePenalty: 0,
    maxTokens: 1200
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
    azure_openai: ["temperature", "top_p", "frequency_penalty", "presence_penalty"]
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
        topP: number("topP", 0.9, 0, 1),
        topK: number("topK", 40, 0, 1000, true),
        minP: number("minP", 0, 0, 1),
        repetitionPenalty: number("repetitionPenalty", 1, 0, 3),
        frequencyPenalty: number("frequencyPenalty", 0, -2, 2),
        presencePenalty: number("presencePenalty", 0, -2, 2),
        maxTokens: number("maxTokens", 1200, 16, 8192, true)
    };
}

function profileFamily(profile, apiMap) {
    if (apiMap?.selected === "openai") {
        const source = apiMap.source;
        if (typeof source !== "string" || !source) {
            throw Object.assign(new Error("The saved profile has no supported Chat Completion source."), { code: "unsupported-profile" });
        }
        if (source === "custom") {
            throw Object.assign(new Error("Custom profiles are not supported for Memory generation: SillyTavern rebuilds Custom request settings from the active chat settings, so independent sampler isolation cannot be guaranteed. This also rejects legacy Custom profiles that may fall back to active credentials."), { code: "unsupported-profile" });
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
            throw Object.assign(new Error("OpenRouter profiles with provider-routing overrides are not supported by the Memory adapter."), { code: "unsupported-profile" });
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

function buildSamplerPayload(family, settings) {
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
    for (const key of keys) payload[key] = values[key];
    // Profile-saved additional parameters and prompt post-processing are merged
    // by the host after profile lookup. Explicit empty overrides clear both.
    if (family.family === "chat-completion") {
        payload.additional_parameters = {};
        payload.custom_prompt_post_processing = "";
    }
    return payload;
}

function parseStructuredResponse(result, requireKnowledge = true) {
    const raw = typeof result === "string" ? result : result?.content;
    if (typeof raw !== "string" || !raw.trim() || raw.length > 4_000_000) {
        throw Object.assign(new Error("Memory provider returned an empty, non-text or oversized response."), { code: "invalid-response" });
    }
    const cleaned = raw.trim().replace(/^\u0060{3}(?:json)?\s*/i, "").replace(/\s*\u0060{3}$/i, "");
    let parsed;
    try { parsed = JSON.parse(cleaned); }
    catch { throw Object.assign(new Error("Memory provider response was not valid JSON."), { code: "invalid-response" }); }
    const knowledgeKeys = ["observations", "disclosures", "knowledgeTransitions"];
    const hasKnowledgeFields = parsed && knowledgeKeys.some(key => Object.prototype.hasOwnProperty.call(parsed, key));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.claims) ||
        (requireKnowledge || hasKnowledgeFields) && knowledgeKeys.some(key => !Array.isArray(parsed[key])) ||
        parsed.claims.length > 2000 ||
        (Array.isArray(parsed.observations) && parsed.observations.length > KNOWLEDGE_LIMITS.maxObservations) ||
        (Array.isArray(parsed.disclosures) && parsed.disclosures.length > KNOWLEDGE_LIMITS.maxDisclosures) ||
        (Array.isArray(parsed.knowledgeTransitions) && parsed.knowledgeTransitions.length > KNOWLEDGE_LIMITS.maxTransitions)) {
        throw Object.assign(new Error("Memory provider response must contain bounded claims and, for structured chunks, complete knowledge arrays."), { code: "invalid-response" });
    }
    if (!hasKnowledgeFields) {
        parsed.observations = [];
        parsed.disclosures = [];
        parsed.knowledgeTransitions = [];
    }
    return parsed;
}

const KNOWLEDGE_RESPONSE_INSTRUCTIONS = `
Return one JSON object with exactly these top-level arrays: claims, observations, disclosures, knowledgeTransitions. Return all four arrays even when empty. Do not omit an array or return null.

Knowledge proposals are evidence-linked candidates only. Never infer that a character knows, witnessed, read, heard, received or acquired information from presence, role, speaker labels, addressee/recipient metadata, group membership, adjacency, chronology alone or model confidence. Never propose state "knows" or "unaware". Preserve uncertainty.

Observation proposal shape:
{"claimId":"the matching claims[].id from this same response (temporary reference)","characterCandidate":"name appearing in cited evidence","mode":"saw|heard|overheard|read|participated|explicitly-narrated","scope":"only the exact externally supported content","limitations":["explicitly supported limitation"],"supportGroups":[[{"messageId":"source message ID","evidenceQuote":"exact source slice"}]]}

Disclosure proposal shape:
{"claimId":"the matching claims[].id from this same response (temporary reference)","providerCandidate":"speaker name appearing in evidence","recipientCandidates":["one explicit recipient name"],"channel":"spoken|written|observed-action|explicitly-narrated","supportGroups":[[{"messageId":"source message ID","evidenceQuote":"exact source slice"}]]}

Knowledge transition proposal shape:
{"claimId":"the matching claims[].id from this same response (temporary reference)","characterCandidate":"character name appearing in cited evidence","state":"believes|suspects|mistaken|unknown","acquisition":{"kind":"observation|disclosure","characterCandidate":"the acquisition character name","supportGroups":[[{"messageId":"source message ID","evidenceQuote":"exact source slice"}]]},"supportGroups":[[{"messageId":"source message ID","evidenceQuote":"exact source slice"}]]}

Every claimId must identify a claim in this same response. The acquisition descriptor may cite exact source evidence from any message in the canonical source snapshot, including earlier chunks; it only identifies a persisted candidate and does not prove acquisition or grant knowledge. Support groups are alternatives (OR); references inside each group are conjunctive (AND). Provide only the source message ID and exact source quote for knowledge evidence. Do not provide offsets; the adapter locates a unique exact occurrence inside chunk-owned ranges. Repeated or ambiguous occurrences are rejected. Do not invent or normalize quotes. Do not emit provider IDs, character IDs, record IDs, hashes, chronology, ordinals, statuses, verification flags, receipts, permission flags or delivery/read assertions. Optional hierarchy grouping may be proposed on claims with bounded arcKey and volumeKey strings (maximum 120 characters each). A volumeKey requires an arcKey. These are model-proposed organizational boundaries, not facts; do not infer them from timestamps, chapter names, message counts or arbitrary grouping rules. Omit both keys when no explicit grouping proposal is supported. The adapter derives all identity and provenance fields.
`;

// Keep this stable-ID projection byte-for-byte aligned with validateStructuredMemoryClaims.
async function mapProviderKnowledgeClaimReferences(knowledge, proposals, acceptedClaims) {
    const providerToStable = new Map();
    const acceptedIds = new Set(acceptedClaims.map(claim => claim.id));
    for (const proposal of proposals) {
        const relation = typeof proposal.relation === "string"
            ? { type: proposal.relation, targetClaimId: proposal.targetClaimId ?? null }
            : proposal.relation;
        const subjectCandidate = proposal.subject == null ? null : proposal.subject.trim();
        const reportedSpeakerCandidate = proposal.reportedSpeaker == null ? null : proposal.reportedSpeaker.trim();
        const stableId = "memory-claim:" + await sha256Hex(JSON.stringify({
            kind: proposal.kind, text: proposal.text.trim().normalize("NFKC").replace(/\s+/g, " "),
            subjectCandidate: subjectCandidate?.toLocaleLowerCase() || null,
            reportedSpeakerCandidate: reportedSpeakerCandidate?.toLocaleLowerCase() || null,
            certainty: proposal.certainty, polarity: proposal.polarity,
            eventTime: proposal.eventTime ?? null, temporalQualifier: proposal.temporalQualifier ?? null,
            sceneKey: proposal.sceneKey.trim(), chapterKey: proposal.chapterKey.trim(),
            arcKey: proposal.arcKey == null ? null : proposal.arcKey.trim(),
            volumeKey: proposal.volumeKey == null ? null : proposal.volumeKey.trim(),
            relation: { type: relation.type, targetClaimId: relation.targetClaimId ?? null }
        }));
        if (typeof proposal.id !== "string" || providerToStable.has(proposal.id) ||
            (acceptedIds.has(proposal.id) && proposal.id !== stableId) || !acceptedIds.has(stableId)) {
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

function errorStatus(error, timedOut, externalSignal) {
    if (timedOut || error?.code === "memory-timeout") return "timeout";
    if (externalSignal?.aborted || error?.name === "AbortError" || error?.code === "ABORT_ERR") return "cancelled";
    const code = String(error?.code || error?.error?.code || "").toLowerCase();
    const status = Number(error?.status ?? error?.statusCode ?? error?.response?.status ?? error?.error?.status);
    if (code === "missing-profile") return "missing-profile";
    if (code === "unsupported-profile") return "unsupported-profile";
    if (code === "manager-disabled" || /Connection Manager is not available/i.test(error?.message || "")) return "manager-disabled";
    if (code === "unsupported-host-api") return "unsupported-host-api";
    if (code === "invalid-response") return "invalid-response";
    if (code === "profile-unavailable") return "profile-unavailable";
    if (status === 401 || /invalid[_ -]?api[_ -]?key|unauthorized|authentication/i.test(code)) return "authentication-failed";
    if (status === 403 || /forbidden|permission[_ -]?denied|not[_ -]?authorized/i.test(code)) return "authorization-failed";
    if ([400, 404, 405, 413, 422].includes(status) || /invalid[_ -]?request|bad[_ -]?request|model[_ -]?not[_ -]?found|unsupported[_ -]?model|context[_ -]?length/i.test(code)) {
        return /model[_ -]?not[_ -]?found|unsupported[_ -]?model/i.test(code) ? "unsupported-model" : "invalid-request";
    }
    if (status === 429 || /rate[_ -]?limit|too[_ -]?many[_ -]?requests/i.test(code)) return "rate-limited";
    if (Number.isFinite(status) && status >= 500 && status <= 599) return "provider-server-error";
    if (/econnreset|econnrefused|etimedout|enotfound|eai_again|networkerror|fetch[_ -]?failed|socket[_ -]?hang[_ -]?up/i.test(code)) return "network-error";
    if (error?.name === "TypeError" && /fetch|network|socket/i.test(error?.message || "")) return "network-error";
    return "unknown-provider-error";
}

/**
 * Isolated saved-profile request adapter. It persists only a profile ID and
 * FictionLab-owned sampler settings. It never writes memory records; callers
 * must validate and commit accepted claims through the memory store separately.
 */
export function createMemoryProfileAdapter({
    getContext = () => globalThis.SillyTavern?.getContext?.() || {},
    loadService = () => import("../../../shared.js"),
    timeoutMs = 60000,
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

    function saveSettings() {
        const context = getContext() || {};
        const save = context.saveSettingsDebounced || globalThis.saveSettingsDebounced;
        if (typeof save === "function") save.call(context);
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
            provider: family.source,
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

    function updateGenerationSettings(values) {
        settingsRoot().memoryGeneration = normalizeGenerationSettings({ ...getGenerationSettings(), ...values });
        saveSettings();
        return getGenerationSettings();
    }

    async function requestMemory({ prompt, identity, sources, sourceFingerprint, signal, generationId, chunkId, chunkLeaseToken, structured = false, ownedRanges = [], priorClaims = [] } = {}) {
        if (!identity?.valid || typeof identity.chatId !== "string" || typeof sourceFingerprint !== "string" || !Array.isArray(sources)) {
            return { status: "invalid-request", error: "A valid chat identity, source fingerprint and source snapshot are required." };
        }
        const profileId = getSelection();
        if (!profileId) return { status: "missing-profile", error: "Select a saved Memory profile first." };
        if (signal?.aborted) return { status: "cancelled", error: "Memory request was cancelled." };
        const requestScope = chunkId ? [generationId || "", chunkId, chunkLeaseToken || ""].join(":") : "legacy";
        const key = identity.storageKey + ":" + sourceFingerprint + ":" + requestScope;
        if (inFlight.has(key)) return inFlight.get(key);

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
                }, timeoutMs);
            });
            // The service module may still be loading when cancellation/timeout fires.
            // Attach handlers now so an early rejection is never unhandled.
            void aborted.catch(() => {});
            void timeout.catch(() => {});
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
                const family = inspectProfile(profile, service);
                if (controller.signal.aborted) throw Object.assign(new Error("Memory request was cancelled before provider dispatch."), { name: "AbortError" });
                const generation = getGenerationSettings();
                const payload = buildSamplerPayload(family, generation);
                const response = await Promise.race([
                    service.sendRequest(profileId, structured ? String(prompt || "") + "\n\n" + KNOWLEDGE_RESPONSE_INSTRUCTIONS : prompt, generation.maxTokens, {
                        stream: false,
                        signal: controller.signal,
                        extractData: true,
                        includePreset: false,
                        includeInstruct: false,
                        instructSettings: {}
                    }, payload),
                    timeout,
                    aborted
                ]);
                const parsed = parseStructuredResponse(response, structured);
                if (!structured && (parsed.observations.length || parsed.disclosures.length || parsed.knowledgeTransitions.length)) {
                    throw Object.assign(new Error("Legacy claim-only requests cannot publish knowledge-plane records."), { code: "invalid-response" });
                }
                const grounded = structured
                    ? await validateStructuredMemoryClaims(parsed.claims, sources, identity, ownedRanges, priorClaims)
                    : await validateGroundedMemoryClaims(parsed.claims, sources, identity);
                if (grounded.rejected.length || grounded.accepted.length !== parsed.claims.length) {
                    console.warn("[FictionLab] Structured memory claim validation rejected a provider response.",
                        grounded.rejected.map(item => ({ index: item.index, errors: item.errors })));
                    throw Object.assign(new Error("Memory response failed source/evidence validation; no claims were accepted."), { code: "invalid-response" });
                }
                const normalizedKnowledge = structured
                    ? await mapProviderKnowledgeClaimReferences({
                        observations: parsed.observations,
                        disclosures: parsed.disclosures,
                        knowledgeTransitions: parsed.knowledgeTransitions
                    }, parsed.claims, grounded.accepted)
                    : { observations: [], disclosures: [], knowledgeTransitions: [] };
                const knowledge = await validateProposedKnowledgeRecords(normalizedKnowledge,
                    grounded.accepted, identity, sources, ownedRanges);
                if (knowledge.rejected.length) {
                    throw Object.assign(new Error("Memory response failed complete knowledge-plane validation."), { code: "invalid-response" });
                }
                return { status: "success", profileId, sourceFingerprint, claims: grounded.accepted,
                    knowledge: knowledge.accepted };
            } catch (error) {
                const status = errorStatus(error, timedOut, signal);
                return { status, error: "Memory provider request failed.", code: status };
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


    async function requestHierarchy({kind,input,identity,sourceFingerprint,signal}={}) {
        if(!["scene","chapter","arc","volume"].includes(kind)||!identity?.valid||typeof sourceFingerprint!=="string"||!input||typeof input!=="object")return{status:"invalid-request"};
        if(signal?.aborted)return{status:"cancelled"};const profileId=getSelection();if(!profileId)return{status:"missing-profile"};
        const key=identity.storageKey+":"+sourceFingerprint+":hierarchy:"+kind+":"+(input.expectedChildIds||input.expectedClaimIds||[]).join(",");
        if(inFlight.has(key))return inFlight.get(key);
        const task=(async()=>{let timer=null;const controller=new AbortController();const abort=()=>controller.abort(signal?.reason||"cancelled");signal?.addEventListener?.("abort",abort,{once:true});
          try{const service=await getService();const profiles=service.getSupportedProfiles();if(!Array.isArray(profiles)||!profiles.some(p=>p?.id===profileId))return{status:"missing-profile"};
            const family=inspectProfile(service.getProfile(profileId),service),settings=getGenerationSettings();
            const prompt="Generate one grounded "+kind+" summary. Return JSON only: summary, claimIds, sourceRanges, childIds, chronology, unresolvedThreads, uncertainty, speakerAttribution, contradictions, dialogueReferences. Include all expected references exactly once; never invent support, chronology, attribution or dialogue. Preserve uncertainty and contradictions.\n"+JSON.stringify(input);
            // The host request service owns its transport deadline. The adapter
            // still forwards cancellation; racing a second timer here can expire
            // a healthy provider request while the host is serializing its prompt.
            const response=await service.sendRequest(profileId,prompt,settings.maxTokens,
                {stream:false,signal:controller.signal,extractData:true,includePreset:false,includeInstruct:false,instructSettings:{}},
                buildSamplerPayload(family,settings));
            const raw=typeof response==="string"?response:response?.content;if(typeof raw!=="string"||!raw.trim()||raw.length>250000)return{status:"invalid-response"};
            let record;try{record=JSON.parse(raw.trim().replace(/^\u0060{3}(?:json)?\s*/i,"").replace(/\s*\u0060{3}$/i,""));}catch{return{status:"invalid-response"};}
            return{status:"success",record};
          }catch(error){return{status:errorStatus(error,false,signal)};}finally{signal?.removeEventListener?.("abort",abort);}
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

    async function requestCompaction({ input, identity, sourceFingerprint, fenceHash, generation, signal } = {}) {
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
            const controller = new AbortController();
            const abort = () => controller.abort(signal?.reason || "cancelled");
            signal?.addEventListener?.("abort", abort, { once: true });
            try {
                const service = await getService();
                const profiles = service.getSupportedProfiles();
                if (!Array.isArray(profiles) || !profiles.some(item => item?.id === profileId)) return { status: "missing-profile" };
                const family = inspectProfile(service.getProfile(profileId), service);
                const settings = getGenerationSettings();
                const prompt = [
                    "Compact only the supplied validated claim segments. Return JSON only with a segments array.",
                    "Return exactly one segment for each input claim, in the same order. Do not add, omit, merge, split or reorder claims.",
                    "Each output segment must echo claimId, summaryIds, summaryMaterial, sourceRefs, chronology, certainty, polarity, sourceContentStatus, relation, attribution, visibility, circulationOrigin and visibilityLocation exactly.",
                    "Only shorten the text field. Do not add facts, causality, chronology, participants, locations, origins, certainty or awareness.",
                    "Do not rewrite verbatim dialogue. No source transcript or evidence quote is supplied.",
                    "Fence: " + fenceHash + " | generation: " + generation,
                    JSON.stringify(input)
                ].join("\n");
                const response = await service.sendRequest(profileId, prompt, settings.maxTokens,
                    { stream: false, signal: controller.signal, extractData: true,
                        includePreset: false, includeInstruct: false, instructSettings: {} },
                    buildSamplerPayload(family, settings));
                const raw = typeof response === "string" ? response : response?.content;
                if (typeof raw !== "string" || !raw.trim() || raw.length > 250000) return { status: "invalid-response" };
                let record;
                try { record = JSON.parse(raw.trim().replace(/^\u0060{3}(?:json)?\s*/i, "").replace(/\s*\u0060{3}$/i, "")); }
                catch { return { status: "invalid-response" }; }
                return { status: "success", record };
            } catch (error) {
                return { status: errorStatus(error, false, signal) };
            } finally {
                signal?.removeEventListener?.("abort", abort);
            }
        })();
        inFlight.set(key, task);
        try { return await task; }
        finally { if (inFlight.get(key) === task) inFlight.delete(key); }
    }

    return Object.freeze({
        listProfiles, selectProfile, getSelection, getGenerationSettings,
        updateGenerationSettings, requestMemory, requestHierarchy, requestCompaction, getCompactionProfileIdentity
    });
}
