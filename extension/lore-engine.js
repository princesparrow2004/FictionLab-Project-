import { buildNormalizedSearchIndex, computeSourceFingerprint, isValidNormalizedSearchIndex } from "./runtime-contract.js";
const KNOWN_TYPES = new Set(["rule", "character", "intimacy", "location", "faction", "item", "lore", "secret", "monster", "starts", "event"]);
const MONTHS = new Map([
    ["jan",1],["january",1],["feb",2],["february",2],["mar",3],["march",3],["apr",4],["april",4],
    ["may",5],["jun",6],["june",6],["jul",7],["july",7],["aug",8],["august",8],
    ["sep",9],["sept",9],["september",9],["oct",10],["october",10],["nov",11],["november",11],["dec",12],["december",12]
]);
const asId = value => value === null || value === undefined ? "" : String(value);
const asText = value => typeof value === "string" ? value : "";

function triggerValues(value) {
    if (typeof value === "string") return [value];
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
        if (typeof item === "string") return [item];
        if (item && typeof item === "object") return [item.value, item.trigger, item.text].filter(v => typeof v === "string");
        return [];
    });
}

function validIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
        ? { year, month, day, iso: value } : null;
}

function iso(year, month, day) {
    const value = `${String(year).padStart(4,"0")}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
    return validIsoDate(value);
}

function monthRange(year, month) {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { kind: "month", start: iso(year, month, 1), end: iso(year, month, lastDay), label: `${year}-${String(month).padStart(2,"0")}` };
}

function stripDatePunctuation(value) {
    return String(value ?? "").trim().replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "").trim();
}

export function parseDateTrigger(value, storyYear = null) {
    const text = stripDatePunctuation(value);
    const fullIso = validIsoDate(text);
    if (fullIso) return { kind: "day", start: fullIso, end: fullIso, label: text };
    const ordinalSafeText = text.replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, "$1");
    const dateText = ordinalSafeText;
    let match = dateText.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
    if (match) {
        const month = MONTHS.get(match[2].toLowerCase());
        const date = month ? iso(Number(match[3]), month, Number(match[1])) : null;
        return date ? { kind: "day", start: date, end: date, label: text } : null;
    }
    match = dateText.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s*(\d{4})?$/);
    if (match && MONTHS.has(match[1].toLowerCase()) && (match[3] || storyYear)) {
        const date = iso(Number(match[3] || storyYear), MONTHS.get(match[1].toLowerCase()), Number(match[2]));
        return date ? { kind: "day", start: date, end: date, label: text } : null;
    }
    match = dateText.match(/^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?$/);
    if (match && MONTHS.has(match[2].toLowerCase()) && (match[3] || storyYear)) {
        const date = iso(Number(match[3] || storyYear), MONTHS.get(match[2].toLowerCase()), Number(match[1]));
        return date ? { kind: "day", start: date, end: date, label: text } : null;
    }
    match = dateText.match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (match && MONTHS.has(match[1].toLowerCase())) return monthRange(Number(match[2]), MONTHS.get(match[1].toLowerCase()));
    return null;
}

function isDateLikeTrigger(value) {
    const text = stripDatePunctuation(value);
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) return true;
    const hasOrdinalWithoutYear = /\b\d{1,2}(?:st|nd|rd|th)\b/i.test(text) && !/\b\d{4}\b/.test(text);
    if (hasOrdinalWithoutYear) return false;
    if (parseDateTrigger(text, 2000)) return true;
    const tokens = text.match(/[A-Za-z]+|\d+/g) || [];
    const hasKnownMonth = tokens.some(token => MONTHS.has(token.toLowerCase()));
    const hasYear = tokens.some(token => /^\d{4}$/.test(token));
    const hasDay = tokens.some(token => /^\d{1,2}$/.test(token));
    return hasKnownMonth && (hasYear || hasDay);
}

function dateGate(piece, state, dateGatingActive, options = {}) {
    const triggerMap = options.dateTriggerMap && typeof options.dateTriggerMap === "object" ? options.dateTriggerMap : {};
    const candidates = triggerValues(piece.triggers).filter(value => isDateLikeTrigger(value) || Object.hasOwn(triggerMap, value));
    if (!dateGatingActive || candidates.length === 0) {
        return { ok: true, hasDateTriggers: false, reason: dateGatingActive ? null : "date gating off: no currentStoryDate or date extractor configured; plain trigger matching applies" };
    }
    const story = validIsoDate(state.currentStoryDate);
    if (!story) return { ok: false, hasDateTriggers: true, reason: "blocked: story date could not be parsed while date gating is active" };
    const parsed = candidates.map(value => parseDateTrigger(triggerMap[value] ?? value, story.year));
    if (parsed.some(value => !value)) return { ok: false, hasDateTriggers: true, reason: "blocked: malformed date-like trigger could not be parsed by the configured calendar adapter" };
    const ordered = parsed.sort((a,b) => a.start.iso.localeCompare(b.start.iso));
    const earliest = ordered[0].start.iso;
    if (story.iso < earliest) return { ok: false, future: true, earliest, hasDateTriggers: true, reason: `blocked: story date is before earliest trigger date (${earliest})` };
    const current = ordered.find(item => story.iso >= item.start.iso && story.iso <= item.end.iso);
    if (current) return { ok: true, hasDateTriggers: true, reason: `date trigger active: ${current.label} on ${story.iso}`, dateMatched: true };
    const latest = ordered.reduce((max, item) => item.end.iso > max ? item.end.iso : max, ordered[0].end.iso);
    if (story.iso > latest) return { ok: true, hasDateTriggers: true, pastDated: true, earliest, latest, dateMatched: false, reason: "date trigger windows have passed; deterministic non-date triggers may still match" };
    return { ok: true, hasDateTriggers: true, gap: true, earliest, latest, dateMatched: false, reason: "story date falls between date trigger windows" };
}


function eventDateGate(piece, state, dateGatingActive, options = {}) {
    const triggerMap = options.dateTriggerMap && typeof options.dateTriggerMap === "object" ? options.dateTriggerMap : {};
    const values = triggerValues(piece.triggers);
    const dateCandidates = values.filter(value => isDateLikeTrigger(value) || Object.hasOwn(triggerMap, value));
    const nonDateTriggers = values.filter(value => !isDateLikeTrigger(value) && !Object.hasOwn(triggerMap, value));
    const title = asText(piece.title).trim().replace(/^(?:news|event)\s*:\s*/i, "").trim();
    const story = validIsoDate(state.currentStoryDate);
    if (!story) return { ok: false, hasDateTriggers: true, nonDateTriggers, reason: "blocked: News/Event date validation requires a valid story date" };
    let parsed = [];
    if (dateCandidates.length) {
        parsed = dateCandidates.map(value => parseDateTrigger(triggerMap[value] ?? value, story.year));
        if (parsed.some(value => !value)) return { ok: false, hasDateTriggers: true, nonDateTriggers, reason: "blocked: malformed date-like event trigger" };
    } else {
        const titleDate = parseDateTrigger(title, story.year);
        if (!titleDate) return { ok: false, hasDateTriggers: true, nonDateTriggers, reason: "blocked: News/Event record has no valid date trigger or dated title" };
        parsed = [titleDate];
    }
    const earliest = parsed.reduce((min, item) => item.start.iso < min ? item.start.iso : min, parsed[0].start.iso);
    const latest = parsed.reduce((max, item) => item.end.iso > max ? item.end.iso : max, parsed[0].end.iso);
    if (parsed.some(item => story.iso >= item.start.iso && story.iso <= item.end.iso)) {
        return { ok: true, hasDateTriggers: true, dateMatched: true, nonDateTriggers, reason: "event date window active" };
    }
    if (story.iso < earliest) return { ok: false, future: true, earliest, latest, hasDateTriggers: true, nonDateTriggers, reason: `blocked: story date is before earliest event date (${earliest})` };
    if (story.iso > latest) return { ok: true, pastDated: true, earliest, latest, hasDateTriggers: true, nonDateTriggers, reason: "event date windows have passed" };
    return { ok: true, gap: true, earliest, latest, hasDateTriggers: true, nonDateTriggers, reason: "story date falls between event date windows" };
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
    if (typeof trigger !== "string" || !trigger.length) return false;
    if (phraseMatch(message, trigger)) return true;
    const haystack = String(message || "").toLocaleLowerCase();
    const raw = trigger.toLocaleLowerCase();
    if (/^\d/u.test(raw)) {
        let index = haystack.indexOf(raw);
        while (index !== -1) {
            const before = index > 0 ? haystack[index - 1] : "";
            const after = haystack[index + raw.length] || "";
            if ((!before || !/\d/u.test(before)) && (!after || !/\d/u.test(after))) return true;
            index = haystack.indexOf(raw, index + 1);
        }
        return false;
    }
    const leadingSpace = /^\s/u.test(raw);
    const trailingSpace = /\s$/u.test(raw);
    const needle = raw.trim();
    if (!needle) return false;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const variants = [{ stem: escaped, endings: "(?:s|es|d|ed|ing|er|ers|'s|’s)?" }];
    // Stems produced by dropping a terminal e or doubling a final consonant
    // are valid only when followed by an inflection that requires that stem.
    if (/e$/u.test(needle)) variants.push({ stem: escaped.slice(0, -1), endings: "(?:ed|ing|er|ers)" });
    if (/[b-df-hj-np-tv-z]y$/u.test(needle)) {
        // Consonant + y plurals and past tense require the complete -ies/-ied ending.
        variants.push({ stem: escaped.slice(0, -1), endings: "(?:ies|ied)" });
    }
    if (/[aeiou]([b-df-hj-np-tv-z])$/u.test(needle)) {
        const last = needle.at(-1);
        variants.push({ stem: escaped.slice(0, -1) + last + last, endings: "(?:ed|ing|er|ers)" });
    }
    const prefix = leadingSpace ? "(?<=\\s)" : "(?<![\\p{L}\\p{N}_])";
    const alternatives = [...new Map(variants.map(item => [item.stem, item])).values()]
        .map(item => "(?:" + item.stem + ")" + item.endings + "(?![\\p{L}\\p{N}_])");
    const lastWord = needle.split(/\s+/u).at(-1).replace(/[\p{P}\p{S}]+$/gu, "");
    if (!trailingSpace && [...lastWord].length >= 5) {
        // Creator stems may intentionally be incomplete. Permit any word
        // continuation after the complete trigger while retaining all normal
        // inflection and boundary checks above.
        alternatives.push(escaped + "[\\p{L}\\p{N}_]*");
    }
    const suffix = trailingSpace ? "(?=\\s)" : "";
    return new RegExp(prefix + "(?:" + alternatives.join("|") + ")" + suffix, "iu").test(haystack);
}

export function extractStoryDate(message, config) {
    if (!config || typeof config.pattern !== "string" || !config.pattern) return null;
    try {
        const flags = String(config.flags || "").replace(/[gy]/g, "");
        const match = String(message || "").match(new RegExp(config.pattern, flags));
        if (!match) return null;
        const group = Number.isInteger(config.group) && config.group >= 0 ? config.group : 1;
        const selected = match[group] ?? match[0];
        const normalized = typeof config.normalize === "object" && config.normalize
            ? config.normalize[String(selected)] ?? selected : selected;
        const parsed = parseDateTrigger(normalized);
        return parsed?.start?.iso || null;
    } catch {
        return null;
    }
}

export function extractLatestStoryDate(messages, config) {
    if (!config) return null;
    for (const message of [...(messages || [])].reverse()) {
        const value = extractStoryDate(message?.mes ?? message?.content ?? "", config);
        if (value) return value;
    }
    return null;
}

function parseFullHeaderDate(value) {
    const text = String(value || "").trim();
    const candidates = [
        /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?,?\s+\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4}\b/i,
        /\b\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4}\b/i,
        /\b[A-Za-z]+\s+\d{1,2},\s*\d{4}\b/i,
        /\b\d{4}-\d{2}-\d{2}\b/
    ];
    for (const candidate of candidates) {
        const flags = candidate.flags.includes("g") ? candidate.flags : candidate.flags + "g";
        const pattern = new RegExp(candidate.source, flags);
        for (const match of text.matchAll(pattern)) {
            const normalized = match[0].replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?,?\s+/i, "");
            const parsed = parseDateTrigger(normalized);
            if (parsed?.kind === "day") return parsed.start.iso;
        }
    }
    return null;
}

function isBarePipeHeaderDate(segment) {
    let text = String(segment || "").trim();
    text = text.replace(/^([*_])([\s\S]*)\1$/, "$2").replace(/^\*\*([\s\S]*)\*\*$/, "$1").replace(/^__([\s\S]*)__$/, "$1");
    const normalized = text.replace(/^📅\s*/, "").replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day)?,?\s+/i, "");
    if (/^date\s*[*_]*\s*:\s*/i.test(normalized)) return !!parseFullHeaderDate(normalized.replace(/^date\s*[*_]*\s*:\s*/i, ""));
    const dateOnly = /^(?:\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\s+\d{4}|[A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?,?\s*\d{4}|\d{4}-\d{2}-\d{2})(?:,\s*\d{2}:\d{2}(?::\d{2})?)?[.!]?$/i;
    return dateOnly.test(normalized);
}

export function extractAutoHeaderStoryDate(messages) {
    for (let index = (messages?.length || 0) - 1; index >= 0; index--) {
        const message = messages[index];
        if (!message || message.is_user === true || message.is_system === true) continue;
        const text = String(message.mes ?? message.content ?? "");
        const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 3);
        for (const line of lines) {
            const marked = line.includes("📅");
            const labeled = /^(?:📅\s*)?[*_]*date\s*[*_]*\s*:/i.test(line);
            const pipe = line.includes("|");
            if (!marked && !labeled && !pipe) continue;
            if (pipe && !marked && !labeled && !isBarePipeHeaderDate(line.split("|", 1)[0])) continue;
            const date = parseFullHeaderDate(line);
            if (date) return date;
        }
    }
    return null;
}

export function resolveStoryDateForEvaluation(messages, state = {}, dateExtractor = null) {
    const stored = String(state.currentStoryDate || "");
    let source = state.currentStoryDateSource || "";
    if (stored && !source) source = dateExtractor ? "regex" : "manual";
    if (source === "manual" && stored) {
        const manualDate = validIsoDate(stored);
        return manualDate ? { date: manualDate.iso, source: "manual" } : { date: "", source: "manual-invalid" };
    }
    if (dateExtractor) {
        const date = extractLatestStoryDate(messages, dateExtractor);
        return { date: date || "", source: date ? "regex" : "" };
    }
    const date = extractAutoHeaderStoryDate(messages);
    return { date: date || "", source: date ? "auto-header" : "" };
}

function scanMessages(message, options) {
    if (Array.isArray(message)) {
        const depth = Math.max(1, Math.floor(Number(options.scanDepth) || 12));
        const start = Math.max(0, message.length - depth);
        return message.slice(start).map((item, offset) => ({ item, index: start + offset }))
            .filter(({ item, index }) => {
                if (item?.is_system === true) return false;
                if (index === 0 && item && typeof item === "object" && item.is_user !== true && options.scanGreetingForTriggers !== true) return false;
                return true;
            })
            .map(({ item, index }) => ({ text: String(item?.mes ?? item?.content ?? ""), index, isUser: item?.is_user === true }))
            .filter(item => item.text.length > 0);
    }
    return [{ text: String(message || ""), index: 0, isUser: true }];
}

function cleanedTitleCandidates(piece) {
    let title = asText(piece?.title).trim().replace(/^(?:event|news|secret|rule|location|faction|item|lore|monster|starts)\s*:\s*/i, "").trim();
    const values = [];
    if ([...title.replace(/\s/g, "")].length >= 3) values.push(title);
    const withoutArticle = title.replace(/^(?:the|a|an)\s+/i, "").trim();
    if (withoutArticle !== title && [...withoutArticle.replace(/\s/g, "")].length >= 3) values.push(withoutArticle);
    return [...new Set(values)];
}
function titleTriggerHit(piece, messages) {
    for (const candidate of cleanedTitleCandidates(piece)) {
        const match = messages.find(message => exactTriggerMatch(message.text, candidate));
        if (match) return { trigger: candidate, messageIndex: match.index };
    }
    return null;
}

const SCORE_BANDS = Object.freeze(["pinned","date","trigger","cleaned-title","linked","descriptive","full-scenario","semantic"]);
const SCORE_PRIORITY = new Map(SCORE_BANDS.map((tag,index)=>[tag,index]));
const clampScore = (min,max,value) => Math.max(min,Math.min(max,Math.round(value)));
function normalizedWeight(piece) {
    return typeof piece?.weight === "number" && Number.isFinite(piece.weight)
        ? Math.max(-100,Math.min(100,Math.round(piece.weight))) : 0;
}
function scoreForBand(tag, piece, units = 1, parentScore = null) {
    const w = normalizedWeight(piece);
    switch (tag) {
        case "pinned": return clampScore(1000,1199,1100+Math.round(w*0.99));
        case "date":
        case "trigger": return clampScore(700,899,750+Math.min(40,(Math.max(1,units)-1)*15)+Math.round(w*0.99));
        case "cleaned-title": return clampScore(550,699,600+Math.min(20,(Math.max(1,units)-1)*10)+Math.round(w*0.49));
        case "linked": {
            const nominal=clampScore(400,499,450+Math.round(w*0.49));
            return Number.isFinite(parentScore) ? Math.min(nominal,parentScore-1) : nominal;
        }
        case "descriptive": return clampScore(200,399,250+Math.min(45,(Math.max(1,units)-1)*15)+Math.round(w*0.49));
        case "full-scenario": return clampScore(100,199,150+Math.round(w*0.49));
        default: return 0;
    }
}
export function scoreSemanticMatch(similarity) {
    return typeof similarity === "number" && Number.isFinite(similarity) && similarity >= 0 && similarity <= 1
        ? 50+Math.round(similarity*49) : null;
}
function canonicalizePaths(paths) {
    const byTag=new Map();
    for (const path of paths || []) {
        if (!path || !SCORE_PRIORITY.has(path.tag)) continue;
        const group=byTag.get(path.tag) || [];
        if (path.reason && !group.some(item=>item.reason===path.reason)) group.push(path);
        else if (!group.length) group.push(path);
        byTag.set(path.tag,group);
    }
    const tags=[...byTag.keys()].sort((a,b)=>SCORE_PRIORITY.get(a)-SCORE_PRIORITY.get(b));
    return {
        matchedBy:tags,
        reasons:tags.flatMap(tag=>byTag.get(tag).map(item=>item.reason).filter(Boolean)),
        orderedPaths:tags.flatMap(tag=>byTag.get(tag))
    };
}
function bestPath(paths) {
    return canonicalizePaths(paths).orderedPaths[0] || null;
}
function scorePrimaryPaths(piece, paths) {
    if (paths.some(path=>path.tag==="pinned")) return scoreForBand("pinned",piece);
    const dateCount=paths.filter(path=>path.tag==="date").length;
    const triggerCount=new Set(paths.filter(path=>path.tag==="trigger").map(path=>path.trigger)).size;
    if (dateCount || triggerCount) return scoreForBand("trigger",piece,Math.max(1,dateCount+triggerCount));
    const titleCount=new Set(paths.filter(path=>path.tag==="cleaned-title").map(path=>path.trigger)).size;
    if (titleCount) return scoreForBand("cleaned-title",piece,titleCount);
    if (paths.some(path=>path.tag==="linked")) return scoreForBand("linked",piece);
    if (paths.some(path=>path.tag==="descriptive")) return scoreForBand("descriptive",piece,Math.max(1,Math.max(1,...paths.filter(path=>path.tag==="descriptive").map(path=>path.strength||1))));
    if (paths.some(path=>path.tag==="full-scenario")) return scoreForBand("full-scenario",piece);
    return 0;
}
function scoredClone(piece, paths, score) {
    const canonical=canonicalizePaths(paths);
    return {...piece,score,matchedBy:canonical.matchedBy,reasons:canonical.reasons};
}


function evaluateEligibilityGates(piece, state, options, dateGatingActive) {
    const id = asId(piece?.id);
    if (!id) return { ok:false, reason:"blocked: lore piece has no stable id" };
    if ((state.stateOverlay?.disabledIds || []).map(asId).includes(id)) return { ok:false, reason:"blocked by per-chat stateOverlay.disabledIds" };
    const typeFilters = Array.isArray(options.typeFilters) ? options.typeFilters : null;
    if (typeFilters && !typeFilters.includes(piece.type)) return { ok:false, reason:"blocked by explicit type filter (" + piece.type + ")" };
    const activeVariants = state.stateOverlay?.activeVariantIds;
    const variantSelectionEnabled = state.stateOverlay?.variantSelectionEnabled === true || (Array.isArray(activeVariants) && activeVariants.length > 0);
    if (piece.type === "intimacy" && variantSelectionEnabled && !activeVariants?.map(asId).includes(id)) return { ok:false, reason:"blocked: intimacy variant not selected in explicit stateOverlay" };
    const hiddenUndiscovered = piece.hidden === true && !(state.discoveredIds || []).map(asId).includes(id);
    const isEvent = String(piece.type || "").toLowerCase() === "event" || /^news\s*:/i.test(String(piece.title || "").trim());
    const date = isEvent ? eventDateGate(piece,state,dateGatingActive,options) : dateGate(piece,state,dateGatingActive,options);
    const future = date.future === true;
    const pastDated = date.pastDated === true || (!hiddenUndiscovered && !isEvent && dateGatingActive && date.ok && date.hasDateTriggers && !date.dateMatched && !future);
    const gap = date.gap === true;
    return { ok:date.ok || (future && options.futureLoreMode !== "blocked"), isEvent, date, future, pastDated, gap, hiddenUndiscovered, reason:date.reason || "" };
}

function evaluatePiece(piece, messages, state, mode, options, dateGatingActive) {
    const gate = evaluateEligibilityGates(piece,state,options,dateGatingActive);
    if (!gate.ok) return {...(gate.date || {}),ok:false,reason:gate.reason || gate.date?.reason || "blocked by eligibility gates",paths:[]};
    const {isEvent,date,future,pastDated,gap,hiddenUndiscovered} = gate;
    const futureLoreMode = options.futureLoreMode === "blocked" ? "blocked" : "concealed";
    const triggers=triggerValues(piece.triggers);
    const nonDateTriggers=dateGatingActive
        ? (isEvent ? (date.nonDateTriggers || []) : triggers.filter(trigger=>!isDateLikeTrigger(trigger) && !Object.hasOwn(options.dateTriggerMap || {},trigger)))
        : triggers;
    const triggerHits=[];
    for (const trigger of nonDateTriggers) {
        const match=messages.find(message=>exactTriggerMatch(message.text,trigger));
        if (match && !triggerHits.some(item=>item.trigger===trigger)) triggerHits.push({trigger,messageIndex:match.index});
    }
    const titleHits=[];
    for (const candidate of cleanedTitleCandidates(piece)) {
        const match=messages.find(message=>exactTriggerMatch(message.text,candidate));
        if (match) titleHits.push({trigger:candidate,messageIndex:match.index});
    }
    const paths=[];
    if (date.dateMatched) paths.push({tag:"date",reason:date.reason || "story date matched",activationSource:{type:"date",trigger:date.reason}});
    const hasDirectMatch = triggerHits.length > 0 || titleHits.length > 0;
    if (hiddenUndiscovered) {
        if (date.dateMatched) {
            for (const hit of triggerHits) paths.push({tag:"trigger",trigger:hit.trigger,reason:"exact trigger match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
            for (const hit of titleHits) paths.push({tag:"cleaned-title",trigger:hit.trigger,reason:"cleaned title match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
            return {ok:true,reason:canonicalizePaths(paths).reasons.join("; "),activationSource:bestPath(paths)?.activationSource || null,paths};
        }
        if (pastDated) {
            if (!hasDirectMatch || mode === "linked") return {ok:false,reason:date.reason || "past hidden lore requires a direct non-date trigger or title match",paths:[]};
            for (const hit of triggerHits) paths.push({tag:"trigger",trigger:hit.trigger,reason:"exact trigger match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
            for (const hit of titleHits) paths.push({tag:"cleaned-title",trigger:hit.trigger,reason:"cleaned title match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
            return {ok:true,reason:canonicalizePaths(paths).reasons.join("; "),activationSource:bestPath(paths)?.activationSource || null,paths};
        }
        const canConceal = hasDirectMatch || mode === "linked";
        if (!canConceal || futureLoreMode === "blocked") return {ok:false,reason:date.reason || "blocked: hidden until discovered; no permitted reveal path",paths:[]};
        for (const hit of triggerHits) paths.push({tag:"trigger",trigger:hit.trigger,reason:"exact trigger match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
        for (const hit of titleHits) paths.push({tag:"cleaned-title",trigger:hit.trigger,reason:"cleaned title match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
        if (mode === "linked") paths.push({tag:"linked",reason:"linked from active primary entry"});
        return {ok:true,concealed:true,reason:"undiscovered hidden lore retained as concealed consistency context; do not reveal it unless the story uncovers it",paths};
    }
    for (const hit of triggerHits) paths.push({tag:"trigger",trigger:hit.trigger,reason:(dateGatingActive ? "" : "date gating off; ")+"exact trigger match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
    for (const hit of titleHits) paths.push({tag:"cleaned-title",trigger:hit.trigger,reason:"cleaned title match: "+JSON.stringify(hit.trigger),activationSource:{type:"trigger",trigger:hit.trigger,messageIndex:hit.messageIndex}});
    if (isEvent && future) {
        if (futureLoreMode==="blocked") return {...date,paths:[]};
        if (mode==="linked") return {ok:true,concealed:true,reason:"linked from primary active entry; future event retained as concealed consistency context",paths:[{tag:"linked",reason:"linked from primary active entry; future event retained as concealed consistency context"}]};
        if (!triggerHits.length && !titleHits.length) return {...date,paths:[]};
        return {ok:true,concealed:true,reason:"future event retained as concealed consistency context",paths};
    }
    if (future) {
        if (mode==="linked" && futureLoreMode==="concealed") return {ok:true,concealed:true,reason:"linked from active entry; retained as concealed consistency context",paths:[{tag:"linked",reason:"linked from active entry; retained as concealed consistency context"}]};
        if (futureLoreMode==="blocked") return date;
        if (!triggerHits.length && !titleHits.length) return {ok:false,reason:date.reason || "future lore requires a deterministic trigger",paths:[]};
        return {ok:true,concealed:true,reason:"direct trigger matched; future lore retained as concealed consistency context",paths};
    }
    if (pastDated && !triggerHits.length && !titleHits.length && mode!=="linked") return {ok:false,reason:date.reason || "date window passed; no title or non-date trigger matched",paths:[]};
    if (mode==="linked") return {ok:true,reason:"linked record; passed date/state/type gates",paths:[{tag:"linked",reason:"linked record; passed date/state/type gates"}]};
    if (piece.pinned===true && !pastDated) paths.push({tag:"pinned",reason:"pinned; passed date/state/type gates",activationSource:{type:"pinned"}});
    if (mode==="full-scenario" && !pastDated) paths.push({tag:"full-scenario",reason:"Full-Scenario; passed date/state/type gates",activationSource:{type:"full-scenario"}});
    if (!paths.length) {
        const base=date.reason || "";
        return {ok:false,reason:base ? base+"; no deterministic trigger matched" : (piece.smartActivation===false ? "no strict keyword/date trigger matched (semantic retrieval disabled)" : "no deterministic trigger matched (semantic retrieval is not part of Thin-Slice MVP)"),paths:[]};
    }
    const canonical=canonicalizePaths(paths);
    const selected=bestPath(paths);
    return {ok:true,reason:canonical.reasons.join("; "),activationSource:selected?.activationSource || null,paths};
}

export function createInitialState(chatId = "") {
    return { schemaVersion: 1, chatId: asId(chatId), currentStoryDate: "", discoveredIds: [],
        stateOverlay: { disabledIds: [], activeVariantIds: [], variantSelectionEnabled: false, values: {} } };
}

const sourceIndexCache = new WeakMap();
const globalIndexLru = new Map();
const GLOBAL_INDEX_CACHE_LIMIT = 32;

function deepFreezeIndex(value, seen = new WeakSet()) {
    if (!value || typeof value !== "object" || seen.has(value)) return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) deepFreezeIndex(value[key], seen);
    return Object.freeze(value);
}

function resolveEvaluationIndex(source, options) {
    let sourceEntries = sourceIndexCache.get(source);
    const trustedImages = Array.isArray(options.resolvedImages) ? options.resolvedImages
        : Array.isArray(source?.resolvedImages) ? source.resolvedImages
        : sourceEntries?.values().next().value?.resolvedImages || [];
    const fingerprint = computeSourceFingerprint(source, trustedImages);
    if (options.index !== undefined && isValidNormalizedSearchIndex(options.index, source, trustedImages)) {
        const index = deepFreezeIndex(options.index);
        sourceEntries ||= new Map(); sourceIndexCache.set(source, sourceEntries); sourceEntries.set(fingerprint, index);
        globalIndexLru.delete(fingerprint); globalIndexLru.set(fingerprint, index);
        while (globalIndexLru.size > GLOBAL_INDEX_CACHE_LIMIT) globalIndexLru.delete(globalIndexLru.keys().next().value);
        return { index, trustedImages, fingerprint };
    }
    const cached = sourceEntries?.get(fingerprint);
    if (cached && isValidNormalizedSearchIndex(cached, source, trustedImages)) {
        globalIndexLru.delete(fingerprint); globalIndexLru.set(fingerprint, cached);
        return { index: cached, trustedImages, fingerprint };
    }
    const globalHit = globalIndexLru.get(fingerprint);
    if (globalHit && isValidNormalizedSearchIndex(globalHit, source, trustedImages)) {
        globalIndexLru.delete(fingerprint); globalIndexLru.set(fingerprint, globalHit);
        sourceEntries ||= new Map(); sourceIndexCache.set(source, sourceEntries); sourceEntries.set(fingerprint, globalHit);
        return { index: globalHit, trustedImages, fingerprint };
    }
    const index = deepFreezeIndex(buildNormalizedSearchIndex(source, null, null, trustedImages));
    sourceEntries ||= new Map(); sourceIndexCache.set(source, sourceEntries); sourceEntries.set(fingerprint, index);
    globalIndexLru.delete(fingerprint); globalIndexLru.set(fingerprint, index);
    while (globalIndexLru.size > GLOBAL_INDEX_CACHE_LIMIT) globalIndexLru.delete(globalIndexLru.keys().next().value);
    return { index, trustedImages, fingerprint };
}


const DESCRIPTIVE_STOP_WORDS = new Set([
    "a","an","the","with","and","or","of","in","on","at","to","for","is","are","was","were","has","have","had",
    "worn","wearing","very","quite","rather","somewhat","person","student","character"
]);

function normalizeDescriptiveTokens(value) {
    return String(value ?? "").normalize("NFKC").toLowerCase()
        .replace(/[-\s]+haired\b/gu, " hair").replace(/[-\s]+eyed\b/gu, " eye").replace(/[-\s]+skinned\b/gu, " skin")
        .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/u).filter(Boolean)
        .map(token => token === "gray" ? "grey" : token === "eyes" ? "eye" : token === "hairs" || token === "haired" ? "hair" : token === "eyed" ? "eye" : token === "skinned" ? "skin" : token)
        .filter(token => !DESCRIPTIVE_STOP_WORDS.has(token));
}

function descriptiveClauses(value) {
    return String(value ?? "").normalize("NFKC").split(/[.!?;:,\n]+|\s+(?:who|that|while)\s+/iu)
        .map(clause => normalizeDescriptiveTokens(clause)).filter(tokens => tokens.length);
}

function isDescriptorHeading(line) {
    const text = String(line || "");
    const markdown = text.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/u);
    const decorated = text.match(/^\s*[『\[【〔<]\s*([^\]』】〕>]+?)\s*[』\]】〕>]\s*$/u);
    const heading = markdown?.[1] ?? decorated?.[1];
    return heading !== undefined ? { title: heading, physical: /\b(?:appearance|looks|physical)\b/iu.test(heading) } : null;
}

function extractPhysicalDescriptor(piece) {
    const lines = typeof piece?.content === "string" ? piece.content.split(/\r?\n/u) : [];
    const sections = [];
    let collecting = false;
    let current = [];
    for (const line of lines) {
        const heading = isDescriptorHeading(line);
        if (heading) {
            if (collecting && current.length) sections.push(current.join("\n"));
            collecting = heading.physical;
            current = [];
        } else if (collecting) current.push(line);
    }
    if (collecting && current.length) sections.push(current.join("\n"));
    const combined = sections.join("\n").trim();
    if (combined) return combined;
    return typeof piece?.description === "string" ? piece.description : "";
}

function descriptivePairs(value) {
    const pairs = new Set();
    for (const tokens of descriptiveClauses(value)) {
        for (let i = 0; i + 1 < tokens.length; i++) {
            if (tokens[i] !== tokens[i + 1]) pairs.add([tokens[i], tokens[i + 1]].sort().join(" "));
        }
    }
    return pairs;
}

function descriptivePairOccurrences(value, excludedTokens) {
    return descriptiveClauses(value).map(tokens => {
        const occurrences = [];
        for (let i = 0; i + 1 < tokens.length; i++) {
            if (tokens[i] === tokens[i + 1]) continue;
            const key = [tokens[i], tokens[i + 1]].sort().join(" ");
            if (key.split(" ").some(word => excludedTokens.has(word))) continue;
            occurrences.push({ key, start: i, end: i + 1 });
        }
        return occurrences;
    });
}

function descriptiveCandidateEligible(piece, state, options, dateGatingActive, primaryActivated, activated, concealed) {
    const id = asId(piece?.id);
    if (!id || String(piece.type || "").toLowerCase() !== "character" || piece.smartActivation === false || piece.pinned === true) return false;
    if (primaryActivated.has(id) || activated.has(id) || concealed.has(id)) return false;
    if ((state.stateOverlay?.disabledIds || []).map(asId).includes(id)) return false;
    if (Array.isArray(options.typeFilters) && !options.typeFilters.includes(piece.type)) return false;
    const activeVariants = state.stateOverlay?.activeVariantIds;
    const variantSelectionEnabled = state.stateOverlay?.variantSelectionEnabled === true || (Array.isArray(activeVariants) && activeVariants.length > 0);
    if (piece.type === "intimacy" && variantSelectionEnabled && !activeVariants?.map(asId).includes(id)) return false;
    if (piece.hidden === true && !(state.discoveredIds || []).map(asId).includes(id)) return false;
    const isEvent = String(piece.type || "").toLowerCase() === "event" || /^news\s*:/i.test(String(piece.title || "").trim());
    const date = isEvent ? eventDateGate(piece, state, dateGatingActive, options) : dateGate(piece, state, dateGatingActive, options);
    const future = date.future === true;
    const pastDated = isEvent ? date.pastDated === true : dateGatingActive && date.ok && date.hasDateTriggers && !date.dateMatched && !future;
    return date.ok && !future && !pastDated;
}


function runDescriptiveCharacterMatching(pieces,messages,state,options,dateGatingActive,primaryActivated,activated,concealed,trace,traceById,sourceIndexById,pathsById) {
    const excludedTokens=new Set();
    for (const piece of pieces) for (const token of normalizeDescriptiveTokens(piece?.title)) excludedTokens.add(token);
    const eligible=pieces.filter(piece=>descriptiveCandidateEligible(piece,state,options,dateGatingActive,primaryActivated,activated,concealed))
        .map(piece=>({piece,pairs:descriptivePairs(extractPhysicalDescriptor(piece)),tokens:new Set(normalizeDescriptiveTokens(extractPhysicalDescriptor(piece)))}));
    const eligibleCount=eligible.length;
    if (!eligibleCount) return;
    const phraseCardFreq=new Map(),tokenCardFreq=new Map();
    for (const candidate of eligible) {
        for (const phrase of candidate.pairs) phraseCardFreq.set(phrase,(phraseCardFreq.get(phrase)||0)+1);
        for (const token of candidate.tokens) tokenCardFreq.set(token,(tokenCardFreq.get(token)||0)+1);
    }
    const userMessages = messages.filter(message => message.isUser === true);
    if (!userMessages.length) return;
    const matchedCandidates = new Map();
    for (const userMessage of userMessages) {
        const userClauses=descriptivePairOccurrences(userMessage.text,excludedTokens);
        const strengths=[];
        for (const candidate of eligible) {
            const qualifying=new Set();
            for (const occurrences of userClauses) {
                const matches=occurrences.filter(item=>candidate.pairs.has(item.key));
                for (const match of matches) {
                    const words=match.key.split(" ");
                    const pathA=(phraseCardFreq.get(match.key)||0)<=2 && (eligibleCount>3 || words.some(word=>(tokenCardFreq.get(word)||0)<=2));
                    if (pathA) qualifying.add(match.key);
                }
                for (let i=0;i<matches.length;i++) for (let j=i+1;j<matches.length;j++) {
                    const left=matches[i],right=matches[j];
                    if (left.key!==right.key && (left.end<right.start || right.end<left.start)) { qualifying.add(left.key); qualifying.add(right.key); }
                }
            }
            if (qualifying.size) strengths.push({candidate,strength:qualifying.size});
        }
        const maxStrength=strengths.reduce((max,item)=>Math.max(max,item.strength),0);
        if (!maxStrength) continue;
        const highest=strengths.filter(item=>item.strength===maxStrength);
        if (highest.length>2) continue;
        for (const item of highest) {
            const id=asId(item.candidate.piece.id);
            const previous=matchedCandidates.get(id);
            if (!previous || item.strength>previous.strength) matchedCandidates.set(id,item);
        }
    }
    for (const {candidate,strength} of matchedCandidates.values()) {
        const piece=candidate.piece,id=asId(piece.id);
        const path={tag:"descriptive",strength,reason:"descriptive character match: "+strength+" distinct qualifying physical phrase(s)",activationSource:{type:"descriptive",strength}};
        const paths=[...(pathsById.get(id)||[]),path];
        pathsById.set(id,paths);
        const canonical=canonicalizePaths(paths);
        const score=scorePrimaryPaths(piece,paths);
        activated.set(id,scoredClone(piece,paths,score));
        const row=traceById.get(id)||{id,title:asText(piece.title)};
        Object.assign(row,{activated:true,concealed:false,status:"fired",reason:canonical.reasons.join("; "),via:"descriptive",activationSource:bestPath(paths)?.activationSource || null,
            score,matchedBy:canonical.matchedBy,reasons:canonical.reasons});
        if (!traceById.has(id)) { trace.push(row); traceById.set(id,row); }
    }
}


export function evaluateScenario(source,message,state,options={}) {
    const pieces=Array.isArray(source?.lorePieces)?source.lorePieces:[];
    const resolvedIndex = source && typeof source==="object" ? resolveEvaluationIndex(source,options).index : null;
    const mode=options.mode==="full-scenario"?"full-scenario":"full-match";
    const messages=scanMessages(message,options);
    const resolvedDate=options.resolveStoryDate===false?{date:state?.currentStoryDate||"",source:state?.currentStoryDateSource||""}:resolveStoryDateForEvaluation(Array.isArray(message)?message:[],state||{},options.dateExtractor||null);
    const evaluationState={...(state||createInitialState()),currentStoryDate:resolvedDate.date,currentStoryDateSource:resolvedDate.source};
    const dateGatingActive=!!validIsoDate(evaluationState.currentStoryDate);
    const byId=new Map(pieces.map(piece=>[asId(piece.id),piece]));
    const sourceIndexById=new Map(pieces.map((piece,index)=>[asId(piece.id),index]));
    const activated=new Map(),concealed=new Map(),trace=[],traceById=new Map(),pathsById=new Map();
    for (const piece of [...pieces].sort((a,b)=>Number(b.pinned===true)-Number(a.pinned===true))) {
        const id=asId(piece.id),result=evaluatePiece(piece,messages,evaluationState,mode,options,dateGatingActive);
        const paths=result.paths||[];
        pathsById.set(id,paths);
        const canonical=canonicalizePaths(paths);
        const score=result.ok?scorePrimaryPaths(piece,paths):0;
        const selected=bestPath(paths);
        const row={id,title:asText(piece.title),activated:result.ok,concealed:result.concealed===true,status:result.concealed?"concealed":(result.ok?"fired":"skip"),
            reason:result.reason,via:"direct",activationSource:selected?.activationSource||result.activationSource||null,
            score,matchedBy:canonical.matchedBy,reasons:canonical.reasons};
        trace.push(row);traceById.set(id,row);
        if(result.ok) (result.concealed?concealed:activated).set(id,scoredClone(piece,paths,score));
    }

    // Freeze primary non-concealed activations and their finalized scores before any secondary path.
    const primaryParents=[...activated.entries()].map(([id,piece])=>({id,piece,score:piece.score,sourceIndex:sourceIndexById.get(id)??Number.MAX_SAFE_INTEGER}));
    const relationships=new Map();
    for(const parent of primaryParents) {
        for(const rawId of Array.isArray(parent.piece.linkedPieces)?parent.piece.linkedPieces:[]) {
            const childId=asId(rawId&&typeof rawId==="object"?rawId.id:rawId);
            if(!childId||!byId.has(childId)) continue;
            const parents=relationships.get(childId)||[];
            if(!parents.some(item=>item.id===parent.id)) parents.push(parent);
            relationships.set(childId,parents);
        }
    }
    const linkedChildIds=new Set(relationships.keys());
    const eligibleParentsByChild=new Map();
    for(const parent of primaryParents) for(const rawId of Array.isArray(parent.piece.linkedPieces)?parent.piece.linkedPieces:[]) {
        const childId=asId(rawId&&typeof rawId==="object"?rawId.id:rawId);
        if(!childId||!byId.has(childId)) continue;
        const parents=eligibleParentsByChild.get(childId)||[];
        if(!parents.some(item=>item.id===parent.id)) parents.push(parent);
        eligibleParentsByChild.set(childId,parents);
    }
    for(const [childId,parents] of eligibleParentsByChild) {
        if(!parents.length) continue;
        const linked=byId.get(childId);
        const gate=evaluatePiece(linked,[],evaluationState,"linked",options,dateGatingActive);
        if(!gate.ok) continue;
        const winningParent=[...parents].sort((a,b)=>b.score-a.score||a.sourceIndex-b.sourceIndex)[0];
        const effectiveParentScore=Math.max(...parents.map(parent=>parent.score));
        const linkedPath={tag:"linked",reason:gate.reason||"linked record; passed date/state/type gates",
            activationSource:{type:"linked",parentId:asId(winningParent.id),parentTitle:asText(winningParent.piece.title)}};
        const existingPaths=pathsById.get(childId)||[];
        const mergedPaths=[...existingPaths,linkedPath];
        pathsById.set(childId,mergedPaths);
        const canonical=canonicalizePaths(mergedPaths);
        const existingActivated=activated.has(childId);
        const existingConcealed=concealed.has(childId);
        if(existingActivated||existingConcealed) {
            const existing=existingActivated?activated.get(childId):concealed.get(childId);
            const score=existing.score;
            const cloned=scoredClone(linked,mergedPaths,score);
            (existingActivated?activated:concealed).set(childId,cloned);
            const row=traceById.get(childId);
            if(row) Object.assign(row,{score,matchedBy:canonical.matchedBy,reasons:canonical.reasons});
            continue;
        }
        const score=scoreForBand("linked",linked,1,effectiveParentScore);
        const cloned=scoredClone(linked,mergedPaths,score);
        (gate.concealed?concealed:activated).set(childId,cloned);
        const row=traceById.get(childId)||{id:childId,title:asText(linked.title)};
        Object.assign(row,{activated:true,concealed:gate.concealed===true,status:gate.concealed?"concealed":"fired",
            reason:canonical.reasons.join("; "),via:asId(winningParent.id),
            activationSource:{type:"linked",parentId:asId(winningParent.id),parentTitle:asText(winningParent.piece.title)},
            score,matchedBy:canonical.matchedBy,reasons:canonical.reasons});
        if(!traceById.has(childId)){trace.push(row);traceById.set(childId,row);}
    }

    const primaryActivated=new Set(activated.keys());
    runDescriptiveCharacterMatching(pieces,messages,evaluationState,options,dateGatingActive,primaryActivated,activated,concealed,trace,traceById,sourceIndexById,pathsById);
    for(const row of trace) {
        if(!Array.isArray(row.matchedBy)) row.matchedBy=[];
        if(!Array.isArray(row.reasons)) row.reasons=[];
        if(!Number.isInteger(row.score)) row.score=0;
    }
    const sortRecords=records=>records.sort((a,b)=>b.score-a.score||(sourceIndexById.get(asId(a.id))??Number.MAX_SAFE_INTEGER)-(sourceIndexById.get(asId(b.id))??Number.MAX_SAFE_INTEGER));
    const activatedRecords=sortRecords([...activated.values()]);
    const concealedRecords=sortRecords([...concealed.values()]);
    const publicResult = {activated:activatedRecords,concealed:concealedRecords,trace,
        counts:{total:pieces.length,activated:activated.size,concealed:concealed.size,blocked:trace.filter(item=>!item.activated&&byId.has(item.id)).length},
        mode,futureLoreMode:options.futureLoreMode==="blocked"?"blocked":"concealed",dateGatingActive,currentStoryDate:resolvedDate.date,currentStoryDateSource:resolvedDate.source};
    Object.defineProperty(publicResult, RESOLVED_INDEX_SYMBOL, {value:resolvedIndex, enumerable:false});
    return publicResult;
}


const RESOLVED_INDEX_SYMBOL = Symbol("resolvedIndex");
export function getResolvedEvaluationIndex(result) {
    return result?.[RESOLVED_INDEX_SYMBOL] || null;
}
function semanticCandidateList(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object" && Array.isArray(value.candidates)) return value.candidates;
    return [];
}
export async function evaluateScenarioAsync(source, message, state, options = {}) {
    const evaluationSource = source && typeof source === "object" ? source : {lorePieces:[]};
    const baseline = evaluateScenario(evaluationSource,message,state,options);
    const index = baseline[RESOLVED_INDEX_SYMBOL] || resolveEvaluationIndex(evaluationSource,options).index;
    const candidates = [...semanticCandidateList(options.semanticCandidates)];
    if (typeof options.semanticProvider === "function") {
        try {
            const provided = await options.semanticProvider({source,message,state,index});
            candidates.push(...semanticCandidateList(provided));
        } catch {
            // Optional semantic retrieval must never compromise deterministic evaluation.
        }
    }
    const pieces = Array.isArray(evaluationSource.lorePieces) ? evaluationSource.lorePieces : [];
    const piecesById = new Map(pieces.map(piece=>[asId(piece?.id).trim(),piece]));
    const similarities = new Map();
    for (const candidate of candidates) {
        if (!candidate || typeof candidate !== "object") continue;
        const id = asId(candidate.id).trim(), similarity = candidate.similarity;
        if (!id || !Number.isFinite(similarity) || similarity < 0 || similarity > 1 || !piecesById.has(id)) continue;
        if (!similarities.has(id) || similarity > similarities.get(id)) similarities.set(id,similarity);
    }
    const gateState = {...(state || createInitialState()),currentStoryDate:baseline.currentStoryDate,currentStoryDateSource:baseline.currentStoryDateSource};
    const activatedById = new Map(baseline.activated.map(piece=>[asId(piece.id).trim(),piece]));
    const concealedById = new Map(baseline.concealed.map(piece=>[asId(piece.id).trim(),piece]));
    const traceById = new Map(baseline.trace.map(row=>[asId(row.id).trim(),row]));
    const semanticPath = {tag:"semantic",reason:"semantic similarity match",activationSource:{type:"semantic"}};
    for (const [id,similarity] of similarities) {
        const piece = piecesById.get(id);
        if (!piece || piece.smartActivation === false || piece.pinned === true) continue;
        const gate = evaluateEligibilityGates(piece,gateState,options,baseline.dateGatingActive);
        const existing = activatedById.get(id) || concealedById.get(id);
        const hiddenUndiscovered = piece.hidden === true && !(gateState.discoveredIds || []).map(asId).includes(id);
        if (!gate.ok || gate.pastDated || (gate.future && !concealedById.has(id))
            || (hiddenUndiscovered && !existing)) continue;
        const existingPaths = existing && Array.isArray(existing.matchedBy)
            ? existing.matchedBy.map((tag,index)=>({tag,reason:existing.reasons?.[index] || tag})) : [];
        const paths = [...existingPaths,semanticPath];
        const canonical = canonicalizePaths(paths);
        if (existing) {
            const existingTrace = traceById.get(id);
            const clone = {...existing,...(existing.activationSource === undefined && existingTrace?.activationSource ? {activationSource:existingTrace.activationSource} : {}),
                matchedBy:canonical.matchedBy,reasons:canonical.reasons};
            if (concealedById.has(id)) concealedById.set(id,clone);
            else activatedById.set(id,clone);
            const row = traceById.get(id);
            if (row) Object.assign(row,{matchedBy:canonical.matchedBy,reasons:canonical.reasons});
            continue;
        }
        const score = scoreSemanticMatch(similarity);
        if (score === null) continue;
        const clone = {...piece,score,matchedBy:["semantic"],reasons:[semanticPath.reason],activationSource:semanticPath.activationSource};
        activatedById.set(id,clone);
        const row = traceById.get(id) || {id,title:asText(piece.title)};
        Object.assign(row,{activated:true,concealed:false,status:"fired",reason:semanticPath.reason,via:"semantic",
            activationSource:semanticPath.activationSource,score,matchedBy:["semantic"],reasons:[semanticPath.reason]});
        if (!traceById.has(id)) { baseline.trace.push(row); traceById.set(id,row); }
    }
    const sourceIndex = new Map(pieces.map((piece,index)=>[asId(piece.id).trim(),Number.isFinite(piece.sourceIndex)?piece.sourceIndex:index]));
    const sort = records => records.sort((a,b)=>b.score-a.score
        || (sourceIndex.get(asId(a.id).trim()) ?? Number.MAX_SAFE_INTEGER)-(sourceIndex.get(asId(b.id).trim()) ?? Number.MAX_SAFE_INTEGER));
    baseline.activated = sort([...activatedById.values()]);
    baseline.concealed = sort([...concealedById.values()]);
    baseline.counts = {...baseline.counts,activated:baseline.activated.length,concealed:baseline.concealed.length,blocked:baseline.trace.filter(row=>!row.activated).length};
    return baseline;
}

export function matchCharacterIdentity(message, bridge) {
    const text = String(message || "").toLocaleLowerCase();
    const matches = [];
    for (const character of bridge || []) {
        const candidates = [character.fullTitle, ...(character.aliases || [])].filter(Boolean);
        const matchedBy = candidates.find(candidate => phraseMatch(text, candidate));
        if (matchedBy) matches.push({ sourceId: character.sourceId, fullTitle: character.fullTitle, matchedBy });
    }
    return matches.length === 1 ? { status: "matched", character: matches[0] }
        : matches.length > 1 ? { status: "ambiguous", matches } : { status: "unmatched", matches: [] };
}

export function characterBridge(source, adapterConfig = {}) {
    const chars = (source?.lorePieces || []).filter(piece => piece.type === "character");
    const overrides = adapterConfig?.dialogueTagOverrides && typeof adapterConfig.dialogueTagOverrides === "object" ? adapterConfig.dialogueTagOverrides : {};
    const firstNames = new Map();
    for (const piece of chars) {
        const first = asText(piece.title).trim().split(/\s+/)[0]?.toLocaleLowerCase();
        if (first) firstNames.set(first, [...(firstNames.get(first) || []), asId(piece.id)]);
    }
    return chars.map(piece => {
        const title = asText(piece.title).trim();
        const firstName = title.split(/\s+/)[0] || "";
        return { sourceId: asId(piece.id), fullTitle: title,
            dialogueTag: typeof overrides[asId(piece.id)] === "string" ? overrides[asId(piece.id)] : (firstName ? `[${firstName}]` : ""),
            triggers: piece.triggers ?? [], avatarURL: piece.avatarURL ?? null,
            aliases: Array.isArray(piece.aliases) ? piece.aliases.filter(v => typeof v === "string") : [],
            firstNameCollision: firstName ? (firstNames.get(firstName.toLocaleLowerCase()) || []).length > 1 : false };
    });
}

export { KNOWN_TYPES, triggerValues, exactTriggerMatch, isDateLikeTrigger };
