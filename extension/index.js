import { createInitialState, evaluateScenario, characterBridge, extractStoryDate } from "./lore-engine.js";
import { assemblePrompt, injectPromptSections } from "./prompt-assembler.js";

const EXTENSION_NAME = "FunctionLab";
const BLUEPRINT_KEY = "functionlab.blueprint.v1";
const ADAPTER_CONFIG_PREFIX = "functionlab.adapters.v1:";
let blueprint = null;
let lastEvaluation = null;
let interceptorEpoch = 0;
let chatEpoch = 0;
let activeChatKey = "";
let settings = { mode: "full-match", cap: 0 };

function getContext() {
    return window.SillyTavern?.getContext?.() || {};
}

function getChatKey(context = getContext()) {
    return String(context.chatId ?? context.chat_metadata?.chat_id ?? context.groupId ?? context.characterId ?? "active-chat");
}

function readChatState(context = getContext()) {
    const chatKey = getChatKey(context);
    const metadata = context.chat_metadata || (context.chat_metadata = {});
    const stored = metadata.functionlabPlaythroughState;
    if (stored?.schemaVersion === 1 && stored.chatId === chatKey) return stored;
    const fresh = createInitialState(chatKey);
    metadata.functionlabPlaythroughState = fresh;
    return fresh;
}

async function persistChatState(context) {
    try {
        if (typeof context.saveMetadata === "function") await context.saveMetadata();
        else if (typeof context.saveChat === "function") await context.saveChat();
    } catch (error) {
        console.warn("[FunctionLab] Could not persist playthrough metadata", error);
    }
}

function loadBlueprintFromStorage() {
    try {
        const raw = localStorage.getItem(BLUEPRINT_KEY);
        if (raw) blueprint = JSON.parse(raw);
    } catch (error) {
        console.warn("[FunctionLab] Stored blueprint is invalid", error);
    }
}

function deepFreeze(value) {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
    return value;
}

