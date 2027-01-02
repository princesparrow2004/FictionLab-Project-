import { createInitialState, evaluateScenario, characterBridge, extractLatestStoryDate, resolveStoryDateForEvaluation, getResolvedEvaluationIndex } from "./lore-engine.js";
import { resolvePlaythroughIdentity } from "./playthrough-store.js";
import { buildEffectiveScenario, getScenarioEdits, editScenarioEntry, addScenarioEntry, deleteScenarioEntry, pinScenarioEntry, resetScenarioEdits } from "./playthrough-state.js";
import { assemblePrompt } from "./prompt-assembler.js";
import { buildDynamicPlaythroughPromptSource } from "./playthrough-runtime.js";
import { getChatKey, readChatState, persistChatState, loadChatState, bindScenarioBlueprint, bindScenarioBlueprintAtomically, importScenarioAtomically, resolveScenarioBlueprint, createBlueprintStorage, unwrapScenarioExport, sha256Hex, validateCanonicalPackage, assertUniqueLoreIds, createScenarioBackup, restoreScenarioBackup, createChatSnapshot, restoreChatSnapshot, resetChatState, replaceChatState, getVisibleBlueprintRecords, detachScenarioFromChat, listSavedScenarioBlueprints, deleteSavedScenarioBlueprint, FICTIONLAB_RECORD_TYPES } from "./runtime-contract.js";
import { createFictionLabGenerateInterceptor } from "./generation-guard.js";
import { createConversationMemoryStore } from "./conversation-memory-store.js";
import { resolveConversationMemoryIdentity, collectConversationSources } from "./conversation-memory.js";
import { createConversationMemoryRuntime } from "./conversation-memory-runtime.js";
import { createConversationMemoryJobStore } from "./conversation-memory-jobs.js";
import { createConversationMemoryWorker } from "./conversation-memory-worker.js";
import { createConversationMemoryChunkStore } from "./conversation-memory-chunk-store.js";
import { mountConversationMemoryUI } from "./conversation-memory-ui.js";
import { createMemoryProfileAdapter } from "./conversation-memory-profile.js";
import { retrieveConversationMemory } from "./conversation-memory-retrieval.js";
import { buildValidatedCompactionInput, validateCompactionProposal } from "./conversation-memory-compaction.js";
import { prepareConversationMemoryPrompt } from "./conversation-memory-interceptor.js";
import { canonicalPromptFenceSerialization, createPromptGenerationFence, verifyPromptGenerationFence } from "./conversation-memory-prompt-fence.js";
import { inspectGenerationDispatchContract } from "./conversation-memory-host-capability.js";
import { inspectLegacySillyTavernHooks } from "./conversation-memory-sillytavern-adapter.js";

// Inspect the real extension-facing context for the legacy awaited hooks. The
// host context currently exposes no version field, so this remains diagnostic;
// partial hooks are never promoted to strict replacement authority.
const legacySillyTavernHooks = inspectLegacySillyTavernHooks(
    globalThis.SillyTavern?.getContext?.() ?? null
);
const hostGenerationDispatchCapability = inspectGenerationDispatchContract(null);
if (!hostGenerationDispatchCapability.available) {
    console.warn("[FictionLab] R4C raw-turn prompt replacement is disabled on stock SillyTavern; R4B additive world-memory prompt injection remains active.",
        { reason: hostGenerationDispatchCapability.reason, legacyHooks: legacySillyTavernHooks });
}
import { mountMemoryProfileUI } from "./conversation-memory-profile-ui.js";
import { formatBudgetUsage, showInspectPopup, injectStructuredPromptSections, buildPromptPreviewReport, redactPromptAssembly, applyProviderTokenBudget, injectStructuredPromptSectionsAtomic, getPromptOverflowNotice } from "./inspect-ui.js";
import { selectScenarioImportFiles, readScenarioFileText, extractCanonicalZip, findScenarioCharacterAfterUnshallow, getStableCharacterAvatar, getUniqueScenarioAvatarFilename, startScenarioChatWithSource, resolveScenarioCoverUrl, setScenarioCoverForCharacter, fetchScenarioImageBlob, refreshScenarioAvatarImages, mergeDateExtractorConfig, readFictionLabSettings, writeFictionLabSettings, updateHostCharacterCardFromScenario, buildScenarioImportConfirmation } from "./scenario-helpers.js";
import { parseAndPreserveFictionLabExport, resolveAssetReference, summarizeAccounting, resolveRecordImageAssets } from "./scenario-compatibility.js";
import { renderFictionLabScenarioView, renderSavedScenarioList, renderEntryEditor, renderDeleteConfirm, renderErrorState, TABS } from "./fictionlab-ui.js";

const EXTENSION_NAME = "FictionLab";
const ADAPTER_CONFIG_PREFIX = "functionlab.adapters.v1:";
let blueprint = null;
let blueprintLoadError = "";
let blueprintStorage = null;
let activeRawSourceHash = null;
let blueprintChatKey = "";
let lastEvaluation = null;
let lastOverflowNotice = "";
let lastInjectedPromptState = { sections: [] };
let chatEpoch = 0;
let activeChatKey = "";
// CHAT_CHANGED is emitted synchronously by /newchat. Defer its lock check until
// the authorized force-rebind import has committed or rolled back.
let scenarioChatTransitionInProgress = false;
let refreshChatAfterScenarioTransition = null;
let conversationMemoryStore = null;
let conversationMemoryProfileAdapter = null;
let promptFenceGeneration = 0;
const activeCompactionControllers = new Map();
const tokenizerFenceIds = new WeakMap();
let nextTokenizerFenceId = 1;

export function getProductionGenerationStateSnapshot() {
    return {
        blueprint,
        blueprintLoadError,
        blueprintChatKey,
        lastEvaluation,
        lastInjectedPromptState,
        lastOverflowNotice,
        activeChatKey,
        chatEpoch
    };
}
let settings = { mode: "full-match", cap: 0, capUnit: "characters", scanDepth: 12, scanGreetingForTriggers: false, futureLoreMode: "concealed" };
function getExtensionSettings(context=getContext()){context.extensionSettings||={};context.extensionSettings.fictionlab||={};return context.extensionSettings.fictionlab;}
function persistSettings(){const context=getContext();const root=context.extensionSettings||(context.extensionSettings={});writeFictionLabSettings(root,{...settings,adapters:root.fictionlab?.adapters||{}});const save=context.saveSettingsDebounced||globalThis.saveSettingsDebounced;if(typeof save==="function")save.call(context);}
function loadSettings(context=getContext()){const x=readFictionLabSettings(context.extensionSettings||{});settings={mode:x.mode,cap:x.cap,capUnit:x.capUnit,scanDepth:x.scanDepth,scanGreetingForTriggers:x.scanGreetingForTriggers,futureLoreMode:x.futureLoreMode};}

function getBlueprintStorage() {
    if (!blueprintStorage) blueprintStorage = createBlueprintStorage({ localforage: window.SillyTavern?.libs?.localforage });
    return blueprintStorage;
}

function clearFictionLabPrompts(context = getContext()) {
    const setPrompt = context.setExtensionPrompt || globalThis.setExtensionPrompt;
    if (typeof setPrompt !== "function") return;
    for (const key of ["scenarioRules", "backStory", "staticLore", "playthroughState", "activeCharacters", "activatedLore", "concealedNotes"]) {
        setPrompt(`${EXTENSION_NAME}:${key}`, "", 1, 1, key !== "concealedNotes", 0);
    }
}

function getContext() {
    return (typeof window !== "undefined" ? window.SillyTavern?.getContext?.() : undefined) || {};
}

// Keep import identity resolution as a directly testable production seam: the
// loadFiles path and integration tests exercise the same imported binding.
export function resolveScenarioImportIdentity(context = getContext()) {
    return resolvePlaythroughIdentity(context);
}

function latestContextTokenCounter(context) {
    const counter=context?.getTokenCountAsync||globalThis.getTokenCountAsync;
    return typeof counter==="function"?counter:null;
}

function currentMemoryPromptBudget(context, fallbackLimit, fallbackReserved) {
    const currentLimit = Number.isFinite(Number(context?.contextSize)) && Number(context.contextSize) > 0
        ? Math.floor(Number(context.contextSize)) : fallbackLimit;
    const currentReserved = [context?.maxResponseLength, context?.maxResponseTokens, context?.amount_gen]
        .map(Number).find(value => Number.isFinite(value) && value > 0);
    const reservedTokens = Number.isFinite(currentReserved) ? currentReserved : fallbackReserved;
    return { maxItems: 24, maxCharacters: 6000, providerLimit: currentLimit, reservedTokens,
        maxTokens: Math.max(1, Math.min(1200, currentLimit - reservedTokens)) };
}

async function buildMemoryPromptFenceDependencies({ identity, memory, retrieved, sourceFingerprint, erasureLedgerRevision, state, context, budget, promptMode, compactionModel }) {
    if (!identity?.valid || !memory || !retrieved || !Array.isArray(retrieved.claims) ||
        !Array.isArray(retrieved.summaries) || !Number.isSafeInteger(erasureLedgerRevision) ||
        !context || !state) return null;
    const summariesById = new Map((retrieved.summaries || []).map(item => [item.id, item]));
    const claimsById = new Map((memory.claims || []).map(item => [item.id, item]));
    const summaries = [];
    for (const item of retrieved.summaries) {
        const source = summariesById.get(item.id);
        if (!source || typeof source.contentHash !== "string" || !Number.isSafeInteger(source.revision)) return null;
        summaries.push({ id: source.id, revision: source.revision, contentHash: source.contentHash });
    }
    const claims = [];
    const visibility = [];
    for (const selected of retrieved.claims) {
        const claim = claimsById.get(selected.claimId);
        if (!claim ||
            !Array.isArray(claim.supportGroups) || !claim.supportGroups.length) return null;
        const content = {
            id: claim.id, kind: claim.kind, text: claim.text, certainty: claim.certainty,
            polarity: claim.polarity, eventTime: claim.eventTime ?? null,
            temporalQualifier: claim.temporalQualifier ?? null, threadId: claim.threadId ?? null,
            sourceContentStatus: "source-linked", relation: claim.relation,
            subject: claim.subject ?? null, subjectCharacterId: claim.subjectCharacterId ?? null,
            subjectAttributionStatus: claim.subjectAttributionStatus ?? null,
            reportedSpeakerCandidate: claim.reportedSpeakerCandidate ?? null,
            reportedSpeakerCharacterId: claim.reportedSpeakerCharacterId ?? null,
            reportedSpeakerStatus: claim.reportedSpeakerStatus ?? null,
            addresseeCharacterId: claim.addresseeCharacterId ?? null,
            attribution: claim.attribution ?? null, supportGroups: claim.supportGroups,
            visibility: claim.visibility ?? null, circulationOrigin: claim.circulationOrigin ?? null,
            visibilityLocation: claim.visibilityLocation ?? null
        };
        claims.push({ id: claim.id, contentHash: await sha256Hex(canonicalPromptFenceSerialization(content)) });
        visibility.push({ claimId: claim.id, visibility: claim.visibility ?? null,
            circulationOrigin: claim.circulationOrigin ?? null, visibilityLocation: claim.visibilityLocation ?? null });
    }
    const counter = latestContextTokenCounter(context);
    if (typeof counter !== "function") return null;
    if (!tokenizerFenceIds.has(counter)) tokenizerFenceIds.set(counter, "host-tokenizer-" + nextTokenizerFenceId++);
    const tokenizerConfig = context.tokenizerConfig ?? context.tokenizer?.config ?? null;
    const safeTokenizerConfig = tokenizerConfig == null ? null : JSON.parse(JSON.stringify(tokenizerConfig));
    return {
        scopeKind: identity.scopeKind ?? null, scopeId: identity.scopeId ?? null,
        chatId: identity.chatId, branchId: identity.branchId,
        promptMode: typeof promptMode === "string" && promptMode ? promptMode : "world", viewpoint: "narrator",
        storyTime: typeof state.currentStoryDate === "string" ? state.currentStoryDate : null,
        summaries, claims, sourceFingerprint,
        erasureLedgerRevision,
        visibility,
        budget: structuredClone(budget),
        tokenizer: {
            identity: tokenizerFenceIds.get(counter),
            version: String(context.tokenizerVersion ?? context.tokenizer?.version ?? "host-version-unreported"),
            configuration: safeTokenizerConfig
        },
        compactionPromptVersion: "r4c-compaction-prompt-1",
        compactionModel,
        pipelineVersion: "r4c-prompt-fence-1"
    };
}

function getScenarioAdapterConfig(source=blueprint){if(!source)return{};const id=String(source.id??source.displayName??"default");const adapters=getExtensionSettings().adapters||{};if(adapters[id])return structuredClone(adapters[id]);try{return JSON.parse(localStorage.getItem(ADAPTER_CONFIG_PREFIX+id)||"{}");}catch{return{};}}

export function setScenarioAdapterConfig(scenarioId, config = {}) {
    if (scenarioId === null || scenarioId === undefined || !config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Provide a scenario ID and an adapter configuration object.");
    }
    const stored=getExtensionSettings();stored.adapters||={};stored.adapters[String(scenarioId)]=structuredClone(config);persistSettings();
    if (blueprint && String(blueprint.id ?? blueprint.displayName) === String(scenarioId)) renderAdapterControls();
}

function deepFreeze(value) {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
    return value;
}

async function hashFile(file) { return sha256Hex(new Uint8Array(await file.arrayBuffer())); }

async function setBlueprint(source, rawSourceText = null, suppliedIndex = null, importOptions = {}) {
    if (!source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected a FictionLab source object with a lorePieces array.");
    }
    const context = getContext();
    const expectedEpoch = chatEpoch;
    const expectedChatKey = getChatKey(context);
    // Fail closed: validate host identity before any blueprint or state write.
    const identity = resolveScenarioImportIdentity(context);
    if (!identity.valid) {
        throw new Error("Cannot import scenario: " + identity.error);
    }
    assertUniqueLoreIds(source);
    const result = await importScenarioAtomically(context, source, getBlueprintStorage(), {
        rawSourceText,
        normalizedIndex: suppliedIndex,
        initializeState: true,
        forceRebind: importOptions.forceRebind === true
    });
    const nextRawSourceHash = result.binding.rawSourceHash || (typeof rawSourceText === "string" ? await sha256Hex(rawSourceText) : null);
    if (expectedEpoch !== chatEpoch || expectedChatKey !== getChatKey(getContext())) {
        return { binding: result.binding, state: result.state, status: result.status };
    }
    activeRawSourceHash = nextRawSourceHash;
    blueprintLoadError = "";
    blueprint = deepFreeze(structuredClone(source));
    blueprintChatKey = expectedChatKey;
    renderStatus();
    renderAdapterControls();
    renderBlueprintViewer();
    renderPlaythroughSnapshots();
    return { binding: result.binding, state: result.state, status: result.status };
}

async function setStoryDate(value) {
    const context = getContext();
    const state = readChatState(context);
    if (!state) throw new Error("Playthrough state is not loaded for this chat.");
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use YYYY-MM-DD for currentStoryDate.");
    state.currentStoryDate = value;
    state.currentStoryDateSource = value ? "manual" : "";
    await persistChatState(context);
}

async function setActiveVariants(ids) {
    const context = getContext();
    const state = readChatState(context);
    if (!state) throw new Error("Playthrough state is not loaded for this chat.");
    state.stateOverlay ||= { disabledIds: [], activeVariantIds: [], values: {} };
    const selected = (ids || []).map(value => String(value).trim()).filter(Boolean);
    state.stateOverlay.activeVariantIds = selected;
    state.stateOverlay.variantSelectionEnabled = selected.length > 0;
    await persistChatState(context);
}

async function resetVariantFilter() { return setActiveVariants([]); }

async function discoverId(id, discovered) {
    const context = getContext();
    const state = readChatState(context);
    if (!state) throw new Error("Playthrough state is not loaded for this chat.");
    const set = new Set(state.discoveredIds || []);
    if (discovered) set.add(String(id)); else set.delete(String(id));
    state.discoveredIds = [...set];
    await persistChatState(context);
    renderBlueprintViewer();
}

export function injectPromptAndCommit(setExtensionPrompt, sections, state, commit, extensionName = EXTENSION_NAME) {
    if (!injectStructuredPromptSectionsAtomic(setExtensionPrompt, sections, extensionName, state)) return false;
    if (typeof commit === "function") commit();
    return true;
}

