import { deriveWholeMessageCoverage, reconstructPromptMessages } from "./conversation-memory-coverage.js";

/**
 * Prepares a prompt-only replacement candidate. It never mutates the host
 * array; the production interceptor publishes the returned array only after
 * its final chat/branch/source/memory/erasure dependency fence.
 */
export async function prepareConversationMemoryPrompt({
    promptMessages, identity, sources, claims, summaries, sourceFingerprint,
    excludedMessageIds = [], dialoguePlane = null, content, segments, recentWindow = 8,
    countTokens, providerLimit, reservedTokens = 0, promptSections = []
} = {}) {
    const reject = reason => ({ status: "rejected", reason, messages: promptMessages });
    if (!Array.isArray(promptMessages) || !identity?.valid || !Array.isArray(sources) ||
        !Array.isArray(claims) || !Array.isArray(summaries) || !Array.isArray(segments) ||
        typeof content !== "string" || typeof countTokens !== "function" ||
        !Number.isSafeInteger(providerLimit) || providerLimit < 1 ||
        !Number.isFinite(reservedTokens) || reservedTokens < 0 ||
        !Array.isArray(promptSections)) return reject("invalid-reconstruction-input");
    const coverage = await deriveWholeMessageCoverage({
        identity, sources, claims, summaries, sourceFingerprint, excludedMessageIds, dialoguePlane
    });
    if (coverage.status !== "ok") return reject("coverage-rejected:" + coverage.reason);
    const reconstructed = reconstructPromptMessages(promptMessages, coverage, { content, recentWindow });
    if (reconstructed.status !== "ok") return reject("reconstruction-not-available");
    const replacedIds = new Set(reconstructed.replacedMessageIds || []);
    const boundary = Math.max(0, promptMessages.length - recentWindow);
    const expectedReplaceableIds = coverage.messages.filter(proof => {
        const index = promptMessages.findIndex(message =>
            message?.extra?.fictionlabMemorySourceId === proof.messageId);
        return index >= 0 && index < boundary;
    }).map(proof => proof.messageId);
    const claimsStayInsideRun = replacedIds.size === expectedReplaceableIds.length &&
        expectedReplaceableIds.every(id => replacedIds.has(id)) &&
        segments.every(segment => Array.isArray(segment.sourceRefs) && segment.sourceRefs.length > 0 &&
            segment.sourceRefs.every(ref => replacedIds.has(ref.messageId)) &&
            Array.isArray(segment.summaryMaterial) && segment.summaryMaterial.every(summary =>
                Array.isArray(summary.sourceRefs) && summary.sourceRefs.length > 0 &&
                summary.sourceRefs.every(ref => replacedIds.has(ref.messageId))));
    if (!claimsStayInsideRun) return reject("chronology-or-coverage-run-mismatch");
    const serializedMessages = reconstructed.messages.map(message => ({
        role: message?.is_user ? "user" : message?.is_system ? "system" : message?.is_tool ? "tool" : "assistant",
        name: typeof message?.name === "string" ? message.name : "",
        text: typeof message?.original_mes === "string" ? message.original_mes :
            typeof message?.mes === "string" ? message.mes : ""
    }));
    const finalPromptMaterial = JSON.stringify(serializedMessages) + "\n\n" + promptSections
        .filter(item => item?.content && item.id !== "conversationMemory")
        .map(item => item.content).join("\n\n");
    const originalMessages = promptMessages.map(message => ({
        role: message?.is_user ? "user" : message?.is_system ? "system" : message?.is_tool ? "tool" : "assistant",
        name: typeof message?.name === "string" ? message.name : "",
        text: typeof message?.original_mes === "string" ? message.original_mes :
            typeof message?.mes === "string" ? message.mes : ""
    }));
    const originalPromptMaterial = JSON.stringify(originalMessages) + "\n\n" + promptSections
        .filter(item => item?.content).map(item => item.content).join("\n\n");
    let tokens, originalTokens;
    try {
        [tokens, originalTokens] = await Promise.all([
            countTokens(finalPromptMaterial), countTokens(originalPromptMaterial)
        ]);
    } catch { return reject("final-prompt-tokenizer-failed"); }
    if (!Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(originalTokens) || originalTokens < 0) {
        return reject("final-prompt-token-count-invalid");
    }
    if (Math.ceil(tokens) > providerLimit - reservedTokens) return reject("final-provider-prompt-over-budget");
    if (Math.ceil(tokens) > Math.ceil(originalTokens)) return reject("reconstruction-increased-prompt-budget");
    return { status: "ok", messages: reconstructed.messages, replacedMessageIds: [...replacedIds], dialogueEntryIds: reconstructed.dialogueEntryIds || [],
        finalPromptTokens: Math.ceil(tokens), originalPromptTokens: Math.ceil(originalTokens), coverage };
}
