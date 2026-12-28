export function assemblePrompt(source, result, options = {}) {
    const cap = Number.isFinite(Number(options.cap)) ? Math.max(0, Number(options.cap)) : 0;
    let entries = result.activated;
    if (cap > 0) entries = entries.slice(0, cap);
    const lore = entries.map(piece => {
        const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
        return `${heading}\n${piece.content || piece.description || ""}`;
    }).filter(Boolean).join("\n\n");
    return {
        lore,
        customInstructions: typeof source.customInstructions === "string" ? source.customInstructions : "",
        includedIds: entries.map(piece => String(piece.id)),
        omittedByCap: Math.max(0, result.activated.length - entries.length)
    };
}

export function injectPromptSections(setExtensionPrompt, sections, extensionName = "FunctionLab") {
    if (typeof setExtensionPrompt !== "function") return false;
    // SillyTavern's IN_CHAT placement is position 0; depth 1 + System role for custom instructions.
    setExtensionPrompt(`${extensionName}:custom-instructions`, sections.customInstructions || "", 0, 1, false, "system");
    setExtensionPrompt(`${extensionName}:lore`, sections.lore || "", 0, 2, false, "system");
    return true;
}