async function sha256Hex(file) {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function getScenarioAdapterConfig(source = blueprint) {
    if (!source) return {};
    try {
        return JSON.parse(localStorage.getItem(ADAPTER_CONFIG_PREFIX + String(source.id ?? source.displayName ?? "default")) || "{}");
    } catch {
        return {};
    }
}

export function setScenarioAdapterConfig(scenarioId, config = {}) {
    if (scenarioId === null || scenarioId === undefined || !config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Provide a scenario ID and an adapter configuration object.");
    }
    localStorage.setItem(ADAPTER_CONFIG_PREFIX + String(scenarioId), JSON.stringify(config));
}

function setBlueprint(source) {
    if (!source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected a FictionLab source object with a lorePieces array.");
    }
    blueprint = deepFreeze(structuredClone(source));
    localStorage.setItem(BLUEPRINT_KEY, JSON.stringify(blueprint));
    renderStatus();
}

function setStoryDate(value) {
    const context = getContext();
    const state = readChatState(context);
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use YYYY-MM-DD for currentStoryDate.");
    state.currentStoryDate = value;
    persistChatState(context);
}

function setActiveVariants(ids) {
    const context = getContext();
    const state = readChatState(context);
    state.stateOverlay ||= { disabledIds: [], activeVariantIds: [], values: {} };
    state.stateOverlay.activeVariantIds = ids.map(value => value.trim()).filter(Boolean);
    persistChatState(context);
}

function discoverId(id, discovered) {
    const context = getContext();
    const state = readChatState(context);
    const set = new Set(state.discoveredIds || []);
    if (discovered) set.add(String(id)); else set.delete(String(id));
    state.discoveredIds = [...set];
    persistChatState(context);
}

function inspectText() {
    if (!lastEvaluation) return "FunctionLab: no generation has been evaluated yet.";
    const rows = lastEvaluation.trace.map(row => `${row.activated ? "FIRED" : "SKIP"} | ${row.id} | ${row.title} | ${row.reason}`);
    return ["FunctionLab activation trace", ...rows].join("\n");
}

function renderStatus() {
    const status = document.getElementById("fl-runtime-status");
    if (status) status.textContent = blueprint
        ? `Loaded: ${blueprint.displayName || blueprint.id || "scenario"} · ${blueprint.lorePieces.length} lore pieces`
        : "No scenario loaded.";
}

function mountDrawer() {
    if (document.getElementById("fl-runtime-drawer")) return;
    const drawer = document.createElement("section");
    drawer.id = "fl-runtime-drawer";
    drawer.innerHTML = `
      <button id="fl-runtime-toggle" class="menu_button">FunctionLab</button>
      <div id="fl-runtime-panel" hidden>
        <strong>FunctionLab Scenario Runtime</strong>
        <p id="fl-runtime-status">No scenario loaded.</p>
        <label>Load canonical package folder
          <input id="fl-runtime-folder" type="file" multiple webkitdirectory />
        </label>
        <label>Or load a raw/source.json fixture
          <input id="fl-runtime-source" type="file" accept="application/json,.json" />
        </label>
        <label>Current story date <input id="fl-story-date" type="date" /></label>
        <label>Discover / unlock lore ID <input id="fl-discover-id" type="text" placeholder="Lore piece ID" /></label>
        <button id="fl-discover-button" class="menu_button">Unlock ID in this chat</button>
        <label>Active intimacy/variant IDs (comma-separated) <input id="fl-variants" type="text" placeholder="variant-id-1, variant-id-2" /></label>
        <button id="fl-variants-button" class="menu_button">Apply state overlay</button>
        <label>Mode <select id="fl-mode"><option value="full-match">Unlimited / Full-Match</option><option value="full-scenario">Full-Scenario</option></select></label>
        <label>Cap (0 = unlimited) <input id="fl-cap" type="number" min="0" value="0" /></label>
        <button id="fl-inspect-button" class="menu_button">Show activation trace</button>
        <pre id="fl-runtime-trace"></pre>
      </div>`;
    document.body.appendChild(drawer);
    drawer.querySelector("#fl-runtime-toggle").addEventListener("click", () => {
        const panel = drawer.querySelector("#fl-runtime-panel");
        panel.hidden = !panel.hidden;
    });
    const loadFiles = async files => {
        const epoch = ++chatEpoch;
        try {
            const sourceFile = files.find(file => (file.webkitRelativePath || "").endsWith("raw/source.json"))
                || files.find(file => file.name === "source.json")
                || (files.length === 1 && files[0].name.endsWith(".json") ? files[0] : null);
            if (!sourceFile) throw new Error("Select a package folder containing raw/source.json, or select a source.json fixture.");
            const sourceText = await sourceFile.text();
            const parsed = JSON.parse(sourceText);
            const isPackageFolder = files.some(file => (file.webkitRelativePath || "").endsWith("manifest.json"));
            if (isPackageFolder) {
                const manifestFile = files.find(file => (file.webkitRelativePath || "").endsWith("manifest.json"));
                const manifest = JSON.parse(await manifestFile.text());
                const record = manifest.files?.rawSource;
                if (manifest.packageSchemaVersion !== "1.0.0" || record?.path !== "raw/source.json") {
                    throw new Error("Unsupported or malformed canonical package manifest.");
                }
                if (record.sizeBytes !== sourceFile.size || String(record.sha256).toLowerCase() !== await sha256Hex(sourceFile)) {
                    throw new Error("raw/source.json size/checksum does not match manifest.json.");
                }
            } else if (files.length > 1 || !sourceFile) {
                throw new Error("Select one raw/source.json fixture or a complete canonical package folder.");
            }
            if (epoch !== chatEpoch) return;
            setBlueprint(parsed);
            drawer.querySelector("#fl-runtime-trace").textContent = "Scenario loaded. Start a generation to evaluate lore.";
        } catch (error) {
            drawer.querySelector("#fl-runtime-trace").textContent = error.message;
        }
    };
    drawer.querySelector("#fl-runtime-folder").addEventListener("change", event => loadFiles([...(event.target.files || [])]));
    drawer.querySelector("#fl-runtime-source").addEventListener("change", event => loadFiles([...(event.target.files || [])]));
    drawer.querySelector("#fl-story-date").addEventListener("change", event => setStoryDate(event.target.value));
    drawer.querySelector("#fl-variants-button").addEventListener("click", () => {
        setActiveVariants(drawer.querySelector("#fl-variants").value.split(","));
    });
    drawer.querySelector("#fl-discover-button").addEventListener("click", () => {
        const id = drawer.querySelector("#fl-discover-id").value.trim();
        if (id) discoverId(id, true);
    });
    drawer.querySelector("#fl-mode").addEventListener("change", event => { settings.mode = event.target.value; });
    drawer.querySelector("#fl-cap").addEventListener("change", event => { settings.cap = Math.max(0, Number(event.target.value) || 0); });
    drawer.querySelector("#fl-inspect-button").addEventListener("click", () => {
        drawer.querySelector("#fl-runtime-trace").textContent = inspectText();
    });
    renderStatus();
}

function registerInspectCommand(context) {
    const parser = context.SlashCommandParser;
    const command = context.SlashCommand;
    if (!parser?.addCommandObject || !command?.fromProps || parser.commands?.["fl-inspect"]) return;
    parser.addCommandObject(command.fromProps({
        name: "fl-inspect",
        callback: () => inspectText(),
        aliases: ["functionlab-inspect"],
        returns: "FunctionLab lore activation trace"
    }));
}

globalThis.FunctionLabRuntime = Object.freeze({ setScenarioAdapterConfig, getScenarioAdapterConfig });

globalThis.functionLabGenerateInterceptor = async function(chat, contextSize, abort, type) {
    const requestEpoch = ++interceptorEpoch;
    const context = getContext();
    const thisChat = getChatKey(context);
    if (thisChat !== activeChatKey) {
        activeChatKey = thisChat;
        chatEpoch++;
    }
    const capturedChatEpoch = chatEpoch;
    if (!blueprint) return;
    const state = readChatState(context);
    const latestUser = [...(chat || [])].reverse().find(message => message?.is_user || message?.role === "user");
    const messageText = String(latestUser?.mes ?? latestUser?.content ?? "");
    const adapterConfig = getScenarioAdapterConfig(blueprint);
    const extractedDate = extractStoryDate(messageText, adapterConfig.dateExtractor);
    if (extractedDate) state.currentStoryDate = extractedDate;
    const result = evaluateScenario(blueprint, messageText, state, { mode: settings.mode });
    const sections = assemblePrompt(blueprint, result, { cap: settings.cap });
    if (requestEpoch !== interceptorEpoch || capturedChatEpoch !== chatEpoch || thisChat !== getChatKey(getContext())) return;
    const setPrompt = context.setExtensionPrompt || globalThis.setExtensionPrompt;
    injectPromptSections(setPrompt, sections, EXTENSION_NAME);
    lastEvaluation = { ...result, prompt: sections, type, contextSize, characterBridge: characterBridge(blueprint, adapterConfig) };
};

function bindChatGuards(context) {
    const events = context.eventSource;
    const types = context.event_types || {};
    const onChange = () => {
        chatEpoch++;
        interceptorEpoch++;
        activeChatKey = getChatKey(context);
        const state = readChatState(context);
        const setPrompt = context.setExtensionPrompt || globalThis.setExtensionPrompt;
        if (typeof setPrompt === "function") {
            setPrompt(`${EXTENSION_NAME}:custom-instructions`, "", 0, 1, false, "system");
            setPrompt(`${EXTENSION_NAME}:lore`, "", 0, 2, false, "system");
        }
        void state;
    };
    for (const name of ["CHAT_CHANGED", "GROUP_CHAT_CHANGED", "CHAT_ID_CHANGED"]) {
        const eventName = types[name] || name;
        try { events?.on?.(eventName, onChange); } catch { /* event availability differs by ST version */ }
    }
}

jQuery(async () => {
    loadBlueprintFromStorage();
    const context = getContext();
    activeChatKey = getChatKey(context);
    mountDrawer();
    registerInspectCommand(context);
    bindChatGuards(context);
});

export { evaluateScenario, createInitialState, characterBridge, getScenarioAdapterConfig };
