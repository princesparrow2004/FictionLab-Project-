export function formatBudgetUsage(budget = {}) {
    const used = Number(budget.used) || 0;
    const cap = Math.max(0, Number(budget.cap) || 0);
    const unit = budget.unit === "tokens" ? "tokens" : "characters";
    const usedCharacters = Number.isFinite(Number(budget.usedCharacters)) ? Number(budget.usedCharacters) : (unit === "characters" ? used : used * 4);
    const approximateTokens = Number.isFinite(Number(budget.approximateTokens)) ? Number(budget.approximateTokens) : Math.ceil(usedCharacters / 4);
    const capText = cap === 0 ? "unlimited (0)" : String(cap);
    return `${used} / ${capText} ${unit} · ${usedCharacters} characters · ~${approximateTokens} tokens`;
}

export function escapeInspectHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
}

export function showInspectPopup(context, report) {
    const popup = context?.callGenericPopup;
    const popupType = context?.POPUP_TYPE?.TEXT;
    if (typeof popup !== "function" || popupType === undefined) {
        throw new Error("SillyTavern 1.20.1 text popup API is unavailable.");
    }
    const content = '<pre style="white-space: pre-wrap; text-align: left; max-height: 70vh; overflow-y: auto; overflow-wrap: anywhere; margin: 0;">' + escapeInspectHtml(report) + '</pre>';
    popup.call(context, content, popupType, "", { wide: true, large: true, leftAlign: true, allowVerticalScrolling: true });
    return String(report ?? "");
}


export function injectStructuredPromptSections(setExtensionPrompt, sections, extensionName = "FictionLab") {
    if (typeof setExtensionPrompt !== "function") return false;
    const rows = (Array.isArray(sections) ? sections : []).slice().sort((a, b) => {
        const ao = Number.isFinite(Number(a?.order)) ? Number(a.order) : 0;
        const bo = Number.isFinite(Number(b?.order)) ? Number(b.order) : 0;
        return ao - bo;
    });
    const seen = new Set();
    for (const section of rows) {
        const key = String(section?.key || section?.id || "").trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const scenarioRules = key === "scenarioRules";
        const concealed = key === "concealedNotes";
        const placement = scenarioRules ? 1 : (section?.placement === 0 || section?.placement === 1 ? section.placement : 1);
        const role = scenarioRules ? 0 : (section?.role === 0 || section?.role === 1 ? section.role : 0);
        const depthValue = Number(section?.depth);
        const depth = scenarioRules ? 1 : (Number.isInteger(depthValue) && depthValue >= 0 && depthValue <= 100 ? depthValue : 1);
        const scan = concealed ? false : section?.scan !== false;
        setExtensionPrompt(`${extensionName}:${key}`, String(section?.content || ""), placement, depth, scan, role);
    }
    return true;
}

