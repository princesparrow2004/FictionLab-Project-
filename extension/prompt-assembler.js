function renderEntry(piece) {
    const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
    return `${heading}\n${piece.content || piece.description || ""}`;
}
function estimateCost(text, unit) { return unit === "tokens" ? Math.ceil(text.length / 4) : text.length; }
export function assemblePrompt(source, result, options = {}) {
    const cap = Number.isFinite(Number(options.cap)) ? Math.max(0, Number(options.cap)) : 0;
    const unit = options.capUnit === "tokens" ? "tokens" : "characters";
    const included = [], omittedIds = [], blocks = [];
    const backStory = typeof source.backStory === "string" ? source.backStory.trim() : "";
    const backStoryCost = backStory ? estimateCost(backStory, unit) : 0;
    let used = backStoryCost, pinnedUsed = backStoryCost;
    const activated = [...(result.activated || [])].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true));
    for (const piece of activated) {
        const block = renderEntry(piece);
        const cost = estimateCost(block, unit) + (blocks.length || backStory ? estimateCost("\n\n", unit) : 0);
        if (piece.pinned !== true && cap > 0 && used + cost > cap) { omittedIds.push(String(piece.id)); continue; }
        blocks.push(block); included.push(piece); used += cost;
        if (piece.pinned === true) pinnedUsed += cost;
    }
    const lore = blocks.join("\n\n");
    const combinedPrompt = [backStory, lore].filter(Boolean).join("\n\n");
    return { lore, backStory, customInstructions: typeof source.customInstructions === "string" ? source.customInstructions : "",
        includedIds: included.map(piece => String(piece.id)), omittedIds, omittedByCap: omittedIds.length,
        budget: { cap, unit, used, usedCharacters: combinedPrompt.length, approximateTokens: Math.ceil(combinedPrompt.length / 4),
            pinnedExceedsCap: cap > 0 && pinnedUsed > cap, pinnedUsed } };
}
export function injectPromptSections(setExtensionPrompt, sections, extensionName = "FictionLab", options = {}) {
    if (typeof setExtensionPrompt !== "function") return false;
    const position = 1, role = 0, scan = options.scan !== false;
    setExtensionPrompt(`${extensionName}:custom-instructions`, sections.customInstructions || "", position, 1, scan, role);
    setExtensionPrompt(`${extensionName}:lore`, sections.lore || "", position, 2, scan, role);
    setExtensionPrompt(`${extensionName}:backstory`, sections.backStory || "", position, 3, scan, role);
    return true;
}
