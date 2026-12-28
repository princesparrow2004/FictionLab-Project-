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