export function formatInspectTrace(evaluation, promptAssembly = null, source = null, discoveredIds = []) {
    if (!evaluation) return "FictionLab: no generation has been evaluated yet.";
    const prompt = promptAssembly ?? evaluation.prompt ?? null;
    const rows = [];
    if (evaluation.indexSummary) {
        const summary = evaluation.indexSummary;
        rows.push(`INDEX: schemaVersion: ${summary.schemaVersion ?? "unknown"} | sourceFingerprint: ${summary.sourceFingerprint ?? "unknown"} | recordCount: ${summary.recordCount ?? "unknown"}`);
    }
    const discovered = new Set((Array.isArray(discoveredIds) ? discoveredIds : []).map(String));
    const hiddenUndiscovered = new Set((source?.lorePieces || []).filter(piece => piece?.hidden === true && !discovered.has(String(piece.id))).map(piece => String(piece.id)));
    const trace = (evaluation.trace || []).filter(row => !hiddenUndiscovered.has(String(row.id)));
    const priority = ["pinned", "date", "trigger", "cleaned-title", "linked", "descriptive", "full-scenario", "semantic"];
    const describe = row => {
        const matchedBy = Array.isArray(row.matchedBy) ? row.matchedBy : [];
        const band = priority.find(tag => matchedBy.includes(tag)) || (priority.includes(row.activationSource?.type) ? row.activationSource.type : "none");
        const source = row.activationSource;
        let legacySource = "";
        if (source?.type === "pinned") legacySource = " | source: pinned";
        else if (source?.type === "trigger") legacySource = ` | source: matched trigger "${source.trigger}" at message ${source.messageIndex}`;
        else if (source?.type === "linked") legacySource = ` | source: linked from "${source.parentTitle || source.parentId}"`;
        else if (source?.type === "date") legacySource = ` | source: ${source.trigger}`;
        else if (source?.type === "full-scenario") legacySource = " | source: Full-Scenario";
        return `${row.id} | ${row.title} | ${row.reason || "no reason recorded"}${legacySource} | score: ${Number(row.score) || 0} | band: ${band} | provenance: ${matchedBy.join(", ") || "none"}`;
    };
    const fired = trace.filter(row => row.activated && !row.concealed);
    const concealed = trace.filter(row => row.concealed);
    const skipped = trace.filter(row => !row.activated && !row.concealed);
    rows.push(...fired.map(row => "FIRED | " + describe(row)));
    rows.push(...concealed.map(row => "FIRED (concealed) | " + describe(row)));
    rows.push(`SKIPPED (${skipped.length}):`);
    rows.push(...skipped.map(row => `- SKIP [${row.id}] ${row.title || "Untitled"} — ${row.reason || "not activated"}`));
    const omitted = (prompt?.omittedIds || []).filter(id => !hiddenUndiscovered.has(String(id)));
    rows.push(`STORY DATE: ${evaluation.currentStoryDate || "none"} | source: ${evaluation.currentStoryDateSource || "none"}`);
    rows.push(`DATE GATING: ${evaluation.dateGatingActive ? "active" : "off"}`);
    rows.push(`BUDGET: ${formatBudgetUsage(prompt?.budget || {})}`);
    rows.push(`OMITTED BY CAP (${omitted.length}): ${omitted.join(", ") || "none"}`);
    if (prompt?.budget?.pinnedExceedsCap) rows.push("WARNING: pinned content exceeds the configured budget cap; all pinned content was retained.");
    return ["FictionLab activation trace", ...rows].join("\n");
}
function inspectText() {
    const state = blueprint ? (readChatState(getContext()) || {}) : {};
    return formatInspectTrace(lastEvaluation, lastEvaluation?.prompt, blueprint, state.discoveredIds || []);
}
function previewText() {
    if (!lastEvaluation?.prompt || !blueprint || getChatKey(getContext()) !== activeChatKey) return "FictionLab prompt preview: no current-chat prompt is available.";
    const state = readChatState(getContext()) || {};
    const safe = redactPromptAssembly(lastEvaluation.prompt, blueprint, lastEvaluation, state.discoveredIds || []);
    return buildPromptPreviewReport(safe, { contextLimitTokens: lastEvaluation.contextLimitTokens, reservedTokens: lastEvaluation.reservedTokens, userCap: settings.cap, userCapUnit: settings.capUnit });
}
async function accountProviderTokens(assembly, context) {
    const counter = context?.getTokenCountAsync || globalThis.getTokenCountAsync;
    if (typeof counter !== "function") return assembly;
    try {
        const values = await Promise.all(assembly.sections.map(async section => {
            const count = await counter.call(context, section.content || "");
            return Number.isFinite(count) && count >= 0 ? Math.ceil(count) : null;
        }));
        if (values.some(value => value === null)) return assembly;
        const fullText = assembly.sections.filter(section => section.content).map(section => section.content).join("\n\n");
        const total = await counter.call(context, fullText);
        if (!Number.isFinite(total) || total < 0) return assembly;
        assembly.sections.forEach((section, index) => { section.tokenAccounting = { tokens: values[index], isEstimate: false }; });
        assembly.overflowReport.actual.tokens = Math.ceil(total);
        assembly.overflowReport.actual.isTokenEstimate = false;
        assembly.budget.approximateTokens = Math.ceil(total);
        assembly.budget.tokenCountIsEstimate = false;
    } catch (error) {
        console.warn("[FictionLab] Provider token estimation failed; deterministic estimates remain active.", error);
    }
    return assembly;
}
function notifyPromptOverflow(assembly) {
    const decision = getPromptOverflowNotice(assembly, lastOverflowNotice);
    lastOverflowNotice = decision.signature;
    if (!decision.shouldNotify) return;
    globalThis.toastr?.warning?.(assembly?.overflowReport?.guidance || "Some prompt content was omitted by the configured budget.", "FictionLab prompt budget");
}

function renderStatus() {
    const budgetStatus = document.getElementById("fl-budget-status");
    if (budgetStatus) budgetStatus.textContent = lastEvaluation?.prompt?.budget
        ? `Prompt budget: ${formatBudgetUsage(lastEvaluation.prompt.budget)}${lastEvaluation.prompt.budget.pinnedExceedsCap ? " · WARNING: pinned lore exceeds cap; all pinned entries retained" : ""}`
        : "Prompt budget: not evaluated yet.";
    const status = document.getElementById("fl-runtime-status");
    if (status) status.textContent = blueprint
        ? `Loaded for this chat: ${blueprint.displayName || blueprint.id || "scenario"} · ${blueprint.lorePieces.length} lore pieces`
         : (blueprintLoadError || "No scenario bound to this chat.");
}


function renderPlaythroughSnapshots(drawer = document) {
    const select = drawer.querySelector("#fl-snapshot-select");
    if (!select) return;
    const state = readChatState(getContext());
    const selected = select.value;
    const snapshots = state?.snapshots || [];
    select.replaceChildren(new Option("No snapshot selected", ""),
        ...snapshots.map(snapshot => new Option(
            String(snapshot.label || "Snapshot") + " · " + String(snapshot.createdAt || ""),
            String(snapshot.id)
        )));
    select.value = snapshots.some(snapshot => snapshot.id === selected) ? selected : "";
}

function renderBlueprintViewer(drawer=document) {
    const root=drawer.querySelector("#fl-viewer-records"),typeSelect=drawer.querySelector("#fl-viewer-type");
    if(!root)return;
    root.replaceChildren();
    if(!blueprint){const empty=document.createElement("p");empty.textContent=blueprintLoadError?"Scenario unavailable. Please re-import this scenario.":"No scenario is bound to this chat.";root.append(empty);return;}
    if(!typeSelect)return;
    const state=readChatState(getContext())||{},discovered=new Set(state.discoveredIds||[]);
    const records=getVisibleBlueprintRecords(blueprint,state);
    const types=[...new Set([...FICTIONLAB_RECORD_TYPES,...records.map(piece=>String(piece.type||"unknown"))])].sort();
    const selected=typeSelect.value||"all";
    typeSelect.replaceChildren(new Option("All visible types","all"),...types.map(type=>new Option(type,type)));
    typeSelect.value=types.includes(selected)?selected:"all";
    const query=(drawer.querySelector("#fl-viewer-search")?.value||"").toLocaleLowerCase();
    const visible=records.filter(piece=>(typeSelect.value==="all"||String(piece.type||"unknown")===typeSelect.value)&&(!query||[piece.title,piece.id,piece.type,piece.description,piece.content].some(value=>String(value??"").toLocaleLowerCase().includes(query))));
    for(const piece of visible){
        const details=document.createElement("details"),summary=document.createElement("summary"),body=document.createElement("pre");
        summary.textContent=String(piece.title||piece.name||piece.id||"Untitled record")+" · "+String(piece.type||"unknown");
        body.textContent=JSON.stringify(piece,null,2);
        details.append(summary,body);root.append(details);
    }
    if(!visible.length){const empty=document.createElement("p");empty.textContent="No visible records match this filter.";root.append(empty);}
}
function renderScenarioCard() {
    const card = document.getElementById("fl-scenario-card");
    if (!card) return;
    if (!blueprint) { card.hidden = true; return; }
    card.hidden = false;
    const title = blueprint.displayName || blueprint.title || blueprint.id || "Untitled scenario";
    const characters = blueprint.lorePieces.filter(piece => String(piece.type || "").toLowerCase() === "character").length;
    document.getElementById("fl-scenario-title").textContent = title;
    document.getElementById("fl-scenario-summary").textContent = `${blueprint.lorePieces.length} lore / character records · ${characters} characters`;
    const cover = resolveScenarioCoverUrl(blueprint);
    const wrap = document.getElementById("fl-scenario-cover-wrap");
    const image = document.getElementById("fl-scenario-cover");
    if (cover) {
        image.src = cover;
        wrap.hidden = false;
        image.onerror = () => { wrap.hidden = true; image.removeAttribute("src"); };
    } else {
        wrap.hidden = true;
        image.removeAttribute("src");
    }
}

async function createHostScenarioCharacter(context,source){const id=String(source.id??source.displayName);const filename=getUniqueScenarioAvatarFilename(context.characters||[],id);const form=new FormData();form.append("ch_name",String(source.displayName||source.title||id));form.append("file_name",filename);form.append("first_mes",String(source.customGreeting||""));form.append("description",String(source.description||""));form.append("personality",String(source.personality||""));form.append("scenario",String(source.scenario||""));form.append("mes_example",String(source.mes_example||""));form.append("creator_notes","Created by FictionLab. Scenario ID: "+id);form.append("fav","false");const url=resolveScenarioCoverUrl(source);if(url)try{const blob=await fetchScenarioImageBlob(url,{context,fetchImpl:fetch});const ext=blob.type==="image/jpeg"?"jpg":blob.type==="image/webp"?"webp":blob.type==="image/gif"?"gif":"png";form.append("avatar",new File([blob],filename+"."+ext,{type:blob.type}));}catch(error){const message="Scenario cover could not be downloaded (the image host may block browser CORS). Save it and set it manually in SillyTavern: "+url;const node=document.getElementById("fl-cover-status");if(node)node.textContent=message;const status=document.getElementById("fl-runtime-status");if(status)status.textContent=message;if(typeof toastr!=="undefined")toastr.warning(message,"FictionLab");console.warn("[FictionLab] Cover download failed; SillyTavern will use its default avatar.",error);}const headers=typeof context.getRequestHeaders==="function"?context.getRequestHeaders({omitContentType:true}):(typeof globalThis.getRequestHeaders==="function"?globalThis.getRequestHeaders({omitContentType:true}):{});const response=await fetch("/api/characters/create",{method:"POST",headers,body:form,cache:"no-cache"});if(!response.ok)throw new Error("SillyTavern could not create the Host Character Card ("+response.status+").");const avatar=(await response.text()).trim();const refresh=context.getCharacters||globalThis.getCharacters;if(typeof refresh==="function")await refresh.call(context);const latest=getContext();const index=(latest.characters||[]).findIndex(ch=>ch.avatar===avatar);if(index<0)throw new Error("Created Host Character Card was not returned in the character list.");return index;}
async function writeScenarioCharacterBinding(context,characterId,source,{rawSourceHash:sourceHash=activeRawSourceHash}={}){const value={scenarioId:String(source.id??source.displayName),blueprintId:String(source.id??source.displayName),contentHash:await sha256Hex(JSON.stringify(source)),...(sourceHash?{rawSourceHash:sourceHash}:{}),updatedAt:Date.now()};const write=context.writeExtensionField||globalThis.writeExtensionField;if(typeof write!=="function")throw new Error("SillyTavern character extension-field API is unavailable.");await write.call(context,characterId,"fictionlab",value);}
async function startScenarioChat(){const source=blueprint;if(!source)throw new Error("Import a scenario before starting a scenario chat.");const scenarioId=String(source.id??source.displayName??"");if(!scenarioId)throw new Error("Scenario has no stable ID.");const result=await startScenarioChatWithSource(source,{getContext,findCharacter:async(context,value)=>findScenarioCharacterAfterUnshallow(context,String(value.id??value.displayName)),createCharacter:createHostScenarioCharacter,writeCharacterBinding:writeScenarioCharacterBinding,
        contentHash: await sha256Hex(JSON.stringify(source)),
        confirmCharacterUpdate: character => Promise.resolve(globalThis.confirm("This Host Character Card was created from an older version of this scenario. Update its greeting, description, and scenario fields to the imported version?")),
        updateCharacterCard: async (context, characterId, value) => {
            const character = context.characters?.[characterId];
            if (!character) throw new Error("Host Character Card is unavailable for updating.");
            await updateHostCharacterCardFromScenario(context, character, value, { fetchImpl: fetch });
        },
        selectCharacter:async(context,characterId)=>{const select=context.selectCharacterById||globalThis.selectCharacterById;if(typeof select!=="function")throw new Error("SillyTavern selectCharacterById API is unavailable.");await select.call(context,characterId,{switchMenu:false});},startNewChat:async(context)=>{const execute=context.executeSlashCommandsWithOptions||globalThis.executeSlashCommandsWithOptions;if(typeof execute==="function")await execute.call(context,"/newchat");else{const button=document.querySelector("#option_start_new_chat");if(!button)throw new Error("SillyTavern /newchat action is unavailable.");button.click();}},bindBlueprint:(context,value,storage,options)=>importScenarioAtomically(context,value,storage,{...options,forceRebind:options.expectedRebindOwner!==undefined,initializeState:true,assertCurrentContext:()=>getChatKey(getContext())===getChatKey(context)}),persistState:persistChatState,persistStateAfterBind:false,getStorage:getBlueprintStorage,beginChatTransition:()=>{scenarioChatTransitionInProgress=true;},endChatTransition:async()=>{scenarioChatTransitionInProgress=false;await refreshChatAfterScenarioTransition?.();},getStableAvatar:getStableCharacterAvatar,getChatKey,rawSourceHash:activeRawSourceHash,initializeState:true});blueprint=deepFreeze(source);activeChatKey=result.chatKey;blueprintChatKey=result.chatKey;renderStatus();renderScenarioCard();renderBlueprintViewer();const trace=document.getElementById("fl-runtime-trace");if(trace)trace.textContent="Host Character Card selected. SillyTavern loaded its opening greeting.";}

function renderAdapterControls() {
    const pattern = document.getElementById("fl-date-pattern");
    const depth = document.getElementById("fl-scan-depth");
    if (!pattern || !depth || !blueprint) return;
    const config = getScenarioAdapterConfig(blueprint);
    pattern.value = config.dateExtractor?.pattern || "";
    depth.value = String(config.scanDepth || settings.scanDepth);
}

function saveDrawerAdapterConfig() {
    if (!blueprint) return;
    const pattern = document.getElementById("fl-date-pattern")?.value || "";
    const depth = Math.max(1, Math.min(200, Number(document.getElementById("fl-scan-depth")?.value) || 12));
    const existing = getScenarioAdapterConfig(blueprint);
    setScenarioAdapterConfig(blueprint.id ?? blueprint.displayName ?? "default", {
        ...existing,
        dateExtractor: mergeDateExtractorConfig(existing, pattern),
        scanDepth: depth
    });
}

function scenarioViewDataFromBlueprint(source) {
    if (!source) return null;
    const images = Array.isArray(source.resolvedImages) ? source.resolvedImages : [];
    const records = (Array.isArray(source.lorePieces) ? source.lorePieces : []).map(piece => {
        const { asset, sourceField } = resolveRecordImageAssets({ source: piece }, images);
        return {
            id: String(piece.id ?? ""),
            title: String(piece.title ?? piece.name ?? "Untitled record"),
            type: typeof piece.type === "string" ? piece.type : "unknown",
            source: piece,
            asset,
            imageSource: sourceField
        };
    });
    return {
        scenario: {
            id: source.id, displayName: source.displayName, title: source.title, description: source.description,
            customGreeting: source.customGreeting, customIntroduction: source.customIntroduction, scenario: source.scenario,
            backStory: source.backStory, customInstructions: source.customInstructions,
            mainImage: source.mainImage, avatarURL: source.avatarURL,
            genres: Array.isArray(source.genres) ? source.genres : [],
            sourceFormat: source.sourceFormat || "fictionlab-export-v1"
        },
        records,
        images,
        tabsData: source.tabsData ?? null
    };
}

// Module-level scenario-view tab state. One owner prevents stale closures and
// duplicate handlers across repeated renders, detach/restore and chat switches.
let scenarioViewActiveTab = "Details";

function resetScenarioViewTab() {
    scenarioViewActiveTab = "Details";
}

