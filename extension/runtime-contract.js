import { createInitialState } from "./lore-engine.js";

export function getChatKey(context = {}) {
    return String(context.chatId ?? context.chatMetadata?.chatId ?? context.groupId ?? context.characterId ?? "active-chat");
}

export function readChatState(context = {}) {
    const chatId = getChatKey(context);
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    const stored = metadata.functionlabPlaythroughState;
    if (stored?.schemaVersion === 1 && stored.chatId === chatId) return stored;
    const fresh = createInitialState(chatId);
    metadata.functionlabPlaythroughState = fresh;
    return fresh;
}

export async function persistChatState(context = {}) {
    if (typeof context.saveMetadata === "function") await context.saveMetadata();
}

function storageKey(context) {
    return `functionlab.blueprint.v1:${getChatKey(context)}`;
}

export function bindScenarioBlueprint(context, source, storage = globalThis.localStorage) {
    if (!context || !source || typeof source !== "object" || !Array.isArray(source.lorePieces)) {
        throw new Error("Expected an active chat context and a FictionLab scenario source.");
    }
    const key = storageKey(context);
    storage.setItem(key, JSON.stringify(source));
    const metadata = context.chatMetadata || (context.chatMetadata = {});
    metadata.functionlabScenarioBinding = {
        chatId: getChatKey(context),
        characterId: context.characterId ?? null,
        scenarioId: source.id ?? source.displayName ?? null,
        storageKey: key
    };
    return metadata.functionlabScenarioBinding;
}

export function resolveScenarioBlueprint(context, storage = globalThis.localStorage) {
    const binding = context?.chatMetadata?.functionlabScenarioBinding;
    if (!binding || binding.chatId !== getChatKey(context)) return null;
    if (binding.characterId !== null && binding.characterId !== undefined
        && context.characterId !== undefined && String(binding.characterId) !== String(context.characterId)) return null;
    try {
        const raw = storage.getItem(binding.storageKey);
        const source = raw ? JSON.parse(raw) : null;
        return source && String(source.id ?? source.displayName ?? "") === String(binding.scenarioId ?? "") ? source : null;
    } catch {
        return null;
    }
}