export function redactPromptAssembly(assembly, source = {}, evaluation = {}, discoveredIds = []) {
    if (!assembly || typeof assembly !== "object") return assembly;
    const discovered = new Set((Array.isArray(discoveredIds) ? discoveredIds : []).map(String));
    const hidden = new Map();
    for (const piece of [...(source?.lorePieces || []), ...(evaluation?.activated || []), ...(evaluation?.concealed || [])]) {
        if (piece?.hidden === true && !discovered.has(String(piece.id))) hidden.set(String(piece.id), piece);
    }
    const safe = structuredClone(assembly);
    if (!hidden.size) return safe;
    const render = piece => `[${piece.title || "Untitled lore"}]\n${piece.content || piece.description || ""}`;
    const hiddenIds = new Set(hidden.keys());
    const hiddenDroppedBySection = new Map();
    for (const row of safe.overflowReport?.droppedEntries || []) {
        if (hiddenIds.has(String(row.id))) hiddenDroppedBySection.set(row.section, (hiddenDroppedBySection.get(row.section) || 0) + 1);
    }
    for (const section of safe.sections || []) {
        for (const piece of hidden.values()) {
            const text = render(piece);
            if (text.length) section.content = String(section.content || "").split(text).join("[Undiscovered hidden record redacted]");
        }
        section.entries = (section.entries || []).filter(entry => !hiddenIds.has(String(entry.id)));
        const chars = String(section.content || "").length;
        section.tokenAccounting = { tokens: Math.ceil(chars / 4), isEstimate: true };
    }
    if (safe.overflowReport) {
        safe.overflowReport.droppedEntries = (safe.overflowReport.droppedEntries || []).filter(row => !hiddenIds.has(String(row.id)));
        safe.overflowReport.sectionAccounting = (safe.overflowReport.sectionAccounting || []).map(row => {
            const section = (safe.sections || []).find(item => item.key === row.section);
            return { ...row, includedCount: section?.entries?.length ?? 0,
                droppedCount: Math.max(0, (Number(row.droppedCount) || 0) - (hiddenDroppedBySection.get(row.section) || 0)),
                chars: String(section?.content || "").length,
                tokens: Math.ceil(String(section?.content || "").length / 4), isTokenEstimate: true };
        });
        const text = (safe.sections || []).filter(section => section.content).map(section => section.content).join("\n\n");
        const chars = text.length, tokens = Math.ceil(chars / 4);
        safe.overflowReport.actual = { chars, tokens, isTokenEstimate: true };
        const limits = safe.overflowReport.limits || {};
        const charOverflow = Number(limits.maxPromptChars) > 0 && chars > Number(limits.maxPromptChars);
        const tokenLimit = Number(limits.effectivePromptTokenLimit) || 0;
        safe.overflowReport.hasOverflow = charOverflow || (tokenLimit > 0 && tokens > tokenLimit);
    }
    for (const key of ["includedIds", "concealedIds", "omittedIds", "originalActivatedIds", "originalConcealedIds", "retainedActivatedIds", "retainedConcealedIds", "trimmedIds"]) {
        if (Array.isArray(safe[key])) safe[key] = safe[key].filter(id => !hiddenIds.has(String(id)));
    }
    if (safe.budget) {
        const text = (safe.sections || []).filter(section => section.content).map(section => section.content).join("\n\n");
        safe.budget.usedCharacters = text.length;
        safe.budget.approximateTokens = Math.ceil(text.length / 4);
        safe.budget.tokenCountIsEstimate = true;
    }
    return safe;
}

export function buildPromptPreviewReport(assembly, options = {}) {
    if (!assembly) return "FictionLab prompt preview: no prompt assembly is available.";
    const sections = Array.isArray(assembly.sections) ? assembly.sections : [];
    const overflow = assembly.overflowReport || {};
    const rows = ["FictionLab injected prompt preview", "Sections are listed in runtime injection order."];
    for (const section of sections) {
        const accounting = section.tokenAccounting || {};
        rows.push("");
        rows.push(`[${section.name || section.key || "Prompt section"}] key=${section.key || section.id || "unknown"} order=${section.order ?? "default"}`);
        rows.push(`placement=${section.key === "scenarioRules" ? "IN_CHAT (1)" : (section.placement === 0 ? "SYSTEM (0)" : section.placement === 1 ? "IN_CHAT (1)" : "IN_CHAT (1, fallback)")}; role=${section.role === 1 ? "USER (1)" : "SYSTEM (0, default/special)"}; depth=${section.key === "scenarioRules" ? 1 : (Number.isInteger(section.depth) ? section.depth : 1)}; scan=${section.key === "concealedNotes" ? "false" : section.scan !== false}`);
        rows.push(`characters=${String(section.content || "").length}; tokens=${Number(accounting.tokens) || 0}; tokenCountEstimated=${accounting.isEstimate !== false}`);
        rows.push(`entries included=${(section.entries || []).length}`);
        if (section.content) rows.push(section.content);
    }
    rows.push("");
    rows.push(`Total characters: ${overflow.actual?.chars ?? 0}`);
    rows.push(`Total tokens: ${overflow.actual?.tokens ?? 0} (${overflow.actual?.isTokenEstimate === false ? "provider-counted" : "estimated"})`);
    rows.push(`Provider context limit: ${Number(options.contextLimitTokens) > 0 ? options.contextLimitTokens : "unavailable"}`);
    rows.push(`Reserved output/context tokens: ${Number(options.reservedTokens) > 0 ? options.reservedTokens : 0}`);
    rows.push(`User-configured budget: ${Number(options.userCap) > 0 ? options.userCap + " " + (options.userCapUnit || "characters") : "unlimited (0)"}`);
    rows.push(`Effective prompt token budget: ${overflow.limits?.effectivePromptTokenLimit > 0 ? overflow.limits.effectivePromptTokenLimit : "unlimited / unavailable"}`);
    rows.push(`Included entries: ${sections.reduce((sum, section) => sum + (section.entries || []).length, 0)}; omitted entries: ${(overflow.droppedEntries || []).length}`);
    rows.push(`Overflow: ${overflow.hasOverflow ? "yes" : "no"}; pinned overflow: ${assembly.budget?.pinnedExceedsCap ? "yes" : "no"}`);
    for (const item of overflow.droppedEntries || []) rows.push(`OMITTED [${item.section}] ${item.title || "Untitled"} (ID: ${item.id}) — ${item.reason}`);
    if (overflow.guidance) rows.push("Warning: " + overflow.guidance);
    rows.push("No prompt strings or entries are partially truncated.");
    return rows.join("\n");
}
\n\n

