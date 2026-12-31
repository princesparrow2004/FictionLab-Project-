/**
 * R4C strict host capability gate.
 * No SillyTavern internals are probed. The caller must supply an explicitly
 * documented host contract; production passes null until that contract ships.
 */
const REQUIRED_FLAGS = Object.freeze([
    "ordinaryGeneration", "rawGeneration", "generationCorrelation",
    "generationType", "dryRun", "awaitedReplacement", "atomicAbort"
]);

export function inspectGenerationDispatchContract(contract) {
    const unavailable = reason => Object.freeze({ available: false, reason });
    if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
        return unavailable("host-generation-dispatch-contract-missing");
    }
    if (contract.version !== 1 || REQUIRED_FLAGS.some(key => contract[key] !== true)) {
        return unavailable("host-generation-dispatch-contract-incomplete");
    }
    if (typeof contract.countPrompt !== "function") {
        return unavailable("host-payload-counter-unavailable");
    }
    if (!contract.tokenizer || typeof contract.tokenizer !== "object" ||
        typeof contract.tokenizer.id !== "string" || !contract.tokenizer.id ||
        typeof contract.tokenizer.version !== "string" || !contract.tokenizer.version ||
        typeof contract.abortDispatch !== "function") {
        return unavailable("host-tokenizer-or-abort-capability-unavailable");
    }
    return Object.freeze({
        available: true, reason: null, version: contract.version,
        countPrompt: contract.countPrompt, abortDispatch: contract.abortDispatch,
        tokenizer: Object.freeze({ id: contract.tokenizer.id, version: contract.tokenizer.version })
    });
}

/** Reject counts that are estimated, malformed, or lack tokenizer identity. */
export function validateHostPromptCount(result) {
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !Number.isSafeInteger(result.tokens) || result.tokens < 0 ||
        result.isEstimate !== false ||
        typeof result.tokenizerId !== "string" || !result.tokenizerId ||
        typeof result.tokenizerVersion !== "string" || !result.tokenizerVersion) {
        return Object.freeze({ valid: false, reason: "host-payload-count-not-authoritative" });
    }
    return Object.freeze({ valid: true, tokens: result.tokens,
        tokenizerId: result.tokenizerId, tokenizerVersion: result.tokenizerVersion });
}
