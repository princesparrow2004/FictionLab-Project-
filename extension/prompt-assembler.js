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
        id: piece?.id == null || String(piece.id).trim() === "" ? ` ${section}-${index}`.trim() : String(piece.id),
        title: piece?.title || "Untitled",
        section,
        sourceIndex: Number.isFinite(piece?.sourceIndex) ? piece.sourceIndex : index,
        order: Number.isFinite(piece?.order) ? piece.order : (Number.isFinite(piece?.sourceIndex) ? piece.sourceIndex : index),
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

    const activatedAll = asArray(result.activated).map((piece, index) => metadata(piece, index, "activatedLore"));
    activatedAll.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || a.sourceIndex - b.sourceIndex || a.inputIndex - b.inputIndex);
    // Pinned records are always-included scenario knowledge, not dynamically activated lore.
    const pinnedActivated = activatedAll.filter(record => record.pinned);
    const activated = activatedAll.filter(record => !record.pinned);
    const concealed = asArray(result.concealed).map((piece, index) => metadata(piece, index, "concealedNotes"));
    concealed.sort((a, b) => a.order - b.order || a.inputIndex - b.inputIndex);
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
        staticLore: [...staticRecords.staticLore.map((p, i) => metadata(p, i, "staticLore")), ...pinnedActivated.map(record => ({ ...record, section: "staticLore" }))],
        playthroughState: staticRecords.playthroughState.map((p, i) => metadata(p, i, "playthroughState")),
        activeCharacters: staticRecords.activeCharacters.map((p, i) => metadata(p, i, "activeCharacters")),
        activatedLore: activated,
        concealedNotes: concealed
    };
    for (const key of ["staticLore", "playthroughState", "activeCharacters"]) recordsByKey[key].sort((a, b) => a.order - b.order || a.inputIndex - b.inputIndex);
    const seenIds = new Set();
    for (const rows of Object.values(recordsByKey)) for (const record of rows) {
        if (seenIds.has(record.id)) throw new Error(`Duplicate prompt record ID: ${record.id}`);
        seenIds.add(record.id);
    }
    const kept = Object.fromEntries(Object.keys(recordsByKey).map(key => [key, [...recordsByKey[key]]]));
    const renderRecord = (key, record) => {
        const p = record.source;
        const dateMatched = (key === "activatedLore" || key === "staticLore") && (p.matchedBy?.includes("date") || p.activationSource?.type === "date");
        const news = /^\s*News\s*:/i.test(String(p.title || ""));
        const warning = dateMatched && !news && p.pastDated !== true
            ? "SCHEDULED: until the story reaches its DATE/time, nothing in it has happened. Do not narrate or reveal its outcomes.\n" : "";
        return warning + record.text;
    };
    const sectionContent = key => {
        if (key === "scenarioRules") return fixed.scenarioRules;
        if (key === "backStory") return fixed.backStory;
        const rows = kept[key] || [];
        if (key === "concealedNotes") return rows.length ? CONCEALED_DIRECTIVE + "\n\n" + rows.map(record => renderRecord(key, record)).join("\n\n") : "";
        return rows.map(record => renderRecord(key, record)).join("\n\n");
    };
    const makeSections = () => SECTION_DEFINITIONS.map(([key, label, kind], index) => {
        const records = kept[key] || []; const first = records[0]?.source || {}; const groups = new Map();
        for (const record of records) {
            const placement = record.placement === 0 || record.placement === 1 ? record.placement : 1;
            const role = record.role === 0 || record.role === 1 ? record.role : 0;
            const depth = Number.isInteger(record.depth) && record.depth >= 0 && record.depth <= 100 ? record.depth : 1;
            const groupKey = `p${placement}-r${role}-d${depth}`;
            if (!groups.has(groupKey)) groups.set(groupKey, { key: groupKey, placement, role, depth, scan: key !== "concealedNotes", records: [] });
            groups.get(groupKey).records.push(record);
        }
        let injectionGroups = [...groups.values()].map((group, groupIndex) => ({
            key: group.key, order: groupIndex, placement: group.placement, role: group.role, depth: group.depth, scan: group.scan,
            content: (key === "concealedNotes" && groupIndex === 0 ? CONCEALED_DIRECTIVE + "\n\n" : "") + group.records.map(record => renderRecord(key, record)).join("\n\n")
        }));
        if (!injectionGroups.length) {
            const placement = first.placement === 0 || first.placement === 1 ? first.placement : 1;
            const role = first.role === 0 || first.role === 1 ? first.role : 0;
            const depth = Number.isInteger(first.depth) && first.depth >= 0 && first.depth <= 100 ? first.depth : 1;
            injectionGroups = [{ key: "default", order: 0, placement, role, depth, scan: key !== "concealedNotes", content: sectionContent(key) }];
        }
        const content = injectionGroups.map(group => group.content).filter(Boolean).join("\n\n");
        return { id: key, key, name: label, type: kind, order: index, content, injectionGroups,
            entries: records.map(({ source, text, ...descriptor }) => ({ ...descriptor })),
            placement: injectionGroups[0]?.placement ?? 1, role: injectionGroups[0]?.role ?? 0, depth: injectionGroups[0]?.depth ?? 1,
            playerDepth: first.playerDepth ?? null, weight: first.weight ?? null, sourceIndex: first.sourceIndex ?? null,
            scan: key !== "concealedNotes", tokenAccounting: estimate(content, options) };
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
    const lore = [find("staticLore"), find("activatedLore")].filter(Boolean).join("\n\n");
    const concealedLore = find("concealedNotes");
    const usedCharacters = measured.chars;
    const used = legacyUnit === "tokens" ? measured.tokens : usedCharacters;
    const pinnedConcealed = concealed.filter(r => r.pinned);
    const pinnedConcealedText = pinnedConcealed.length ? CONCEALED_DIRECTIVE + "\n\n" + pinnedConcealed.map(r => r.text).join("\n\n") : "";
    const pinnedText = [
        fixed.scenarioRules, fixed.backStory,
        sectionContent("staticLore"), sectionContent("playthroughState"), sectionContent("activeCharacters"),
        pinnedConcealedText
    ].filter(Boolean).join("\n\n");
    const pinnedUsed = legacyUnit === "tokens" ? estimate(pinnedText, options).tokens : pinnedText.length;
    const cap = legacyCap || (legacyUnit === "tokens" ? maxPromptTokens : maxPromptChars);
    const pinnedExceedsCap = cap > 0 && pinnedUsed > cap;
    const budgetExceeded = hasOverflow || (cap > 0 && used > cap);
    const retainedActivatedIds = [...pinnedActivated.map(r => r.id), ...kept.activatedLore.map(r => r.id)];
    const retainedConcealedIds = kept.concealedNotes.map(r => r.id);
    const trimmedIds = droppedEntries.map(r => r.id);
    return {
        sections,
        lore, concealedLore, backStory: fixed.backStory, customInstructions: fixed.scenarioRules,
        includedIds: retainedActivatedIds, concealedIds: retainedConcealedIds,
        omittedIds: trimmedIds, omittedByCap: trimmedIds.length,
        budget: { cap, unit: legacyUnit, used, usedCharacters, approximateTokens: measured.tokens, pinnedExceedsCap, pinnedUsed,
            maxPromptChars, maxPromptTokens, contextLimitTokens, reservedTokens },
        originalActivatedIds: activatedAll.map(r => r.id), originalConcealedIds: concealed.map(r => r.id),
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