export async function applyProviderTokenBudget({ source = {}, result = {}, options = {}, context = {}, assemble, isCurrent = () => true } = {}) {\n    if (typeof assemble !== "function") throw new TypeError("A synchronous prompt assembler is required.");\n    let assembly = assemble(source, result, options);\n    const counter = context?.getTokenCountAsync || globalThis.getTokenCountAsync;\n    const fallback = () => {\n        for (const section of assembly.sections || []) { const chars = String(section.content || "").length; section.tokenAccounting = { tokens: Math.ceil(chars / 4), isEstimate: true }; }\n        const content = (assembly.sections || []).map(section => section.content || "").filter(Boolean).join("\n\n");\n        const report = assembly.overflowReport || (assembly.overflowReport = {});\n        report.actual = { chars: content.length, tokens: Math.ceil(content.length / 4), isTokenEstimate: true, isEstimate: true };\n        report.providerTokenBudget = Number(options.contextLimitTokens) > 0 ? Math.max(0, Number(options.contextLimitTokens) - (Number(options.reservedTokens) || 0)) : 0;\n        report.userConfiguredBudget = { cap: Number(options.cap) || 0, unit: options.capUnit === "tokens" ? "tokens" : "characters" };\n        report.hasOverflow = !!report.hasOverflow || (report.providerTokenBudget > 0 && report.actual.tokens > report.providerTokenBudget);\n        return assembly;\n    };\n    if (typeof counter !== "function") return fallback();\n    const providerLimit = Number(options.contextLimitTokens) > 0 ? Math.max(0, Number(options.contextLimitTokens) - (Number(options.reservedTokens) || 0)) : 0;\n    const userTokenLimit = options.capUnit === "tokens" && Number(options.cap) > 0 ? Number(options.cap) : 0;\n    const limits = [providerLimit, userTokenLimit].filter(value => value > 0);\n    const effectiveLimit = limits.length ? Math.min(...limits) : 0;\n    const countCurrent = async current => {\n        if (!isCurrent()) return null;\n        const texts = (current.sections || []).map(section => String(section.content || ""));\n        const sectionCounts = await Promise.all(texts.map(text => counter.call(context, text)));\n        if (!isCurrent()) return null;\n        const joined = texts.filter(Boolean).join("\n\n");\n        const total = await counter.call(context, joined);\n        if (!isCurrent()) return null;\n        const valid = value => Number.isFinite(value) && value >= 0;\n        if (!valid(total) || sectionCounts.some(value => !valid(value))) throw new Error("Provider tokenizer returned an invalid token count.");\n        return { total: Math.ceil(total), sectionCounts: sectionCounts.map(Math.ceil), chars: joined.length };\n    };\n    try {\n        let measured = await countCurrent(assembly); if (!measured) return null;\n        const dropped = [], originalDrops = [...(assembly.overflowReport?.droppedEntries || [])];\n        const included = new Set((assembly.sections || []).flatMap(section => (section.entries || []).map(entry => String(entry.id))));\n        const candidates = [\n            ...(result.concealed || []).map((piece, index) => ({ piece, section: "concealedNotes", index })),\n            ...(result.activated || []).map((piece, index) => ({ piece, section: "activatedLore", index }))\n        ].filter(row => row.piece?.pinned !== true && included.has(String(row.piece?.id)))\n         .sort((a,b) => (Number(a.piece.score)||0)-(Number(b.piece.score)||0) || (Number(b.piece.sourceIndex??b.index)||0)-(Number(a.piece.sourceIndex??a.index)||0) || b.index-a.index);\n        const working = { ...result, activated: [...(result.activated || [])], concealed: [...(result.concealed || [])] };\n        let cursor = 0;\n        while (effectiveLimit > 0 && measured.total > effectiveLimit && cursor < candidates.length) {\n            if (!isCurrent()) return null;\n            const candidate = candidates[cursor++], list = working[candidate.section === "concealedNotes" ? "concealed" : "activated"];\n            const at = list.findIndex(piece => String(piece.id) === String(candidate.piece.id)); if (at < 0) continue;\n            list.splice(at, 1); assembly = assemble(source, working, assemblerOptions); measured = await countCurrent(assembly); if (!measured) return null;\n            dropped.push({ id: candidate.piece.id, title: candidate.piece.title, section: candidate.section, reason: "provider-token-budget", score: Number(candidate.piece.score)||0 });\n        }\n        const report = assembly.overflowReport || (assembly.overflowReport = {});\n        report.droppedEntries = [...originalDrops, ...dropped];\n        report.actual = { chars: measured.chars, tokens: measured.total, isTokenEstimate: false, isEstimate: false };\n        report.providerTokenBudget = providerLimit; report.userConfiguredBudget = { cap: Number(options.cap)||0, unit: options.capUnit === "tokens" ? "tokens" : "characters" };\n        report.limits ||= {}; report.limits.providerContextLimitTokens = Number(options.contextLimitTokens)||0;\n        report.limits.reservedTokens = Number(options.reservedTokens)||0; report.limits.effectivePromptTokenLimit = effectiveLimit;\n        report.hasOverflow = !!report.hasOverflow || (effectiveLimit > 0 && measured.total > effectiveLimit);\n        report.pinnedOverflow = effectiveLimit > 0 && measured.total > effectiveLimit;\n        report.guidance = report.hasOverflow ? "Pinned or fixed prompt content still exceeds the available provider token budget; pinned entries were retained." : dropped.length ? "Provider token budgeting omitted complete non-pinned entries. Increase the available prompt budget to retain more lore." : report.guidance;\n        assembly.sections.forEach((section,index) => { section.tokenAccounting = { tokens: measured.sectionCounts[index], isEstimate: false }; });\n        assembly.budget ||= {}; assembly.budget.approximateTokens = measured.total; assembly.budget.tokenCountIsEstimate = false;\n        assembly.budget.providerTokenBudget = providerLimit; assembly.budget.providerOverflow = report.hasOverflow;\n        assembly.trimmedIds = [...(assembly.trimmedIds || []), ...dropped.map(row => row.id)]; assembly.trimmedCount = assembly.trimmedIds.length;\n        assembly.omittedIds = [...(assembly.omittedIds || []), ...dropped.map(row => row.id)]; assembly.budgetExceeded = !!assembly.budgetExceeded || report.hasOverflow;\n        return assembly;\n    } catch (error) { console.warn("[FictionLab] Provider tokenizer failed; deterministic estimates remain active.", error); return fallback(); }\n}\n\nexport function injectStructuredPromptSectionsAtomic(setExtensionPrompt, sections, extensionName = "FictionLab", state = { sections: [] }) {\n    if (typeof setExtensionPrompt !== "function") return false;\n    const normalize = list => {\n        const map = new Map();\n        for (const section of (Array.isArray(list) ? list : []).slice().sort((a,b)=>(Number(a?.order)||0)-(Number(b?.order)||0))) {\n            const key = String(section?.key || section?.id || "").trim(); if (!key || map.has(key)) continue;\n            const scenario = key === "scenarioRules", concealed = key === "concealedNotes";\n            map.set(key, { content: String(section?.content||""), placement: scenario ? 1 : (section?.placement===0||section?.placement===1?section.placement:1),\n                depth: scenario ? 1 : (Number.isInteger(section?.depth)&&section.depth>=0&&section.depth<=100?section.depth:1),\n                scan: concealed ? false : section?.scan!==false, role: scenario ? 0 : (section?.role===0||section?.role===1?section.role:0) });\n        } return map;\n    };\n    const next=normalize(sections), previous=normalize(state.sections||[]), keys=[...new Set([...previous.keys(),...next.keys()])];\n    const apply=(key,row)=>setExtensionPrompt(extensionName+":"+key,row?.content||"",row?.placement??1,row?.depth??1,row?.scan??true,row?.role??0);\n    try { for (const key of keys) apply(key,next.get(key)); state.sections=[...next.entries()].map(([key,row],order)=>({key,order,...row})); return true; }\n    catch(error) { for(const key of keys){try{apply(key,previous.get(key));}catch(rollbackError){console.error("[FictionLab] Prompt rollback failed for an extension section.",rollbackError);}} console.warn("[FictionLab] Prompt injection failed; attempted rollback to last successful prompt.",error); return false; }\n}\n