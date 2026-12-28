const KNOWN_TYPES = new Set(["rule", "character", "intimacy", "location", "faction", "item", "lore", "secret", "monster", "starts", "event"]);

const asId = value => value === null || value === undefined ? "" : String(value);
const asText = value => typeof value === "string" ? value : "";

function triggerValues(value) {
    if (typeof value === "string") return [value];
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
        if (typeof item === "string") return [item];
        if (item && typeof item === "object") {
            return [item.value, item.trigger, item.text].filter(v => typeof v === "string");
        }
        return [];
    });
}

function dateTokens(piece) {
    const values = [piece.title, piece.description, piece.content, ...triggerValues(piece.triggers)];
    return values.flatMap(value => (asText(value).match(/\b\d{4}-\d{2}-\d{2}\b/g) || []));
}

function isSpoilerGated(piece) {
    return piece.type === "event" || /^news\s*:/i.test(asText(piece.title));
}

function dateEligible(piece, state) {
    if (!isSpoilerGated(piece)) return { ok: true, reason: null };
    const dates = dateTokens(piece).sort();
    if (!dates.length) return { ok: true, reason: null };
    const storyDate = asText(state.currentStoryDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(storyDate)) {
        return { ok: false, reason: "blocked: currentStoryDate is unset or invalid for dated spoiler content" };
    }
    const future = dates.find(date => date > storyDate);
    if (future) return { ok: false, reason: `blocked: future-dated spoiler (${future} > ${storyDate})` };
    return { ok: true, reason: `date eligible on ${storyDate}` };
}

