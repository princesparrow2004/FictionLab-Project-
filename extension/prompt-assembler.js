const CONCEALED_DIRECTIVE = "NOT YET HAPPENED / SECRET. For consistency only. Characters do not know this. Never state or confirm it.";
const SECTION_DEFINITIONS = [
    ["scenarioRules", "Scenario Rules", "rules"],
    ["backStory", "Backstory / World Foundation", "backstory"],
    ["staticLore", "Static/Pinned Lore", "static"],
    ["playthroughState", "Playthrough State", "state"],
    ["activeCharacters", "Active Character Context", "characters"],
    ["activatedLore", "Activated Lore", "activated"],
    ["concealedNotes", "Concealed Consistency Notes", "concealed"]
];

function renderEntry(piece) {
    const heading = piece.title ? `[${piece.title}]` : "[Untitled lore]";
    return `${heading}\n${piece.content || piece.description || ""}`;
}
function asArray(value) { return Array.isArray(value) ? value : []; }
function asText(value) { return typeof value === "string" ? value.trim() : ""; }
function metadata(piece, index, section) {
    return {
        id: piece?.id == null ? ` ${section}-${index}`.trim() : String(piece.id),
        title: piece?.title || "Untitled",
        section,
        sourceIndex: Number.isFinite(piece?.sourceIndex) ? piece.sourceIndex : index,
        inputIndex: index,
        playerDepth: piece?.playerDepth ?? null,
        weight: piece?.weight ?? null,
        score: Number(piece?.score ?? piece?.weight) || 0,
        placement: piece?.placement ?? piece?.position ?? piece?.promptPosition ?? null,
        role: piece?.role ?? piece?.promptRole ?? null,
        depth: piece?.depth ?? piece?.promptDepth ?? null,
        placementHint: piece?.placementHint ?? piece?.placement_hint ?? null,
        depthHint: piece?.depthHint ?? piece?.depth_hint ?? null,
        pinned: piece?.pinned === true,
        text: renderEntry(piece),
        source: piece
    };
}
function normalizeStatic(value, section) {
    if (typeof value === "string") return value.trim() ? [{ id: section, title: "", content: value.trim() }] : [];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") return [value];
    return [];
}
function estimate(text, options) {
    const callback = options.estimateTokens || options.tokenizer?.estimateTokens || options.tokenizer?.countTokens;
    if (typeof callback === "function") {
        try {
            const value = callback.call(options.tokenizer || options, text);
            if (Number.isFinite(value) && value >= 0) return { tokens: Math.ceil(value), isEstimate: false };
        } catch { /* deterministic fallback below */ }
    }
    return { tokens: Math.ceil(String(text).length / 4), isEstimate: true };
}
function combinedText(sections) {
    return sections.filter(section => section.content).map(section => section.content).join("\n\n");
}

