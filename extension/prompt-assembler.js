function renderEntry(piece) {
    const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
    return `${heading}\n${piece.content || piece.description || ""}`;
}

function estimateCost(text, unit) {
    return unit === "tokens" ? Math.ceil(text.length / 4) : text.length;
}

export function assemblePrompt(source, result, options = {}) {
    const cap = Number.isFinite(Number(options.cap)) ? Math.max(0, Number(options.cap)) : 0;
    const unit = options.capUnit === "tokens" ? "tokens" : "characters";
    const included = [];
    const omittedIds = [];
    const blocks = [];
    let used = 0;
    for (const piece of result.activated || []) {
        const block = renderEntry(piece);
        const cost = estimateCost(block, unit) + (blocks.length ? estimateCost("\n\n", unit) : 0);
        if (cap > 0 && used + cost > cap) {
            omittedIds.push(String(piece.id));
            continue;
        }
        blocks.push(block);
        included.push(piece);
        used += cost;
    }
    const lore = blocks.join("\n\n");
    return {
        lore,
        customInstructions: typeof source.customInstructions === "string" ? source.customInstructions : "",
        includedIds: included.map(piece => String(piece.id)),
        omittedIds,
        omittedByCap: omittedIds.length,
        budget: { cap, unit, used, usedCharacters: lore.length, approximateTokens: Math.ceil(lore.length / 4) }
    };
}

export function injectPromptSections(setExtensionPrompt, sections, extensionName = "FictionLab", options = {}) {
    if (typeof setExtensionPrompt !== "function") return false;
    const position = 1; // extension_prompt_types.IN_CHAT
    const role = 0; // extension_prompt_roles.SYSTEM
    const scan = options.scan !== false;
    setExtensionPrompt(`${extensionName}:custom-instructions`, sections.customInstructions || "", position, 1, scan, role);
    setExtensionPrompt(`${extensionName}:lore`, sections.lore || "", position, 2, scan, role);
    return true;
}