function phraseMatch(text, phrase) {
    const haystack = String(text || "").toLocaleLowerCase();
    const needle = String(phrase || "").toLocaleLowerCase();
    if (!needle) return false;
    let index = haystack.indexOf(needle);
    while (index !== -1) {
        const before = index > 0 ? haystack[index - 1] : "";
        const after = haystack[index + needle.length] || "";
        const word = char => !!char && /[\p{L}\p{N}\-’']/u.test(char);
        if (!word(before) && !word(after)) return true;
        index = haystack.indexOf(needle, index + 1);
    }
    return false;
}

function exactTriggerMatch(message, trigger) {
    if (!trigger.length) return false;
    // Do not trim: leading/trailing whitespace is part of boundary-trigger semantics.
    const haystack = String(message || "").toLocaleLowerCase();
    const needle = String(trigger).toLocaleLowerCase();
    if (/^\\d/u.test(needle)) {
        // Numeric-leading triggers must not match inside a larger number (2 Sep != 12 Sep).
        let index = haystack.indexOf(needle);
        while (index !== -1) {
            const before = index > 0 ? haystack[index - 1] : "";
            if (!before || !/\\d/u.test(before)) return true;
            index = haystack.indexOf(needle, index + 1);
        }
        return false;
    }
    return haystack.includes(needle);
}

export function extractStoryDate(message, config) {
    if (!config || typeof config.pattern !== "string" || !config.pattern) return null;
    try {
        const match = String(message || "").match(new RegExp(config.pattern, config.flags || ""));
        if (!match) return null;
        const group = Number.isInteger(config.group) && config.group >= 0 ? config.group : 1;
        const value = match[group] ?? (group === 1 ? match[0] : null);
        return typeof value === "string" && /^\\d{4}-\\d{2}-\\d{2}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}

function evaluatePiece(piece, message, state, mode) {
    const id = asId(piece.id);
    if (!id) return { ok: false, reason: "blocked: lore piece has no stable id" };
    if ((state.stateOverlay?.disabledIds || []).map(asId).includes(id)) {
        return { ok: false, reason: "blocked by per-chat stateOverlay.disabledIds" };
    }
    if (piece.hidden === true && !(state.discoveredIds || []).map(asId).includes(id)) {
        return { ok: false, reason: "blocked: hidden until discovered/unlocked in this chat" };
    }
    const date = dateEligible(piece, state);
    if (!date.ok) return date;

    const activeVariants = state.stateOverlay?.activeVariantIds;
    if (piece.type === "intimacy" && Array.isArray(activeVariants) && !activeVariants.map(asId).includes(id)) {
        return { ok: false, reason: "blocked: intimacy variant not selected in stateOverlay.activeVariantIds" };
    }

    if (mode === "linked") return { ok: true, reason: "linked record; passed spoiler/state gates" };
    if (piece.pinned === true) return { ok: true, reason: "pinned; passed spoiler/state gates" };
    if (mode === "full-scenario") return { ok: true, reason: "Full-Scenario; passed spoiler/state gates" };

    const triggers = triggerValues(piece.triggers);
    const dateTrigger = triggers.find(t => /^\d{4}-\d{2}-\d{2}$/.test(t));
    if (dateTrigger && state.currentStoryDate >= dateTrigger) {
        return { ok: true, reason: `date trigger reached: ${dateTrigger}` };
    }
    const hit = triggers.find(trigger => exactTriggerMatch(message, trigger));
    if (hit !== undefined) return { ok: true, reason: `exact trigger match: ${JSON.stringify(hit)}` };
    return { ok: false, reason: piece.smartActivation === false
        ? "no strict keyword/date trigger matched (semantic retrieval disabled)"
        : "no deterministic trigger matched (semantic retrieval is not part of Thin-Slice MVP)" };
}

export function createInitialState(chatId = "") {
    return {
        schemaVersion: 1,
        chatId: asId(chatId),
        currentStoryDate: "",
        discoveredIds: [],
        stateOverlay: { disabledIds: [], activeVariantIds: [], values: {} }
    };
}

export function evaluateScenario(source, message, state, options = {}) {
    const pieces = Array.isArray(source?.lorePieces) ? source.lorePieces : [];
    const mode = options.mode === "full-scenario" ? "full-scenario" : "full-match";
    const byId = new Map(pieces.map(piece => [asId(piece.id), piece]));
    const activated = new Map();
    const trace = [];

    for (const piece of pieces) {
        const result = evaluatePiece(piece, message, state, mode);
        trace.push({ id: asId(piece.id), title: asText(piece.title), activated: result.ok, reason: result.reason, via: "direct" });
        if (result.ok) activated.set(asId(piece.id), piece);
    }

    // Expand links breadth-first. Each linked record is rechecked for spoiler and state locks.
    const queue = [...activated.values()];
    const expanded = new Set(activated.keys());
    while (queue.length) {
        const parent = queue.shift();
        for (const rawId of Array.isArray(parent.linkedPieces) ? parent.linkedPieces : []) {
            const id = asId(rawId && typeof rawId === "object" ? rawId.id : rawId);
            if (!id || expanded.has(id)) continue;
            expanded.add(id);
            const linked = byId.get(id);
            if (!linked) {
                trace.push({ id, title: "", activated: false, reason: "linkedPieces target not found", via: asId(parent.id) });
                continue;
            }
            const gate = evaluatePiece(linked, "", state, "linked");
            // Linked records are pulled by relation, not by their own trigger; all spoiler/state gates still apply.
            if (gate.ok) {
                activated.set(id, linked);
                queue.push(linked);
                trace.push({ id, title: asText(linked.title), activated: true, reason: "linked from an active piece; spoiler/state gates passed", via: asId(parent.id) });
            } else {
                trace.push({ id, title: asText(linked.title), activated: false, reason: gate.reason, via: asId(parent.id) });
            }
        }
    }

    return {
        activated: [...activated.values()],
        trace,
        counts: { total: pieces.length, activated: activated.size, blocked: trace.filter(item => !item.activated).length },
        mode
    };
}

export function matchCharacterIdentity(message, bridge) {
    const text = String(message || "").toLocaleLowerCase();
    const matches = [];
    for (const character of bridge || []) {
        const candidates = [character.fullTitle, ...(character.aliases || [])].filter(Boolean);
        const matchedBy = candidates.find(candidate => phraseMatch(text, candidate));
        if (matchedBy) matches.push({ sourceId: character.sourceId, fullTitle: character.fullTitle, matchedBy });
    }
    return matches.length === 1
        ? { status: "matched", character: matches[0] }
        : matches.length > 1
            ? { status: "ambiguous", matches }
            : { status: "unmatched", matches: [] };
}

export function characterBridge(source, adapterConfig = source?.functionLabConfig) {
    const chars = (source?.lorePieces || []).filter(piece => piece.type === "character");
    const overrides = adapterConfig?.dialogueTagOverrides && typeof adapterConfig.dialogueTagOverrides === "object"
        ? adapterConfig.dialogueTagOverrides : {};
    const firstNames = new Map();
    for (const piece of chars) {
        const first = asText(piece.title).trim().split(/\s+/)[0]?.toLocaleLowerCase();
        if (first) firstNames.set(first, [...(firstNames.get(first) || []), asId(piece.id)]);
    }
    return chars.map(piece => {
        const title = asText(piece.title).trim();
        const firstName = title.split(/\s+/)[0] || "";
        return {
            sourceId: asId(piece.id),
            fullTitle: title,
            dialogueTag: typeof overrides[asId(piece.id)] === "string"
                ? overrides[asId(piece.id)]
                : (firstName ? `[${firstName}]` : ""),
            triggers: piece.triggers ?? [],
            avatarURL: piece.avatarURL ?? null,
            aliases: Array.isArray(piece.aliases) ? piece.aliases.filter(v => typeof v === "string") : [],
            firstNameCollision: firstName ? (firstNames.get(firstName.toLocaleLowerCase()) || []).length > 1 : false
        };
    });
}

export { KNOWN_TYPES, triggerValues, dateEligible, exactTriggerMatch };
