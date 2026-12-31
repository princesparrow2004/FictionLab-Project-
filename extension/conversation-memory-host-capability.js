/**
 * R4C strict host capability gate.
 *
 * Version 2 describes a complete, request-isolated dispatch contract. Stock
 * SillyTavern 1.20.2 does not expose this descriptor; production intentionally
 * supplies null and therefore retains original raw turns.
 */
const REQUIRED_FLAGS = Object.freeze([
    "ordinaryGeneration", "rawGeneration", "generationCorrelation",
    "generationType", "dryRun", "finalMutablePayload",
    "atomicReplacement", "requestLocalAbort", "providerSnapshot",
    "requestLocalPromptInjection", "shapeAwareCounting",
    "explicitCountReliability", "deterministicCleanup"
]);

const nonEmpty = value => typeof value === "string" && value.trim().length > 0;

export function inspectGenerationDispatchContract(contract) {
    const unavailable = reason => Object.freeze({ available: false, reason });
    if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
        return unavailable("host-generation-dispatch-contract-missing");
    }
    if (contract.version !== 2 || REQUIRED_FLAGS.some(key => contract[key] !== true)) {
        return unavailable("host-generation-dispatch-contract-incomplete");
    }
    if (typeof contract.getGenerationId !== "function" ||
        typeof contract.captureProviderSnapshot !== "function" ||
        typeof contract.replacePayloadAtomically !== "function" ||
        typeof contract.injectPromptSections !== "function" ||
        typeof contract.countPayload !== "function" ||
        typeof contract.abortDispatch !== "function" ||
        typeof contract.releaseGeneration !== "function") {
        return unavailable("host-generation-dispatch-functions-incomplete");
    }
    if (!contract.tokenizer || typeof contract.tokenizer !== "object" ||
        !nonEmpty(contract.tokenizer.id) || !nonEmpty(contract.tokenizer.version) ||
        !nonEmpty(contract.tokenizer.configurationHash) ||
        contract.tokenizer.countReliability !== "exact-provider-payload") {
        return unavailable("host-tokenizer-or-abort-capability-unavailable");
    }
    return Object.freeze({
        available: true, reason: null, version: contract.version,
        getGenerationId: contract.getGenerationId,
        captureProviderSnapshot: contract.captureProviderSnapshot,
        replacePayloadAtomically: contract.replacePayloadAtomically,
        injectPromptSections: contract.injectPromptSections,
        countPayload: contract.countPayload,
        abortDispatch: contract.abortDispatch,
        releaseGeneration: contract.releaseGeneration,
        tokenizer: Object.freeze({
            id: contract.tokenizer.id,
            version: contract.tokenizer.version,
            configurationHash: contract.tokenizer.configurationHash,
            countReliability: contract.tokenizer.countReliability
        })
    });
}

/** Only explicit exact counts for the actual payload representation are admissible. */
export function validateHostPromptCount(result, expected = {}) {
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        !Number.isSafeInteger(result.tokens) || result.tokens < 0 ||
        result.isEstimate !== false || result.reliability !== "exact-provider-payload" ||
        !nonEmpty(result.payloadKind) ||
        !nonEmpty(result.tokenizerId) || !nonEmpty(result.tokenizerVersion) ||
        !nonEmpty(result.tokenizerConfigurationHash) ||
        (expected.payloadKind && result.payloadKind !== expected.payloadKind) ||
        (expected.tokenizerId && result.tokenizerId !== expected.tokenizerId) ||
        (expected.tokenizerVersion && result.tokenizerVersion !== expected.tokenizerVersion) ||
        (expected.tokenizerConfigurationHash && result.tokenizerConfigurationHash !== expected.tokenizerConfigurationHash)) {
        return Object.freeze({ valid: false, reason: "host-payload-count-not-authoritative" });
    }
    return Object.freeze({
        valid: true, tokens: result.tokens, payloadKind: result.payloadKind,
        tokenizerId: result.tokenizerId, tokenizerVersion: result.tokenizerVersion,
        tokenizerConfigurationHash: result.tokenizerConfigurationHash,
        reliability: result.reliability
    });
}
