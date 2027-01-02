function versionAtLeast(version, minimum) {
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return false;
    const parts = version.split(/[.+-]/).slice(0, 3).map(Number);
    const min = minimum.split(".").map(Number);
    for (let i = 0; i < 3; i++) { if (parts[i] > min[i]) return true; if (parts[i] < min[i]) return false; }
    return true;
}

/**
 * Reports the legacy SillyTavern 1.20.x hooks without mistaking partial
 * prompt mutability for a correlated, per-request dispatch contract.
 */
export function inspectLegacySillyTavernHooks(context, { hostVersion = context?.version, structuredChatCounter = null } = {}) {
    const types = context?.eventTypes || context?.event_types || {};
    const events = context?.eventSource;
    const hasEvent = name => typeof types[name] === "string" && !!types[name];
    const hasListenerApi = !!events && typeof events.on === "function" &&
        typeof events.removeListener === "function" && typeof events.emit === "function";
    const ordinaryFinalPayloadMutation = hasListenerApi && hasEvent("GENERATE_AFTER_DATA");
    const rawChatPromptMutation = hasListenerApi && hasEvent("CHAT_COMPLETION_PROMPT_READY");
    const rawTextPromptMutation = hasListenerApi && hasEvent("GENERATE_AFTER_COMBINE_PROMPTS");
    const versionVerified = versionAtLeast(hostVersion, "1.20.0");
    // 1.20.2 is the most recent minor release reviewed for the legacy hook
    // contract. Newer 1.20.x releases remain compatible (versionVerified stays
    // true) but are flagged as unreviewed via unverifiedMinorVersion rather than
    // being falsely rejected outright. A missing host version is treated as
    // unreviewed rather than throwing.
    const testedThroughVersion = "1.20.2";
    const unverifiedMinorVersion = typeof hostVersion === "string" ? !versionAtLeast("1.20.2", hostVersion) : true;
    const blockers = [];
    if (!versionVerified) blockers.push("host-version-unavailable-or-outside-reviewed-range");
    if (!ordinaryFinalPayloadMutation) blockers.push("ordinary-final-payload-hook-unavailable");
    if (!rawChatPromptMutation || !rawTextPromptMutation) blockers.push("raw-prompt-hook-unavailable");
    blockers.push("cross-path-generation-correlation-unavailable");
    blockers.push("per-generation-atomic-abort-unavailable");
    blockers.push("text-tokenizer-reliability-indicator-unavailable");
    return Object.freeze({
        hostVersion: typeof hostVersion === "string" ? hostVersion : null, versionVerified,
        testedThroughVersion, unverifiedMinorVersion,
        ordinaryFinalPayloadMutation, rawChatPromptMutation, rawTextPromptMutation,
        generationStarted: hasListenerApi && hasEvent("GENERATION_STARTED"),
        generationEnded: hasListenerApi && hasEvent("GENERATION_ENDED"),
        generationStopped: hasListenerApi && hasEvent("GENERATION_STOPPED"),
        structuredChatCounterAvailable: typeof structuredChatCounter === "function",
        textCounterReliabilityAvailable: false, crossPathGenerationCorrelation: false,
        perGenerationAtomicAbort: false, strictReplacementAvailable: false,
        blockers: Object.freeze(blockers)
    });
}

/**
 * Adapts SillyTavern's manifest generate_interceptor callback contract.
 *
 * SillyTavern 1.20.2 invokes each interceptor with a request-local chat array,
 * an abort(immediately) closure, and the generation type. The closure is
 * captured by runGenerationInterceptors for that Generate() invocation; true
 * causes that invocation to return before its dispatch function is called.
 *
 * This adapter deliberately does not infer ownership from event ordering and
 * does not subscribe to GENERATION_STARTED / GENERATION_STOPPED. Raw
 * generateRawData() calls do not pass through this contract.
 */
export function createSillyTavernGenerationInvocationAdapter({ getContext = () => null } = {}) {
    let sequence = 0;
    const active = new Map();

    const getChatIdentity = context => {
        const chat = String(context?.chatId ?? context?.chatMetadata?.chatId ??
            context?.groupId ?? context?.characterId ?? "active-chat");
        const branch = typeof context?.chatMetadata?.integrity === "string"
            ? context.chatMetadata.integrity : "";
        return chat + "::" + branch;
    };

    function begin({ chat, type, abort } = {}) {
        // Capability is established by the actual host callback arguments.
        // Older/alternate hosts that do not supply this shape fail closed.
        if (!Array.isArray(chat) || typeof abort !== "function" ||
            typeof type !== "string" || !type) return null;

        const contextIdentity = getChatIdentity(getContext());
        const id = "fictionlab-generation-" + (++sequence);
        const controller = new AbortController();
        const state = { id, chat, type: typeof type === "string" ? type : null,
            closed: false, rejected: false, controller };
        active.set(id, state);

        const ownsChat = candidate => !state.closed && active.get(id) === state && candidate === chat;
        const isCurrent = () => ownsChat(chat) && contextIdentity === getChatIdentity(getContext());
        const reject = reason => {
            if (!ownsChat(chat) || state.rejected) return false;
            state.rejected = true;
            controller.abort(reason || new Error("FictionLab rejected this generation invocation."));
            // This is the host's invocation-local abort closure, not the
            // global stopGeneration() event or a shared AbortController.
            abort(true);
            return true;
        };
        const close = () => {
            if (active.get(id) === state) active.delete(id);
            state.closed = true;
            if (!controller.signal.aborted) controller.abort(new Error("Generation invocation closed."));
        };

        return Object.freeze({ id, type: state.type, chat, signal: controller.signal,
            ownsChat, isCurrent, reject, close });
    }

    return Object.freeze({
        begin,
        get activeCount() { return active.size; }
    });
}

