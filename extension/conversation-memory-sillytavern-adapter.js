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
    const versionVerified = versionAtLeast(hostVersion, "1.20.0") && versionAtLeast("1.20.2", hostVersion);
    const blockers = [];
    if (!versionVerified) blockers.push("host-version-unavailable-or-outside-reviewed-range");
    if (!ordinaryFinalPayloadMutation) blockers.push("ordinary-final-payload-hook-unavailable");
    if (!rawChatPromptMutation || !rawTextPromptMutation) blockers.push("raw-prompt-hook-unavailable");
    blockers.push("cross-path-generation-correlation-unavailable");
    blockers.push("per-generation-atomic-abort-unavailable");
    blockers.push("text-tokenizer-reliability-indicator-unavailable");
    return Object.freeze({
        hostVersion: typeof hostVersion === "string" ? hostVersion : null, versionVerified,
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
