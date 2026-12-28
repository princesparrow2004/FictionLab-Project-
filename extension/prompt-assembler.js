function renderEntry(piece) {
    const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
    return `${heading}\n${piece.content || piece.description || ""}`;
}
function estimateCost(text, unit) { return unit === "tokens" ? Math.ceil(text.length / 4) : text.length; }
function combinedLength(customInstructions, backStory, blocks) {
    return [customInstructions, backStory, blocks.join("\n\n")].filter(Boolean).join("\n\n").length;
}
export function assemblePrompt(source, result, options = {}) {
    const cap = Number.isFinite(Number(options.cap)) ? Math.max(0, Number(options.cap)) : 0;
    const unit = options.capUnit === "tokens" ? "tokens" : "characters";
    const included = [], omittedIds = [], blocks = [];
    const backStory = typeof source.backStory === "string" ? source.backStory.trim() : "";
    const customInstructions = typeof source.customInstructions === "string" ? source.customInstructions : "";
    const baseLength = combinedLength(customInstructions, backStory, []);
    let pinnedUsed = 0;
    const activated = [...(result.activated || [])]
        .map((piece, index) => ({ piece, index }))
        .sort((a, b) => Number(b.piece.pinned === true) - Number(a.piece.pinned === true) ||
            (a.piece.pinned === true ? a.index - b.index :
                (Number(b.piece.weight) || 0) - (Number(a.piece.weight) || 0) || a.index - b.index))
        .map(item => item.piece);
    for (const piece of activated) {
        const block = renderEntry(piece);
        const candidateBlocks = [...blocks, block];
        const candidateLength = combinedLength(customInstructions, backStory, candidateBlocks);
        const candidateUsed = unit === "tokens" ? Math.ceil(candidateLength / 4) : candidateLength;
        if (piece.pinned !== true && cap > 0 && candidateUsed > cap) { omittedIds.push(String(piece.id)); continue; }
        blocks.push(block); included.push(piece);
        if (piece.pinned === true) pinnedUsed += block.length + (blocks.length > 1 || backStory || customInstructions ? 2 : 0);
    }
    const lore = blocks.join("\n\n");
    const usedCharacters = combinedLength(customInstructions, backStory, blocks);
    const used = unit === "tokens" ? Math.ceil(usedCharacters / 4) : usedCharacters;
    const pinnedCombinedLength = combinedLength(customInstructions, backStory, blocks.filter((_block, index) => included[index]?.pinned === true));
    const pinnedBudgetUsed = unit === "tokens" ? Math.ceil(pinnedCombinedLength / 4) : pinnedCombinedLength;
    return { lore, backStory, customInstructions,
        includedIds: included.map(piece => String(piece.id)), omittedIds, omittedByCap: omittedIds.length,
        budget: { cap, unit, used, usedCharacters, approximateTokens: Math.ceil(usedCharacters / 4),
            pinnedExceedsCap: cap > 0 && pinnedBudgetUsed > cap, pinnedUsed } };
}
export function injectPromptSections(setExtensionPrompt, sections, extensionName = "FictionLab", options = {}) {
    if (typeof setExtensionPrompt !== "function") return false;
    const position = 1, role = 0, scan = options.scan !== false;
    setExtensionPrompt(`${extensionName}:custom-instructions`, sections.customInstructions || "", position, 1, scan, role);
    setExtensionPrompt(`${extensionName}:lore`, sections.lore || "", position, 2, scan, role);
    setExtensionPrompt(`${extensionName}:backstory`, sections.backStory || "", position, 3, scan, role);
    return true;
}
