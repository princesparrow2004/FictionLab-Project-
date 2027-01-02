import {
    collectConversationSources, createEmptyConversationMemory,
    resolveConversationMemoryIdentity, validateConversationMemory
} from "./conversation-memory.js";

const CLAIM_KINDS = ["unresolved_thread", "promise", "decision", "event", "relationship", "goal", "fact"];
const KIND_LABELS = {
    unresolved_thread: "Open threads",
    promise: "Promises",
    decision: "Decisions",
    event: "Events",
    relationship: "Relationship changes",
    goal: "Goals",
    fact: "Facts"
};
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

const EXECUTION_STATES = [
    "idle", "waiting-for-profile", "queued", "planning-extraction",
    "extracting-chunks", "generating-summaries", "publishing", "completed",
    "retry-scheduled", "failed", "cancelled"
];
const STATE_LABELS = {
    idle: "Idle",
    "waiting-for-profile": "Waiting for Memory profile",
    queued: "Queued",
    "planning-extraction": "Planning extraction",
    "extracting-chunks": "Extracting chunks",
    "generating-summaries": "Generating summaries",
    publishing: "Publishing",
    completed: "Completed",
    "retry-scheduled": "Retry scheduled",
    failed: "Failed",
    cancelled: "Cancelled"
};

export function buildConversationMemoryView(memory, identity, sources = []) {
    const validation = validateConversationMemory(memory, identity);
    if (!validation.valid) return { valid: false, errors: validation.errors };
    const sourceMap = new Map(sources.map(source => [source.messageId, source]));
    const claims = memory.claims.map(claim => {
        const sourceStatesByGroup = claim.supportGroups.map(group => group.map(ref => {
            const source = sourceMap.get(ref.messageId);
            if (!source) return { ref, status: claim.preserved ? "deleted-preserved" : "deleted" };
            if (source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
                source.sourceHash !== ref.sourceHash || (ref.evidenceQuote && !source.text.includes(ref.evidenceQuote))) {
                return { ref, status: "edited" };
            }
            return { ref, status: "current" };
        }));
        const sourceStates = sourceStatesByGroup.flat();
        const hasCurrentSupportGroup = sourceStatesByGroup.some(group => group.every(item => item.status === "current"));
        const effectiveGrounding = hasCurrentSupportGroup ? "source-linked" : "source-unavailable";
        return {
            ...claim, sourceStates, effectiveGrounding, hasCurrentSupportGroup,
            groundingLabel: hasCurrentSupportGroup ? "Source linked" : "Source evidence unavailable",
            sourceLabel: sourceStates.some(x => x.status === "edited") ? "Source edited — memory entry needs refreshed source links" :
                sourceStates.some(x => x.status === "deleted") ? "Source deleted — memory entry no longer linked" :
                sourceStates.some(x => x.status === "deleted-preserved") ? "Source deleted — preserved by policy" :
                "Source messages currently match"
        };
    });
    return {
        valid: true,
        claims,
        groups: Object.fromEntries(CLAIM_KINDS.map(kind => [kind, claims.filter(claim => claim.kind === kind)])),
        unsupported: claims.filter(claim => !CLAIM_KINDS.includes(claim.kind)),
        ...(() => {
            const eligible = new Map(claims.filter(claim => claim.hasCurrentSupportGroup)
                .map(claim => [claim.id, claim]));
            const ordinalOf = item => Number.isSafeInteger(item.chronology?.startOrdinal) ? item.chronology.startOrdinal :
                Math.min(...(item.sourceRanges || []).map(range => Number.isSafeInteger(range.sourceOrdinal) ? range.sourceOrdinal : 0));
            const chronological = [...memory.summaries].sort((a, b) =>
                ordinalOf(a) - ordinalOf(b) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
            const counters = new Map(), ordinals = new Map(), typePills = new Map();
            for (const summary of chronological) {
                const kind = ["scene", "chapter", "arc", "volume"].includes(summary.kind) ? summary.kind : "summary";
                const ordinal = (counters.get(kind) || 0) + 1;
                counters.set(kind, ordinal);
                const part = Number.isSafeInteger(summary.partIndex) && summary.partIndex > 0 ? " · Part " + (summary.partIndex + 1) : "";
                ordinals.set(summary.id, ordinal);
                typePills.set(summary.id, kind.toUpperCase() + " " + ordinal + part);
            }
            const buildView = summary => {
                const claimIds = summary.claimIds.filter(id => eligible.has(id));
                const allNarrativeClaimsEligible = summary.projectionMode !== "claims" &&
                    claimIds.length === summary.claimIds.length && claimIds.length > 0;
                const projection = claimIds.map(id => {
                    const claim = eligible.get(id);
                    return claim.text || "";
                }).filter(Boolean).join("\n");
                const kind = ["scene", "chapter", "arc", "volume"].includes(summary.kind) ? summary.kind : "summary";
                return {
                    ...summary,
                    kind,
                    ordinal: ordinals.get(summary.id) || 0,
                    claimIds,
                    typePill: typePills.get(summary.id) || "",
                    displayTitle: summary.title || typePills.get(summary.id) || "Summary",
                    text: allNarrativeClaimsEligible && typeof summary.text === "string" && summary.text.trim()
                        ? summary.text : projection
                };
            };
            const views = memory.summaries.map(buildView);
            const viewById = new Map(views.map(view => [view.id, view]));
            const childrenByParent = new Map();
            const topLevel = [];
            for (const view of views) {
                if (view.parentId && viewById.has(view.parentId)) {
                    const kids = childrenByParent.get(view.parentId);
                    if (kids) kids.push(view);
                    else childrenByParent.set(view.parentId, [view]);
                } else {
                    topLevel.push(view);
                }
            }
            const chronoOrder = (a, b) => ordinalOf(a) - ordinalOf(b) || a.id.localeCompare(b.id);
            topLevel.sort(chronoOrder);
            for (const children of childrenByParent.values()) children.sort(chronoOrder);
            const attachChildren = view => {
                const kids = childrenByParent.get(view.id) || [];
                return { ...view, children: kids.map(attachChildren) };
            };
            const summaryTree = topLevel.map(attachChildren);
            return { summaries: views, summaryTree };
        })()
    };
}

function renderExecutionStatus(status, memory) {
    const state = EXECUTION_STATES.includes(status.state) ? status.state : "idle";
    const stateLabel = state === "completed" && memory &&
        memory.claims.length === 0 && memory.summaries.length === 0
        ? "Completed — no memories extracted"
        : STATE_LABELS[state];
    const progress = status.progress;
    const error = status.error || status.errorCode || status.statusError || null;
    const diagnostic = status.diagnostic || null;
    let progressHtml = "";
    const hasProgress = progress && typeof progress === "object" && Number.isFinite(progress.completed) && Number.isFinite(progress.total) && progress.total > 0;
    if (hasProgress || state === "queued" || state === "completed") {
        const completed = hasProgress ? progress.completed : 0;
        const total = hasProgress ? progress.total : 0;
        const running = hasProgress ? progress.running : 0;
        const waiting = hasProgress ? progress.waiting : 0;
        // First chunk in flight is an active indeterminate step; subsequent
        // chunks report completed/total. Completion is 100%. Retried chunks are
        // not double-counted because completed reflects persisted chunk results.
        const isFirstChunkActive = completed === 0 && (running > 0 || waiting > 0);
        const isIndeterminate = state === "queued" || isFirstChunkActive;
        let pct = 0;
        if (state === "completed") pct = 100;
        else if (!isIndeterminate && total > 0) pct = Math.round((completed / total) * 100);
        const indeterminateClass = isIndeterminate ? " fl-memory-progress-indeterminate" : "";
        const pctText = isIndeterminate ? "—" : String(pct) + "%";
        progressHtml = `<span class="fl-memory-progress" aria-label="${escapeHtml(stateLabel)} progress">
            <span class="fl-memory-progress-bar"><span class="fl-memory-progress-fill${indeterminateClass}" style="width: ${pct}%"></span></span>
            <span class="fl-memory-progress-pct">${escapeHtml(pctText)}</span></span>`;
    }
    let errorHtml = "";
    if (error && (status.state === "failed" || status.state === "cancelled")) {
        // Surface the sanitized human-readable diagnostic message when available,
        // otherwise fall back to the stored error code text. Never show both raw
        // code fragments concatenated together.
        const rawMessage = diagnostic && (diagnostic.message || diagnostic.detail)
            ? (diagnostic.message || diagnostic.detail)
            : (status.statusError || String(error));
        const knowledgeValidation = diagnostic?.details?.validation === "knowledge-plane";
        const rejectionDetails = Array.isArray(diagnostic?.details?.rejected) ? diagnostic.details.rejected.map(item =>
            (knowledgeValidation ? String(item.kind || "knowledge") : "claim") + "[" + item.index + "]: " +
            (Array.isArray(item.errors) ? item.errors.join("; ") : "validation rejected")
        ).join(" | ") : "";
        const displayMessage = rejectionDetails && !String(rawMessage).includes(rejectionDetails)
            ? String(rawMessage) + " Validation details: " + rejectionDetails : String(rawMessage);
        const humanMessage = escapeHtml(displayMessage
            .replace(/^(?:\s*Failed\s*:\s*)+/i, "")
            .replace(/^\s*Failed\s+Failed\s*:\s*/i, "").trim());
        errorHtml = `<span class="fl-memory-error" role="alert"><span class="fl-memory-error-detail">: ${humanMessage}</span></span>`;
    }
    return `<section class="fl-memory-execution" aria-label="Memory generation execution status">
        <strong>Generation status:</strong>
        <div class="fl-memory-status-line"><span class="fl-memory-state fl-memory-state-${state}" role="status">${escapeHtml(stateLabel)}</span>${progressHtml}${errorHtml}</div>
    </section>`;
}

function renderAutomaticToggle(enabled, onChange) {
    const checked = enabled === true ? " checked" : "";
    return `<section class="fl-memory-automatic" aria-label="Automatic memory generation">
        <label><input type="checkbox" data-memory-toggle="automatic-generation"${checked} /> Automatic memory generation</label>
        <span class="fl-memory-toggle-note" role="status">${escapeHtml(enabled ? "Enabled — new extraction jobs are scheduled automatically on chat changes." : "Disabled — no new automatic extraction jobs are scheduled. Manual generation remains available. Source reconciliation and erasure protection continue.")}</span>
    </section>`;
}

function renderSummaryBadge(summary) {
    if (summary.compressionWarning === true) return "Compressed";
    if (summary.origin === "manual") return "Manual";
    if (typeof summary.text === "string" && summary.text.length > 1500) return "Long";
    return "Fallback";
}

function renderSummaryChipRow(summary) {
    const chips = [];
    if (typeof summary.location === "string" && summary.location.trim()) {
        chips.push('<span class="fl-memory-chip fl-chip-location">📍 ' + escapeHtml(summary.location.trim()) + '</span>');
    }
    if (Array.isArray(summary.namedCharacters)) {
        const names = summary.namedCharacters.filter(value => typeof value === "string" && value.trim()).map(value => value.trim());
        if (names.length) {
            const shown = names.slice(0, 4);
            const more = names.length > 4 ? " + " + (names.length - 4) : "";
            chips.push('<span class="fl-memory-chip fl-chip-cast">👥 ' + escapeHtml(shown.join(", ")) + escapeHtml(more) + '</span>');
        }
    }
    if (Array.isArray(summary.unresolvedThreads) && summary.unresolvedThreads.length) {
        chips.push('<span class="fl-memory-chip fl-chip-threads">⚡ ' + summary.unresolvedThreads.length + ' open</span>');
    }
    return chips.length ? '<div class="fl-memory-chips">' + chips.join("") + '</div>' : "";
}

function renderUnresolvedThreads(summary) {
    if (!Array.isArray(summary.unresolvedThreads) || !summary.unresolvedThreads.length) return "";
    const items = summary.unresolvedThreads.map(thread => '<li>' + escapeHtml(String(thread)) + '</li>').join("");
    return '<div class="fl-summary-threads"><strong>Open threads</strong><ul>' + items + '</ul></div>';
}

function renderSummaryCard(summary, open) {
    const kind = summary.kind || "summary";
    const title = typeof summary.title === "string" && summary.title.trim() ? summary.title.trim() : "";
    const badge = renderSummaryBadge(summary);
    const childrenHtml = Array.isArray(summary.children) && summary.children.length
        ? '<div class="fl-summary-children">' + summary.children.map(child => renderSummaryCard(child, false)).join("") + '</div>'
        : "";
    const text = typeof summary.text === "string" && summary.text.trim() ? summary.text : "No narrative summary is available for the current source messages.";
    return '<details class="fl-summary-card fl-summary-' + escapeHtml(kind) + '"' + (open ? " open" : "") + '>' +
        '<summary><span class="fl-summary-pill">' + escapeHtml(summary.typePill || "Summary") + '</span>' +
        (title ? '<span class="fl-summary-title">' + escapeHtml(title) + '</span>' : '') +
        '<span class="fl-summary-badge">' + escapeHtml(badge) + '</span></summary>' +
        renderSummaryChipRow(summary) +
        '<p class="fl-summary-text">' + escapeHtml(text) + '</p>' +
        renderUnresolvedThreads(summary) +
        childrenHtml +
        '</details>';
}

export function renderConversationMemoryMarkup(state) {
    if (state.status === "loading") return '<p role="status">Loading current chat memory…</p>';
    if (state.status === "identity-unavailable") return '<p class="fl-memory-error" role="alert">A stable chat and branch identity is unavailable. Memory management is disabled.</p>';
    if (state.status === "corrupt" || state.status === "error") return '<p class="fl-memory-error" role="alert">' +
        escapeHtml(state.error || "Stored memory is unavailable. No replacement was created.") + "</p>";
    const view = buildConversationMemoryView(state.memory, state.identity, state.sources || []);
    if (!view.valid) return '<p class="fl-memory-error" role="alert">' + escapeHtml(view.errors.join("; ")) + "</p>";

    const execution = state.execution || { state: "idle", progress: null, error: null };
    const automaticEnabled = state.automaticGeneration !== false;
    const canGenerate = state.identity?.valid && Boolean(state.profileSupported) && state.status === "ready";
    const busy = state.status === "loading" || state.busy === true;
    const currentFilter = state.currentFilter || "all";

    let html = '<div class="fl-memory-toolbar"><span>' + state.memory.claims.length + ' memory entries · ' +
        state.memory.summaries.length + ' summaries</span>';
    html += renderExecutionStatus(execution, state.memory);
    html += renderAutomaticToggle(automaticEnabled, state.onAutomaticGenerationChange);
    html += '<button type="button" data-memory-action="generate-memories"' +
        (canGenerate && !busy ? "" : " disabled") +
        ' class="menu_button">Generate Memories</button>';
    if (state.profileSupported && state.status === "ready" && !busy) {
        html += '<button type="button" data-memory-action="regenerate-summaries" class="menu_button">Regenerate summaries</button>';
    }
    html += '<span role="status" aria-live="polite">' + escapeHtml(state.notice || "") + '</span></div>';

    // Story hierarchy summaries section: nested Chapter -> Scene cards placed above raw claims.
    const summaryTree = Array.isArray(view.summaryTree) ? view.summaryTree : [];
    html += '<section class="fl-memory-summaries"><h4>Story hierarchy summaries</h4>';
    if (!summaryTree.length) html += '<p class="fl-memory-empty">No story hierarchy summaries saved.</p>';
    else {
        for (let index = 0; index < summaryTree.length; index++) {
            // Keep only the latest top-level summary expanded so mobile stays compact.
            html += renderSummaryCard(summaryTree[index], index === 0);
        }
    }
    html += '<button type="button" data-memory-action="rebuild">Re-verify & prune summary links</button></section>';

    // Claims section: compact filter chip bar, then one collapsible kind group per claim kind.
    html += '<section class="fl-memory-claims"><h4>Memory entries</h4>';
    html += '<div class="fl-memory-filter-bar">';
    html += '<button type="button" data-memory-filter="all" class="fl-memory-filter-chip' + (currentFilter === "all" ? " fl-memory-filter-active" : "") + '">All</button>';
    for (const kind of CLAIM_KINDS) {
        const group = view.groups[kind];
        if (!group.length) continue;
        html += '<button type="button" data-memory-filter="' + escapeHtml(kind) + '" class="fl-memory-filter-chip' + (currentFilter === kind ? " fl-memory-filter-active" : "") + '">' +
            escapeHtml(KIND_LABELS[kind]) + ' (' + group.length + ')</button>';
    }
    html += '</div>';
    const openByDefault = new Set(["unresolved_thread", "promise", "event"]);
    for (const kind of CLAIM_KINDS) {
        const group = view.groups[kind];
        if (currentFilter !== "all" && currentFilter !== kind) continue;
        const isOpen = group.length > 0 && (currentFilter === kind || openByDefault.has(kind));
        html += '<details class="fl-memory-kind"' + (isOpen ? " open" : "") + '><summary>' +
            escapeHtml(KIND_LABELS[kind]) + ' (' + group.length + ')</summary>';
        if (!group.length) html += '<p class="fl-memory-empty">No ' + KIND_LABELS[kind].toLowerCase() + ' saved.</p>';
        for (const claim of group) {
            const statusClass = claim.hasCurrentSupportGroup ? "source-linked" : "source-unavailable";
            const provenance = claim.sourceStates.map(item => {
                const ref = item.ref;
                const excerpt = typeof ref.evidenceQuote === "string" ? ref.evidenceQuote : "";
                const preview = excerpt.length > 320 ? excerpt.slice(0, 320).trimEnd() + "…" : excerpt;
                const fullExcerpt = excerpt.length > 320
                    ? '<details class="fl-memory-full-evidence"><summary>Show full source excerpt (' + excerpt.length + ' characters)</summary><blockquote>' + escapeHtml(excerpt) + '</blockquote></details>'
                    : "";
                return '<li><strong>' + escapeHtml(item.status.replaceAll("-", " ")) + '</strong> · message ' +
                    escapeHtml(ref.messageId) + ' · revision ' + escapeHtml(ref.sourceHash) +
                    (excerpt ? '<blockquote>' + escapeHtml(preview) + '</blockquote>' + fullExcerpt : "") + '</li>';
            }).join("");
            const kindOptions = CLAIM_KINDS.map(value => '<option value="' + escapeHtml(value) + '"' + (claim.kind === value ? " selected" : "") + '>' + escapeHtml(KIND_LABELS[value]) + '</option>').join("");
            html += '<article class="fl-memory-claim" data-claim-id="' + escapeHtml(claim.id) + '">' +
                '<div class="fl-memory-claim-head"><strong>' + escapeHtml(claim.text) + '</strong>' +
                '<span class="fl-memory-status ' + statusClass + '">' + escapeHtml(claim.groundingLabel) + '</span>' +
                '<small>' + escapeHtml(claim.sourceLabel) + '</small></div>' +
                '<details class="fl-memory-claim-edit"><summary>Edit / provenance</summary><ul>' + provenance + '</ul>' +
                '<label>Memory entry<textarea data-memory-text="' + escapeHtml(claim.id) + '">' + escapeHtml(claim.text) + '</textarea></label>' +
                '<label>Entry type<select data-memory-kind="' + escapeHtml(claim.id) + '">' + kindOptions + '</select></label>' +
                '<div class="fl-memory-actions">' +
                '<button type="button" data-memory-action="save" data-claim-id="' + escapeHtml(claim.id) + '">Save changes</button>' +
                '<button type="button" data-memory-action="delete" data-claim-id="' + escapeHtml(claim.id) + '">Delete entry</button>' +
                '<button type="button" class="danger" data-memory-action="erase" data-claim-id="' + escapeHtml(claim.id) + '">Erase entry permanently</button></div>' +
                '</details></article>';
        }
        html += '</details>';
    }
    html += '</section>';

    // Developer-facing API notes moved into one collapsed details block at the bottom.
    html += '<details class="fl-memory-about"><summary>About independent memory generation</summary>' +
        '<p>Independent Memory generation uses the selected saved Memory profile and never changes the active chat connection. Narrative summaries preserve what happened and what characters said or believed. Source references are retained internally for traceability and safe invalidation. Scene boundaries and participants are inferred automatically. Manual generation processes the recent conversation history, not merely the last message.</p>' +
        '<p>FictionLab uses SillyTavern\u2019s public but undocumented ConnectionManagerRequestService to send generation requests to an independently selected saved profile. The active chat connection, credentials and sampler settings are never switched. Provider-enforced JSON schema support is not assumed; returned structure, source identity, owned ranges and attribution constraints are validated. Source linkage is internal provenance, not a reader-facing status label.</p>' +
        '</details>';

    html += '<p class="fl-memory-error" role="alert" data-memory-error>' + escapeHtml(state.error || "") + '</p>';
    return html;
}

export function createConversationMemoryController({ getContext, store, onStatus = () => {}, runtime, profileAdapter, onAutomaticGenerationChange = () => {}, pollIntervalMs = 1000 } = {}) {
    if (typeof getContext !== "function" || !store) throw new Error("Conversation Memory UI requires the existing context and persistent store.");
    let state = { status: "loading", identity: null, memory: null, sources: [], error: "", notice: "", execution: { state: "idle", progress: null, error: null }, automaticGeneration: true, profileSupported: false, busy: false };
    let busy = false, render = () => {}, refreshEpoch = 0, operationEpoch = 0;
    let pollTimer = null, pollEpoch = 0, statusEpoch = 0, selectionEpoch = 0;
    // The identity this controller last loaded for. Used to detect chat switches
    // in load() even when state.identity has not yet been published (for example
    // after a direct forceGenerateMemories() call without a preceding load()).
    let lastIdentity = resolveConversationMemoryIdentity(getContext() || {});
    const resolvedPollIntervalMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) > 0
        ? Number(pollIntervalMs) : 1000;
    const identityNow = () => resolveConversationMemoryIdentity(getContext() || {});
    const isCurrent = identity => {
        const current = identityNow();
        return current.valid && identity?.valid && current.storageKey === identity.storageKey;
    };
    // Reads the live profile selection from the adapter so profileSupported is
    // always derived from the current selection, never restored from a stale
    // closure or an in-flight load that started before a selection change.
    const profileSupportedNow = () => typeof profileAdapter?.getSelection === "function" && Boolean(profileAdapter.getSelection());
    const publish = next => {
        state = { ...next, profileSupported: profileSupportedNow() }; render(state);
        try { onStatus(state); } catch { /* observers cannot affect storage */ }
        return state;
    };
    async function collectReadOnlySources(identity) {
        return collectConversationSources(structuredClone(getContext().chat || []), identity, getContext());
    }
    async function readCurrent(identity) {
        const result = await store.read(identity);
        if (!isCurrent(identity)) return { status: "stale-chat" };
        if (result.status === "corrupt" || result.status === "corrupt-ledger") return { status: "corrupt", error: "Corrupt stored memory or erasure ledger: " + (result.error || "validation failed.") };
        if (result.status === "missing") return { status: "valid", memory: createEmptyConversationMemory(identity), revision: 0, empty: true };
        if (result.status !== "valid") return { status: "error", error: result.error || "Memory storage unavailable: " + result.status };
        return { status: "valid", memory: result.record.memory, revision: result.record.revision, empty: false };
    }
    async function refreshExecutionStatus(identity) {
        if (!runtime || typeof runtime.getStatus !== "function") return;
        // Each refresh takes an epoch so a stale asynchronous response cannot
        // overwrite a newer terminal state once a subsequent refresh has begun.
        const epoch = ++statusEpoch;
        try {
            // runtime.getStatus is async: await the real worker state instead of
            // interpreting a pending Promise as idle.
            const status = await runtime.getStatus(identity);
            if (!isCurrent(identity)) return;
            if (epoch !== statusEpoch) return;
            const incomingState = status.state || "idle";
            const isTerminal = TERMINAL_EXECUTION_STATES.has(incomingState);
            // Never let a stale non-terminal response regress an already-terminal state.
            if (TERMINAL_EXECUTION_STATES.has(state.execution.state) && !isTerminal) return;
            const executionPatch = {
                state: incomingState,
                progress: status.progress || null,
                error: status.error || null,
                diagnostic: status.diagnostic || null
            };
            // Clear stale "already in progress" notices whenever a job reaches a
            // terminal state so the UI never shows an outdated in-progress banner.
            const noticePatch = isTerminal ? { notice: "" } : {};
            publish({ ...state, execution: executionPatch, ...noticePatch, automaticGeneration: status.automaticGeneration !== false });
        } catch { /* status reads are advisory only */ }
    }

    const TERMINAL_EXECUTION_STATES = new Set(["completed", "failed", "cancelled"]);
    const ACTIVE_EXECUTION_STATES = new Set(["queued", "planning-extraction", "extracting-chunks", "generating-summaries", "publishing", "retry-scheduled", "waiting-for-profile"]);

    function stopPolling() {
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
        pollEpoch++;
    }

    function startStatusPolling(identity) {
        // Refresh the live worker status while a job is queued or active, then
        // stop when the operation reaches a terminal state or the chat identity
        // changes. Stale async responses never overwrite another chat's UI.
        stopPolling();
        const epoch = ++pollEpoch;
        const tick = async () => {
            if (pollEpoch !== epoch) return;
            const current = identityNow();
            if (!current.valid || current.storageKey !== identity.storageKey) { stopPolling(); return; }
            await refreshExecutionStatus(current);
            if (pollEpoch !== epoch) return;
            const execution = state.execution;
            if (TERMINAL_EXECUTION_STATES.has(execution.state)) {
                stopPolling();
                // Reload saved claims and summaries once a generation completes
                // so the published memory is reflected in the UI.
                if (execution.state === "completed") { void load(); }
                return;
            }
            if (!ACTIVE_EXECUTION_STATES.has(execution.state)) { stopPolling(); return; }
            pollTimer = setTimeout(tick, resolvedPollIntervalMs);
        };
        tick();
    }
    async function load() {
        stopPolling();
        const epoch = ++refreshEpoch, identity = identityNow();
        // A profile selection change while load() is in flight must not let this
        // stale load restore the previous profile's supported state.
        const selectionAtStart = selectionEpoch;
        if (!identity.valid) return publish({ status: "identity-unavailable", identity, error: identity.error });
        // Detect a chat switch using the last loaded identity (state.identity may
        // still be null when forceGenerateMemories() is called without load()).
        const previousIdentity = lastIdentity;
        lastIdentity = identity;
        // Switching to a different chat must not leak a terminal execution state
        // (failed/completed) from the previous chat into the new chat's UI.
        const execution = previousIdentity && previousIdentity.valid && previousIdentity.storageKey !== identity.storageKey
            ? { state: "idle", progress: null, error: null, diagnostic: null }
            : state.execution;
        publish({ status: "loading", identity, memory: null, sources: [], error: "", notice: "",
            execution, automaticGeneration: state.automaticGeneration, profileSupported: profileSupportedNow() });
        try {
            const [loaded, collected] = await Promise.all([readCurrent(identity), collectReadOnlySources(identity)]);
            if (epoch !== refreshEpoch || selectionEpoch !== selectionAtStart || !isCurrent(identity)) return { status: "stale-chat" };
            if (loaded.status !== "valid") return publish({ ...loaded, identity, sources: [], memory: null,
                execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported: profileSupportedNow() });
            const profileSupported = profileSupportedNow();
            await refreshExecutionStatus(identity);
            if (epoch !== refreshEpoch || selectionEpoch !== selectionAtStart || !isCurrent(identity)) return { status: "stale-chat" };
            return publish({ status: "ready", identity, memory: loaded.memory, revision: loaded.revision,
                sources: collected.sources, error: "", notice: "",
                execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported });
        } catch (error) {
            if (epoch !== refreshEpoch || selectionEpoch !== selectionAtStart || !isCurrent(identity)) return { status: "stale-chat" };
            return publish({ status: "error", identity, memory: null, sources: [], error: error?.message || String(error),
                execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported: profileSupportedNow() });
        }
    }
    async function mutate(mutator, notice, afterCommit = null) {
        if (busy) throw new Error("Another Conversation Memory operation is already in progress.");
        busy = true;
        const epoch = ++operationEpoch, identity = identityNow();
        try {
            if (!identity.valid) throw new Error(identity.error);
            const loaded = await readCurrent(identity);
            if (loaded.status !== "valid") throw new Error(loaded.error || "Memory cannot be safely modified.");
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            const memory = structuredClone(loaded.memory);
            const collected = await collectReadOnlySources(identity);
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            await mutator(memory, identity, collected.sources, collected);
            const validation = validateConversationMemory(memory, identity);
            if (!validation.valid) throw new Error("Memory edit rejected: " + validation.errors.join("; "));
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            const saved = await store.write(identity, memory, loaded.revision);
            const finalRevision = typeof afterCommit === "function" ? await afterCommit(identity, saved) : saved.revision;
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            const refreshed = await readCurrent(identity);
            if (refreshed.status !== "valid") throw new Error(refreshed.error || "Saved memory could not be reloaded.");
            const latestSources = await collectReadOnlySources(identity);
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            await refreshExecutionStatus(identity);
            publish({ status: "ready", identity, memory: refreshed.memory, revision: refreshed.revision,
                sources: latestSources.sources, error: "", notice,
                execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported: state.profileSupported });
            return { status: "saved", revision: finalRevision ?? refreshed.revision };
        } catch (error) {
            if (isCurrent(identity) && epoch === operationEpoch) {
                try {
                    const [latest, latestSources] = await Promise.all([readCurrent(identity), collectReadOnlySources(identity)]);
                    if (latest.status === "valid" && isCurrent(identity)) {
                        publish({ status: "ready", identity, memory: latest.memory, revision: latest.revision,
                            sources: latestSources.sources, error: error?.message || String(error), notice: "",
                            execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported: state.profileSupported });
                    } else if (state.identity?.storageKey === identity.storageKey) {
                        publish({ ...state, error: error?.message || String(error), notice: "" });
                    }
                } catch {
                    if (state.identity?.storageKey === identity.storageKey) {
                        publish({ ...state, error: error?.message || String(error), notice: "" });
                    }
                }
            }
            throw error;
        } finally { busy = false; if (state.status === "ready") render(state); }
    }
    async function editClaim(claimId, text, kind) {
        const replacement = String(text ?? "").trim();
        if (!replacement) throw new Error("Memory entry cannot be empty.");
        if (!CLAIM_KINDS.includes(kind)) throw new Error("Unsupported memory entry type.");
        return mutate((memory, identity, sources) => {
            const claim = memory.claims.find(item => item.id === claimId);
            if (!claim) throw new Error("Memory entry no longer exists in this chat.");
            const sourceMap = new Map(sources.map(source => [source.messageId, source]));
            for (const ref of claim.supportGroups.flat()) {
                if (ref.chatId !== identity.chatId || ref.branchId !== identity.branchId) throw new Error("Foreign-chat or foreign-branch provenance rejected.");
                const source = sourceMap.get(ref.messageId);
                if (!source && !claim.preserved) throw new Error("A source message was deleted. This entry cannot be edited without its source.");
                if (source && (source.sourceHash !== ref.sourceHash || (ref.evidenceQuote && !source.text.includes(ref.evidenceQuote)))) {
                    throw new Error("Source message was edited; original evidence is stale. The memory entry was not changed.");
                }
            }
            const changed = replacement !== claim.text || kind !== claim.kind;
            claim.text = replacement; claim.kind = kind;
            if (changed) {
                claim.groundingStatus = "manual";
                claim.reviewedAt = new Date().toISOString();
            }
        }, "Changes saved to this chat's memory.");
    }
    async function deleteClaim(claimId) {
        return mutate(memory => {
            const count = memory.claims.length;
            memory.claims = memory.claims.filter(item => item.id !== claimId);
            if (count === memory.claims.length) throw new Error("Memory entry no longer exists in this chat.");
            const ids = new Set(memory.claims.map(item => item.id));
            memory.summaries = memory.summaries.map(summary => {
                const claimIds = summary.claimIds.filter(id => ids.has(id));
                return { ...summary, claimIds,
                    ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
            }).filter(summary => summary.claimIds.length);
        }, "Memory entry deleted from current memory. This was not permanent erasure.");
    }
    async function eraseClaim(claimId, confirmed) {
        if (confirmed !== true) throw new Error("Permanent erasure requires explicit confirmation.");
        if (busy) throw new Error("Another Conversation Memory operation is already in progress.");
        busy = true;
        const epoch = ++operationEpoch, identity = identityNow();
        try {
            if (!identity.valid) throw new Error(identity.error);
            const current = await readCurrent(identity);
            if (current.status !== "valid") throw new Error(current.error || "Memory cannot be safely erased.");
            if (!current.memory.claims.some(claim => claim.id === claimId)) throw new Error("Memory entry no longer exists in this chat.");
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            const result = await store.eraseClaims(identity, [claimId]);
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            if (result.status !== "erased") throw new Error("Persistent erasure did not complete: " + result.status);
            const refreshed = await readCurrent(identity);
            if (refreshed.status !== "valid") throw new Error(refreshed.error || "Erasure committed but memory reload failed.");
            const collected = await collectReadOnlySources(identity);
            if (!isCurrent(identity) || epoch !== operationEpoch) return { status: "stale-chat" };
            await refreshExecutionStatus(identity);
            publish({ status: "ready", identity, memory: refreshed.memory, revision: refreshed.revision,
                sources: collected.sources, error: "", notice: "Permanent erasure committed; " + result.backupsScrubbed + " extension-managed backup(s) scrubbed.",
                execution: state.execution, automaticGeneration: state.automaticGeneration, profileSupported: state.profileSupported });
            return result;
        } catch (error) {
            if (isCurrent(identity) && state.identity?.storageKey === identity.storageKey) publish({ ...state, error: error?.message || String(error), notice: "" });
            throw error;
        } finally { busy = false; if (state.status === "ready") render(state); }
    }
    async function rebuildSummaries() {
        const filterProjection = (memory, identity, sources) => {
            const view = buildConversationMemoryView(memory, identity, sources);
            if (!view.valid) throw new Error("Cannot rebuild summaries from invalid memory: " + view.errors.join("; "));
            const eligible = new Set(view.claims
                .filter(claim => claim.hasCurrentSupportGroup)
                .map(claim => claim.id));
            return memory.summaries
                .map(summary => {
                    const claimIds = summary.claimIds.filter(id => eligible.has(id));
                    return { ...summary, claimIds,
                        ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
                })
                .filter(summary => summary.claimIds.length);
        };
        return mutate((memory, identity, sources, collected) => {
            memory.summaries = filterProjection(memory, identity, sources);
            memory.sourceFingerprint = collected.sourceFingerprint;
        }, "Summary projections rebuilt from current source-linked memory entries. No model generation was performed.",
        async (identity, firstCommit) => {
            for (let attempt = 0; attempt < 8; attempt++) {
                if (!isCurrent(identity)) return firstCommit.revision;
                const [latest, collected] = await Promise.all([store.read(identity), collectReadOnlySources(identity)]);
                if (!isCurrent(identity)) return firstCommit.revision;
                if (latest.status !== "valid") throw new Error(latest.error || "Committed memory could not be revalidated.");
                const current = latest.record.memory;
                const summaries = filterProjection(current, identity, collected.sources);
                const sameSummaries = JSON.stringify(summaries) === JSON.stringify(current.summaries);
                if (current.sourceFingerprint === collected.sourceFingerprint && sameSummaries) return latest.record.revision;
                const corrected = structuredClone(current);
                corrected.sourceFingerprint = collected.sourceFingerprint;
                corrected.summaries = summaries;
                try {
                    const saved = await store.write(identity, corrected, latest.record.revision);
                    if (!isCurrent(identity)) return saved.revision;
                } catch (error) {
                    if (error?.code === "revision-conflict") continue;
                    throw error;
                }
            }
            throw new Error("Conversation sources kept changing during summary rebuilding; the last committed record was retained for lifecycle reconciliation.");
        });
    }
    async function forceGenerateMemories() {
        if (!runtime || typeof runtime.forceGenerate !== "function") {
            throw new Error("Manual generation is not available on this host.");
        }
        if (busy) throw new Error("Another Conversation Memory operation is already in progress.");
        busy = true;
        const epoch = ++operationEpoch;
        try {
            publish({ ...state, busy: true, notice: "Starting manual memory generation…" });
            const result = await runtime.forceGenerate("manual");
            if (!isCurrent(identityNow())) return { status: "stale-chat" };
            const identity = identityNow();
            if (!identity.valid) throw new Error(identity.error || "Chat identity unavailable.");
            // Publish the enqueued state immediately so the UI shows Queued
            // without waiting for the first asynchronous status poll.
            if (result.status === "queued") {
                publish({ ...state, busy: false, notice: "Memory generation queued. Check the generation status above for progress.",
                    execution: { state: "queued", progress: null, error: null } });
            } else if (result.status === "deduplicated") {
                // A stale terminal state from a previous attempt must not block
                // refreshExecutionStatus from observing the live in-progress job.
                const execution = TERMINAL_EXECUTION_STATES.has(state.execution.state)
                    ? { state: "idle", progress: null, error: null, diagnostic: null }
                    : state.execution;
                publish({ ...state, busy: false, notice: "A memory generation is already in progress for this conversation.",
                    execution });
            }
            await refreshExecutionStatus(identity);
            // If the refreshed status is already terminal, preserve the cleared
            // notice instead of re-publishing the in-progress banner.
            const refreshedTerminal = TERMINAL_EXECUTION_STATES.has(state.execution.state);
            const notice = refreshedTerminal ? "" :
                result.status === "queued"
                    ? "Memory generation queued. Check the generation status above for progress."
                    : result.status === "deduplicated"
                    ? "A memory generation is already in progress for this conversation."
                    : "Memory generation request completed: " + result.status;
            publish({ ...state, busy: false, notice, execution: state.execution });
            startStatusPolling(identity);
            return result;
        } catch (error) {
            if (state.status === "ready" && state.identity?.valid && isCurrent(state.identity)) {
                publish({ ...state, busy: false, error: error?.message || String(error), notice: "" });
            }
            throw error;
        } finally {
            busy = false;
            if (state.status === "ready") render(state);
        }
    }
    function setAutomaticGeneration(enabled) {
        if (typeof onAutomaticGenerationChange !== "function") return;
        onAutomaticGenerationChange(enabled === true);
    }
    // Called by the host whenever the user selects or clears the Memory profile
    // (including while a load() is in flight). Re-synchronizes profileSupported
    // immediately and re-renders Generate Memories availability without waiting
    // for load() or a chat reload. The selectionEpoch guard in load() ensures a
    // stale in-flight load cannot restore the old profile state afterward.
    function onProfileSelectionChanged() {
        selectionEpoch++;
        publish({ ...state, profileSupported: profileSupportedNow() });
    }
    function bind(root) {
        let currentFilter = "all";
        const openByDefault = new Set(["unresolved_thread", "promise", "event"]);
        render = next => {
            const content = root.querySelector("#fl-memory-content");
            if (content) content.innerHTML = renderConversationMemoryMarkup({ ...next, busy, currentFilter });
            root.querySelectorAll("[data-memory-action], [data-memory-text], [data-memory-kind], [data-memory-toggle], [data-memory-filter]").forEach(control => {
                if (control.dataset.memoryAction === "generate-memories") {
                    // Keep Generate Memories disabled when there is no selectable Memory profile,
                    // instead of unconditionally re-enabling it whenever the chat is ready.
                    control.disabled = busy || next.status !== "ready" || !next.profileSupported;
                } else if (control.dataset.memoryFilter) {
                    control.disabled = busy || next.status !== "ready";
                    control.classList.toggle("fl-memory-filter-active", control.dataset.memoryFilter === currentFilter);
                } else {
                    control.disabled = busy || next.status !== "ready";
                }
            });
            const toggle = root.querySelector("[data-memory-toggle=\"automatic-generation\"]");
            if (toggle) toggle.disabled = busy || next.status !== "ready";
        };
        root.addEventListener("click", async event => {
            const chip = event.target.closest?.("[data-memory-filter]");
            if (chip) {
                currentFilter = chip.dataset.memoryFilter;
                render(state);
                return;
            }
            const button = event.target.closest?.("[data-memory-action]");
            if (!button) return;
            const action = button.dataset.memoryAction, id = button.dataset.claimId;
            try {
                if (action === "generate-memories" || action === "regenerate-summaries") {
                    await forceGenerateMemories();
                } else if (action === "save") {
                    const text = root.querySelector('[data-memory-text="' + CSS.escape(id) + '"]')?.value;
                    const kind = root.querySelector('[data-memory-kind="' + CSS.escape(id) + '"]')?.value;
                    await editClaim(id, text, kind);
                } else if (action === "delete") {
                    if (globalThis.confirm("Delete this memory entry from current memory and update summaries? This does not create a permanent erasure tombstone.")) await deleteClaim(id);
                } else if (action === "erase") {
                    if (globalThis.confirm("PERMANENTLY ERASE this memory entry? The persistent erasure ledger will be updated and extension-managed backups scrubbed. This cannot be undone by restore.")) await eraseClaim(id, true);
                } else if (action === "rebuild") await rebuildSummaries();
            } catch (error) {
                if (state.status === "ready" && state.identity?.valid && isCurrent(state.identity)) publish({ ...state, busy: false, error: error?.message || String(error), notice: "" });
            }
        });
        root.addEventListener("change", event => {
            const toggle = event.target.closest?.("[data-memory-toggle]");
            if (!toggle || toggle.dataset.memoryToggle !== "automatic-generation") return;
            try { setAutomaticGeneration(toggle.checked === true); } catch { /* toggle change must not break the UI */ }
        });
    }
    return Object.freeze({
        bind, load, editClaim, deleteClaim, eraseClaim, rebuildSummaries, forceGenerateMemories,
        setAutomaticGeneration, getState: () => state, onProfileSelectionChanged,
        onChatChange: () => { refreshEpoch++; operationEpoch++; void load(); }
    });
}

export function mountConversationMemoryUI(options) {
    const controller = createConversationMemoryController(options);
    controller.bind(options.root);
    const context = options.getContext(), events = context.eventSource, types = context.event_types || context.eventTypes || {};
    for (const name of ["CHAT_CHANGED", "GROUP_CHAT_CHANGED", "CHAT_CREATED", "CHAT_LOADED"]) {
        try { events?.on?.(types[name] || name, controller.onChatChange); } catch { /* host event APIs vary */ }
    }
    void controller.load();
    return controller;
}