export function assemblePrompt(source = {}, result = {}, options = {}) {
    const legacyCap = Number(options.cap) > 0 ? Number(options.cap) : 0;
    const legacyUnit = options.capUnit === "tokens" ? "tokens" : "characters";
    const maxPromptChars = Math.max(0, Number(options.maxPromptChars) || (legacyCap && legacyUnit === "characters" ? legacyCap : 0));
    const maxPromptTokens = Math.max(0, Number(options.maxPromptTokens) || (legacyCap && legacyUnit === "tokens" ? legacyCap : 0));
    const contextLimitTokens = Math.max(0, Number(options.contextLimitTokens) || 0);
    const reservedTokens = Math.max(0, Number(options.reservedTokens) || 0);
    const contextPromptTokenLimit = contextLimitTokens > 0 ? Math.max(0, contextLimitTokens - reservedTokens) : 0;
    const effectiveTokenLimit = [maxPromptTokens, contextPromptTokenLimit].filter(n => n > 0).reduce((a, b) => Math.min(a, b), Infinity);
    const hasCharLimit = maxPromptChars > 0;
    const hasTokenLimit = Number.isFinite(effectiveTokenLimit);
    const hasBudget = hasCharLimit || hasTokenLimit;

    const activated = asArray(result.activated).map((piece, index) => metadata(piece, index, "activatedLore"));
    activated.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || a.sourceIndex - b.sourceIndex || a.inputIndex - b.inputIndex);
    const concealed = asArray(result.concealed).map((piece, index) => metadata(piece, index, "concealedNotes"));
    const staticRecords = {
        staticLore: normalizeStatic(source.staticLore ?? source.pinnedLore ?? source.staticPinnedLore, "staticLore"),
        playthroughState: normalizeStatic(source.playthroughState ?? source.state, "playthroughState"),
        activeCharacters: normalizeStatic(source.activeCharacters ?? source.characters, "activeCharacters")
    };
    const fixed = {
        scenarioRules: asText(source.customInstructions),
        backStory: asText(source.backStory)
    };
    const recordsByKey = {
        staticLore: staticRecords.staticLore.map((p, i) => metadata(p, i, "staticLore")),
        playthroughState: staticRecords.playthroughState.map((p, i) => metadata(p, i, "playthroughState")),
        activeCharacters: staticRecords.activeCharacters.map((p, i) => metadata(p, i, "activeCharacters")),
        activatedLore: activated,
        concealedNotes: concealed
    };
    const kept = Object.fromEntries(Object.keys(recordsByKey).map(key => [key, [...recordsByKey[key]]]));
    const sectionContent = key => {
        if (key === "scenarioRules") return fixed.scenarioRules;
        if (key === "backStory") return fixed.backStory;
        const rows = kept[key] || [];
        if (key === "concealedNotes") return rows.length ? CONCEALED_DIRECTIVE + "\n\n" + rows.map(r => r.text).join("\n\n") : "";
        return rows.map(r => {
            const p = r.source;
            const dateMatched = key === "activatedLore" && (p.matchedBy?.includes("date") || p.activationSource?.type === "date");
            const news = /^\s*News\s*:/i.test(String(p.title || ""));
            const warning = dateMatched && !news && p.pastDated !== true
                ? "SCHEDULED: until the story reaches its DATE/time, nothing in it has happened. Do not narrate or reveal its outcomes.\n" : "";
            return warning + r.text;
        }).join("\n\n");
    };
    const makeSections = () => SECTION_DEFINITIONS.map(([key, label, kind], index) => {
        const content = sectionContent(key);
        const records = kept[key] || [];
        const first = records[0]?.source || {};
        return {
            id: key, key, name: label, type: kind, order: index, content,
            entries: records.map(({ source, text, ...descriptor }) => ({ ...descriptor })),
            placement: first.placement ?? first.position ?? first.promptPosition ?? (key === "scenarioRules" ? 1 : null),
            role: first.role ?? first.promptRole ?? null,
            depth: first.depth ?? first.promptDepth ?? null,
            playerDepth: first.playerDepth ?? null,
            weight: first.weight ?? null,
            sourceIndex: first.sourceIndex ?? null,
            scan: key !== "concealedNotes",
            tokenAccounting: estimate(content, options)
        };
    });
    const measure = sections => {
        const text = combinedText(sections);
        const token = estimate(text, options);
        return { text, chars: text.length, tokens: token.tokens, isEstimate: token.isEstimate };
    };
    let sections = makeSections();
    let measured = measure(sections);
    const droppedEntries = [];
    const dropCandidates = [
        ...recordsByKey.concealedNotes.filter(r => !r.pinned).sort((a,b)=>a.score-b.score || b.sourceIndex-a.sourceIndex || b.inputIndex-a.inputIndex),
        ...recordsByKey.activatedLore.filter(r => !r.pinned).sort((a,b)=>a.score-b.score || b.sourceIndex-a.sourceIndex || b.inputIndex-a.inputIndex)
    ];
    for (const record of dropCandidates) {
        if (!hasBudget || ((!hasCharLimit || measured.chars <= maxPromptChars) && (!hasTokenLimit || measured.tokens <= effectiveTokenLimit))) break;
        const list = kept[record.section];
        const index = list.indexOf(record);
        if (index < 0) continue;
        list.splice(index, 1);
        droppedEntries.push({ id: record.id, title: record.title, section: record.section, reason: "prompt-budget", score: record.score });
        sections = makeSections();
        measured = measure(sections);
    }
    sections = makeSections();
    measured = measure(sections);
    const sectionAccounting = sections.map(section => {
        const original = recordsByKey[section.key] || [];
        const keptCount = (kept[section.key] || []).length;
        const tokens = estimate(section.content, options);
        return {
            section: section.key,
            includedCount: keptCount,
            droppedCount: original.length - keptCount,
            chars: section.content.length,
            tokens: tokens.tokens,
            isTokenEstimate: tokens.isEstimate
        };
    });
    const hasOverflow = hasBudget && ((hasCharLimit && measured.chars > maxPromptChars) || (hasTokenLimit && measured.tokens > effectiveTokenLimit));
    const overflowReport = {
        hasOverflow,
        droppedEntries,
        sectionAccounting,
        limits: { maxPromptChars, maxPromptTokens, contextLimitTokens, reservedTokens, effectivePromptTokenLimit: hasTokenLimit ? effectiveTokenLimit : 0 },
        actual: { chars: measured.chars, tokens: measured.tokens, isTokenEstimate: measured.isEstimate },
        guidance: hasOverflow
            ? "Pinned and fixed prompt content exceeds the available budget. Increase the prompt/context limit, reduce reserved headroom, or shorten pinned/static content."
            : droppedEntries.length
                ? "Some non-pinned lore was omitted. Increase the prompt budget or raise the scores of entries that should be retained."
                : "No overflow. All eligible prompt content fits within the configured budget."
    };
    const find = key => sections.find(section => section.key === key)?.content || "";
    const lore = find("activatedLore");
    const concealedLore = find("concealedNotes");
    const usedCharacters = measured.chars;
    const used = legacyUnit === "tokens" ? measured.tokens : usedCharacters;
    const pinnedActiveText = activated.filter(r => r.pinned).map(r => {
        const p = r.source;
        const dateMatched = p.matchedBy?.includes("date") || p.activationSource?.type === "date";
        const news = /^\s*News\s*:/i.test(String(p.title || ""));
        const warning = dateMatched && !news && p.pastDated !== true
            ? "SCHEDULED: until the story reaches its DATE/time, nothing in it has happened. Do not narrate or reveal its outcomes.\n" : "";
        return warning + r.text;
    }).join("\n\n");
    const pinnedConcealed = concealed.filter(r => r.pinned);
    const pinnedConcealedText = pinnedConcealed.length
        ? CONCEALED_DIRECTIVE + "\n\n" + pinnedConcealed.map(r => r.text).join("\n\n") : "";
    const pinnedText = [
        fixed.scenarioRules, fixed.backStory,
        sectionContent("staticLore"), sectionContent("playthroughState"), sectionContent("activeCharacters"),
        pinnedActiveText, pinnedConcealedText
    ].filter(Boolean).join("\n\n");
    const pinnedUsed = legacyUnit === "tokens" ? estimate(pinnedText, options).tokens : pinnedText.length;
    const cap = legacyCap || (legacyUnit === "tokens" ? maxPromptTokens : maxPromptChars);
    const pinnedExceedsCap = cap > 0 && pinnedUsed > cap;
    const budgetExceeded = hasOverflow || (cap > 0 && used > cap);
    const retainedActivatedIds = kept.activatedLore.map(r => r.id);
    const retainedConcealedIds = kept.concealedNotes.map(r => r.id);
    const trimmedIds = droppedEntries.map(r => r.id);
    return {
        sections,
        lore, concealedLore, backStory: fixed.backStory, customInstructions: fixed.scenarioRules,
        includedIds: retainedActivatedIds, concealedIds: retainedConcealedIds,
        omittedIds: trimmedIds, omittedByCap: trimmedIds.length,
        budget: { cap, unit: legacyUnit, used, usedCharacters, approximateTokens: measured.tokens, pinnedExceedsCap, pinnedUsed,
            maxPromptChars, maxPromptTokens, contextLimitTokens, reservedTokens },
        originalActivatedIds: activated.map(r => r.id), originalConcealedIds: concealed.map(r => r.id),
        retainedActivatedIds, retainedConcealedIds, trimmedIds, trimmedCount: trimmedIds.length,
        budgetExceeded, overflowReport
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