export function resolvePersonaName(context = getContext()) {
    if (!context || typeof context !== "object") return null;
    // SillyTavern's canonical active user persona name is context.name1 (the
    // {{user}} persona). Check it first, then the other user-persona fields.
    // Do NOT fall back to context.characters[].name: that is the bot character
    // name, not the active user persona. Return null when no user persona
    // string is present.
    for (const key of ["name1", "personaName", "userName", "activePersona", "persona"]) {
        const value = context[key];
        if (typeof value === "string" && value.trim()) return value.trim();
    }
    return null;
}

function computeEditsSummary(state) {
    if (!state) return { added: 0, modified: 0, deleted: 0 };
    const edits = getScenarioEdits(state, blueprint);
    return {
        added: Array.isArray(edits.added) ? edits.added.length : 0,
        modified: edits.overrides ? Object.keys(edits.overrides).length : 0,
        deleted: Array.isArray(edits.deleted) ? edits.deleted.length : 0
    };
}

/** Apply a scenario-view entry action to the current chat state and commit it
 *  atomically. Exported so the delegated handler's mutation behavior can be
 *  tested without a DOM. `commitState` defaults to replaceChatState and may be
 *  replaced by tests to simulate persistence failure. */
export async function applyScenarioViewAction({
    context, source, action, recordId, entry, recordIds,
    commitState = replaceChatState
} = {}) {
    const state = readChatState(context);
    if (!state) throw new Error("Playthrough state is not loaded for this chat.");
    if (!source || !Array.isArray(source.lorePieces)) throw new Error("No scenario blueprint loaded.");
    let next;
    switch (action) {
        case "save-add":
            next = addScenarioEntry(state, entry, source);
            break;
        case "save-edit":
            if (!recordId) throw new Error("No record ID for edit.");
            next = editScenarioEntry(state, recordId, entry, source);
            break;
        case "toggle-pin":
        case "toggle-hide":
        case "toggle-smart": {
            if (!recordId) throw new Error("No record ID.");
            // Merge the base record (blueprint or a previously added custom
            // entry) with any per-chat override so toggles read the true
            // current value even when the override is partial.
            const basePiece = (source.lorePieces || []).find(p => String(p.id) === recordId) ||
                (state.scenarioEdits?.added || []).find(p => String(p.id) === recordId);
            if (!basePiece) throw new Error("Unknown record ID: " + recordId);
            const existing = { ...basePiece, ...(state.scenarioEdits?.overrides?.[recordId] || {}) };
            let changes = {};
            if (action === "toggle-pin") changes = { pinned: !(existing && existing.pinned === true) };
            else if (action === "toggle-hide") changes = { hidden: !(existing && existing.hidden === true) };
            else changes = { smartActivation: !(existing && existing.smartActivation !== false) };
            next = editScenarioEntry(state, recordId, changes, source);
            break;
        }
        case "delete":
            if (!recordId) throw new Error("No record ID.");
            next = deleteScenarioEntry(state, recordId, source);
            break;
        case "bulk-pin":
        case "bulk-unpin": {
            const pinned = action === "bulk-pin";
            const ids = Array.isArray(recordIds) ? recordIds : [];
            next = state;
            for (const id of ids) next = pinScenarioEntry(next, id, pinned, source);
            break;
        }
        case "reset-scenario":
            next = resetScenarioEdits(state, source);
            break;
        default:
            throw new Error(`Unknown scenario action: ${action}`);
    }
    await commitState(context, source, next);
    return next;
}

/** Parse the entry editor form into an entry record. Exported so the
 *  delegated click handler's form parsing can be exercised without a DOM. */
export function parseScenarioViewEntry(formData, isEdit = false) {
    const rawId = formData.get("fl-edit-id");
    const title = String(formData.get("fl-edit-title") || "").trim();
    const type = String(formData.get("fl-edit-type") || "character");
    const description = String(formData.get("fl-edit-description") || "");
    const content = String(formData.get("fl-edit-content") || "");
    const triggersRaw = formData.get("fl-edit-triggers");
    const weightRaw = formData.get("fl-edit-weight");
    const imageUrlRaw = formData.get("fl-edit-image-url");
    const linkedRaw = formData.get("fl-edit-linked-pieces");
    const pinned = formData.get("fl-edit-pinned") === "on";
    const hidden = formData.get("fl-edit-hidden") === "on";
    const smart = formData.get("fl-edit-smart") === "on";
    const triggers = String(triggersRaw || "").split(/[,;]+/).map(t => t.trim()).filter(Boolean);
    const weight = Number(weightRaw);
    const linkedPieces = String(linkedRaw || "").split(/[,;]+/).map(t => t.trim()).filter(Boolean);
    const entry = {
        id: isEdit ? String(rawId || "").trim() : (String(rawId || "").trim() || undefined),
        title,
        type,
        description,
        content,
        triggers,
        weight: Number.isFinite(weight) ? weight : 0,
        pinned, hidden,
        smartActivation: smart,
        imageUrl: String(imageUrlRaw || "").trim(),
        linkedPieces
    };
    if (!entry.title) throw new Error("Title is required.");
    return entry;
}

function buildScenarioViewData(source, state) {
    if (!source) return null;
    const images = Array.isArray(source.resolvedImages) ? source.resolvedImages : [];
    let records;
    if (state) {
        // Build the effective scenario (blueprint + per-chat edits) so the UI
        // displays exactly what generation sees.
        const effective = buildEffectiveScenario(source, state);
        const effectivePieces = Array.isArray(effective.lorePieces) ? effective.lorePieces : [];
        records = effectivePieces.map(piece => {
            const { asset, sourceField } = resolveRecordImageAssets({ source: piece }, images);
            return {
                id: String(piece.id ?? ""),
                title: String(piece.title ?? piece.name ?? "Untitled record"),
                type: typeof piece.type === "string" ? piece.type : "unknown",
                source: piece,
                asset,
                imageSource: sourceField
            };
        });
    } else {
        records = (Array.isArray(source.lorePieces) ? source.lorePieces : []).map(piece => {
            const { asset, sourceField } = resolveRecordImageAssets({ source: piece }, images);
            return {
                id: String(piece.id ?? ""),
                title: String(piece.title ?? piece.name ?? "Untitled record"),
                type: typeof piece.type === "string" ? piece.type : "unknown",
                source: piece,
                asset,
                imageSource: sourceField
            };
        });
    }
    return {
        scenario: {
            id: source.id, displayName: source.displayName, title: source.title, description: source.description,
            customGreeting: source.customGreeting, customIntroduction: source.customIntroduction, scenario: source.scenario,
            backStory: source.backStory, customInstructions: source.customInstructions,
            mainImage: source.mainImage, avatarURL: source.avatarURL,
            genres: Array.isArray(source.genres) ? source.genres : [],
            sourceFormat: source.sourceFormat || "fictionlab-export-v1"
        },
        records,
        images,
        tabsData: source.tabsData ?? null
    };
}

/** Build fresh view data from the current blueprint and chat state. Read on
 *  every render so the view never displays stale, pre-mutation data. */
function buildFreshViewData(source, context) {
    const state = readChatState(context);
    return buildScenarioViewData(source, state);
}

/** Render the scenario view from freshly-read state. Replaces render()
 *  closures that captured data before mutations: every call re-reads the
 *  chat state and rebuilds effective scenario data, so the visible result
 *  always reflects the persisted mutation. `store` is an optional playthrough
 *  state store override (used by tests; production uses the module store).
 *  */
const scenarioViewBindings = new WeakMap();
const savedScenarioViewStates = new WeakMap();

// ---------------------------------------------------------------------------
// Entry editor: native dialog (HTMLDialogElement.showModal) placement helpers
// ---------------------------------------------------------------------------

/** Resolve one animation frame, falling back to a macrotask in environments
 *  without `requestAnimationFrame` (for example headless test harnesses). */
function nextFrame() {
    return new Promise(resolve => (globalThis.requestAnimationFrame || globalThis.setTimeout)(resolve, 0));
}

/** Lock background scrolling while an editor dialog is modal. Native
 *  `showModal()` already locks the document; this additionally pins the
 *  scenario drawer's scroll root so the backdrop cannot be scrolled away from
 *  under the editor. Call `unlockScenarioScroll` to restore. */
function lockScenarioScroll(container) {
    const docEl = globalThis.document?.documentElement;
    const panel = globalThis.document?.getElementById?.("fl-runtime-panel");
    const target = panel || docEl || container;
    if (target?.classList) target.classList.add("fl-scroll-lock");
    container.dataset.flEditorScrollTop = String(container.scrollTop ?? 0);
}

/** Restore background scrolling and the scenario view's scroll position. */
function unlockScenarioScroll(container) {
    const docEl = globalThis.document?.documentElement;
    const panel = globalThis.document?.getElementById?.("fl-runtime-panel");
    const target = panel || docEl || container;
    if (target?.classList) target.classList.remove("fl-scroll-lock");
    const saved = Number(container.dataset.flEditorScrollTop || 0);
    if (Number.isFinite(saved)) container.scrollTop = saved;
    delete container.dataset.flEditorScrollTop;
}

/** Open the entry editor as a native modal dialog centred on the viewport.
 *  `triggerButton` is the Add/Edit button that opened the editor; focus
 *  returns to it when the dialog closes. Idempotent per dialog element. */
function openScenarioEditor(editor, triggerButton, container) {
    if (editor.dataset.flEditorWired === "true") return;
    editor.dataset.flEditorWired = "true";
    editor._flTrigger = triggerButton;
    lockScenarioScroll(container);
    if (typeof editor.showModal === "function") editor.showModal();
    else editor.open = true;
    // Move keyboard focus into the editor immediately, at the title field.
    const title = editor.querySelector("#fl-edit-title");
    if (title) title.focus();
    // Keep Enter-key form submits inside the dialog instead of navigating the
    // host page; saves are handled by the delegated action handler.
    const form = editor.querySelector("#fl-entry-editor-form");
    if (form && !form.dataset.flEditorSubmitWired) {
        form.dataset.flEditorSubmitWired = "true";
        form.addEventListener("submit", event => event.preventDefault());
    }
    editor.addEventListener("close", () => closeScenarioEditor(editor, container));
    editor.addEventListener("click", event => {
        const backdrop = editor.querySelector(".fl-modal-backdrop");
        if (event.target === editor || event.target === backdrop) editor.close();
    });
}

/** Close an open editor dialog: restore focus to the initiating Add/Edit
 *  button, restore the scenario view's scroll position and background
 *  scrolling, then remove the dialog from the DOM. Used identically for
 *  Escape, the close button, Cancel and backdrop dismissal. */
function closeScenarioEditor(editor, container) {
    const trigger = editor._flTrigger;
    if (trigger && typeof trigger.focus === "function") {
        try { trigger.focus({ preventScroll: true }); } catch { trigger.focus(); }
    }
    unlockScenarioScroll(container);
    editor.remove();
}

