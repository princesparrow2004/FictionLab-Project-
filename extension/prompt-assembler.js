function renderEntry(piece) {
    const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
    return `${heading}\n${piece.content || piece.description || ""}`;
}
function combinedLength(customInstructions, backStory, blocks) {
    return [customInstructions, backStory, blocks.join("\n\n")].filter(Boolean).join("\n\n").length;
}
export function assemblePrompt(source, result, options = {}) {
    const cap = Number.isFinite(Number(options.cap)) ? Math.max(0, Number(options.cap)) : 0;
    const unit = options.capUnit === "tokens" ? "tokens" : "characters";
    const backStory = typeof source.backStory === "string" ? source.backStory.trim() : "";
    const customInstructions = typeof source.customInstructions === "string" ? source.customInstructions : "";
    const active = [...(result.activated || [])].map((piece, index) => ({ piece, index })).sort((a,b) => Number(b.piece.pinned === true)-Number(a.piece.pinned === true) || (a.piece.pinned === true ? a.index-b.index : (Number(b.piece.weight)||0)-(Number(a.piece.weight)||0)||a.index-b.index)).map(x=>x.piece);
    const concealed = [...(result.concealed || [])];
    const render = pieces => pieces.map(renderEntry).join("\n\n");
    const concealedText = pieces => pieces.length ? "NOT YET HAPPENED / SECRET. For consistency only. Characters do not know this. Never state or confirm it.\n\n" + render(pieces) : "";
    const lengthOf = (a,c) => [customInstructions,backStory,render(a),concealedText(c)].filter(Boolean).join("\n\n").length;
    const usedFor = n => unit === "tokens" ? Math.ceil(n/4) : n;
    const activeKept = [...active], concealedKept = [...concealed], omittedIds = [];
    while (cap > 0 && usedFor(lengthOf(activeKept,concealedKept)) > cap && concealedKept.length) {
        let lowest = 0;
        for (let i=1;i<concealedKept.length;i++) if ((Number(concealedKept[i].weight)||0) < (Number(concealedKept[lowest].weight)||0)) lowest=i;
        omittedIds.push(String(concealedKept[lowest].id)); concealedKept.splice(lowest,1);
    }
    for (const piece of [...activeKept].reverse()) {
        if (cap <= 0 || usedFor(lengthOf(activeKept,concealedKept)) <= cap) break;
        if (piece.pinned === true) continue;
        activeKept.splice(activeKept.indexOf(piece),1); omittedIds.push(String(piece.id));
    }
    const lore = render(activeKept), concealedLore = concealedText(concealedKept);
    const usedCharacters = lengthOf(activeKept,concealedKept), used = usedFor(usedCharacters);
    const pinnedChars = [customInstructions,backStory,render(activeKept.filter(piece=>piece.pinned===true))].filter(Boolean).join("\n\n").length;
    const pinnedUsed = usedFor(pinnedChars);
    return { lore, concealedLore, backStory, customInstructions, includedIds:activeKept.map(p=>String(p.id)), concealedIds:concealedKept.map(p=>String(p.id)), omittedIds, omittedByCap:omittedIds.length, budget:{cap,unit,used,usedCharacters,approximateTokens:Math.ceil(usedCharacters/4),pinnedExceedsCap:cap>0&&pinnedUsed>cap,pinnedUsed} };
}
export function injectPromptSections(setExtensionPrompt, sections, extensionName = "FictionLab", options = {}) {
    if (typeof setExtensionPrompt !== "function") return false;
    const position = 1, role = 0, scan = options.scan !== false;
    setExtensionPrompt(`${extensionName}:custom-instructions`, sections.customInstructions || "", position, 1, scan, role);
    setExtensionPrompt(`${extensionName}:lore`, sections.lore || "", position, 2, scan, role);
    setExtensionPrompt(`${extensionName}:backstory`, sections.backStory || "", position, 3, scan, role);
    setExtensionPrompt(`${extensionName}:concealed-lore`, sections.concealedLore || "", position, 1, false, role);
    return true;
}
