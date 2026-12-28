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
    const wrap = (piece, index) => ({
        piece,
        inputIndex: index,
        sourceIndex: Number.isFinite(piece?.sourceIndex) ? piece.sourceIndex : index
    });
    const active = [...(result.activated || [])].map(wrap).sort((a, b) =>
        Number(b.piece.pinned === true) - Number(a.piece.pinned === true)
        || (Number(b.piece.score ?? b.piece.weight) || 0) - (Number(a.piece.score ?? a.piece.weight) || 0)
        || a.sourceIndex - b.sourceIndex
    );
    const concealed = [...(result.concealed || [])].map(wrap);
    const render = (records, includeScheduledWarnings = false) => records.map(item => {
        const piece = item.piece;
        const dateMatched = piece.matchedBy?.includes("date") || piece.activationSource?.type === "date";
        const isNewsBulletin = /^\\s*News\\s*:/i.test(String(piece.title || ""));
        const scheduledWarning = includeScheduledWarnings && dateMatched && !isNewsBulletin && piece.pastDated !== true
            ? "SCHEDULED: until the story reaches its DATE/time, nothing in it has happened. Do not narrate or reveal its outcomes.\\n"
            : "";
        return scheduledWarning + renderEntry(piece);
    }).join("\\n\\n");
    const concealedText = records => records.length
        ? "CONCEALED SECRET / FUTURE EVENT. For consistency only. Characters do not know this; do not reveal it unless the story uncovers it.\n\n" + render(records)
        : "";
    const lengthOf = (activeRecords, concealedRecords) =>
        [customInstructions, backStory, render(activeRecords, true), concealedText(concealedRecords)].filter(Boolean).join("\n\n").length;
    const usedFor = characters => unit === "tokens" ? Math.ceil(characters / 4) : characters;
    const activeKept = [...active];
    const concealedKept = [...concealed];
    const trimmedIds = [];
    const trimOrder = records => records
        .filter(item => item.piece.pinned !== true)
        .slice()
        .sort((a, b) => (Number(a.piece.score ?? a.piece.weight) || 0) - (Number(b.piece.score ?? b.piece.weight) || 0)
            || b.sourceIndex - a.sourceIndex
            || b.inputIndex - a.inputIndex);
    const trimCollection = (kept, original) => {
        for (const item of trimOrder(original)) {
            if (usedFor(lengthOf(activeKept, concealedKept)) <= cap) break;
            const position = kept.indexOf(item);
            if (position < 0) continue;
            kept.splice(position, 1);
            trimmedIds.push(String(item.piece.id));
        }
    };
    if (cap > 0 && usedFor(lengthOf(activeKept, concealedKept)) > cap) {
        trimCollection(concealedKept, concealed);
        trimCollection(activeKept, active);
    }
    const lore = render(activeKept, true);
    const concealedLore = concealedText(concealedKept);
    const usedCharacters = lengthOf(activeKept, concealedKept);
    const used = usedFor(usedCharacters);
    const pinnedActive = activeKept.filter(item => item.piece.pinned === true);
    const pinnedConcealed = concealedKept.filter(item => item.piece.pinned === true);
    const pinnedChars = [customInstructions, backStory, render(pinnedActive, true), concealedText(pinnedConcealed)]
        .filter(Boolean).join("\n\n").length;
    const pinnedUsed = usedFor(pinnedChars);
    const pinnedExceedsCap = cap > 0 && pinnedUsed > cap;
    const budgetExceeded = cap > 0 && used > cap;
    const originalActivatedIds = active.map(item => String(item.piece.id));
    const originalConcealedIds = concealed.map(item => String(item.piece.id));
    const retainedActivatedIds = activeKept.map(item => String(item.piece.id));
    const retainedConcealedIds = concealedKept.map(item => String(item.piece.id));
    return {
        lore, concealedLore, backStory, customInstructions,
        includedIds: retainedActivatedIds,
        concealedIds: retainedConcealedIds,
        omittedIds: trimmedIds,
        omittedByCap: trimmedIds.length,
        budget: { cap, unit, used, usedCharacters, approximateTokens: Math.ceil(usedCharacters / 4), pinnedExceedsCap, pinnedUsed },
        originalActivatedIds, originalConcealedIds, retainedActivatedIds, retainedConcealedIds,
        trimmedIds, trimmedCount: trimmedIds.length, budgetExceeded
    };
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