export function renderScenarioViewInto(container, source, context, store) {
    if (!container) return;
    const fresh = buildFreshViewData(source, context);
    if (!fresh || !fresh.scenario) {
        scenarioViewBindings.delete(container);
        container.innerHTML = `<div class="fl-empty-state"><p class="fl-empty">No FictionLab scenario is bound to this chat. Import a scenario to view Details, Story, Lore and Settings.</p></div>`;
        return;
    }
    scenarioViewBindings.set(container, { source, context, store });
    const state = readChatState(context);
    const tabsData = fresh.tabsData || {};
    const personaName = resolvePersonaName(context);
    const editsSummary = state ? computeEditsSummary(state) : null;
    container.innerHTML = renderFictionLabScenarioView({
        scenario: fresh.scenario, records: fresh.records, images: fresh.images, tabsData,
        activeTab: scenarioViewActiveTab, personaName, editsSummary
    });
    // Install exactly one delegated click listener per container element.
    // innerHTML replaces children but not the container, so the listener
    // survives re-renders without accumulating and reads the latest binding
    // from scenarioViewBindings so chat switches/detaches never hit stale state.
    if (container.dataset.flScenarioViewWired !== "true") {
        container.addEventListener("click", async event => {
            const binding = scenarioViewBindings.get(container);
            if (!binding) return;
            const { source: activeSource, context: activeContext, store: activeStore } = binding;
            const commitState = (ctx, src, next) => replaceChatState(ctx, src, next, activeStore ? { store: activeStore } : {});
            const linked = event.target.closest("[data-fl-link-record-id]");
            if (linked) {
                const id = linked.getAttribute("data-fl-link-record-id");
                const fresh = buildFreshViewData(activeSource, activeContext);
                // Reject missing or deleted records without changing the view.
                if (!id || !fresh || !fresh.records.some(record => String(record.id) === id)) return;
                scenarioViewActiveTab = "Lore";
                renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                // Let the re-render paint before measuring positions.
                await nextFrame();
                const target = Array.from(container.querySelectorAll(".fl-lore-card[data-fl-record-id]"))
                    .find(element => element.getAttribute("data-fl-record-id") === id);
                if (target) {
                    // Open the closest category accordion, not the card itself.
                    const category = target.closest(".fl-lore-category");
                    if (category) category.open = true;
                    // Let the accordion expand before scrolling into view.
                    await nextFrame();
                    target.scrollIntoView?.({ behavior: "smooth", block: "start", inline: "nearest" });
                    // Make the card keyboard-focusable and move focus there
                    // without scrolling the page or closing the accordion.
                    target.tabIndex = -1;
                    try { target.focus?.({ preventScroll: true }); } catch { target.focus?.(); }
                }
                return;
            }
            const tabButton = event.target.closest("[data-fl-tab]");
            if (tabButton) {
                // Tab navigation is an independent path: never blocked by the
                // entry-action handler below.
                const tab = tabButton.getAttribute("data-fl-tab");
                if (tab && TABS.includes(tab)) {
                    scenarioViewActiveTab = tab;
                    renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                }
                return;
            }
            // Entry management actions: independent from tab navigation.
            const actionBtn = event.target.closest("[data-fl-action]");
            if (!actionBtn) return;
            const action = actionBtn.getAttribute("data-fl-action");
            const recordId = actionBtn.getAttribute("data-fl-record-id");
            try {
                if (action === "add-entry") {
                    if (container.querySelector("#fl-entry-editor, #fl-delete-confirm")) return;
                    container.insertAdjacentHTML("beforeend", renderEntryEditor({ mode: "add", types: FICTIONLAB_RECORD_TYPES }));
                    const editor = container.querySelector("#fl-entry-editor");
                    if (editor) openScenarioEditor(editor, actionBtn, container);
                    return;
                }
                if (action === "edit-entry") {
                    if (!recordId) throw new Error("No record ID.");
                    if (container.querySelector("#fl-entry-editor, #fl-delete-confirm")) return;
                    const state = readChatState(activeContext);
                    if (!state) throw new Error("Playthrough state not loaded.");
                    const fresh = buildFreshViewData(activeSource, activeContext);
                    const record = fresh ? fresh.records.find(r => String(r.id) === recordId) : null;
                    if (!record) throw new Error("Unknown record ID.");
                    container.insertAdjacentHTML("beforeend", renderEntryEditor({ mode: "edit", record, types: FICTIONLAB_RECORD_TYPES }));
                    const editor = container.querySelector("#fl-entry-editor");
                    if (editor) openScenarioEditor(editor, actionBtn, container);
                    return;
                }
                if (action === "close-editor" || action === "cancel-delete") {
                    const editor = container.querySelector("#fl-entry-editor");
                    if (editor) {
                        // `close()` runs the shared close listener which
                        // restores focus, scroll position and background
                        // scrolling, then removes the dialog.
                        editor.close();
                    } else {
                        // Delete confirmation has no shared close listener:
                        // remove it directly.
                        const confirm = container.querySelector("#fl-delete-confirm");
                        if (confirm) confirm.remove();
                    }
                    return;
                }
                if (action === "save-add" || action === "save-edit") {
                    const form = container.querySelector("#fl-entry-editor-form");
                    if (!form) return;
                    const entry = parseScenarioViewEntry(new FormData(form), action === "save-edit");
                    const isEdit = action === "save-edit";
                    if (isEdit && !recordId) throw new Error("No record ID for edit.");
                    const next = await applyScenarioViewAction({
                        context: activeContext, source: activeSource, action, recordId: isEdit ? recordId : undefined, entry, commitState
                    });
                    // Re-render from fresh persisted state; the editor is
                    // replaced by the fresh view (never left in a stale state).
                    // Preserve the scenario view's scroll position across the
                    // replace (innerHTML resets it).
                    if (scenarioViewBindings.get(container)?.source === activeSource) {
                        const scrollTop = container.scrollTop;
                        renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                        container.scrollTop = scrollTop;
                    }
                    return;
                }
                if (action === "toggle-pin" || action === "toggle-hide" || action === "toggle-smart") {
                    const next = await applyScenarioViewAction({ context: activeContext, source: activeSource, action, recordId, commitState });
                    if (scenarioViewBindings.get(container)?.source === activeSource) {
                        renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                    }
                    return;
                }
                if (action === "confirm-delete") {
                    if (!recordId) throw new Error("No record ID.");
                    const editor = container.querySelector("#fl-entry-editor");
                    if (editor) editor.close();
                    const fresh = buildFreshViewData(activeSource, activeContext);
                    const record = fresh ? fresh.records.find(r => String(r.id) === recordId) : null;
                    container.insertAdjacentHTML("beforeend", renderDeleteConfirm(record ? record.title : recordId, recordId));
                    const confirm = container.querySelector("#fl-delete-confirm");
                    if (confirm) {
                        if (typeof confirm.showModal === "function") confirm.showModal();
                        confirm.addEventListener("close", () => confirm.remove(), { once: true });
                    }
                    return;
                }
                if (action === "delete-entry") {
                    if (!recordId) throw new Error("No record ID.");
                    const fresh = buildFreshViewData(activeSource, activeContext);
                    const record = fresh ? fresh.records.find(r => String(r.id) === recordId) : null;
                    container.insertAdjacentHTML("beforeend", renderDeleteConfirm(record ? record.title : recordId, recordId));
                    const confirm = container.querySelector("#fl-delete-confirm");
                    if (confirm) {
                        if (typeof confirm.showModal === "function") confirm.showModal();
                        confirm.addEventListener("close", () => confirm.remove(), { once: true });
                    }
                    return;
                }
                if (action === "execute-delete") {
                    if (!recordId) throw new Error("No record ID.");
                    const next = await applyScenarioViewAction({ context: activeContext, source: activeSource, action: "delete", recordId, commitState });
                    if (scenarioViewBindings.get(container)?.source === activeSource) {
                        renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                        for (const sel of ["#fl-delete-confirm", ".fl-modal-backdrop", ".fl-modal-panel"]) {
                            const el = container.querySelector(sel);
                            if (el) el.remove();
                        }
                    }
                    return;
                }
                if (action === "bulk-pin" || action === "bulk-unpin") {
                    const fresh = buildFreshViewData(activeSource, activeContext);
                    const ids = fresh ? fresh.records.map(r => String(r.id)) : [];
                    const next = await applyScenarioViewAction({ context: activeContext, source: activeSource, action, recordIds: ids, commitState });
                    if (scenarioViewBindings.get(container)?.source === activeSource) {
                        renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                    }
                    return;
                }
                if (action === "export-scenario") {
                    const current = readChatState(activeContext);
                    if (!current) throw new Error("Playthrough state not loaded.");
                    const effective = buildEffectiveScenario(activeSource, current);
                    const exportBlob = new Blob([JSON.stringify(effective, null, 2)], { type: "application/json" });
                    const url = URL.createObjectURL(exportBlob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `fictionlab-scenario-modified-${String(activeSource.id || "scenario")}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    return;
                }
                if (action === "reset-scenario") {
                    if (!globalThis.confirm("Reset all scenario changes for this chat? This restores the immutable blueprint and cannot be undone.")) return;
                    const next = await applyScenarioViewAction({ context: activeContext, source: activeSource, action: "reset-scenario", commitState });
                    if (scenarioViewBindings.get(container)?.source === activeSource) {
                        renderScenarioViewInto(container, activeSource, activeContext, activeStore);
                    }
                    return;
                }
            } catch (error) {
                console.error("[FictionLab] Scenario edit failed:", error);
                globalThis.toastr?.error?.(error?.message || String(error), "FictionLab");
                // Visible inline error feedback; the editor and the user's
                // input remain in the DOM so nothing is silently discarded.
                const previous = container.querySelector(".fl-action-error");
                if (previous) previous.remove();
                container.insertAdjacentHTML("afterbegin", renderErrorState(String(error?.message || error)));
            }
        });
        container.dataset.flScenarioViewWired = "true";
    }
}

async function renderUnboundSavedScenarios(container, context) {
    const epoch = chatEpoch;
    const chatKey = getChatKey(context);
    const identityKey = resolvePlaythroughIdentity(context).storageKey;
    const storage = getBlueprintStorage();
    container.innerHTML = '<div class="fl-empty-state"><p class="fl-empty">Loading saved FictionLab scenarios…</p></div>';
    try {
        const items = await listSavedScenarioBlueprints(context, storage);
        if (epoch !== chatEpoch || chatKey !== getChatKey(getContext()) ||
            identityKey !== resolvePlaythroughIdentity(getContext()).storageKey) return;
        savedScenarioViewStates.set(container, { context, chatKey, identityKey, items });
        container.innerHTML = renderSavedScenarioList(items);
        if (container.dataset.flSavedScenarioActionsWired !== "true") {
            container.addEventListener("click", async event => {
                const button = event.target.closest("[data-fl-saved-action]");
                if (!button) return;
                const state = savedScenarioViewStates.get(container);
                if (!state || state.chatKey !== getChatKey(getContext())) return;
                const activeContext = getContext();
                if (state.identityKey !== resolvePlaythroughIdentity(activeContext).storageKey) return;
                const row = button.closest("[data-fl-saved-scenario][data-fl-saved-hash]");
                const item = state.items.find(entry => entry.blueprintId === row?.getAttribute("data-fl-saved-scenario") &&
                    entry.contentHash === row?.getAttribute("data-fl-saved-hash"));
                if (!item) return;
                const action = button.getAttribute("data-fl-saved-action");
                try {
                    if (action === "bind") {
                        if (item.lockedElsewhere) {
                            const ownerChatId = String(item.lock?.chatId || "unknown chat");
                            if (!globalThis.confirm("This scenario is currently locked to another SillyTavern chat (" + ownerChatId +
                                "). Rebind and import it into the current chat? The previous chat's playthrough state will not be transferred.")) return;
                        }
                        await setBlueprint(item.source, null, null, { forceRebind: item.lockedElsewhere });
                        renderScenarioView();
                        return;
                    }
                    if (action === "delete") {
                        const owner = item.lockedElsewhere ? " Its existing lock belongs to chat " + String(item.lock?.chatId || "unknown") + "." : "";
                        if (!globalThis.confirm("Permanently delete the saved scenario “" + item.displayName + "” and its stored source, index and assets?" + owner + " This cannot be undone.")) return;
                        await deleteSavedScenarioBlueprint(activeContext, item.blueprintId, item.contentHash, storage, { confirmed: true });
                        await renderUnboundSavedScenarios(container, activeContext);
                    }
                } catch (error) {
                    console.error("[FictionLab] Saved scenario action failed:", error);
                    globalThis.toastr?.error?.(error?.message || String(error), "FictionLab");
                    container.insertAdjacentHTML("afterbegin", renderErrorState(String(error?.message || error)));
                }
            });
            container.dataset.flSavedScenarioActionsWired = "true";
        }
    } catch (error) {
        if (epoch !== chatEpoch || chatKey !== getChatKey(getContext()) ||
            identityKey !== resolvePlaythroughIdentity(getContext()).storageKey) return;
        container.innerHTML = renderErrorState("Saved scenarios could not be loaded: " + (error?.message || error));
    }
}

function renderScenarioView(drawer = document) {
    const container = drawer.querySelector("#fl-scenario-view-container");
    if (!container) return;
    const context = getContext();
    if (!blueprint || blueprintChatKey !== getChatKey(context)) {
        void renderUnboundSavedScenarios(container, context);
        return;
    }
    renderScenarioViewInto(container, blueprint, context);
}

function mountDrawer() {
    if (document.getElementById("fl-runtime-drawer")) return;
    const drawer = document.createElement("section");
    drawer.id = "fl-runtime-drawer";
    drawer.className = "inline-drawer";
    drawer.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>FictionLab</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div id="fl-runtime-panel" class="inline-drawer-content">
        <div class="fl-import-actions">
          <button id="fl-import-json-button" class="menu_button" type="button">Import Scenario JSON / Package</button>
          <input id="fl-runtime-source" class="fl-hidden-file-input" type="file" accept="application/json,.json,.zip,application/zip" />
          <button id="fl-import-folder-button" class="menu_button" type="button">Import Package Folder</button>
          <input id="fl-runtime-folder" class="fl-hidden-file-input" type="file" multiple webkitdirectory />
          <button id="fl-backup-export" class="menu_button" type="button">Export Chat Backup</button>
          <button id="fl-backup-import-button" class="menu_button" type="button">Restore Chat Backup</button>
          <button id="fl-detach-scenario-button" class="menu_button" type="button">Detach scenario from this chat</button>
          <input id="fl-backup-import" class="fl-hidden-file-input" type="file" accept="application/json,.json" />
          <details class="fl-blueprint-viewer"><summary>Read-only Blueprint Viewer</summary>
            <label>Record type <select id="fl-viewer-type"><option value="all">All types</option></select></label>
            <label>Search <input id="fl-viewer-search" type="search" placeholder="Search visible records" /></label>
            <div id="fl-viewer-records" aria-live="polite"></div>
          </details>
          <details class="fl-scenario-view-section"><summary class="menu_button">FictionLab Scenario View</summary>
            <div id="fl-scenario-view-container" class="fl-scenario-view-container"></div>
          </details>
        </div>
        <div class="fl-scenario-card" id="fl-scenario-card" hidden>
          <div class="fl-scenario-cover-wrap" id="fl-scenario-cover-wrap" hidden>
            <img id="fl-scenario-cover" class="fl-scenario-cover" alt="Scenario cover preview" />
          </div>
          <div class="fl-scenario-card-body">
            <h3 id="fl-scenario-title">Scenario</h3>
            <p id="fl-scenario-summary"></p>
            <p id="fl-cover-status" role="status" aria-live="polite"></p>
            <button id="fl-start-scenario-button" class="menu_button" type="button">Start New Scenario Chat</button>
            <button id="fl-set-cover-button" class="menu_button" type="button">Set cover from scenario</button>
          </div>
        </div>
        <details id="fl-memory-panel" class="fl-memory-panel"><summary>Conversation Memory</summary>
          <div id="fl-memory-profile-settings"></div>
          <div id="fl-memory-content" aria-live="polite"><p role="status">Waiting for active chat identity…</p></div>
        </details>
        <div class="fl-status-block">
          <span class="fl-section-label">Active Scenario Status</span>
          <p id="fl-runtime-status" role="status" aria-live="polite">No scenario bound to this chat.</p>
          <p id="fl-budget-status" role="status" aria-live="polite">Prompt budget: not evaluated yet.</p>
        </div>
        <label class="fl-primary-field">Mode
          <select id="fl-mode"><option value="full-match">Unlimited / Full-Match</option><option value="full-scenario">Full-Scenario</option></select>
        </label>
        <button id="fl-inspect-button" class="menu_button" type="button">Inspect Activation Trace</button>        <button id="fl-preview-button" class="menu_button" type="button">Preview Injected Prompt</button>
        <pre id="fl-runtime-trace"></pre>
        <details class="fl-advanced">
          <summary>Advanced &amp; Debug Overrides</summary>
          <div class="fl-advanced-content">
            <label>Current story date <input id="fl-story-date" type="date" /></label>
            <label>Future &amp; secret lore <select id="fl-future-lore-mode"><option value="concealed">Future &amp; secret lore: Concealed consistency context (default)</option><option value="blocked">Future &amp; secret lore: Strictly blocked until reached/unlocked</option></select></label>
            <label>Date extractor regex (optional, latest messages)
              <input id="fl-date-pattern" type="text" placeholder="Date: (\\d{4}-\\d{2}-\\d{2})" />
            </label>
            <label>Recent-message scan depth
              <input id="fl-scan-depth" type="number" min="1" max="200" value="12" />
            </label>
            <label><input id="fl-scan-greeting" type="checkbox" /> Scan non-user opening greeting for triggers (default off)</label>
            <label>Prompt budget cap (0 = unlimited) <input id="fl-cap" type="number" min="0" value="0" /></label>
            <label>Budget unit <select id="fl-cap-unit"><option value="characters">Characters</option><option value="tokens">Approximate tokens</option></select></label>
            <label>Discover / unlock lore ID <input id="fl-discover-id" type="text" placeholder="Lore piece ID" /></label>
            <button id="fl-discover-button" class="menu_button" type="button">Unlock Lore ID in This Chat</button>
            <label>Active variant IDs (comma-separated) <input id="fl-variants" type="text" placeholder="variant-id-1, variant-id-2" /></label>
            <button id="fl-variants-button" class="menu_button" type="button">Apply Explicit Variant Selection</button>
            <button id="fl-variants-reset" class="menu_button" type="button">Reset Variant Filter</button>
            <button id="fl-snapshot-create" class="menu_button" type="button">Create Recovery Snapshot</button>
            <label>Recovery snapshot <select id="fl-snapshot-select"><option value="">No snapshot selected</option></select></label>
            <button id="fl-snapshot-restore" class="menu_button" type="button">Restore Selected Snapshot</button>
            <button id="fl-playthrough-reset" class="menu_button" type="button">Reset Entire Playthrough</button>
          </div>
        </details>
      </div>`;
    const mountPoint = document.querySelector("#extensions_settings2") || document.querySelector("#extensions_settings");
    if (!mountPoint) {
        console.error("[FictionLab] Could not find SillyTavern extension settings container.");
        return;
    }
    mountPoint.appendChild(drawer);
    const showImportError = error => {
        blueprintLoadError = error?.message || String(error);
        renderStatus();
        const trace = drawer.querySelector("#fl-runtime-trace");
        trace.textContent = `Scenario import failed: ${blueprintLoadError}`;
        trace.classList.add("fl-runtime-error");
        trace.setAttribute("role", "alert");
        trace.setAttribute("aria-live", "assertive");
        globalThis.toastr?.error?.(blueprintLoadError, "FictionLab import failed");
    };
    const loadFiles = async files => {
        try {
            if (!files?.length) return;
            const epoch = ++chatEpoch;
            // Capture immutable chat identity at import start for fencing.
            // Keep all host calls inside this try so preflight failures are visible.
            const importContext0 = getContext();
            const importChatKey = getChatKey(importContext0);
            const importIdentity = resolveScenarioImportIdentity(importContext0);
            const fenceStillCurrent = () => {
                if (epoch !== chatEpoch) return false;
                const current = getContext();
                if (getChatKey(current) !== importChatKey) return false;
                if (importIdentity.valid && !resolveScenarioImportIdentity(current).valid) return false;
                return true;
            };
            let rawSourceText, parsed, suppliedIndex = null;
            const isZip = files.length === 1 && /\.zip$/i.test(files[0].name || "");
            if (isZip) {
                const archive = await extractCanonicalZip(files[0]);
                if (!fenceStillCurrent()) return;
                const manifest = JSON.parse(new TextDecoder().decode(archive.get("manifest.json")));
                const rawPath = manifest?.files?.rawSource?.path;
                if (!rawPath || !archive.has(rawPath)) throw new Error("ZIP manifest rawSource path is missing from the archive.");
                const integrity = await validateCanonicalPackage(manifest, archive);
                if (!fenceStillCurrent()) return;
                if (!integrity.valid) throw new Error("Canonical ZIP package integrity validation failed: " + integrity.errors.join("; "));
                for (const warning of integrity.warnings) console.warn("[FictionLab] Canonical package warning: " + warning);
                rawSourceText = new TextDecoder().decode(archive.get(rawPath));
                parsed = JSON.parse(rawSourceText);
                const indexPath = manifest?.files?.normalizedIndex?.path;
                if (indexPath && archive.has(indexPath)) suppliedIndex = JSON.parse(new TextDecoder().decode(archive.get(indexPath)));
            } else {
                const { sourceFile, manifestFile, isPackageFolder } = selectScenarioImportFiles(files);
                if (!sourceFile) throw new Error("Choose a scenario JSON file, a .zip canonical package, or a package folder containing raw/source.json.");
                rawSourceText = await readScenarioFileText(sourceFile);
                if (!fenceStillCurrent()) return;
                parsed = JSON.parse(rawSourceText);
                if (isPackageFolder) {
                    const manifest = JSON.parse(await readScenarioFileText(manifestFile));
                    if (!fenceStillCurrent()) return;
                    const packageFiles = new Map();
                    for (const file of files) {
                        const relative = String(file.webkitRelativePath || file.name || "").replace(/^[^/]+\//, "");
                        if (relative && relative !== "manifest.json" && !relative.split("/").includes("__MACOSX")) packageFiles.set(relative, file);
                    }
                    const integrity = await validateCanonicalPackage(manifest, packageFiles);
                    const indexPath = manifest?.files?.normalizedIndex?.path;
                    if (indexPath && packageFiles.has(indexPath)) { const value = packageFiles.get(indexPath); suppliedIndex = JSON.parse(await readScenarioFileText(value)); }
                    if (!fenceStillCurrent()) return;
                    if (!integrity.valid) throw new Error("Canonical package integrity validation failed: " + integrity.errors.join("; "));
                    for (const warning of integrity.warnings) console.warn("[FictionLab] Canonical package warning: " + warning);
                } else if (files.length > 1) throw new Error("Choose one scenario JSON file or the complete canonical package folder.");
            }
            if (!fenceStillCurrent()) return;
            const unwrapped = unwrapScenarioExport(parsed);
            if (!unwrapped) throw new Error("No FictionLab scenario was found. Expected a lorePieces array, including inside apiPackets[].data.");
            const enriched = parseAndPreserveFictionLabExport(parsed);
            if (enriched.ok) {
                console.info("[FictionLab] Import accounting:", JSON.stringify(summarizeAccounting(enriched.accounting)));
            } else {
                console.warn("[FictionLab] Import produced no enriched envelope; falling back to unwrapped source.", enriched.errors);
            }
            const sourceToBind = (enriched.ok && enriched.source) ? enriched.source : unwrapped;
            if (epoch !== chatEpoch) return;
            const importContext = getContext();
            // Re-validate identity before any metadata write.
            const currentIdentity = resolveScenarioImportIdentity(importContext);

            if (!currentIdentity.valid) {
                if (importIdentity.valid) {
                    // Case b: an active chat existed at import start but was lost mid-import ->
                    // genuine stale-chat race. Abort without creating a character card.
                    throw new Error("Cannot import scenario: chat identity is no longer available (" + currentIdentity.error + ").");
                }
                // Case a: no active chat was open at import start -> eligible for
                // user-confirmed bootstrap: find (or create) a Host Character Card,
                // select it, ensure a real host chat exists, verify identity, then bind.
                const importTitle = String(sourceToBind?.displayName ?? sourceToBind?.title ?? sourceToBind?.id ?? "scenario");
                const accepted = globalThis.confirm(
                    "No active SillyTavern chat is open. Create (or reuse) a FictionLab Host Character Card and start a new chat to import \"" + importTitle + "\"?"
                );
                if (!accepted) return;
                if (epoch !== chatEpoch) return;
                try {
                    const result = await startScenarioChatWithSource(sourceToBind, {
                        getContext,
                        findCharacter: async (context, value) => findScenarioCharacterAfterUnshallow(context, String(value.id ?? value.displayName)),
                        createCharacter: createHostScenarioCharacter,
                        writeCharacterBinding: writeScenarioCharacterBinding,
                        selectCharacter: async (context, characterId) => {
                            const select = context.selectCharacterById || globalThis.selectCharacterById;
                            if (typeof select !== "function") throw new Error("SillyTavern selectCharacterById API is unavailable.");
                            await select.call(context, characterId, { switchMenu: false });
                        },
                        startNewChat: async (context) => {
                            const execute = context.executeSlashCommandsWithOptions || globalThis.executeSlashCommandsWithOptions;
                            if (typeof execute === "function") await execute.call(context, "/newchat");
                            else {
                                const button = document.querySelector("#option_start_new_chat");
                                if (!button) throw new Error("SillyTavern /newchat action is unavailable.");
                                button.click();
                            }
                        },
                        bindBlueprint: (context, value, storage, options) => importScenarioAtomically(context, value, storage, {
                            ...options, forceRebind: options.expectedRebindOwner !== undefined, initializeState: true,
                            assertCurrentContext: () => epoch === chatEpoch
                        }),
                        persistState: persistChatState,
                        persistStateAfterBind: false,
                        getStorage: getBlueprintStorage,
                        beginChatTransition: () => { scenarioChatTransitionInProgress = true; },
                        endChatTransition: async () => { scenarioChatTransitionInProgress = false; await refreshChatAfterScenarioTransition?.(); },
                        getStableAvatar: getStableCharacterAvatar,
                        getChatKey,
                        rawSourceHash: activeRawSourceHash,
                        initializeState: true,
                        forceNewChat: false,
                        rawSourceText,
                        normalizedIndex: suppliedIndex,
                        ensureValidIdentity: true,
                        resolveIdentity: () => resolveScenarioImportIdentity(getContext()),
                        waitOptions: { timeoutMs: 4000, intervalMs: 50 },
                    });
                    if (epoch !== chatEpoch) return;
                    // Re-verify before mutating module globals, now that bootstrap
                    // resolved the real target chat key.
                    const bootstrapContext = getContext();
                    const bootstrapIdentity = resolveScenarioImportIdentity(bootstrapContext);
                    if (!bootstrapIdentity.valid) {
                        throw new Error("No active SillyTavern chat is open / available to complete the import.");
                    }
                    blueprint = deepFreeze(structuredClone(sourceToBind));
                    activeRawSourceHash = typeof rawSourceText === "string" ? await sha256Hex(rawSourceText) : null;
                    blueprintChatKey = result.chatKey;
                    activeChatKey = result.chatKey;
                    blueprintLoadError = "";
                    renderStatus();
                    renderAdapterControls();
                    renderScenarioCard();
                    renderBlueprintViewer(drawer);
                    renderPlaythroughSnapshots(drawer);
                    renderScenarioView(drawer);
                    const trace = drawer.querySelector("#fl-runtime-trace");
                    if (trace) {
                        trace.textContent = "Created/selected Host Character Card and imported scenario into the new chat.";
                        trace.classList.remove("fl-runtime-error");
                    }
                    return;
                } catch (error) {
                    showImportError(error);
                    return;
                }
            }
            const activeBinding = importContext.chatMetadata?.functionlabScenarioBinding;
            const activeCharacter = importContext.characters?.[importContext.characterId];
            const characterName = String(activeCharacter?.name || activeCharacter?.avatar || "current character");
            const chatName = String(importContext.chatId || importContext.chatMetadata?.chatName || "current chat");
            const alreadyBoundDifferent = activeBinding && (activeBinding.blueprintId !== String(sourceToBind.id ?? sourceToBind.displayName ?? "") || activeBinding.contentHash !== await sha256Hex(JSON.stringify(sourceToBind)));
            if (!fenceStillCurrent()) return;
            if (alreadyBoundDifferent || (!activeBinding && (activeCharacter || (Array.isArray(importContext.chat) && importContext.chat.length > 0)))) {
                const accepted = globalThis.confirm(buildScenarioImportConfirmation(importContext));
                if (!accepted) return;
            }
            if (!fenceStillCurrent()) return;
            try {
                await setBlueprint(sourceToBind, rawSourceText, suppliedIndex);
            } catch (error) {
                if (error?.code !== "scenario-locked" || !error?.lock) throw error;
                const ownerChatId = String(error.lock.chatId || "unknown chat");
                const accepted = globalThis.confirm(
                    "This scenario is currently locked to another SillyTavern chat (" + ownerChatId +
                    "). Rebind and import it into the current chat? The previous chat's playthrough state will not be transferred."
                );
                if (!accepted) return;
                if (!fenceStillCurrent()) return;
                await setBlueprint(sourceToBind, rawSourceText, suppliedIndex, { forceRebind: true });
            }
            if (!fenceStillCurrent()) return;
            renderScenarioView(drawer);
            drawer.querySelector("#fl-runtime-trace").textContent = "Scenario imported and bound to this chat. Use Start New Scenario Chat to begin with its custom greeting.";
            drawer.querySelector("#fl-runtime-trace").classList.remove("fl-runtime-error");
            renderScenarioCard();
        } catch (error) {
            console.error("[FictionLab] Scenario import/storage failed:", error);
            showImportError(error);
        }
    };
    drawer.querySelector("#fl-backup-export").addEventListener("click", async () => {
        try {
            const context=getContext(),binding=context.chatMetadata?.functionlabScenarioBinding;
            const stateLoad = await loadChatState(context, blueprint);
            if (!stateLoad.state) throw new Error("Playthrough state is unavailable: " + (stateLoad.error || stateLoad.status));
            if(!binding)throw new Error("No scenario is bound to this chat.");
            if(!binding.rawSourceHash)throw new Error("This scenario binding has no preserved raw-source hash; re-import the scenario before exporting a backup.");
            const key="functionlab.blueprints.v2:"+encodeURIComponent(binding.blueprintId)+":"+binding.contentHash;
            const raw=await getBlueprintStorage().getItem(key+":raw-source:"+binding.rawSourceHash);
            const backup=await createScenarioBackup(raw,binding,readChatState(context));
            const blob=new Blob([JSON.stringify(backup,null,2)],{type:"application/json"});
            const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="fictionlab-chat-backup.json";a.click();URL.revokeObjectURL(url);
            globalThis.toastr?.info?.("Backup exported. Note: raw source may include an unrelated homepage packet from the original export.","FictionLab");
        } catch(error){showImportError(error);}
    });
    drawer.querySelector("#fl-backup-import-button").addEventListener("click",()=>drawer.querySelector("#fl-backup-import").click());
    drawer.querySelector("#fl-detach-scenario-button").addEventListener("click", async () => {
        try {
            const context = getContext();
            const detachChatKey = getChatKey(context);
            if (!globalThis.confirm("Detach the FictionLab scenario from this chat? Stored blueprints will not be deleted.")) return;
            const detachEpoch = ++chatEpoch;
            await detachScenarioFromChat(context, clearFictionLabPrompts);
            if (detachEpoch !== chatEpoch || detachChatKey !== getChatKey(getContext())) return;
            resetScenarioViewTab();
            blueprint = null;
            blueprintLoadError = "";
            blueprintChatKey = "";
            activeRawSourceHash = null;
            lastEvaluation = null;
            renderStatus();
            renderScenarioCard();
            renderBlueprintViewer(drawer);
            renderScenarioView(drawer);
            drawer.querySelector("#fl-runtime-trace").textContent = "Scenario detached from this chat. Stored blueprints were preserved.";
        } catch (error) { showImportError(error); }
    });
    drawer.querySelector("#fl-backup-import").addEventListener("change",async event=>{
        try{
            const file=event.target.files?.[0];if(!file)return;
            const restoreContext=getContext();
            const restoreChatKey=getChatKey(restoreContext);
            const restoreEpoch=++chatEpoch;
            const stillCurrent=()=>restoreEpoch===chatEpoch&&restoreChatKey===getChatKey(getContext());
            const backup=JSON.parse(await readScenarioFileText(file));
            if(!stillCurrent())return;
            const accepted=globalThis.confirm("Restore this backup into the current chat? Existing scenario binding and playthrough state will be overwritten. Raw source may contain an unrelated homepage packet.");
            if(!accepted||!stillCurrent())return;
            const restored=await restoreScenarioBackup(restoreContext,backup,getBlueprintStorage(),{confirmed:true});
            if(!stillCurrent())return;
            blueprint=deepFreeze(restored.source);activeRawSourceHash=restored.binding.rawSourceHash;blueprintChatKey=restored.chatId;
            activeChatKey=getChatKey(getContext());lastEvaluation=null;
            renderStatus();renderAdapterControls();renderScenarioCard();renderBlueprintViewer(drawer);renderPlaythroughSnapshots(drawer);
            const dateControl=drawer.querySelector("#fl-story-date");if(dateControl)dateControl.value=readChatState(getContext())?.currentStoryDate||"";
            globalThis.toastr?.success?.("FictionLab backup restored into this chat.","FictionLab");
        }catch(error){showImportError(error);}finally{event.target.value="";}
    });
    drawer.querySelector("#fl-viewer-type").addEventListener("change",()=>renderBlueprintViewer(drawer));
    drawer.querySelector("#fl-viewer-search").addEventListener("input",()=>renderBlueprintViewer(drawer));
    drawer.querySelector("#fl-import-json-button").addEventListener("click", () => drawer.querySelector("#fl-runtime-source").click());
    drawer.querySelector("#fl-import-folder-button").addEventListener("click", () => drawer.querySelector("#fl-runtime-folder").click());
    drawer.querySelector("#fl-runtime-folder").addEventListener("change", async event => { try { await loadFiles([...(event.target.files || [])]); } catch (error) { showImportError(error); } finally { event.target.value = ""; } });
    drawer.querySelector("#fl-runtime-source").addEventListener("change", async event => { try { await loadFiles([...(event.target.files || [])]); } catch (error) { showImportError(error); } finally { event.target.value = ""; } });
    drawer.querySelector("#fl-start-scenario-button").addEventListener("click", () => { void startScenarioChat().catch(showImportError); });
    drawer.querySelector("#fl-set-cover-button").addEventListener("click", () => { void setScenarioCoverForCharacter(blueprint, {
        getContext,
        unshallowCharacter: async (context,index) => { if(typeof context.unshallowCharacter==="function")await context.unshallowCharacter(index); },
        findCharacterByScenarioId: (context,id) => findScenarioCharacterAfterUnshallow(context,id),
        confirmReplace: character => Promise.resolve(globalThis.confirm("Replace the picture for "+(character.name||character.avatar)+" with this scenario cover?")),
        fetchImage: async url => await fetchScenarioImageBlob(url,{context:getContext(),fetchImpl:fetch}),
        getRequestHeaders: () => { const fn=getContext().getRequestHeaders||globalThis.getRequestHeaders; if(typeof fn!=="function")throw new Error("SillyTavern request headers are unavailable."); const headers={...fn.call(getContext())}; delete headers["Content-Type"]; delete headers["content-type"]; return headers; },
        uploadAvatar: async ({character,blob,headers}) => { const form=new FormData(); const filename=String(character.avatar||"").split("/").pop(); form.append("avatar",new File([blob],filename||"scenario-cover.png",{type:blob.type||"image/png"})); form.append("avatar_url",filename); form.append("ch_name",String(character.name||"")); const response=await fetch("/api/characters/edit-avatar",{method:"POST",headers,body:form,cache:"no-cache"}); if(!response.ok)throw new Error("SillyTavern avatar upload failed ("+response.status+")."); return response; },
        refreshAvatar: async ({context,character}) => { const refresh=context.getCharacters||globalThis.getCharacters; if(typeof refresh==="function")await refresh.call(context); await refreshScenarioAvatarImages({context,character,document,fetchImpl:fetch}); const preview=document.getElementById("fl-scenario-cover"); if(preview&&blueprint){const url=new URL(resolveScenarioCoverUrl(blueprint),window.location.href);url.searchParams.set("flcb",String(Date.now()));preview.src=url.href;} },
        showStatus: message => { const node=drawer.querySelector("#fl-cover-status"); if(node)node.textContent=message; const status=drawer.querySelector("#fl-runtime-status"); if(status)status.textContent=message; if(typeof toastr!=="undefined")toastr.info(message,"FictionLab"); }
    }); });
    drawer.querySelector("#fl-story-date").addEventListener("change", event => { void setStoryDate(event.target.value); });
    drawer.querySelector("#fl-date-pattern").addEventListener("change", saveDrawerAdapterConfig);
    drawer.querySelector("#fl-scan-depth").addEventListener("change", () => { settings.scanDepth=Math.max(1,Math.min(200,Number(drawer.querySelector("#fl-scan-depth").value)||12));persistSettings();saveDrawerAdapterConfig(); });
    drawer.querySelector("#fl-variants-button").addEventListener("click", () => { void setActiveVariants(drawer.querySelector("#fl-variants").value.split(",")); });
    drawer.querySelector("#fl-variants-reset").addEventListener("click", () => { drawer.querySelector("#fl-variants").value = ""; void resetVariantFilter(); });
    drawer.querySelector("#fl-snapshot-create").addEventListener("click", async () => {
        try {
            const label = globalThis.prompt("Snapshot label", "Manual recovery snapshot");
            if (label === null) return;
            await createChatSnapshot(getContext(), label);
            renderPlaythroughSnapshots(drawer);
            globalThis.toastr?.success?.("Recovery snapshot saved.", "FictionLab");
        } catch (error) { showImportError(error); }
    });
    drawer.querySelector("#fl-snapshot-restore").addEventListener("click", async () => {
        try {
            const snapshotId = drawer.querySelector("#fl-snapshot-select").value;
            if (!snapshotId) throw new Error("Select a recovery snapshot first.");
            if (!globalThis.confirm("Restore this snapshot? Current state will be retained in recovery history.")) return;
            await restoreChatSnapshot(getContext(), snapshotId);
            renderPlaythroughSnapshots(drawer);
            const date = drawer.querySelector("#fl-story-date");
            if (date) date.value = readChatState(getContext())?.currentStoryDate || "";
            globalThis.toastr?.success?.("Playthrough snapshot restored.", "FictionLab");
        } catch (error) { showImportError(error); }
    });
    drawer.querySelector("#fl-playthrough-reset").addEventListener("click", async () => {
        try {
            if (!globalThis.confirm("Reset the entire playthrough for this chat? A recovery snapshot will be created first. Other chats and the imported blueprint will not be changed.")) return;
            await resetChatState(getContext(), { confirm: true, label: "Automatic pre-reset recovery" });
            renderPlaythroughSnapshots(drawer);
            const date = drawer.querySelector("#fl-story-date");
            if (date) date.value = "";
            renderBlueprintViewer(drawer);
            globalThis.toastr?.success?.("Playthrough reset. The pre-reset snapshot is available for restoration.", "FictionLab");
        } catch (error) { showImportError(error); }
    });
    drawer.querySelector("#fl-discover-button").addEventListener("click", () => {
        const id = drawer.querySelector("#fl-discover-id").value.trim();
        if (id) void discoverId(id, true);
    });
    drawer.querySelector("#fl-mode").addEventListener("change", event => { settings.mode = event.target.value; persistSettings(); });
    drawer.querySelector("#fl-cap").addEventListener("change", event => { settings.cap = Math.max(0, Number(event.target.value) || 0); persistSettings(); });
    drawer.querySelector("#fl-cap-unit").addEventListener("change", event => { settings.capUnit = event.target.value; persistSettings(); });
    drawer.querySelector("#fl-scan-greeting").addEventListener("change", event => { settings.scanGreetingForTriggers = event.target.checked; persistSettings(); });
    drawer.querySelector("#fl-future-lore-mode").addEventListener("change", event => { settings.futureLoreMode = event.target.value === "blocked" ? "blocked" : "concealed"; persistSettings(); });
    drawer.querySelector("#fl-inspect-button").addEventListener("click", () => {
        drawer.querySelector("#fl-runtime-trace").textContent = inspectText();
    });
    drawer.querySelector("#fl-preview-button").addEventListener("click", () => {
        const report = previewText();
        drawer.querySelector("#fl-runtime-trace").textContent = report;
        try { showInspectPopup(getContext(), report); }
        catch (error) { console.warn("[FictionLab] Prompt preview popup unavailable:", error); globalThis.toastr?.info?.(report, "FictionLab Preview"); }
    });
    drawer.querySelector("#fl-mode").value = settings.mode;
    drawer.querySelector("#fl-cap").value = String(settings.cap);
    drawer.querySelector("#fl-cap-unit").value = settings.capUnit;
    drawer.querySelector("#fl-scan-depth").value = String(settings.scanDepth);
    drawer.querySelector("#fl-scan-greeting").checked = settings.scanGreetingForTriggers;
    drawer.querySelector("#fl-future-lore-mode").value = settings.futureLoreMode;
    renderStatus();
    renderScenarioCard();
    renderBlueprintViewer(drawer);
    renderPlaythroughSnapshots(drawer);
    renderScenarioView(drawer);
}

export function registerInspectCommand(context) {
    const parser = context.SlashCommandParser;
    const command = context.SlashCommand;
    if (!parser?.addCommandObject || !command?.fromProps) return;
    if (!parser.commands?.["fl-inspect"]) parser.addCommandObject(command.fromProps({ name: "fl-inspect", callback: () => {
        const report = inspectText();
        try { showInspectPopup(getContext(), report); }
        catch (error) { console.warn("[FictionLab] Inspect popup unavailable:", error); globalThis.toastr?.info?.(report, "FictionLab Inspect"); }
        return report;
    }, aliases: ["functionlab-inspect"], returns: "FictionLab lore activation trace" }));
    if (!parser.commands?.["fl-preview"]) parser.addCommandObject(command.fromProps({ name: "fl-preview", callback: () => {
        const report = previewText();
        try { showInspectPopup(getContext(), report); }
        catch (error) { console.warn("[FictionLab] Prompt preview popup unavailable:", error); globalThis.toastr?.info?.(report, "FictionLab Preview"); }
        return report;
    }, returns: "FictionLab injected prompt preview" }));
}

function recentDateFromMessages(messages, adapterConfig) {
    return extractLatestStoryDate(messages, adapterConfig?.dateExtractor);
}

export function createProductionGenerationOnReady(dependencies = {}) {
        return async (loadedBlueprint, context, chat, contextSize, abort, type, request = {}) => {
            const getLiveContext = dependencies.getContext || getContext;
            dependencies.onRequest?.(request);
            const requestIsCurrent = typeof request.isCurrent === "function" ? request.isCurrent : () => true;
            const memoryGeneration = ++promptFenceGeneration;
            const requestOwnsChat = () => typeof request.ownsChat !== "function" || request.ownsChat(chat);
            const requestIsOwned = () => request.signal?.aborted !== true && requestIsCurrent() && requestOwnsChat();
            const rejectIfStale = () => {
                if (requestIsOwned()) return false;
                request.reject?.();
                return true;
            };
            if (rejectIfStale()) return;
            let pendingMemoryPromptMessages = null;
            const thisChat = getChatKey(context);
            if (thisChat !== activeChatKey) {
                activeChatKey = thisChat;
                chatEpoch++;
            }
            const capturedChatEpoch = chatEpoch;
            blueprint = deepFreeze(loadedBlueprint);
            blueprintLoadError = "";
            blueprintChatKey = thisChat;
            (dependencies.renderStatus || renderStatus)();
            const stateLoad = await (dependencies.loadChatState || loadChatState)(context, blueprint);
            if (!requestIsOwned() || capturedChatEpoch !== chatEpoch || thisChat !== getChatKey(getLiveContext())) {
                request.reject?.();
                return;
            }
            if (!stateLoad.state || stateLoad.status === "storage-unavailable-readonly") {
                blueprintLoadError = "Playthrough state unavailable for generation: " + (stateLoad.error || stateLoad.status);
                (dependencies.clearFictionLabPrompts || clearFictionLabPrompts)(context);
                console.error("[FictionLab] " + blueprintLoadError);
                renderStatus();
                request.reject?.();
                return;
            }
            const state = stateLoad.state;
            const adapterConfig = (dependencies.getScenarioAdapterConfig || getScenarioAdapterConfig)(blueprint);
            const scanDepth = Math.max(1, Math.min(200, Number(adapterConfig.scanDepth) || settings.scanDepth));
            // The effective scenario merges the immutable blueprint with validated
            // per-chat edits (overrides, additions, deletions, metadata). Generation
            // must see exactly the same entry data the UI displays.
            const effectiveSource = buildEffectiveScenario(blueprint, state);
            const result = (dependencies.evaluateScenario || evaluateScenario)(effectiveSource, chat || [], state, {
                mode: settings.mode, scanDepth, dateExtractor: adapterConfig.dateExtractor || null,
                dateTriggerMap: adapterConfig.dateTriggerMap || {},
                scanGreetingForTriggers: settings.scanGreetingForTriggers, futureLoreMode: settings.futureLoreMode
            });
            if (state.currentStoryDate !== result.currentStoryDate || state.currentStoryDateSource !== result.currentStoryDateSource) {
                state.currentStoryDate = result.currentStoryDate;
                state.currentStoryDateSource = result.currentStoryDateSource;
                if (!requestIsOwned()) return;
                try { await (dependencies.persistChatState || persistChatState)(context, { signal: request.signal }); }
                catch (error) {
                    if (!requestIsOwned()) return;
                    console.warn("[FictionLab] Automatic story-date state update was not persisted:", error);
                }
                if (!requestIsOwned()) return;
            }
            const providerLimit = Number.isFinite(Number(contextSize)) && Number(contextSize) > 0 ? Math.floor(Number(contextSize))
                : (Number.isFinite(Number(context?.contextSize)) && Number(context.contextSize) > 0 ? Math.floor(Number(context.contextSize)) : 0);
            const reservedTokens = [context?.maxResponseLength, context?.maxResponseTokens, context?.amount_gen]
                .map(Number).find(value => Number.isFinite(value) && value > 0) || 0;
            const assembleOptions = { cap: settings.cap, capUnit: settings.capUnit, contextLimitTokens: providerLimit, reservedTokens };
            const promptSource = buildDynamicPlaythroughPromptSource(blueprint, state);
            const sections = await (dependencies.applyProviderTokenBudget || applyProviderTokenBudget)({
                source: promptSource, result, options: assembleOptions, context, assemble: assemblePrompt,
                isCurrent: () => requestIsCurrent() && requestIsOwned() && capturedChatEpoch === chatEpoch && thisChat === getChatKey(getLiveContext())
            });
            if (!requestIsOwned()) { request.reject?.(); return; }
            if (!sections) {
                if (!requestIsOwned()) request.reject?.();
                return;
            }
            if (!requestIsOwned() || capturedChatEpoch !== chatEpoch || thisChat !== getChatKey(getLiveContext())) {
                request.reject?.();
                return;
            }
            const memoryStore = dependencies.conversationMemoryStore !== undefined
                ? dependencies.conversationMemoryStore : conversationMemoryStore;
            const memoryProfileAdapter = dependencies.conversationMemoryProfileAdapter !== undefined
                ? dependencies.conversationMemoryProfileAdapter : conversationMemoryProfileAdapter;
            const dispatchCapability = dependencies.hostGenerationDispatchCapability !== undefined
                ? dependencies.hostGenerationDispatchCapability : hostGenerationDispatchCapability;
            const memorySettings = getExtensionSettings();
            const memoryRecentWindow = Math.min(40, Math.max(2, Number(memorySettings.memoryRecentWindow) || 8));
            const memoryMaxPromptTokens = Math.min(8000, Math.max(0, Number(memorySettings.memoryMaxPromptTokens) || 1200));
            const memoryCompactionEnabled = memorySettings.memoryCompactionEnabled === true;
            const useCompactionPath = dispatchCapability?.available === true && memoryCompactionEnabled === true;
            let memoryFenceState = null;
            if (memoryStore && memoryProfileAdapter) {
                try {
                    const liveContext=getLiveContext(), memoryIdentity=resolveConversationMemoryIdentity(liveContext||{});
                    if(memoryIdentity.valid&&Array.isArray(liveContext.chat)){
                        const snapshot=await collectConversationSources(structuredClone(liveContext.chat),memoryIdentity,liveContext);
                        if (!requestIsOwned()) return;
                        const loaded=await memoryStore.read(memoryIdentity);
                        if (!requestIsOwned()) return;
                        if(loaded.status==="valid"&&loaded.record.memory.sourceFingerprint===snapshot.sourceFingerprint&&useCompactionPath){
                            const recent=snapshot.sources.slice(-8).map(item=>item.text).join("\n").slice(-12000);
                            const chapterKey=typeof state.currentChapterKey==="string"?state.currentChapterKey:
                                (typeof state.currentSceneKey==="string"?state.currentSceneKey:undefined);
                            const explicitIds=Array.isArray(state.conversationMemoryClaimIds)?state.conversationMemoryClaimIds.filter(x=>typeof x==="string").slice(0,40):[];
                            const entityIds=Array.isArray(state.activeEntityIds)?state.activeEntityIds.filter(x=>typeof x==="string").slice(0,40):[];
                            const threadIds=Array.isArray(state.unresolvedThreadIds)?state.unresolvedThreadIds.filter(x=>typeof x==="string").slice(0,40):[];
                            const ledgerBefore=await memoryStore.readLedger(memoryIdentity);
                            if (!requestIsOwned()) return;
                            const ledgerBeforeRevision=ledgerBefore.status==="valid"?(ledgerBefore.record?.revision||0):
                                ledgerBefore.status==="missing"?0:null;
                            const retrieved=await retrieveConversationMemory(loaded.record.memory,
                                {mode:"world",text:recent,terms:recent,currentChapterKey:chapterKey,claimIds:explicitIds,
                                    entityIds,threadIds,recentChapterKeys:Array.isArray(state.recentChapterKeys)?state.recentChapterKeys.filter(x=>typeof x==="string").slice(0,20):[]},
                                {identity:memoryIdentity,sourceFingerprint:snapshot.sourceFingerprint,budget:{maxItems:24,maxCharacters:6000}});
                            if (!requestIsOwned()) return;
                            const memoryAfterRetrieval=await memoryStore.read(memoryIdentity);
                            if (!requestIsOwned()) return;
                            const ledgerRead=await memoryStore.readLedger(memoryIdentity);
                            if (!requestIsOwned()) return;
                            const ledgerRevision=ledgerRead.status==="valid"?(ledgerRead.record?.revision||0):
                                ledgerRead.status==="missing"?0:null;
                            const retrievalFenceStable=memoryAfterRetrieval.status==="valid"&&
                                memoryAfterRetrieval.record.revision===loaded.record.revision&&
                                memoryAfterRetrieval.record.memory.sourceFingerprint===snapshot.sourceFingerprint&&
                                ledgerBeforeRevision!==null&&ledgerRevision===ledgerBeforeRevision;
                            if(retrieved.status==="ok"&&retrieved.claims.length){
                                const compactionInput=retrievalFenceStable
                                    ?buildValidatedCompactionInput(memoryAfterRetrieval.record.memory,retrieved,memoryIdentity,snapshot.sourceFingerprint)
                                    :{status:"rejected",reason:"memory-or-erasure-revision-changed",segments:[]};
                                if(compactionInput.status!=="ok") console.info("[FictionLab] R4C fallback: "+compactionInput.reason+
                                    "; canonical transcript turns remain unchanged in the host prompt.");
                                const counter=latestContextTokenCounter(liveContext);
                                const baseText=sections.sections.filter(item=>item.content).map(item=>item.content).join("\n\n");
                                const fenceBudget={maxItems:24,maxCharacters:6000,providerLimit,reservedTokens,
                                    maxTokens:Math.max(1,Math.min(1200,providerLimit-reservedTokens))};
                                const compactionModel=await memoryProfileAdapter.getCompactionProfileIdentity();
                                if (!requestIsOwned()) return;
                                const dependencies=ledgerRevision===null||!retrievalFenceStable||!compactionModel?null:await buildMemoryPromptFenceDependencies({
                                    identity:memoryIdentity,memory:memoryAfterRetrieval.record.memory,retrieved,
                                    sourceFingerprint:snapshot.sourceFingerprint,erasureLedgerRevision:ledgerRevision,
                                    state,context:liveContext,budget:fenceBudget,promptMode:"world:"+String(type||"default"),compactionModel
                                });
                                if (!requestIsOwned()) return;
                                if(compactionInput.status==="ok"&&dependencies&&counter&&memoryProfileAdapter&&
                                    typeof memoryProfileAdapter.requestCompaction==="function"&&providerLimit>reservedTokens){
                                    const providerFence=await createPromptGenerationFence(dependencies,
                                        JSON.stringify(compactionInput.segments),memoryGeneration);
                                    if (!requestIsOwned()) return;
                                    const compactionController=new AbortController();
                                    const abortCompactionForInvocation=()=>{
                                        compactionController.abort(request.signal?.reason || new Error("Generation invocation ended."));
                                        if(activeCompactionControllers.get(memoryGeneration)===compactionController)
                                            activeCompactionControllers.delete(memoryGeneration);
                                    };
                                    if(request.signal?.aborted) abortCompactionForInvocation();
                                    else request.signal?.addEventListener("abort",abortCompactionForInvocation,{once:true});
                                    activeCompactionControllers.set(memoryGeneration,compactionController);
                                    let response;
                                    try {
                                        response=await memoryProfileAdapter.requestCompaction({
                                            input:compactionInput,identity:memoryIdentity,sourceFingerprint:snapshot.sourceFingerprint,
                                            fenceHash:providerFence.dependencyHash,generation:memoryGeneration,
                                            signal:compactionController.signal
                                        });
                                    } finally {
                                        request.signal?.removeEventListener("abort",abortCompactionForInvocation);
                                        if(activeCompactionControllers.get(memoryGeneration)===compactionController)
                                            activeCompactionControllers.delete(memoryGeneration);
                                    }
                                    if (!requestIsOwned()) return;
                                    if(response.status==="success"){
                                        const compacted=await validateCompactionProposal(compactionInput,response.record,{
                                            countTokens: value=>counter.call(liveContext,value),maxTokens:fenceBudget.maxTokens
                                        });
                                        if (!requestIsOwned()) return;
                                        if(compacted.status==="ok"){
                                            const content=compacted.content;
                                            const [baseTokens,memoryTokens,totalTokens]=await Promise.all([
                                                counter.call(liveContext,baseText),counter.call(liveContext,content),
                                                counter.call(liveContext,baseText+"\n\n"+content)
                                            ]);
                                            if (!requestIsOwned()) return;
                                            const latest=getLiveContext(),latestIdentity=resolveConversationMemoryIdentity(latest||{});
                                            const fresh=latestIdentity.valid&&latestIdentity.storageKey===memoryIdentity.storageKey&&Array.isArray(latest.chat)
                                                ?await collectConversationSources(structuredClone(latest.chat),latestIdentity,latest):null;
                                            if (!requestIsOwned()) return;
                                            const latestMemory=latestIdentity.valid?await memoryStore.read(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                                            const latestLedger=latestIdentity.valid?await memoryStore.readLedger(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                                            const latestState=latestIdentity.valid?readChatState(latest,blueprint)||{}:{};
                                            const latestBudget=currentMemoryPromptBudget(latest,providerLimit,reservedTokens);
                                            const freshRetrieved=latestMemory.status==="valid"&&fresh?.sourceFingerprint===snapshot.sourceFingerprint
                                                ?await retrieveConversationMemory(latestMemory.record.memory,
                                                    {mode:"world",text:recent,terms:recent,currentChapterKey:chapterKey,claimIds:explicitIds,
                                                        entityIds,threadIds,recentChapterKeys:Array.isArray(state.recentChapterKeys)?state.recentChapterKeys.filter(x=>typeof x==="string").slice(0,20):[]},
                                                    {identity:latestIdentity,sourceFingerprint:fresh.sourceFingerprint,budget:{maxItems:24,maxCharacters:6000}})
                                                :null;
                                            const latestMemoryAfter=latestIdentity.valid?await memoryStore.read(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                                            const latestLedgerAfter=latestIdentity.valid?await memoryStore.readLedger(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                                            const latestLedgerRevision=latestLedgerAfter.status==="valid"?(latestLedgerAfter.record?.revision||0):
                                                latestLedgerAfter.status==="missing"?0:null;
                                            const latestLedgerBeforeRevision=latestLedger.status==="valid"?(latestLedger.record?.revision||0):
                                                latestLedger.status==="missing"?0:null;
                                            const retrievalFenceStable=latestMemory.status==="valid"&&latestMemoryAfter.status==="valid"&&
                                                latestMemory.record.revision===latestMemoryAfter.record.revision&&
                                                latestLedgerBeforeRevision!==null&&latestLedgerRevision===latestLedgerBeforeRevision;
                                            const latestCompactionModel=await memoryProfileAdapter.getCompactionProfileIdentity();
                    if (!requestIsOwned()) return;
                                            const freshDependencies=!retrievalFenceStable||freshRetrieved?.status!=="ok"||!latestCompactionModel?null:
                                                await buildMemoryPromptFenceDependencies({identity:latestIdentity,memory:latestMemoryAfter.record.memory,
                                                    retrieved:freshRetrieved,sourceFingerprint:fresh.sourceFingerprint,
                                                    erasureLedgerRevision:latestLedgerRevision,state:latestState,context:latest,budget:latestBudget,
                                                    promptMode:"world:"+String(type||"default"),compactionModel:latestCompactionModel});
                                            const fenceValid=freshDependencies&&await verifyPromptGenerationFence(providerFence,
                                                freshDependencies,JSON.stringify(compactionInput.segments),memoryGeneration);
                                            if (!requestIsOwned()) return;
                                            if([baseTokens,memoryTokens,totalTokens].every(value=>Number.isFinite(value)&&value>=0)&&
                                                Math.ceil(totalTokens)<=latestBudget.providerLimit-latestBudget.reservedTokens&&
                                                fresh?.sourceFingerprint===snapshot.sourceFingerprint&&fenceValid&&requestIsCurrent()&&
                                                requestIsOwned()&&capturedChatEpoch===chatEpoch&&thisChat===getChatKey(latest)){
                                                const finalFence=await createPromptGenerationFence(freshDependencies,content,memoryGeneration);
                                                if (!requestIsOwned()) return;
                                                memoryFenceState={fence:finalFence,content,segments:compacted.segments,generation:memoryGeneration,budget:fenceBudget};
                                                sections.sections.push({id:"conversationMemory",key:"conversationMemory",name:"Conversation Memory",
                                                    type:"memory",order:sections.sections.length,content,placement:1,role:0,depth:1,scan:true,
                                                    tokenAccounting:{tokens:Math.ceil(memoryTokens),isEstimate:false}});
                                            } else console.info("[FictionLab] R4C fallback: "+
                                                (!fenceValid?"dependency-fence-changed":(!requestIsCurrent()?"generation-superseded":"budget-or-lifecycle-changed"))+
                                                "; canonical transcript turns remain unchanged in the host prompt.");
                                        } else console.info("[FictionLab] R4C fallback: "+compacted.reason+
                                            "; canonical transcript turns remain unchanged in the host prompt.");
                                    } else console.info("[FictionLab] R4C fallback: provider-"+response.status+
                                        "; canonical transcript turns remain unchanged in the host prompt.");
                                } else console.info("[FictionLab] R4C fallback: validated-input-or-provider-tokenizer-unavailable"+
                                    "; canonical transcript turns remain unchanged in the host prompt.");
                            }
                        }
                        if (!useCompactionPath && loaded.status === "valid" && loaded.record.memory.sourceFingerprint === snapshot.sourceFingerprint) {
                            const ledgerBefore = await memoryStore.readLedger(memoryIdentity);
                            if (!requestIsOwned()) return;
                            // PATH A — Stock SillyTavern (compaction disabled): additive memory injection, zero extra LLM calls.
                            const cutoffOrdinal = Math.max(0, snapshot.sources.length - memoryRecentWindow);
                            if (cutoffOrdinal !== 0 && memoryMaxPromptTokens !== 0) {
                                const memory = loaded.record.memory;
                                // Derive retrieval hints dynamically from live state instead of relying solely on
                                // unpopulated state.currentChapterKey / state.activeEntityIds.
                                const recentText = snapshot.sources.slice(-memoryRecentWindow).map(item => item.text).join("\n").slice(-8000);
                                const activeLocation = state.currentLocation || null;
                                const activeCharacterNames = (state.activeCharacterIds || [])
                                    .map(id => {
                                        const piece = (effectiveSource.lorePieces || []).find(p => String(p.id) === String(id));
                                        return piece ? String(piece.name || piece.title || id) : null;
                                    })
                                    .filter(Boolean);
                                const queryText = [recentText, activeLocation, ...activeCharacterNames].filter(Boolean).join(" | ");
                                const counter = latestContextTokenCounter(liveContext);
                                const countTokens = async (text) => {
                                    if (typeof counter === "function") return await counter.call(liveContext, text);
                                    return Math.ceil(text.length / 4);
                                };
                                const baseText = sections.sections.filter(item => item.content).map(item => item.content).join("\n\n");
                                const baseTokens = await countTokens(baseText);
                                const budget = Math.min(memoryMaxPromptTokens, Math.max(0, providerLimit - reservedTokens - baseTokens));
                                if (budget > 0) {
                                    // Build prioritized, non-duplicative memory items (highest priority first).
                                    const items = [];
                                    const kindOrder = { volume: 0, arc: 1, chapter: 2, scene: 3 };
                                    // 1. Highest-level summaries strictly before cutoffOrdinal (newest-first within a kind;
                                    //    a child is skipped when its parent is already included).
                                    const summariesBefore = (memory.summaries || []).filter(summary => {
                                        const endOrdinal = Math.max(...(summary.sourceRanges || []).map(range =>
                                            Number.isSafeInteger(range.sourceOrdinal) ? range.sourceOrdinal : -1));
                                        return endOrdinal < cutoffOrdinal;
                                    });
                                    summariesBefore.sort((a, b) => {
                                        const ka = kindOrder[a.kind] ?? 99;
                                        const kb = kindOrder[b.kind] ?? 99;
                                        if (ka !== kb) return ka - kb;
                                        return String(a.updatedAt || "").localeCompare(String(b.updatedAt || ""));
                                    });
                                    const includedSummaryIds = new Set();
                                    const coveredClaimIds = new Set();
                                    for (const summary of summariesBefore) {
                                        if (summary.parentId && includedSummaryIds.has(summary.parentId)) continue;
                                        const title = String(summary.title || "");
                                        const loc = String(summary.location || "");
                                        const chars = (Array.isArray(summary.namedCharacters) ? summary.namedCharacters : []).filter(Boolean).map(String);
                                        const meta = [loc, ...chars].filter(Boolean).join(" | ");
                                        const kindLabel = String(summary.kind || "");
                                        const capped = kindLabel.charAt(0).toUpperCase() + kindLabel.slice(1);
                                        const header = meta ? `[${capped}: ${title}] (${meta})` : `[${capped}: ${title}]`;
                                        items.push({ text: header + "\n" + String(summary.text), priority: 1 });
                                        includedSummaryIds.add(summary.id);
                                        if (summary.claimIds) for (const id of summary.claimIds) coveredClaimIds.add(id);
                                    }
                                    // 2. Open threads, promises, decisions, corrections/contradictions strictly before cutoffOrdinal.
                                    const threadKinds = new Set(["promise", "decision", "unresolved_thread"]);
                                    const threadClaims = (memory.claims || []).filter(claim =>
                                        Number.isSafeInteger(claim.firstSourceOrdinal) && claim.firstSourceOrdinal < cutoffOrdinal &&
                                        claim.isStaticProfile !== true &&
                                        (threadKinds.has(claim.kind) ||
                                            (claim.relation && (claim.relation.type === "correction" || claim.relation.type === "contradiction"))));
                                    for (const claim of threadClaims) {
                                        if (coveredClaimIds.has(claim.id)) continue;
                                        coveredClaimIds.add(claim.id);
                                        items.push({ text: "- " + String(claim.text), priority: 2 });
                                    }
                                    // 3. Relevant retrieved claims not already covered by summaries/threads.
                                    const retrieved = await retrieveConversationMemory(memory, {
                                        mode: "world", text: queryText, terms: queryText
                                    }, {
                                        identity: memoryIdentity,
                                        sourceFingerprint: snapshot.sourceFingerprint,
                                        excludeSourceOrdinalsAtOrAfter: cutoffOrdinal,
                                        budget: { maxItems: 16, maxCharacters: 4000 }
                                    });
                                    if (!requestIsOwned()) return;
                                    if (retrieved.status === "ok") {
                                        for (const item of retrieved.claims) {
                                            if (coveredClaimIds.has(item.claimId)) continue;
                                            coveredClaimIds.add(item.claimId);
                                            const claim = memory.claims?.find(c => c.id === item.claimId);
                                            if (!claim || claim.isStaticProfile === true) continue;
                                            items.push({ text: "- " + String(claim.text), priority: 3 });
                                        }
                                    }
                                    // Render with a single header; trim lowest-priority items until within token budget.
                                    let content = "[Story Memory — earlier events before recent turns]\n\n" +
                                        items.map(item => item.text).filter(Boolean).join("\n\n");
                                    let contentTokens = await countTokens(content);
                                    while (contentTokens > budget && items.length > 0) {
                                        items.pop();
                                        content = "[Story Memory — earlier events before recent turns]\n\n" +
                                            items.map(item => item.text).filter(Boolean).join("\n\n");
                                        contentTokens = await countTokens(content);
                                    }
                                    if (items.length > 0) {
                                        // Final erasure-ledger revision check + requestIsOwned before pushing.
                                        const finalLedger = await memoryStore.readLedger(memoryIdentity);
                                        if (!requestIsOwned()) return;
                                        const memoryTokens = await countTokens(content);
                                        sections.sections.push({ id: "conversationMemory", key: "conversationMemory", name: "Conversation Memory",
                                            type: "memory", order: sections.sections.length, content, placement: 1, role: 0, depth: 1, scan: false,
                                            tokenAccounting: { tokens: Math.ceil(memoryTokens), isEstimate: typeof counter !== "function" } });
                                    }
                                }
                            }
                        }
                    }
                } catch(error) { if (!requestIsOwned()) return; console.warn("[FictionLab] Conversation-memory retrieval omitted:",error?.code||"retrieval-unavailable"); }
            }
            if (memoryFenceState) {
                try {
                    const latest=getLiveContext(), latestIdentity=resolveConversationMemoryIdentity(latest||{});
                    const fresh=latestIdentity.valid&&latestIdentity.storageKey===resolveConversationMemoryIdentity(context).storageKey&&Array.isArray(latest.chat)
                        ?await collectConversationSources(structuredClone(latest.chat),latestIdentity,latest):null;
                    if (!requestIsOwned()) return;
                    const latestMemory=latestIdentity.valid?await memoryStore.read(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                    const latestLedger=latestIdentity.valid?await memoryStore.readLedger(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                    const latestState=latestIdentity.valid?readChatState(latest,blueprint)||{}:{};
                    const latestBudget=currentMemoryPromptBudget(latest,providerLimit,reservedTokens);
                    const recent=(fresh?.sources||[]).slice(-8).map(item=>item.text).join("\n").slice(-12000);
                    const chapterKey=typeof latestState.currentChapterKey==="string"?latestState.currentChapterKey:
                        (typeof latestState.currentSceneKey==="string"?latestState.currentSceneKey:undefined);
                    const explicitIds=Array.isArray(latestState.conversationMemoryClaimIds)?latestState.conversationMemoryClaimIds.filter(x=>typeof x==="string").slice(0,40):[];
                    const entityIds=Array.isArray(latestState.activeEntityIds)?latestState.activeEntityIds.filter(x=>typeof x==="string").slice(0,40):[];
                    const threadIds=Array.isArray(latestState.unresolvedThreadIds)?latestState.unresolvedThreadIds.filter(x=>typeof x==="string").slice(0,40):[];
                    const freshRetrieved=latestMemory.status==="valid"&&fresh?.sourceFingerprint===latestMemory.record.memory.sourceFingerprint
                        ?await retrieveConversationMemory(latestMemory.record.memory,
                            {mode:"world",text:recent,terms:recent,currentChapterKey:chapterKey,claimIds:explicitIds,
                                entityIds,threadIds,recentChapterKeys:Array.isArray(latestState.recentChapterKeys)?latestState.recentChapterKeys.filter(x=>typeof x==="string").slice(0,20):[]},
                            {identity:latestIdentity,sourceFingerprint:fresh.sourceFingerprint,budget:{maxItems:24,maxCharacters:6000}})
                        :null;
                    if (!requestIsOwned()) return;
                    const latestMemoryAfter=latestIdentity.valid?await memoryStore.read(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                    const latestLedgerAfter=latestIdentity.valid?await memoryStore.readLedger(latestIdentity):{status:"invalid"};
                    if (!requestIsOwned()) return;
                    const ledgerBeforeRevision=latestLedger.status==="valid"?(latestLedger.record?.revision||0):
                        latestLedger.status==="missing"?0:null;
                    const ledgerRevision=latestLedgerAfter.status==="valid"?(latestLedgerAfter.record?.revision||0):
                        latestLedgerAfter.status==="missing"?0:null;
                    const retrievalFenceStable=latestMemory.status==="valid"&&latestMemoryAfter.status==="valid"&&
                        latestMemory.record.revision===latestMemoryAfter.record.revision&&
                        ledgerBeforeRevision!==null&&ledgerRevision===ledgerBeforeRevision;
                    const latestCompactionModel=await memoryProfileAdapter.getCompactionProfileIdentity();
                    if (!requestIsOwned()) return;
                    const dependencies=!retrievalFenceStable||freshRetrieved?.status!=="ok"||!latestCompactionModel?null:
                        await buildMemoryPromptFenceDependencies({identity:latestIdentity,memory:latestMemoryAfter.record.memory,
                            retrieved:freshRetrieved,sourceFingerprint:fresh.sourceFingerprint,
                            erasureLedgerRevision:ledgerRevision,state:latestState,context:latest,budget:latestBudget,
                            promptMode:"world:"+String(type||"default"),compactionModel:latestCompactionModel});
                    if (!requestIsOwned()) return;
                    const valid=dependencies&&await verifyPromptGenerationFence(memoryFenceState.fence,dependencies,
                        memoryFenceState.content,memoryGeneration);
                    if (!requestIsOwned()) return;
                    if (!requestIsOwned() || capturedChatEpoch !== chatEpoch || thisChat !== getChatKey(latest)) {
                        request.reject?.();
                        return;
                    }
                    if(!valid||memoryFenceState.generation!==memoryGeneration) {
                        console.info("[FictionLab] R4C fallback: final-dependency-fence-rejected; canonical transcript turns remain unchanged in the host prompt.");
                        sections.sections=sections.sections.filter(item=>item.id!=="conversationMemory");
                    } else if (dispatchCapability?.available === true && fresh && freshRetrieved?.status === "ok" && latestMemoryAfter.status === "valid" &&
                        Array.isArray(chat) && Array.isArray(fresh.sources)) {
                        const selectedSummaryIds = new Set(freshRetrieved.summaries.map(item => item.id));
                        const dialoguePlane = latestMemoryAfter.record.memory.dialoguePlane || null;
                        const dialogueMessageIds = [...(dialoguePlane?.candidates || []), ...(dialoguePlane?.reviewItems || [])]
                            .map(item => item?.source?.messageId || item?.messageId).filter(value => typeof value === "string");
                        if (!requestIsOwned()) return;
                        const prepared = await prepareConversationMemoryPrompt({
                            promptMessages: chat, identity: latestIdentity, sources: fresh.sources,
                            claims: latestMemoryAfter.record.memory.claims,
                            summaries: latestMemoryAfter.record.memory.summaries.filter(item => selectedSummaryIds.has(item.id)),
                            sourceFingerprint: fresh.sourceFingerprint, excludedMessageIds: dialogueMessageIds,
                            dialoguePlane, content: memoryFenceState.content, segments: memoryFenceState.segments,
                            recentWindow: 8, countTokens: value => latestContextTokenCounter(latest)?.call(latest, value),
                            providerLimit: latestBudget.providerLimit, reservedTokens: latestBudget.reservedTokens,
                            promptSections: sections.sections
                        });
                        if (!requestIsOwned()) return;
                        const finalMemory = await memoryStore.read(latestIdentity);
                        if (!requestIsOwned()) return;
                        const finalLedger = await memoryStore.readLedger(latestIdentity);
                        if (!requestIsOwned()) return;
                        const finalSources = latestIdentity.valid && Array.isArray(latest.chat)
                            ? await collectConversationSources(structuredClone(latest.chat), latestIdentity, latest) : null;
                        if (!requestIsOwned()) return;
                        const finalLedgerRevision = finalLedger.status === "valid" ? (finalLedger.record?.revision || 0) :
                            finalLedger.status === "missing" ? 0 : null;
                        const finalFenceStable = finalMemory.status === "valid" &&
                            finalMemory.record.revision === latestMemoryAfter.record.revision &&
                            finalLedgerRevision === ledgerRevision &&
                            finalSources?.sourceFingerprint === fresh.sourceFingerprint;
                        if (!requestIsOwned() || capturedChatEpoch !== chatEpoch ||
                            thisChat !== getChatKey(getLiveContext())) {
                            request.reject?.();
                            return;
                        }
                        if (prepared.status === "ok" && finalFenceStable) {
                            // chat is SillyTavern's ephemeral prompt array, not context.chat.
                            // Commit only after all source, erasure, identity and budget fences pass.
                            pendingMemoryPromptMessages = prepared.messages;
                            sections.sections = sections.sections.filter(item => item.id !== "conversationMemory");
                        } else if (prepared.status !== "rejected" || prepared.reason !== "reconstruction-not-available") {
                            console.info("[FictionLab] R4C fallback: " +
                                (prepared.reason || "final-dependency-fence-rejected") +
                                "; original host prompt retained.");
                        }
                    } else if (dispatchCapability?.available !== true) {
                        console.info("[FictionLab] R4C raw-turn replacement disabled on stock SillyTavern (" +
                            (dispatchCapability?.reason || "host-generation-dispatch-contract-missing") +
                            "); retaining additive R4B world-memory section and original host prompt.");
                    }
                } catch {
                    if (!requestIsOwned()) return;
                    console.info("[FictionLab] R4C fallback: final-dependency-read-failed; canonical transcript turns remain unchanged in the host prompt.");
                    sections.sections=sections.sections.filter(item=>item.id!=="conversationMemory");
                }
            }
            if (dependencies.beforePromptRegistration) {
                await dependencies.beforePromptRegistration({ request, context, chat, sections });
            }
            if (!requestIsOwned()) {
                request.reject?.();
                return;
            }
            const registrationCompleted = await request.runPromptRegistration(async () => {
                if (!requestIsOwned() || !request.ownsChat(chat)) {
                    request.reject?.();
                    return false;
                }
                const setPrompt = context.setExtensionPrompt || globalThis.setExtensionPrompt;
                const injected = (dependencies.injectPromptAndCommit || injectPromptAndCommit)(setPrompt, sections.sections, lastInjectedPromptState, () => {
                    if (!requestIsOwned()) return;
                    const resolvedIndex = getResolvedEvaluationIndex(result);
                    lastEvaluation = { ...result, indexSummary: resolvedIndex ? {
                        schemaVersion: resolvedIndex.schemaVersion,
                        sourceFingerprint: resolvedIndex.sourceFingerprint,
                        recordCount: resolvedIndex.recordCount
                    } : null, prompt: sections, type, contextSize, contextLimitTokens: providerLimit, reservedTokens, characterBridge: characterBridge(effectiveSource, adapterConfig) };
                });
                if (!injected) {
                    console.warn("[FictionLab] Prompt injection failed; previous successfully injected prompt was restored where host API permitted.");
                    request.reject?.();
                    return false;
                }
                if (!requestIsOwned()) {
                    request.reject?.();
                    return false;
                }
                if (dispatchCapability?.available === true && pendingMemoryPromptMessages) {
                    try { chat.splice(0, chat.length, ...pendingMemoryPromptMessages); }
                    catch (error) {
                        console.warn("[FictionLab] Compacted prompt publication failed; the original host prompt was retained.", error);
                    }
                }
                if (!requestIsOwned()) return false;
                (dependencies.notifyPromptOverflow || notifyPromptOverflow)(sections);
                (dependencies.renderStatus || renderStatus)();
                return true;
            });
            if (!registrationCompleted) return;
    };
}

if (typeof globalThis.jQuery === "function") {
    globalThis.FictionLabRuntime = Object.freeze({ setScenarioAdapterConfig, getScenarioAdapterConfig });
    // Preserve the former developer-console global for existing integrations.
    globalThis.FunctionLabRuntime = globalThis.FictionLabRuntime;
    
    globalThis.functionLabGenerateInterceptor = createFictionLabGenerateInterceptor({
        getContext,
        getStorage: getBlueprintStorage,
        resolveBlueprint: resolveScenarioBlueprint,
        toastr: globalThis.toastr,
        onReady: createProductionGenerationOnReady(),
    });
    
    function bindChatGuards(context) {
        const events = context.eventSource;
        const types = context.event_types || {};
        const onChange = async () => {
            if (scenarioChatTransitionInProgress) return;
            chatEpoch++;
            for (const controller of activeCompactionControllers.values()) controller.abort("chat-changed");
            resetScenarioViewTab();
            const nextContext = getContext();
            activeChatKey = getChatKey(nextContext);
            const eventChatKey = activeChatKey;
            const eventEpoch = chatEpoch;
            lastEvaluation = null;
            const dateControl = document.getElementById("fl-story-date");
            if (dateControl) dateControl.value = nextContext.chatMetadata?.functionlabPlaythroughState?.currentStoryDate || "";
            clearFictionLabPrompts(nextContext);
            blueprint = null;
            blueprintLoadError = "";
            activeRawSourceHash = null;
            blueprintChatKey = eventChatKey;
            renderBlueprintViewer();
            const resolution = await resolveScenarioBlueprint(nextContext, getBlueprintStorage());
            if (eventEpoch !== chatEpoch || eventChatKey !== getChatKey(getContext())) return;
            activeRawSourceHash = resolution.source ? (nextContext.chatMetadata?.functionlabScenarioBinding?.rawSourceHash || null) : null;
            let stateLoad = null;
            if (resolution.source) stateLoad = await loadChatState(nextContext, resolution.source);
            if (eventEpoch !== chatEpoch || eventChatKey !== getChatKey(getContext())) return;
            blueprint = resolution.source && stateLoad?.state ? deepFreeze(resolution.source) : null;
            blueprintLoadError = resolution.error || (resolution.source && !stateLoad?.state
                ? "Playthrough state unavailable: " + (stateLoad.error || stateLoad.status) : "");
            blueprintChatKey = activeChatKey;
            const storyDateControl = document.getElementById("fl-story-date");
            if (storyDateControl) storyDateControl.value = (readChatState(nextContext) || {}).currentStoryDate || "";
            if (blueprintLoadError) console.error("[FictionLab] " + blueprintLoadError);
            renderStatus();
            renderAdapterControls();
            renderScenarioCard();
            renderBlueprintViewer();
            renderPlaythroughSnapshots();
            renderScenarioView();
        };
        refreshChatAfterScenarioTransition = onChange;
        for (const name of ["CHAT_CHANGED", "GROUP_CHAT_CHANGED", "CHAT_ID_CHANGED"]) {
            const eventName = types[name] || name;
            try { events?.on?.(eventName, onChange); } catch { /* event availability differs by ST version */ }
        }
        const refreshStoryDate = async () => {
            const current = getContext();
            if (!blueprint || getChatKey(current) !== blueprintChatKey) return;
            const state = readChatState(current);
            if (!state) return;
            const refreshEpoch = chatEpoch;
            const refreshChatKey = getChatKey(current);
            const adapter = getScenarioAdapterConfig(blueprint);
            const result = resolveStoryDateForEvaluation(current.chat || [], state, adapter.dateExtractor || null);
            const dateControl = document.getElementById("fl-story-date");
            if (dateControl) dateControl.value = result.date || "";
            if (state.currentStoryDate === result.date && state.currentStoryDateSource === result.source) return;
            state.currentStoryDate = result.date;
            state.currentStoryDateSource = result.source;
            try { await persistChatState(current); }
            catch (error) { console.warn("[FictionLab] Story-date refresh was not persisted:", error); return; }
            if (refreshEpoch !== chatEpoch || refreshChatKey !== getChatKey(getContext())) return;
            if (lastEvaluation) {
                lastEvaluation.currentStoryDate = result.date;
                lastEvaluation.currentStoryDateSource = result.source;
                lastEvaluation.dateGatingActive = !!result.date;
            }
            renderStatus();
        };
        for (const name of ["MESSAGE_RECEIVED", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED", "MESSAGE_UPDATED"]) {
            const eventName = types[name] || name;
            try { events?.on?.(eventName, refreshStoryDate); } catch { /* message event availability differs by ST version */ }
        }
    }
    
    jQuery(async () => {
        // Mount first: storage initialization or IndexedDB reads must never hide the controls.
        const context = getContext();
        loadSettings(context);
        mountDrawer();
        activeChatKey = getChatKey(context);
        registerInspectCommand(context);
        bindChatGuards(context);
        // Dialogue admission into durable memory is verified against the live host transcript.
        // A clone is used because source collection assigns missing provenance IDs.
        const memoryStore = createConversationMemoryStore({
            getCanonicalSources: async identity => {
                const live = getContext();
                const liveIdentity = resolveConversationMemoryIdentity(live || {});
                if (!liveIdentity.valid || liveIdentity.storageKey !== identity.storageKey || !Array.isArray(live.chat)) return null;
                return (await collectConversationSources(structuredClone(live.chat), identity, live)).sources;
            }
        });
        conversationMemoryStore = memoryStore;
        const memoryJobs = createConversationMemoryJobStore();
        const memoryChunks = createConversationMemoryChunkStore();
        let memoryController;
        const profileAdapter = createMemoryProfileAdapter({
            getContext,
            onSelectionChanged: () => {
                const identity = resolveConversationMemoryIdentity(getContext());
                if (identity.valid) void memoryWorker.profileChanged(identity);
                // Keep the Conversation Memory UI's profileSupported in sync with
                // the live selection immediately, without waiting for load() or a
                // chat reload. Safe before the controller is mounted (undefined).
                memoryController?.onProfileSelectionChanged?.();
            }
        });
        conversationMemoryProfileAdapter = profileAdapter;
        const INJECTION_SETTING_DEFAULTS = { memoryMaxPromptTokens: 1200, memoryRecentWindow: 8, memoryExtractGreeting: false, memoryCompactionEnabled: false };
        const injectionSettingsAdapter = Object.freeze({
            ...profileAdapter,
            getCompactionAvailability() {
                return hostGenerationDispatchCapability;
            },
            getInjectionSettings() {
                const s = getExtensionSettings();
                return {
                    memoryMaxPromptTokens: Number.isFinite(Number(s.memoryMaxPromptTokens)) ? Math.min(8000, Math.max(0, Number(s.memoryMaxPromptTokens))) : INJECTION_SETTING_DEFAULTS.memoryMaxPromptTokens,
                    memoryRecentWindow: Number.isFinite(Number(s.memoryRecentWindow)) ? Math.min(40, Math.max(2, Number(s.memoryRecentWindow))) : INJECTION_SETTING_DEFAULTS.memoryRecentWindow,
                    memoryExtractGreeting: s.memoryExtractGreeting === true,
                    memoryCompactionEnabled: s.memoryCompactionEnabled === true
                };
            },
            saveInjectionSettings(values = {}) {
                const s = getExtensionSettings();
                if (Number.isFinite(values.memoryMaxPromptTokens)) s.memoryMaxPromptTokens = Math.min(8000, Math.max(0, Number(values.memoryMaxPromptTokens)));
                if (Number.isFinite(values.memoryRecentWindow)) s.memoryRecentWindow = Math.min(40, Math.max(2, Number(values.memoryRecentWindow)));
                if (typeof values.memoryExtractGreeting === "boolean") s.memoryExtractGreeting = values.memoryExtractGreeting === true;
                if (typeof values.memoryCompactionEnabled === "boolean") s.memoryCompactionEnabled = values.memoryCompactionEnabled === true;
                const ctx = getContext();
                const save = ctx.saveSettingsDebounced || globalThis.saveSettingsDebounced;
                if (typeof save === "function") save.call(ctx);
                return injectionSettingsAdapter.getInjectionSettings();
            }
        });
        conversationMemoryProfileAdapter = injectionSettingsAdapter;
        const memoryWorker = createConversationMemoryWorker({
            getContext, store: memoryStore, jobs: memoryJobs, chunkStore: memoryChunks, profileAdapter: injectionSettingsAdapter,
            getRuntimeSettings: () => profileAdapter.getRuntimeSettings(),
            onError: (_error, detail) => console.warn("[FictionLab] Memory extraction worker:", detail?.code || "worker-error")
        });
        const memoryRuntime = createConversationMemoryRuntime({
            getContext, store: memoryStore, jobs: memoryJobs, worker: memoryWorker,
            getPreserveDeleted: () => getExtensionSettings().memory?.preserveDeleted === true,
            getAutomaticGeneration: () => getExtensionSettings().memoryAutoGeneration !== false,
            setAutomaticGeneration: (enabled) => {
                const s = getExtensionSettings();
                s.memoryAutoGeneration = enabled === true;
                const save = context.saveSettingsDebounced || globalThis.saveSettingsDebounced;
                if (typeof save === "function") save.call(context);
            },
            onError: (_error, detail) => console.warn("[FictionLab] Conversation-memory reconciliation failed:", detail?.reason || detail?.code || "reconciliation-error")
        });
        // Defer memory startup reconciliation until SillyTavern has restored the
        // chat transcript. An empty or missing chat on initial page load must
        // not trigger saveChat() before host metadata is ready; listener
        // registration still occurs so live message events are reconciled.
        const startupContext = getContext();
        if (Array.isArray(startupContext.chat) && startupContext.chat.length > 0) {
            memoryRuntime.start();
        } else {
            const awaitChatReady = () => {
                const current = getContext();
                if (Array.isArray(current.chat) && current.chat.length > 0) { memoryRuntime.start(); return; }
                setTimeout(awaitChatReady, 50);
            };
            setTimeout(awaitChatReady, 50);
        }
        const memoryPanel = document.getElementById("fl-memory-panel");
        if (memoryPanel) {
            mountMemoryProfileUI(document.getElementById("fl-memory-profile-settings"), injectionSettingsAdapter);
            memoryController = mountConversationMemoryUI({
                root: memoryPanel, getContext, store: memoryStore, runtime: memoryRuntime,
                profileAdapter: injectionSettingsAdapter,
                onAutomaticGenerationChange: (enabled) => {
                    memoryRuntime.setAutomaticGenerationSetting(enabled);
                }
            });
        }
        const startupEpoch = chatEpoch;
        const startupChatKey = activeChatKey;
        const startupStillCurrent = () => startupEpoch === chatEpoch && startupChatKey === getChatKey(getContext());
        try {
            const resolution = await resolveScenarioBlueprint(context, getBlueprintStorage());
            if (!startupStillCurrent()) return;
            activeRawSourceHash = resolution.source ? (context.chatMetadata?.functionlabScenarioBinding?.rawSourceHash || null) : null;
            const stateLoad = resolution.source ? await loadChatState(context, resolution.source) : null;
            // State loading is asynchronous too. A chat switch while it is pending
            // must not publish the old chat's blueprint into the new active runtime.
            if (!startupStillCurrent()) return;
            blueprint = resolution.source && stateLoad?.state ? deepFreeze(resolution.source) : null;
            blueprintLoadError = resolution.error || (resolution.source && !stateLoad?.state
                ? "Playthrough state unavailable: " + (stateLoad.error || stateLoad.status) : "");
            blueprintChatKey = activeChatKey;
            if (blueprintLoadError) {
                console.error("[FictionLab] " + blueprintLoadError);
                const trace = document.getElementById("fl-runtime-trace");
                if (trace) {
                    trace.textContent = `Scenario load failed: ${blueprintLoadError}`;
                    trace.classList.add("fl-runtime-error");
                    trace.setAttribute("role", "alert");
                    trace.setAttribute("aria-live", "polite");
                }
            }
            renderStatus();
            renderAdapterControls();
            renderScenarioCard();
            renderBlueprintViewer();
            renderPlaythroughSnapshots();
        } catch (error) {
            if (!startupStillCurrent()) return;
            blueprintLoadError = error?.message || String(error);
            console.error("[FictionLab] Scenario storage/load failed:", error);
            renderStatus();
            renderScenarioCard();
            renderBlueprintViewer();
            const trace = document.getElementById("fl-runtime-trace");
            if (trace) {
                trace.textContent = `Scenario load failed: ${blueprintLoadError}`;
                trace.classList.add("fl-runtime-error");
                trace.setAttribute("role", "alert");
                trace.setAttribute("aria-live", "polite");
            }
        }
        const initialDateControl = document.getElementById("fl-story-date");
        if (initialDateControl) initialDateControl.value = (readChatState(context) || {}).currentStoryDate || "";
    });
    
}

export { evaluateScenario, createInitialState, characterBridge, getScenarioAdapterConfig, recentDateFromMessages, startScenarioChat };
