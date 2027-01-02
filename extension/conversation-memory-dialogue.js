import { sha256Hex } from "./runtime-contract.js";
import { parseDialogueAttributions, attributionIdentityAllowsCallback } from "./conversation-memory-attribution.js";

export const DIALOGUE_ARCHIVE_SCHEMA_VERSION = 1;
export const DIALOGUE_CLASSIFIER_VERSION = 2;
export const DIALOGUE_TIERS = Object.freeze(["critical", "high", "contextual", "routine"]);
export const DIALOGUE_LIMITS = Object.freeze({ maxExcerptLength: 4000, maxCandidates: 2000, maxArchiveEntries: 500, maxHistory: 12 });
const KEYS = ["scopeKind", "scopeId", "chatId", "branchId"];
const rules = {
    promise: /\b(?:(?:i promise(?: you)?|i swear(?: to you)?)\s+(?:(?:that)\s+)?(?:(?:i|we)\s+)?(?:will|won't|will not|must|to)\s+(?:protect|return|keep|tell|reveal|hide|destroy|burn|expose|leave|never|remember|deliver|testify|confess|admit)\b|i promise\s*[🗝️🔑])/i,
    confession: /\b(?:i (?:did|have) (?:kill|murder|steal|betray|poison|frame|sabotage|lie to|hide|cover up)|i (?:killed|murdered|stole|betrayed|poisoned|framed|sabotaged|lied to|hid|covered up)|i (?:confess|admit)(?: that)? i (?:killed|murdered|stole|betrayed|poisoned|framed|sabotaged|lied to|hid|covered up))\b/i,
    threat: /\b(?:i(?:'ll| will) (?:kill|hurt|destroy|burn|expose|ruin) (?:you|him|her|them|your (?:life|reputation|career|family))|you(?:'ll| will) regret (?:this|that|it)|do (?:this|that) or else)\b/i,
    refusal: /\b(?:i (?:will not|won't|refuse to) (?:sign|go through with|agree to|marry|consent|hand over|authorize|testify|participate in)|i do not consent|you do not have my consent|i consent to (?:the operation|the procedure|this marriage|the agreement))\b/i,
    instruction: /\b(?:get out now|run now|call the police|destroy (?:the|that|this) (?:evidence|file|letter)|lock (?:the|that) door)\b/i,
    secret: /\b(?:don't tell (?:anyone|them|him|her)|do not tell (?:anyone|them|him|her)|keep this between us|keep it secret|our secret)\b/i,
    correction: /\b(?:that's not true|that is not true|you were wrong|i was wrong|i lied earlier|i need to correct|actually,? (?:i|we|they))\b/i,
    relationship: /\b(?:i love you|i trust you|i forgive you|i can't trust you|we are (?:over|done)|i'm leaving you)\b/i,
    code: /\b(?:the code word is|our passphrase is|the password is|when i say .{1,50},? (?:you|we) (?:will|must))\b/i,
    callback: /\b(?:what you said (?:earlier|before)|your exact words|you promised me|remember when you said|that phrase you used)\b/i,
    context: /\b(?:we need to decide|i disagree|this changes everything|i don't believe you|i no longer trust|we have a problem|what happens if)\b/i
};
const reported = /\b(?:you said|she said|he said|they said|according to|the words were)\b/i;
const hypothetical = /\b(?:if i were|what if|suppose|imagine|hypothetically|would have|could have|might have)\b/i;
const casual = /\b(?:kill time|you killed it|that killed me|i swear (?:it's|it was) (?:funny|good))\b/i;
const routine = /^\s*(?:hello|hi|hey|good morning|good evening|okay|ok|sure|thanks|thank you|bye|yes|no|right|hmm|uh|um)[.!?\s]*$/i;
const credentialPatterns = [
    /\b(?:sk[-_](?:live|test)[-_][A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{24,})\b/i,
    /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/i, /\bAKIA[A-Z0-9]{16}\b/,
    /\bAIza[0-9A-Za-z_-]{30,}\b/, /\bglpat-[A-Za-z0-9_-]{20,}\b/i,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/i, /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/=]{20,}/i,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:@/]+:[^\s@/]+@/i,
    /\b(?:client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9+\/_=-]{16,}/i,
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i
];
function containsCredential(value) { return credentialPatterns.some(pattern => pattern.test(value)); }

function sameIdentity(a, b) { return Boolean(a && b && KEYS.every(key => a[key] === b[key])); }
function isUtf16Boundary(value, offset) {
    if (offset <= 0 || offset >= value.length) return true;
    const before = value.charCodeAt(offset - 1), after = value.charCodeAt(offset);
    return !(before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF);
}
function hasUnpairedSurrogate(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
            const next = value.charCodeAt(++i);
            if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
        } else if (code >= 0xDC00 && code <= 0xDFFF) return true;
    }
    return false;
}
function sameSourceSnapshot(a, b) {
    return Boolean(a && b && a.messageId === b.messageId && a.sourceHash === b.sourceHash &&
        a.sourceOrdinal === b.sourceOrdinal && a.chatId === b.chatId && a.branchId === b.branchId &&
        a.text === b.text);
}
function resolveCanonicalContext(identity, source, contextSources, canonicalSources) {
    if (!Array.isArray(contextSources)) return { valid: false, items: [] };
    if (!contextSources.length) return { valid: true, items: [] };
    // The canonical snapshot may be the whole current transcript; only the
    // selected context window is bounded.
    if (contextSources.length > 6 || !Array.isArray(canonicalSources)) {
        return { valid: false, items: [] };
    }
    const byId = new Map(), ordinals = new Set();
    for (const item of canonicalSources) {
        if (!item || typeof item.messageId !== "string" || byId.has(item.messageId) ||
            item.chatId !== identity.chatId || item.branchId !== identity.branchId ||
            !Number.isSafeInteger(item.sourceOrdinal) || item.sourceOrdinal < 0 || ordinals.has(item.sourceOrdinal) ||
            typeof item.text !== "string") return { valid: false, items: [] };
        byId.set(item.messageId, item);
        ordinals.add(item.sourceOrdinal);
    }
    if (!sameSourceSnapshot(byId.get(source.messageId), source)) return { valid: false, items: [] };
    const verified = [], seen = new Set([source.messageId]);
    for (const item of contextSources) {
        const canonical = byId.get(item?.messageId);
        if (!canonical || seen.has(item.messageId) || !sameSourceSnapshot(canonical, item)) return { valid: false, items: [] };
        seen.add(item.messageId);
        verified.push(canonical);
    }
    return { valid: true, items: verified.sort((a, b) => a.sourceOrdinal - b.sourceOrdinal).slice(-6) };
}
/*
 * Candidate-specific callback linkage contract (deterministic, versioned with
 * classifier v1):
 *  1. Words are NFKC/lower-case token sequences of letters/digits with
 *     internal apostrophes. Punctuation and whitespace differences are ignored;
 *     a word never matches inside a longer word ("door" does not match
 *     "doorway").
 *  2. The candidate wording must be distinctive: at least three tokens, of
 *     which at least two distinct tokens are content words (three or more
 *     characters and not in CALLBACK_STOPWORDS). One- and two-word turns and
 *     common filler phrases recur throughout ordinary conversation and cannot
 *     identify one earlier utterance.
 *  3. The callback must be a later canonical source (higher ordinal) in the
 *     same chat and branch, contain a callback marker outside any quoted
 *     passage, the marker must not be governed by a reporting frame (see the
 *     attribution grammar below), and its sentence must not be hypothetical.
 *  4. After the marker, in the same sentence, the callback must reproduce the
 *     candidate's complete token sequence: either a quoted span whose tokens
 *     equal the candidate exactly, or the entire remainder of the sentence
 *     (after an optional "that"/"was"/"were" connector). Containing the
 *     candidate inside a longer quotation is not a link, so a callback to one
 *     candidate cannot promote a shorter or similar candidate.
 */
const CALLBACK_STOPWORDS = new Set(("a an the and or but if then so to of in on at by for with from up down out as is are " +
    "was were be been being am do does did have has had i me my mine you your yours he him his she her hers it its " +
    "we us our they them their this that these those there here what when where who why how yes no not okay ok oh " +
    "just said say says remember will would can could should shall may might must i'm you're it's that's don't " +
    "won't can't i'll you'll we'll all some any very too also now well really know think mean right like get got go " +
    "going want thing something see later soon thank thanks please sorry much good sure fine great night morning " +
    "hello bye hey").split(" "));
const CALLBACK_MARKER = /\b(?:what you said (?:earlier|before)|your exact words|you promised me|remember when you said|that phrase you used)\b/giu;
const CALLBACK_CONNECTORS = new Set(["that", "was", "were"]);
/*
 * Callback attribution grammar (deterministic; normalization is for matching
 * only and never alters stored source text). Text is read as a token stream of
 * words, clause punctuation and collapsed quoted passages. Supported reporting
 * frames:
 *   F1  SUBJECT [aux/adverb]* VERB [RECIPIENT]       "My sister told me", "The guard whispered",
 *                                                     "My sister's message said", "I was told"
 *   F2  VERB SUBJECT (inverted, no preceding subject) "said the guard", "asked my sister"
 *   F3  SPEECH-NOUN (was|were|is|are|read|reads)      "Her exact words were", "The note read"
 *   F4  "according to" NP | "in" ... "words" | hearsay adverb (reportedly, allegedly,
 *       supposedly, apparently) | "rumo(u)r has it"
 * VERB is a reporting verb in any listed inflection. A frame is DIRECT (does not
 * report someone else's speech) only when its subject is first person (I, we and
 * contractions), it is active, its verb is not inherently second-hand (quote,
 * hear) and its recipient is absent or "you"; or when it is a bare imperative
 * (say/tell/ask/...) addressed to me/us. Every other frame -- third-person,
 * common-noun, possessive, role/title, second-person, passive, inverted, unknown
 * or unparseable subject -- is REPORTED.
 * A REPORTED frame governs a callback marker when:
 *   (a) it occurs earlier in the marker's sentence (lines ending in ':', ',', ';',
 *       a dash or a word continue the sentence) and is not closed by a clause
 *       reset: ';' or a coordinating conjunction (", but", ", and", ", so", bare
 *       "but"/"yet"/"however") that follows non-empty complement material and is
 *       not followed by a complementizer (that/how/whether/if);
 *   (b) it occurs after the marker in the same sentence, outside quotations,
 *       without an intervening coordinating conjunction (trailing dialogue tag,
 *       e.g. "'...', my sister said"); checked when the link is a quoted span,
 *       because an unquoted link consumes the whole remainder;
 *   (c) the next sentence is a dialogue tag: it starts in lower case with a
 *       reporting frame in its first four words ("...? the guard asked"), or it
 *       is a bare tag clause ("My sister asked me that yesterday.").
 * A marker inside any quoted passage (straight or curly double quotes, curly
 * single quotes, paired straight single quotes; an unclosed quote runs to the
 * end of its line) is never a callback. Conservative failure: anything the
 * parser cannot classify as DIRECT is treated as REPORTED, so unparseable
 * attribution can only prevent promotion, never cause it.
 */
const REPORT_VERBS = new Set(("say says said saying tell tells told telling claim claims claimed claiming repeat repeats " +
    "repeated repeating report reports reported reporting whisper whispers whispered whispering write writes wrote " +
    "written writing ask asks asked asking insist insists insisted insisting shout shouts shouted shouting yell yells " +
    "yelled mention mentions mentioned state states stated swear swears swore sworn recall recalls recalled remind " +
    "reminds reminded mutter mutters muttered murmur murmurs murmured add adds added reply replies replied answer " +
    "answers answered explain explains explained warn warns warned testify testifies testified admit admits admitted " +
    "confirm confirms confirmed announce announces announced exclaim exclaims exclaimed hiss hissed text texts texted " +
    "message messaged").split(" "));
const SECONDHAND_VERBS = new Set(["quote", "quotes", "quoted", "quoting", "hear", "hears", "heard", "hearing"]);
const SPEECH_NOUN_VERBS = new Set(["was", "were", "is", "are", "read", "reads"]);
const SPEECH_NOUNS = new Set(("word words message messages note notes letter letters text texts reply answer response " +
    "statement testimony report quote line lines story version claim rumor rumour account voicemail email emails").split(" "));
const IMPERATIVE_VERBS = new Set(["say", "tell", "ask", "repeat", "recall", "remind", "write", "whisper", "answer", "explain"]);
const FIRST_PERSON = new Set(["i", "we", "i'd", "i've", "i'll", "i'm", "we'd", "we've", "we'll", "we're"]);
const DETERMINERS = new Set(["a", "an", "the", "my", "your", "his", "her", "its", "our", "their"]);
const PASSIVE_AUX = new Set(["was", "were", "been", "being", "is", "am", "are", "be", "get", "gets", "got", "gotten"]);
const SUBJECT_SKIP = new Set(("had has have did does do would will could should might may must once then also just already " +
    "always never even still again really actually literally first later earlier often didn't doesn't don't hasn't " +
    "haven't hadn't wouldn't won't couldn't not").split(" "));
const DIRECT_FOLLOW = new Set(("that you ya y'all it this so back aloud again too now then before earlier once already " +
    "yesterday today tonight").split(" "));
const RECIPIENTS = new Set(["me", "us", "you", "him", "her", "them"]);
const HEARSAY = new Set(["reportedly", "allegedly", "supposedly", "apparently"]);
const RESET_CONJ = new Set(["but", "and", "so", "yet", "though", "although", "however", "still", "anyway", "besides", "meanwhile", "plus"]);
const BARE_RESET_CONJ = new Set(["but", "yet", "however"]);
const COMPLEMENTIZERS = new Set(["that", "how", "whether", "if"]);
const isAdverbLy = word => word.length > 4 && word.endsWith("ly");
const callbackHypothetical = /\b(?:what if|suppose|supposing|imagine|hypothetically|pretend|if (?:you|i|we|they|he|she) (?:had|ever|were|did|said)|would you|would have|could have|might have)\b/iu;
function linkTokens(value) {
    return String(value || "").normalize("NFKC").toLowerCase().replace(/[\u2018\u2019\u02BC]/gu, "'")
        .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) || [];
}
export function isDistinctiveCallbackPhrase(value) {
    const tokens = linkTokens(value);
    const content = new Set(tokens.filter(token => [...token].length >= 3 && !CALLBACK_STOPWORDS.has(token)));
    return tokens.length >= 3 && content.size >= 2;
}
function sameTokens(a, b) { return a.length === b.length && a.every((token, index) => token === b[index]); }
/** Sentence spans; a span after a line break that follows ':', ',', ';', a dash or a word continues the previous sentence's governing context. */
function callbackSentenceSpans(text) {
    const spans = [];
    let start = 0, inQuote = false;
    for (let index = 0; index < text.length; index++) {
        const ch = text[index];
        if (ch === "\"") inQuote = !inQuote;
        else if (ch === "\u201C") inQuote = true;
        else if (ch === "\u201D") inQuote = false;
        else if (ch === "\n" || ch === "\r") {
            spans.push({ start, end: index });
            start = index + 1;
            inQuote = false;
        } else if (!inQuote && /[.!?\u2026]/u.test(ch)) {
            let end = index + 1;
            while (end < text.length && /[.!?\u2026'\u2019]/u.test(text[end])) end++;
            if (end >= text.length || /\s/u.test(text[end])) {
                spans.push({ start, end });
                start = end;
                index = end - 1;
            }
        }
    }
    spans.push({ start, end: text.length });
    for (let index = 0; index < spans.length; index++) {
        let back = spans[index].start - 1;
        while (back >= 0 && /\s/u.test(text[back])) back--;
        const soft = index > 0 && back >= 0 && /[:,;\u2014\u2013\-\p{L}\p{N}]/u.test(text[back]);
        spans[index].governStart = soft ? spans[index - 1].governStart : spans[index].start;
    }
    return spans;
}
const isWordChar = ch => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
const closesStraightSingle = (text, index) => text[index] === "'" && !isWordChar(text[index + 1]) && !/\s/u.test(text[index - 1] ?? " ");
function straightSingleHasCloser(text, from) {
    for (let index = from + 1; index < text.length && text[index] !== "\n" && text[index] !== "\r"; index++) {
        if (closesStraightSingle(text, index)) return true;
    }
    return false;
}
/** Quoted passages as [start, end) ranges; an unclosed quote runs to the end of its line. */
function quoteRanges(text) {
    const ranges = [];
    let open = -1, closer = "";
    for (let index = 0; index < text.length; index++) {
        const ch = text[index];
        if (ch === "\n" || ch === "\r") {
            if (open >= 0) ranges.push([open, index]);
            open = -1;
            continue;
        }
        if (open >= 0) {
            const closes = closer === "'" ? closesStraightSingle(text, index)
                : closer === "\u2019" ? ch === "\u2019" && !(isWordChar(text[index - 1]) && isWordChar(text[index + 1]))
                    : ch === closer;
            if (closes) {
                ranges.push([open, index + 1]);
                open = -1;
            }
            continue;
        }
        if (ch === "\"") [open, closer] = [index, "\""];
        else if (ch === "\u201C") [open, closer] = [index, "\u201D"];
        else if (ch === "\u2018") [open, closer] = [index, "\u2019"];
        else if (ch === "'" && !isWordChar(text[index - 1]) && isWordChar(text[index + 1]) && straightSingleHasCloser(text, index)) {
            [open, closer] = [index, "'"];
        }
    }
    if (open >= 0) ranges.push([open, text.length]);
    return ranges;
}
const inRanges = (ranges, offset) => ranges.some(([start, end]) => offset >= start && offset < end);
/** Words, clause punctuation and collapsed quoted passages ({t: "q"}) for text[from, to). */
function attributionTokens(text, from, to, ranges) {
    const tokens = [];
    const pushText = (start, end) => {
        const slice = text.slice(start, end).normalize("NFKC").toLowerCase().replace(/[\u2018\u2019\u02BC]/gu, "'");
        for (const match of slice.matchAll(/([\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*)|([,;:\u2014\u2013]|-+|[.!?\u2026]+)/gu)) {
            tokens.push(match[1] ? { t: "w", v: match[1] } : { t: "p", v: match[2] });
        }
    };
    let position = from;
    for (const [start, end] of ranges) {
        if (end <= from || start >= to) continue;
        if (start > position) pushText(position, start);
        tokens.push({ t: "q" });
        position = Math.max(position, end);
    }
    if (position < to) pushText(position, to);
    return tokens;
}
function quotedSpans(text) {
    const spans = [];
    const pattern = /"([^"]*)"|\u201C([^\u201D]*)\u201D|\u2018([^\u2019]*)\u2019|(?<![\p{L}\p{N}])'(.+?)'(?![\p{L}\p{N}])/gu;
    for (const match of text.matchAll(pattern)) spans.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? "");
    return spans;
}
const wordAt = (tokens, index) => tokens[index]?.t === "w" ? tokens[index].v : null;
function followIsDirect(tokens, index, imperative) {
    const word = wordAt(tokens, index);
    if (word === null) return true;
    if (DIRECT_FOLLOW.has(word) || isAdverbLy(word) || (imperative && (word === "me" || word === "us"))) return true;
    if (word === "to") {
        const next = wordAt(tokens, index + 1);
        return next === "you" || (imperative && (next === "me" || next === "us"));
    }
    return false;
}
/** Reporting frame starting at word token `index`, or null. See the attribution grammar above. */
function frameAt(tokens, index) {
    const word = wordAt(tokens, index);
    if (!word) return null;
    if (HEARSAY.has(word)) return { reported: true, inverted: false, headEnd: index };
    if (word === "according" && wordAt(tokens, index + 1) === "to") {
        let end = index + 1;
        while (tokens[end + 1]?.t === "w") end++;
        return { reported: true, inverted: false, headEnd: end };
    }
    if ((word === "rumor" || word === "rumour") && wordAt(tokens, index + 1) === "has" && wordAt(tokens, index + 2) === "it") {
        return { reported: true, inverted: false, headEnd: index + 2 };
    }
    if (word === "in") {
        for (let k = index + 1; k <= index + 5 && tokens[k]?.t === "w"; k++) {
            if (tokens[k].v === "words" || tokens[k].v === "word") return { reported: true, inverted: false, headEnd: k };
        }
        return null;
    }
    const general = REPORT_VERBS.has(word) || SECONDHAND_VERBS.has(word);
    if (!general && !SPEECH_NOUN_VERBS.has(word)) return null;
    const prev = wordAt(tokens, index - 1);
    if (prev && (DETERMINERS.has(prev) || prev.endsWith("'s"))) return null;
    let subjectIndex = prev === "to" ? index - 3 : index - 1, passive = false;
    while (subjectIndex >= 0 && tokens[subjectIndex].t === "w" && (SUBJECT_SKIP.has(tokens[subjectIndex].v) ||
        isAdverbLy(tokens[subjectIndex].v) || PASSIVE_AUX.has(tokens[subjectIndex].v))) {
        if (PASSIVE_AUX.has(tokens[subjectIndex].v) && prev !== "to" && !word.endsWith("ing")) passive = true;
        subjectIndex--;
    }
    const subject = wordAt(tokens, subjectIndex);
    if (!general) return subject && SPEECH_NOUNS.has(subject) ? { reported: true, inverted: false, headEnd: index } : null;
    let headEnd = index;
    if (RECIPIENTS.has(wordAt(tokens, index + 1))) headEnd = index + 1;
    else if (wordAt(tokens, index + 1) === "to" && RECIPIENTS.has(wordAt(tokens, index + 2))) headEnd = index + 2;
    if (SECONDHAND_VERBS.has(word) || passive) return { reported: true, inverted: false, headEnd };
    if (subject === null) {
        const imperative = IMPERATIVE_VERBS.has(word) && followIsDirect(tokens, index + 1, true);
        return { reported: !imperative, inverted: !imperative, headEnd };
    }
    if (FIRST_PERSON.has(subject)) return { reported: !followIsDirect(tokens, index + 1, false), inverted: false, headEnd };
    return { reported: true, inverted: false, headEnd };
}
const RESET_PUNCTUATION = /^(?:[,;\u2014\u2013]|-+)$/u;
/** True when a REPORTED frame before the marker is still open (not closed by a clause reset) at the marker. */
function prefixGoverned(tokens) {
    let governed = false, complement = 0;
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.t === "p") {
            if (token.v === ";" && governed && complement > 0) [governed, complement] = [false, 0];
            continue;
        }
        if (token.t === "w" && governed && complement > 0 && RESET_CONJ.has(token.v) &&
            (BARE_RESET_CONJ.has(token.v) || (tokens[index - 1]?.t === "p" && RESET_PUNCTUATION.test(tokens[index - 1].v))) &&
            !COMPLEMENTIZERS.has(wordAt(tokens, index + 1))) {
            [governed, complement] = [false, 0];
            continue;
        }
        const frame = token.t === "w" ? frameAt(tokens, index) : null;
        if (frame) {
            if (frame.reported) [governed, complement] = [true, 0];
            index = frame.headEnd;
            continue;
        }
        complement++;
    }
    return governed;
}
/** True when a REPORTED frame after the marker (outside quotations) is not introduced by a coordinating conjunction. */
function trailingGoverned(tokens) {
    let coordinated = false;
    for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.t === "q") coordinated = false;
        if (token.t !== "w") continue;
        if (RESET_CONJ.has(token.v)) {
            coordinated = true;
            continue;
        }
        const frame = frameAt(tokens, index);
        if (!frame) continue;
        if (frame.reported && !coordinated) return true;
        index = frame.headEnd;
    }
    return false;
}
const TAG_TRAIL = new Set([...DIRECT_FOLLOW, ...RECIPIENTS]);
/** True when the following sentence is a dialogue tag attributing the marker's sentence to someone else. */
function nextSentenceIsTag(text, span, ranges) {
    const lead = text.slice(span.start, span.end).match(/^[\s"'\u201C\u201D\u2018\u2019\u2014\u2013*_-]*(\p{L})/u);
    if (!lead) return false;
    const tokens = attributionTokens(text, span.start, span.end, ranges);
    const stop = tokens.findIndex(token => token.t !== "w");
    const clause = stop < 0 ? tokens : tokens.slice(0, stop);
    const lower = /\p{Ll}/u.test(lead[1]);
    for (let index = 0; index < clause.length && index <= 4; index++) {
        const frame = frameAt(clause, index);
        if (!frame) continue;
        if (!frame.reported) return false;
        if (lower) return true;
        const rest = clause.slice(frame.headEnd + 1).map(token => token.v);
        if (frame.inverted) return rest.length <= 3;
        return index <= 3 && rest.every(word => TAG_TRAIL.has(word) || isAdverbLy(word));
    }
    return false;
}
function trustedCharacterRegistry(source) {
    return source?.characterRegistryTrusted === false ? [] : (source?.characterRegistry || []);
}
function textLinksCandidate(text, phraseTokens, characterRegistry = []) {
    const spans = callbackSentenceSpans(text);
    const attributed = parseDialogueAttributions(text, { characterRegistry }).filter(record =>
        !record.nested && record.mode === "direct" && Boolean(record.speaker) &&
        sameTokens(linkTokens(record.text), phraseTokens));
    const ranges = quoteRanges(text);
    for (let spanIndex = 0; spanIndex < spans.length; spanIndex++) {
        const span = spans[spanIndex], sentence = text.slice(span.start, span.end);
        if (callbackHypothetical.test(text.slice(span.governStart, span.end))) continue;
        for (const marker of sentence.matchAll(CALLBACK_MARKER)) {
            const at = span.start + marker.index, after = at + marker[0].length;
            if (inRanges(ranges, at)) continue;
            if (prefixGoverned(attributionTokens(text, span.governStart, at, ranges))) continue;
            const next = spans.slice(spanIndex + 1).find(item => /\S/u.test(text.slice(item.start, item.end)));
            if (next && nextSentenceIsTag(text, next, ranges)) continue;
            const remainder = text.slice(after, span.end);
            if (quotedSpans(remainder).some(quoted => sameTokens(linkTokens(quoted), phraseTokens)) &&
                (!trailingGoverned(attributionTokens(text, after, span.end, ranges)) || attributed.length > 0)) return true;
            const tokens = linkTokens(remainder);
            while (tokens.length && CALLBACK_CONNECTORS.has(tokens[0])) tokens.shift();
            if (sameTokens(tokens, phraseTokens)) return true;
        }
    }
    return false;
}
function attributedQuoteForSlice(source, startOffset, endOffset, exact) {
    if (!source || typeof source.text !== "string") return { explicit: false, record: null, ambiguous: false };
    const records = parseDialogueAttributions(source.text, { characterRegistry: trustedCharacterRegistry(source) })
        .filter(record => !record.nested && record.mode === "direct" &&
            record.start < endOffset && record.end > startOffset &&
            sameTokens(linkTokens(record.text), linkTokens(exact)));
    if (records.length > 1) return { explicit: true, record: null, ambiguous: true };
    const record = records[0] || null;
    return { explicit: Boolean(record?.speaker), record, ambiguous: false };
}
function callbackAttributionAllowsCandidate(candidateSource, startOffset, endOffset, exact, callbackSource, persistedAttribution = null) {
    const candidate = persistedAttribution
        ? { explicit: Boolean(persistedAttribution.speaker), record: persistedAttribution, ambiguous: false }
        : attributedQuoteForSlice(candidateSource, startOffset, endOffset, exact);
    const callbackRecords = parseDialogueAttributions(callbackSource.text, {
        characterRegistry: trustedCharacterRegistry(callbackSource)
    }).filter(record => !record.nested && record.mode === "direct" &&
        sameTokens(linkTokens(record.text), linkTokens(exact)));
    if (candidate.ambiguous || callbackRecords.length > 1) return false;
    const callback = callbackRecords[0] || null;
    const callbackExplicit = Boolean(callback?.speaker);
    if (!candidate.explicit && !callbackExplicit) return true;
    if (!candidate.explicit || !callbackExplicit || !candidate.record || !callback) return false;
    return attributionIdentityAllowsCallback(candidate.record, callback);
}
function callbackNamesCandidate(contextSources, exact, candidateOrdinal, candidateSource, startOffset, endOffset, persistedAttribution = null) {
    if (!isDistinctiveCallbackPhrase(exact) || !Number.isSafeInteger(candidateOrdinal)) return false;
    const phraseTokens = linkTokens(exact);
    return contextSources.some(item => Number.isSafeInteger(item?.sourceOrdinal) && item.sourceOrdinal > candidateOrdinal &&
        typeof item.text === "string" && textLinksCandidate(item.text, phraseTokens, trustedCharacterRegistry(item)) &&
        callbackAttributionAllowsCandidate(candidateSource, startOffset, endOffset, exact, item, persistedAttribution));
}
function candidateMatchesCurrentSource(candidate, sources, identity) {
    const source = sources instanceof Map ? sources.get(candidate?.source?.messageId) :
        sources?.find(item => item?.messageId === candidate?.source?.messageId);
    if (!sourceValid(source, candidate?.source, identity)) return false;
    const contextValid = (candidate.classification?.contextualFeatures || []).every(feature => {
        const context = sources instanceof Map ? sources.get(feature.messageId) :
            sources?.find(item => item?.messageId === feature.messageId);
        return Boolean(context && context.chatId === identity.chatId && context.branchId === identity.branchId &&
            context.sourceHash === feature.sourceHash && Number.isSafeInteger(feature.sourceOrdinal) &&
            context.sourceOrdinal === feature.sourceOrdinal);
    });
    if (!contextValid) return false;
    const exact = source.text.slice(candidate.source.startOffset, candidate.source.endOffset);
    if (candidate.isVerbatim === true) return candidate.verbatimText === exact && !hasUnpairedSurrogate(exact);
    return candidate.isVerbatim === false && candidate.verbatimText === undefined;
}
function sourceValid(source, ref, identity) {
    return Boolean(source && typeof source.text === "string" && source.chatId === identity.chatId &&
        source.branchId === identity.branchId && sameIdentity(ref, identity) &&
        ref.messageId === source.messageId && (ref.sourceHash === source.dialogueSourceHash || ref.sourceHash === source.sourceHash) &&
        Number.isSafeInteger(ref.sourceOrdinal) && ref.sourceOrdinal >= 0 && ref.sourceOrdinal === source.sourceOrdinal &&
        Number.isSafeInteger(ref.startOffset) && Number.isSafeInteger(ref.endOffset) &&
        ref.startOffset >= 0 && ref.endOffset > ref.startOffset && ref.endOffset <= source.text.length &&
        isUtf16Boundary(source.text, ref.startOffset) && isUtf16Boundary(source.text, ref.endOffset) &&
        ref.sourceLength === source.text.length && ref.offsetUnit === "utf16-code-units" && ref.endBoundary === "exclusive");
}
function classify(text, context) {
    const clauses = text.split(/(?<=[.!?])\s+|[\r\n]+/u);
    const eligible = clauses.filter(clause => !reported.test(clause) &&
        !hypothetical.test(clause) && !casual.test(clause) &&
        !/\bi promise(?: you)?[, ]+(?:i(?:'ll| will) be (?:there|right back|fine)|to (?:call you back|text you|bring (?:coffee|snacks)|buy (?:coffee|lunch)))\b/i.test(clause) &&
        !/\bi promise(?:,|\s+)?(?:it's|it is|this is) (?:fine|okay|nothing)\b/i.test(clause));
    const matched = [];
    for (const clause of eligible) {
        if (rules.promise.test(clause)) matched.push("critical.promise");
        if (rules.confession.test(clause)) matched.push("critical.confession");
        if (rules.threat.test(clause) && !/\b(?:won't|will not|never)\b/i.test(clause)) matched.push("critical.threat");
        if (rules.refusal.test(clause)) matched.push("critical.consequential-refusal");
        if (rules.instruction.test(clause)) matched.push("critical.decisive-instruction");
    }
    if (matched.some(id => id.startsWith("critical."))) return { tier: "critical", matchedRuleIds: [...new Set(matched)] };
    for (const clause of eligible) {
        if (rules.secret.test(clause)) matched.push("high.secrecy-directive");
        if (rules.correction.test(clause)) matched.push("high.factual-correction");
        if (rules.relationship.test(clause)) matched.push("high.relationship-declaration");
        if (rules.code.test(clause)) matched.push("high.code-phrase");
    }
    if (matched.some(id => id.startsWith("high."))) return { tier: "high", matchedRuleIds: [...new Set(matched)] };
    if (rules.callback.test(context || "")) return { tier: "high", matchedRuleIds: ["high.later-callback"] };
    if (rules.context.test(text + "\n" + (context || ""))) return { tier: "contextual", matchedRuleIds: ["contextual.active-decision-or-conflict"] };
    if (routine.test(text) || !text.trim()) return { tier: "routine", matchedRuleIds: ["routine.bare-acknowledgement"] };
    return { tier: "contextual", matchedRuleIds: ["contextual.uncertain-candidate"] };
}
export function createEmptyDialoguePlane(identity) {
    if (!identity?.valid) throw new Error("A valid chat and branch identity is required.");
    return { schemaVersion: 1, classifierVersion: DIALOGUE_CLASSIFIER_VERSION, identity: Object.fromEntries(KEYS.map(k => [k, identity[k]])), candidates: [], archive: [], reviewItems: [], revision: 0 };
}
export function validateDialoguePlane(plane, identity) {
    if (!plane || plane.schemaVersion !== 1 || ![1, DIALOGUE_CLASSIFIER_VERSION].includes(plane.classifierVersion) || !sameIdentity(plane.identity, identity) ||
        !Array.isArray(plane.candidates) || !Array.isArray(plane.archive) || !Number.isSafeInteger(plane.revision) || plane.revision < 0 ||
        plane.candidates.length > DIALOGUE_LIMITS.maxCandidates || plane.archive.length > DIALOGUE_LIMITS.maxArchiveEntries) {
        return { valid: false, errors: ["Dialogue preservation plane identity or schema is invalid."] };
    }
    if (plane.reviewItems !== undefined && (!Array.isArray(plane.reviewItems) || plane.reviewItems.length > 2000 ||
        plane.reviewItems.some(item => !item || !sameIdentity(item, identity) || typeof item.messageId !== "string" ||
            typeof item.sourceHash !== "string" || !Number.isSafeInteger(item.sourceOrdinal) || item.sourceOrdinal < 0 ||
            !Number.isSafeInteger(item.startOffset) || !Number.isSafeInteger(item.endOffset) || item.startOffset < 0 ||
            item.endOffset <= item.startOffset || item.reason !== "capacity-review-required" ||
            (item.groupId !== undefined && (typeof item.groupId !== "string" || !Number.isSafeInteger(item.memberIndex) ||
                !Number.isSafeInteger(item.memberCount) || item.memberIndex < 0 || item.memberIndex >= item.memberCount))))) {
        return { valid: false, errors: ["Dialogue capacity-review diagnostics are malformed."] };
    }
    const ids = new Set();
    for (const item of [...plane.candidates, ...plane.archive]) {
        if (!item || typeof item.entryId !== "string" || ids.has(item.entryId) ||
            !["critical", "high", "contextual", "routine"].includes(item.tier) ||
            !sameIdentity(item.source, identity) || typeof item.source.messageId !== "string" ||
            typeof item.source.sourceHash !== "string" || !Number.isSafeInteger(item.source.startOffset) ||
            !Number.isSafeInteger(item.source.endOffset) || !Number.isSafeInteger(item.source.sourceLength) ||
            !Number.isSafeInteger(item.source.sourceOrdinal) || item.source.sourceOrdinal < 0 ||
            item.source.startOffset < 0 || item.source.endOffset <= item.source.startOffset ||
            item.source.endOffset > item.source.sourceLength || item.source.offsetUnit !== "utf16-code-units" ||
            item.source.endBoundary !== "exclusive" ||
            (item.source.speakerCharacterId !== undefined && item.source.speakerCharacterId !== null && typeof item.source.speakerCharacterId !== "string") ||
            (item.source.speakerLabel !== undefined && item.source.speakerLabel !== null && typeof item.source.speakerLabel !== "string") ||
            (item.source.speakerIdentityStatus !== undefined && !["known", "unresolved", "unknown"].includes(item.source.speakerIdentityStatus)) ||
            (item.source.speakerIdentityStatus === "known" && !(typeof item.source.speakerCharacterId === "string" && item.source.speakerCharacterId)) ||
            (item.source.speakerIdentityStatus !== undefined && item.source.speakerIdentityStatus !== "known" && item.source.speakerCharacterId != null) ||
            !item.classification ||
            !["deterministic", "model-assisted-verified", "conservative-fallback"].includes(item.classification.source) ||
            ![1, DIALOGUE_CLASSIFIER_VERSION].includes(item.classification.version) ||
            !Array.isArray(item.classification.matchedRuleIds) || typeof item.classification.rationale !== "string" ||
            item.classification.rationale.length > 320) return { valid: false, errors: ["Dialogue record is malformed."] };
        ids.add(item.entryId);
        if (item.group !== undefined && (!item.group || typeof item.group.groupId !== "string" ||
            !item.group.groupId.startsWith("dialogue-group:") || !Number.isSafeInteger(item.group.memberIndex) ||
            !Number.isSafeInteger(item.group.memberCount) || item.group.memberCount < 2 || item.group.memberCount > 6 ||
            item.group.memberIndex < 0 || item.group.memberIndex >= item.group.memberCount)) {
            return { valid: false, errors: ["Dialogue group metadata is malformed."] };
        }
        if (["critical", "high"].includes(item.tier) &&
            (typeof item.verbatimText !== "string" || item.verbatimText.length > DIALOGUE_LIMITS.maxExcerptLength || hasUnpairedSurrogate(item.verbatimText) || item.isVerbatim !== true)) {
            return { valid: false, errors: ["Important dialogue lacks a bounded verbatim excerpt."] };
        }
        if (!["critical", "high"].includes(item.tier) && (item.verbatimText !== undefined || item.isVerbatim !== false)) {
            return { valid: false, errors: ["Non-archived dialogue must not duplicate source text."] };
        }
        const history = item.classification.history;
        if (history !== undefined && (!Array.isArray(history) || history.length > DIALOGUE_LIMITS.maxHistory ||
            history.some(entry => !entry || !DIALOGUE_TIERS.includes(entry.tier) || typeof entry.source !== "string" ||
                !Array.isArray(entry.matchedRuleIds) || entry.matchedRuleIds.some(id => typeof id !== "string")))) {
            return { valid: false, errors: ["Dialogue classification history is malformed."] };
        }
    }
    if (plane.archive.some(item => !["critical", "high"].includes(item.tier)) ||
        plane.candidates.some(item => ["critical", "high"].includes(item.tier))) {
        return { valid: false, errors: ["Dialogue record is stored in the wrong tier partition."] };
    }
    const groups = new Map();
    for (const item of [...plane.candidates, ...plane.archive]) if (item.group) {
        const members = groups.get(item.group.groupId) || [];
        members.push(item.group.memberIndex);
        groups.set(item.group.groupId, members);
    }
    for (const [groupId, indices] of groups) {
        const members = [...plane.candidates, ...plane.archive].filter(item => item.group?.groupId === groupId);
        if (members.length !== members[0].group.memberCount ||
            members.some(item => item.group.memberCount !== members[0].group.memberCount) ||
            new Set(indices).size !== members.length) {
            return { valid: false, errors: ["Dialogue group is incomplete or duplicated."] };
        }
    }
    return { valid: true, errors: [] };
}
export async function classifyDialogueUnit({ identity, source, startOffset, endOffset, contextSources = [], canonicalSources = null, modelProposal = null, evaluationRevision = 1, speakerAttribution = null, classifierVersion = DIALOGUE_CLASSIFIER_VERSION }) {
    if (!identity?.valid || !source || source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
        typeof source.text !== "string" || typeof source.messageId !== "string" ||
        typeof source.sourceHash !== "string" || !Number.isSafeInteger(source.sourceOrdinal) ||
        !Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) || startOffset < 0 ||
        source.sourceOrdinal < 0 || endOffset <= startOffset || endOffset > source.text.length ||
        !isUtf16Boundary(source.text, startOffset) || !isUtf16Boundary(source.text, endOffset) ||
        endOffset - startOffset > DIALOGUE_LIMITS.maxExcerptLength) {
        return { status: "invalid-source", candidate: null };
    }
    const exact = source.text.slice(startOffset, endOffset);
    if (hasUnpairedSurrogate(exact)) return { status: "invalid-source", candidate: null };
    const resolvedContext = resolveCanonicalContext(identity, source, contextSources, canonicalSources);
    if (!resolvedContext.valid) return { status: "invalid-source", candidate: null };
    const groundedContext = resolvedContext.items;
    const contextText = groundedContext.map(item => item.text.slice(0, 1200)).join("\n");
    const callbackLinked = callbackNamesCandidate(groundedContext, exact, source.sourceOrdinal, source, startOffset, endOffset, speakerAttribution);
    const classificationText = classifierVersion >= 2
        ? exact.replace(/^\s*["“‘']/u, "").replace(/["”’']\s*$/u, "")
        : exact;
    const deterministic = classify(classificationText, callbackLinked ? contextText : contextText.replace(/\b(?:what you said (?:earlier|before)|your exact words|you promised me|remember when you said|that phrase you used)\b/ig, ""));
    if (callbackLinked && !deterministic.matchedRuleIds.includes("high.later-callback")) deterministic.matchedRuleIds.push("high.later-callback");
    if (callbackLinked && !["critical", "high"].includes(deterministic.tier)) deterministic.tier = "high";
    const proposalValid = modelProposal && ["critical", "high", "contextual", "routine"].includes(modelProposal.tier);
    const uncertain = proposalValid && modelProposal.tier !== deterministic.tier;
    let tier = deterministic.tier, classificationSource = "deterministic";
    let rationale = "Deterministic rules: " + deterministic.matchedRuleIds.join(", ");
    if (uncertain) {
        if (tier === "routine") tier = "contextual";
        classificationSource = "conservative-fallback";
        rationale = "Uncorroborated model proposal retained as a source-linked candidate.";
    } else if (proposalValid) classificationSource = "model-assisted-verified";
    let sourceRef = {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
        messageId: source.messageId, sourceHash: source.dialogueSourceHash || source.sourceHash, sourceOrdinal: source.sourceOrdinal,
        startOffset, endOffset, sourceLength: source.text.length,
        offsetUnit: "utf16-code-units", endBoundary: "exclusive",
        ...(() => {
            const record = speakerAttribution || parseDialogueAttributions(source.text, { characterRegistry: trustedCharacterRegistry(source) })
                .find(item => !item.nested && item.start === startOffset && item.end === endOffset);
            return {
                speakerCharacterId: record?.status === "known" ? record.speakerId : null,
                speakerIdentityStatus: record?.status || "unknown",
                speakerLabel: record?.speaker || null
            };
        })()
    };
    if (speakerAttribution?.legacySourceRef) sourceRef = structuredClone(speakerAttribution.legacySourceRef);
    const entryId = "dialogue:" + await sha256Hex(JSON.stringify(sourceRef));
    const archive = tier === "critical" || tier === "high";
    if (containsCredential(exact)) return { status: "privacy-rejected", candidate: null };
    return { status: "classified", candidate: {
        entryId, source: sourceRef, tier, isVerbatim: archive,
        ...(archive ? { verbatimText: exact } : {}),
        classification: {
            version: classifierVersion, source: classificationSource, matchedRuleIds: deterministic.matchedRuleIds,
            contextualFeatures: groundedContext.map(item => ({
                messageId: item?.messageId || null, sourceHash: item?.sourceHash || null,
                sourceOrdinal: item?.sourceOrdinal ?? null,
                feature: callbackLinked && callbackNamesCandidate([item], exact, source.sourceOrdinal, source, startOffset, endOffset) ? "candidate-specific-later-callback" : "adjacent-context"
            })),
            rationale: rationale.slice(0, 320), evaluationRevision,
            modelProposal: proposalValid ? { tier: modelProposal.tier, status: uncertain ? "uncorroborated" : "corroborated" } : null
        }
    } };
}
export async function addDialogueCandidate(plane, result) {
    if (result?.status !== "classified" || !result.candidate) return { status: result?.status || "invalid", plane };
    const old = [...plane.candidates, ...plane.archive].find(item => item.entryId === result.candidate.entryId);
    if (old && JSON.stringify(old) === JSON.stringify(result.candidate)) return { status: "unchanged", plane };
    if (plane.candidates.length >= DIALOGUE_LIMITS.maxCandidates ||
        (["critical", "high"].includes(result.candidate.tier) && plane.archive.length >= DIALOGUE_LIMITS.maxArchiveEntries)) {
        return { status: "capacity-review-required", plane };
    }
    const candidates = plane.candidates.filter(item => item.entryId !== result.candidate.entryId);
    const archive = plane.archive.filter(item => item.entryId !== result.candidate.entryId);
    (["critical", "high"].includes(result.candidate.tier) ? archive : candidates).push(result.candidate);
    return { status: "stored", plane: { ...plane, candidates, archive, revision: plane.revision + 1 } };
}
export async function reclassifyDialogueCandidate(plane, entryId, { identity, sources, contextSources = [], canonicalSources = null, modelProposal = null } = {}) {
    const old = [...plane.candidates, ...plane.archive].find(item => item.entryId === entryId);
    if (!old || !sameIdentity(plane.identity, identity)) return { status: "candidate-not-found", plane };
    const source = sources instanceof Map ? sources.get(old.source.messageId) : sources?.find(item => item.messageId === old.source.messageId);
    if (!sourceValid(source, old.source, identity)) return { status: "stale-source", plane };
    const next = await classifyDialogueUnit({ identity, source, startOffset: old.source.startOffset, endOffset: old.source.endOffset,
        contextSources, canonicalSources, modelProposal, evaluationRevision: (old.classification.evaluationRevision || 0) + 1,
        speakerAttribution: old.source.speakerIdentityStatus === undefined
            ? { status: "unknown", speaker: null, speakerId: null, legacySourceRef: old.source }
            : { status: old.source.speakerIdentityStatus, speaker: old.source.speakerLabel || null,
                speakerId: old.source.speakerCharacterId || null } });
    if (next.status !== "classified") return { status: next.status, plane };
    const candidate = next.candidate;
    for (const field of ["speakerCharacterId", "speakerIdentityStatus", "speakerLabel"]) {
        if (Object.hasOwn(old.source, field)) candidate.source[field] = old.source[field];
        else delete candidate.source[field];
    }
    if (old.group) candidate.group = structuredClone(old.group);
    if (old.tier === "critical" && candidate.tier !== "critical") return { status: "unchanged", plane };
    if (old.tier === candidate.tier && old.classification.source === candidate.classification.source &&
        JSON.stringify(old.classification.matchedRuleIds) === JSON.stringify(candidate.classification.matchedRuleIds)) return { status: "unchanged", plane };
    candidate.classification.history = [...(old.classification.history || []), {
        tier: old.tier, source: old.classification.source, matchedRuleIds: old.classification.matchedRuleIds,
        evaluationRevision: old.classification.evaluationRevision || 1
    }].slice(-DIALOGUE_LIMITS.maxHistory);
    const candidates = plane.candidates.filter(item => item.entryId !== entryId);
    const archive = plane.archive.filter(item => item.entryId !== entryId);
    (["critical", "high"].includes(candidate.tier) ? archive : candidates).push(candidate);
    return { status: "reclassified", plane: { ...plane, candidates, archive, revision: plane.revision + 1 } };
}
/** Removes entries and, because a bounded exchange is atomic, every member of an affected group. */
function withoutDialogueEntries(plane, shouldRemove) {
    const all = [...plane.candidates, ...plane.archive];
    const removedGroups = new Set(all.filter(item => shouldRemove(item) && item.group).map(item => item.group.groupId));
    const keep = item => !shouldRemove(item) && !(item.group && removedGroups.has(item.group.groupId));
    return { ...plane, candidates: plane.candidates.filter(keep), archive: plane.archive.filter(keep) };
}
export function filterDialoguePlaneByErasureLedger(plane, ledger) {
    if (!plane) return plane;
    const hashes = new Set((ledger?.tombstones || []).flatMap(item => item.sourceHashes || []));
    const entryIds = new Set((ledger?.tombstones || []).map(item => item?.claimHash)
        .filter(hash => typeof hash === "string" && hash.startsWith("dialogue-entry:"))
        .map(hash => hash.slice("dialogue-entry:".length)));
    const next = withoutDialogueEntries(plane, item => hashes.has(item.source.sourceHash) || entryIds.has(item.entryId));
    return { ...next, reviewItems: (next.reviewItems || []).filter(item => !hashes.has(item.sourceHash)) };
}

function dialogueEntryKey(item) { return JSON.stringify(item); }
/** Dialogue entries in `plane` that are not byte-identical to an already committed entry. */
export function dialoguePublicationDelta(plane, baselinePlane) {
    if (!plane || !Array.isArray(plane.candidates) || !Array.isArray(plane.archive)) return [];
    const committed = new Set(baselinePlane && Array.isArray(baselinePlane.candidates) && Array.isArray(baselinePlane.archive)
        ? [...baselinePlane.candidates, ...baselinePlane.archive].map(dialogueEntryKey) : []);
    return [...plane.candidates, ...plane.archive].filter(item => !committed.has(dialogueEntryKey(item)));
}
export { dialogueEntryKey };
function canonicalSnapshotIndex(snapshot, identity) {
    const list = Array.isArray(snapshot) ? snapshot : Array.isArray(snapshot?.sources) ? snapshot.sources : null;
    if (!list || !identity?.valid) return null;
    const byId = new Map(), ordinals = new Set();
    for (const item of list) {
        if (!item || typeof item.messageId !== "string" || !item.messageId || byId.has(item.messageId) ||
            item.chatId !== identity.chatId || item.branchId !== identity.branchId ||
            typeof item.sourceHash !== "string" || !item.sourceHash || typeof item.text !== "string" ||
            !Number.isSafeInteger(item.sourceOrdinal) || item.sourceOrdinal < 0 || ordinals.has(item.sourceOrdinal)) return null;
        byId.set(item.messageId, item);
        ordinals.add(item.sourceOrdinal);
    }
    return byId;
}
function publicationFields(item) {
    const c = item.classification || {};
    return JSON.stringify({ entryId: item.entryId, source: item.source, tier: item.tier, isVerbatim: item.isVerbatim,
        verbatimText: item.verbatimText, version: c.version, classificationSource: c.source,
        matchedRuleIds: c.matchedRuleIds, contextualFeatures: c.contextualFeatures, rationale: c.rationale,
        modelProposal: c.modelProposal ?? null });
}
/**
 * Re-derives an entry from the canonical source snapshot. The stored record is
 * accepted only if the deterministic classifier, given the same canonical
 * source range, recorded context sources and recorded model proposal, yields
 * an identical entry ID, source reference, tier, rule IDs, context provenance
 * and exact UTF-16 source slice.
 */
async function verifyDialogueEntry(item, byId, identity) {
    const source = byId.get(item?.source?.messageId);
    if (!source || !sourceValid(source, item.source, identity)) return false;
    const features = item.classification?.contextualFeatures;
    if (!Array.isArray(features) || features.length > 6) return false;
    const context = [];
    for (const feature of features) {
        const canonical = byId.get(feature?.messageId);
        if (!canonical || canonical.messageId === source.messageId || canonical.sourceHash !== feature.sourceHash ||
            canonical.sourceOrdinal !== feature.sourceOrdinal) return false;
        context.push(canonical);
    }
    const proposal = item.classification.modelProposal;
    if (proposal !== null && proposal !== undefined && (typeof proposal !== "object" || !DIALOGUE_TIERS.includes(proposal.tier))) return false;
    const derived = await classifyDialogueUnit({
        identity, source, startOffset: item.source.startOffset, endOffset: item.source.endOffset,
        contextSources: context, canonicalSources: [source, ...context],
        modelProposal: proposal ? { tier: proposal.tier } : null,
        evaluationRevision: item.classification.evaluationRevision,
        classifierVersion: item.classification.version || 1,
        speakerAttribution: item.source.speakerIdentityStatus === undefined
            ? { status: "unknown", speaker: null, speakerId: null, legacySourceRef: item.source }
            : { status: item.source.speakerIdentityStatus, speaker: item.source.speakerLabel || null,
                speakerId: item.source.speakerCharacterId || null }
    });
    return derived.status === "classified" && publicationFields(derived.candidate) === publicationFields(item);
}
async function verifyDialogueGroup(members) {
    const ordered = [...members].sort((a, b) => a.group.memberIndex - b.group.memberIndex);
    const ids = ordered.map(item => item.source.messageId);
    if (new Set(ids).size !== ordered.length) return false;
    let total = 0;
    for (let index = 0; index < ordered.length; index++) {
        const item = ordered[index];
        if (item.group.memberIndex !== index || item.group.memberCount !== ordered.length) return false;
        if (index > 0 && item.source.sourceOrdinal !== ordered[index - 1].source.sourceOrdinal + 1) return false;
        const others = ids.filter(id => id !== item.source.messageId).sort();
        const featureIds = (item.classification.contextualFeatures || []).map(feature => feature.messageId).sort();
        if (!others.every(id => featureIds.includes(id)) || new Set(featureIds).size !== featureIds.length) return false;
        total += item.source.endOffset - item.source.startOffset;
    }
    if (total > DIALOGUE_LIMITS.maxExcerptLength * 2) return false;
    const expected = "dialogue-group:" + await sha256Hex(JSON.stringify(ordered.map(item => ({
        messageId: item.source.messageId, sourceHash: item.source.sourceHash,
        startOffset: item.source.startOffset, endOffset: item.source.endOffset
    }))));
    return ordered.every(item => item.group.groupId === expected);
}
/**
 * Durable-boundary verification for dialogue publication. Every entry that is
 * new or changed relative to the committed plane must be re-derived from the
 * canonical host-source snapshot; groups are verified as a unit, so one
 * unverifiable member rejects every member of its group.
 */
export async function verifyDialoguePublication({ identity, plane, baselinePlane = null, canonicalSources }) {
    const added = dialoguePublicationDelta(plane, baselinePlane);
    if (!added.length) return { status: "verified", added: [], rejectedEntryIds: [], verifiedKeys: new Set() };
    const byId = canonicalSnapshotIndex(canonicalSources, identity);
    const all = [...plane.candidates, ...plane.archive];
    const rejected = new Set();
    if (!byId) for (const item of added) rejected.add(item.entryId);
    else {
        for (const item of added) if (!(await verifyDialogueEntry(item, byId, identity))) rejected.add(item.entryId);
        const groupIds = new Set(added.filter(item => item.group).map(item => item.group.groupId));
        for (const groupId of groupIds) {
            const members = all.filter(item => item.group?.groupId === groupId);
            const membersValid = members.length >= 2 && (await verifyDialogueGroup(members)) &&
                (await Promise.all(members.map(item => verifyDialogueEntry(item, byId, identity)))).every(Boolean);
            if (!membersValid) for (const item of members) rejected.add(item.entryId);
        }
    }
    for (const item of all) if (item.group && all.some(other => rejected.has(other.entryId) && other.group?.groupId === item.group.groupId)) {
        rejected.add(item.entryId);
    }
    const verifiedKeys = new Set(added.filter(item => !rejected.has(item.entryId)).map(dialogueEntryKey));
    return {
        status: !byId ? "source-unavailable" : rejected.size ? "unverified" : "verified",
        added, rejectedEntryIds: [...rejected], verifiedKeys
    };
}
/** Restore-path quarantine: unverifiable additions (and their whole groups) are left only in the backup record. */
export function quarantineDialogueEntries(plane, entryIds) {
    if (!plane || !entryIds?.length) return plane;
    const selected = new Set(entryIds);
    const next = withoutDialogueEntries(plane, item => selected.has(item.entryId));
    return { ...next, revision: plane.revision + 1 };
}

/** A bounded exchange is stored as individually sourced members, never as a synthetic quote. */
export async function classifyDialogueGroup({ identity, units, modelProposal = null, evaluationRevision = 1 } = {}) {
    if (!identity?.valid || !Array.isArray(units) || units.length < 2 || units.length > 6) {
        return { status: "invalid-group", candidates: [] };
    }
    const sources = units.map(unit => unit?.source);
    const seen = new Set();
    let total = 0;
    for (let index = 0; index < units.length; index++) {
        const unit = units[index], source = unit?.source;
        if (!source || typeof source.messageId !== "string" || seen.has(source.messageId) ||
            source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
            !Number.isSafeInteger(source.sourceOrdinal) || source.sourceOrdinal < 0 ||
            (index > 0 && source.sourceOrdinal !== sources[index - 1].sourceOrdinal + 1) ||
            typeof source.text !== "string" || !Number.isSafeInteger(unit.startOffset) ||
            !Number.isSafeInteger(unit.endOffset) || unit.startOffset < 0 || unit.endOffset <= unit.startOffset ||
            unit.endOffset > source.text.length || !isUtf16Boundary(source.text, unit.startOffset) ||
            !isUtf16Boundary(source.text, unit.endOffset)) return { status: "invalid-group", candidates: [] };
        seen.add(source.messageId);
        total += unit.endOffset - unit.startOffset;
    }
    if (total > DIALOGUE_LIMITS.maxExcerptLength * 2) return { status: "capacity-review-required", candidates: [] };
    const groupId = "dialogue-group:" + await sha256Hex(JSON.stringify(units.map(unit => ({
        messageId: unit.source.messageId, sourceHash: unit.source.dialogueSourceHash || unit.source.sourceHash,
        startOffset: unit.startOffset, endOffset: unit.endOffset
    }))));
    const candidates = [];
    for (let index = 0; index < units.length; index++) {
        const unit = units[index];
        const contextSources = sources.filter((_, memberIndex) => memberIndex !== index);
        const result = await classifyDialogueUnit({
            identity, source: unit.source, startOffset: unit.startOffset, endOffset: unit.endOffset,
            contextSources, canonicalSources: sources, modelProposal, evaluationRevision
        });
        if (result.status !== "classified") return { status: result.status, candidates: [] };
        result.candidate.group = { groupId, memberIndex: index, memberCount: units.length };
        candidates.push(result);
    }
    return { status: "classified", groupId, candidates };
}
async function addDialogueGroup(plane, results) {
    if (!Array.isArray(results) || results.length < 2 || results.length > 6 ||
        results.some(result => result?.status !== "classified" || !result.candidate?.group)) {
        return { status: "invalid-group", plane };
    }
    const group = results[0].candidate.group;
    if (!group || group.memberCount !== results.length || results.some((result, index) =>
        result.candidate.group.groupId !== group.groupId ||
        result.candidate.group.memberIndex !== index || result.candidate.group.memberCount !== results.length)) {
        return { status: "invalid-group", plane };
    }
    let next = plane, stored = false;
    for (const result of results) {
        const added = await addDialogueCandidate(next, result);
        if (!["stored", "unchanged"].includes(added.status)) return { status: added.status, plane };
        stored = stored || added.status === "stored";
        next = added.plane;
    }
    return { status: stored ? "stored" : "unchanged", plane: next };
}
export async function persistDialogueGroup(store, identity, groupResult, { getCurrentSources, signal } = {}) {
    if (signal?.aborted) return { status: "cancelled" };
    if (typeof getCurrentSources !== "function") return { status: "source-snapshot-required" };
    if (groupResult?.status !== "classified" || !Array.isArray(groupResult.candidates)) return { status: "invalid-group" };
    const current = await store.read(identity);
    if (!["valid", "missing"].includes(current.status)) return { status: current.status };
    const firstSnapshot = await getCurrentSources();
    if (signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(firstSnapshot) || groupResult.candidates.some(result =>
        !candidateMatchesCurrentSource(result.candidate, firstSnapshot, identity))) return { status: "invalid-source" };
    const publicationSnapshot = await getCurrentSources();
    if (signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(publicationSnapshot) || groupResult.candidates.some(result =>
        !candidateMatchesCurrentSource(result.candidate, publicationSnapshot, identity))) return { status: "stale-source" };
    const base = current.status === "valid" ? current.record.memory :
        (await import("./conversation-memory.js")).createEmptyConversationMemory(identity);
    const added = await addDialogueGroup(base.dialoguePlane || createEmptyDialoguePlane(identity), groupResult.candidates);
    if (added.status !== "stored") return added;
    if (signal?.aborted) return { status: "cancelled" };
    return { status: "stored", record: await store.write(identity, { ...base, dialoguePlane: added.plane }, current.record?.revision || 0) };
}

export async function persistDialogueCandidate(store, identity, result, { getCurrentSources, signal } = {}) {
    if (signal?.aborted) return { status: "cancelled" };
    if (typeof getCurrentSources !== "function") return { status: "source-snapshot-required" };
    const current = await store.read(identity);
    if (!["valid", "missing"].includes(current.status)) return { status: current.status };
    const firstSnapshot = await getCurrentSources();
    if (signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(firstSnapshot) || !result?.candidate ||
        !candidateMatchesCurrentSource(result.candidate, firstSnapshot, identity)) return { status: "invalid-source" };
    const publicationSnapshot = await getCurrentSources();
    if (signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(publicationSnapshot) ||
        !candidateMatchesCurrentSource(result.candidate, publicationSnapshot, identity)) return { status: "stale-source" };
    const base = current.status === "valid" ? current.record.memory :
        (await import("./conversation-memory.js")).createEmptyConversationMemory(identity);
    const added = await addDialogueCandidate(base.dialoguePlane || createEmptyDialoguePlane(identity), result);
    if (added.status !== "stored") return added;
    if (signal?.aborted) return { status: "cancelled" };
    return { status: "stored", record: await store.write(identity, { ...base, dialoguePlane: added.plane }, current.record?.revision || 0) };
}
export async function persistDialogueReclassification(store, identity, entryId, options = {}) {
    if (options.signal?.aborted) return { status: "cancelled" };
    if (typeof options.getCurrentSources !== "function") return { status: "source-snapshot-required" };
    const current = await store.read(identity);
    if (current.status !== "valid") return { status: current.status };
    const sources = await options.getCurrentSources();
    if (options.signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(sources)) return { status: "invalid-source" };
    const changed = await reclassifyDialogueCandidate(current.record.memory.dialoguePlane, entryId, {
        ...options, identity, sources, canonicalSources: sources
    });
    if (changed.status !== "reclassified") return changed;
    const publicationSources = await options.getCurrentSources();
    if (options.signal?.aborted) return { status: "cancelled" };
    const candidate = [...changed.plane.candidates, ...changed.plane.archive].find(item => item.entryId === entryId);
    if (options.signal?.aborted) return { status: "cancelled" };
    if (!Array.isArray(publicationSources) || !candidateMatchesCurrentSource(candidate, publicationSources, identity)) {
        return { status: "stale-source", plane: current.record.memory.dialoguePlane };
    }
    return { status: "reclassified", record: await store.write(identity, { ...current.record.memory, dialoguePlane: changed.plane }, current.record.revision) };
}

/** Drop stale/deleted source revisions during canonical memory reconciliation. */
export function reconcileDialoguePlaneSources(plane, currentSources, identity) {
    if (!plane) return plane;
    const sources = new Map((currentSources || []).map(source => [source.messageId, source]));
    const retain = item => {
        const source = sources.get(item.source.messageId);
        if (!source || (item.source.sourceHash !== source.dialogueSourceHash && item.source.sourceHash !== source.sourceHash) ||
            source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
            source.sourceOrdinal !== item.source.sourceOrdinal ||
            source.text.length !== item.source.sourceLength ||
            item.source.endOffset > source.text.length) return false;
        return item.verbatimText === undefined ||
            (item.isVerbatim === true &&
                source.text.slice(item.source.startOffset, item.source.endOffset) === item.verbatimText);
    };
    const all = [...plane.candidates, ...plane.archive];
    const staleGroups = new Set(all.filter(item => !retain(item) && item.group).map(item => item.group.groupId));
    const keep = item => retain(item) && (!item.group || !staleGroups.has(item.group.groupId));
    const candidates = plane.candidates.filter(keep);
    const archive = plane.archive.filter(keep);
    if (candidates.length === plane.candidates.length && archive.length === plane.archive.length) return plane;
    return { ...plane, candidates, archive, revision: plane.revision + 1 };
}

/**
 * Reconcile the dialogue plane against the complete canonical transcript.
 * This is called by the production transcript runtime, not by UI/manual APIs.
 * Routine turns are deliberately excluded from durable dialogue storage.
 */
export async function reconcileDialogueSources(plane, identity, sources, options = {}) {
    if (!identity?.valid || !Array.isArray(sources) || (plane && !sameIdentity(plane.identity, identity))) {
        return { status: "invalid-source", plane };
    }
    let next = reconcileDialoguePlaneSources(plane || createEmptyDialoguePlane(identity), sources, identity);
    if (next.classifierVersion !== DIALOGUE_CLASSIFIER_VERSION) next = { ...next, classifierVersion: DIALOGUE_CLASSIFIER_VERSION, revision: next.revision + 1 };
    const sourceMap = new Map(sources.map(source => [source.messageId, source]));
    // When a caller supplies changedMessageIds, only re-run the expensive
    // classifyDialogueUnit scanning on those messages (plus their immediate
    // ±6 source-ordinal callback context). Stale/deleted entries are still
    // pruned across all sources below; unchanged turns are skipped on routine
    // appends. When omitted, scanIds stays null and full-scan behavior is kept.
    const changedIds = options && options.changedMessageIds ? options.changedMessageIds : null;
    let scanIds = null;
    if (changedIds && typeof changedIds.size === "number" && changedIds.size > 0) {
        scanIds = new Set();
        for (const id of changedIds) scanIds.add(String(id));
        const byOrdinal = [...sources].sort((a, b) => Number.isSafeInteger(a.sourceOrdinal) && Number.isSafeInteger(b.sourceOrdinal) ? a.sourceOrdinal - b.sourceOrdinal : 0);
        const indexOf = new Map(byOrdinal.map((source, index) => [source.messageId, index]));
        const addContext = (centerIndex) => {
            for (let o = Math.max(0, centerIndex - 6); o <= Math.min(byOrdinal.length - 1, centerIndex + 6); o++) scanIds.add(byOrdinal[o].messageId);
        };
        for (const id of changedIds) {
            const idx = indexOf.get(String(id));
            if (idx != null) addContext(idx);
        }
    }
    const reviewItems = (Array.isArray(next.reviewItems) ? next.reviewItems : []).filter(item => {
        const source = sourceMap.get(item.messageId);
        return source && source.chatId === identity.chatId && source.branchId === identity.branchId &&
            (source.dialogueSourceHash || source.sourceHash) === item.sourceHash && source.sourceOrdinal === item.sourceOrdinal &&
            typeof source.text === "string" && Number.isSafeInteger(item.startOffset) && Number.isSafeInteger(item.endOffset) &&
            item.startOffset >= 0 && item.endOffset > item.startOffset && item.endOffset <= source.text.length;
    });
    const reviewKey = item => JSON.stringify([item.messageId, item.sourceHash, item.startOffset, item.endOffset, item.groupId || null]);
    const reviewKeys = new Set(reviewItems.map(reviewKey));
    const addReview = (source, startOffset, endOffset, group = null) => {
        const item = { scopeKind: identity.scopeKind, scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
            messageId: source.messageId, sourceHash: source.dialogueSourceHash || source.sourceHash, sourceOrdinal: source.sourceOrdinal,
            startOffset, endOffset, reason: "capacity-review-required",
            ...(group ? { groupId: group.groupId, memberIndex: group.memberIndex, memberCount: group.memberCount } : {}) };
        if (!reviewKeys.has(reviewKey(item))) { reviewKeys.add(reviewKey(item)); reviewItems.push(item); }
    };
    const clearReview = (source, startOffset, endOffset) => {
        for (let i = reviewItems.length - 1; i >= 0; i--) {
            const item = reviewItems[i];
            if (item.messageId === source.messageId && item.startOffset === startOffset && item.endOffset === endOffset) reviewItems.splice(i, 1);
        }
        reviewKeys.clear(); for (const item of reviewItems) reviewKeys.add(reviewKey(item));
    };
    const grouped = new Map();
    for (const item of [...next.candidates, ...next.archive]) if (item.group) {
        const members = grouped.get(item.group.groupId) || []; members.push(item); grouped.set(item.group.groupId, members);
    }
    for (const members of grouped.values()) {
        const ordered = members.sort((a, b) => a.group.memberIndex - b.group.memberIndex);
        if (ordered.length !== ordered[0].group.memberCount) continue;
        const units = ordered.map(item => {
            const source = sourceMap.get(item.source.messageId);
            return source && sourceValid(source, item.source, identity) ? { old: item, source, startOffset: item.source.startOffset, endOffset: item.source.endOffset } : null;
        });
        if (units.some(item => !item)) continue;
        const results = [];
        for (const unit of units) {
            const peers = units.filter(other => other !== unit).map(other => other.source);
            const peerIds = new Set(peers.map(item => item.messageId));
            const later = sources.filter(item => item.sourceOrdinal > unit.old.source.sourceOrdinal && !peerIds.has(item.messageId));
            const contextSources = [...peers, ...later.slice(0, Math.max(0, 6 - peers.length))].sort((a, b) => a.sourceOrdinal - b.sourceOrdinal);
            const result = await classifyDialogueUnit({ identity, source: unit.source, startOffset: unit.startOffset, endOffset: unit.endOffset,
                contextSources, canonicalSources: sources, evaluationRevision: (unit.old.classification.evaluationRevision || 0) + 1,
                speakerAttribution: unit.old.source.speakerIdentityStatus === undefined ?
                    { status: "unknown", speaker: null, speakerId: null, legacySourceRef: unit.old.source } :
                    { status: unit.old.source.speakerIdentityStatus, speaker: unit.old.source.speakerLabel || null, speakerId: unit.old.source.speakerCharacterId || null } });
            if (result.status !== "classified") { results.length = 0; break; }
            result.candidate.group = structuredClone(unit.old.group);
            if (unit.old.tier === "critical" && result.candidate.tier !== "critical") results.push({ status: "classified", candidate: structuredClone(unit.old) });
            else if (publicationFields(result.candidate) === publicationFields(unit.old)) results.push({ status: "classified", candidate: structuredClone(unit.old) });
            else results.push(result);
        }
        if (results.length === ordered.length && results.some((item, index) => publicationFields(item.candidate) !== publicationFields(ordered[index]))) {
            const added = await addDialogueGroup(next, results); if (added.status === "stored") next = added.plane;
        }
    }
    for (const old of [...next.candidates, ...next.archive]) {
        if (old.group) continue; const source = sourceMap.get(old.source.messageId);
        if (!source || !sourceValid(source, old.source, identity)) continue;
        const later = sources.filter(item => item.sourceOrdinal > old.source.sourceOrdinal).slice(0, 6);
        const changed = await reclassifyDialogueCandidate(next, old.entryId, { identity, sources: sourceMap, contextSources: later, canonicalSources: sources });
        if (changed.status === "reclassified") next = changed.plane;
    }
    const existingRanges = new Set([...next.candidates, ...next.archive].map(item => JSON.stringify([item.source.messageId, item.source.startOffset, item.source.endOffset])));
    const groupUnits = [];
    for (const source of sources) {
        const ranges = typeof source.text === "string" ? quoteRanges(source.text) : [];
        if (ranges.length !== 1) { groupUnits.push(null); continue; }
        const [startOffset, endOffset] = ranges[0];
        if (existingRanges.has(JSON.stringify([source.messageId, startOffset, endOffset]))) { groupUnits.push(null); continue; }
        const attribution = parseDialogueAttributions(source.text, { characterRegistry: trustedCharacterRegistry(source) }).find(item => !item.nested && item.start === startOffset && item.end === endOffset);
        groupUnits.push(attribution?.status === "known" && attribution.speakerId ? { source, startOffset, endOffset, speakerId: attribution.speakerId } : null);
    }
    const groupedSources = new Set(), rejectedGroupSources = new Set();
    for (let index = 0; index < groupUnits.length;) {
        if (!groupUnits[index]) { index++; continue; } let end = index + 1;
        while (end < groupUnits.length && end - index < 6 && groupUnits[end] && groupUnits[end].source.sourceOrdinal === groupUnits[end - 1].source.sourceOrdinal + 1) end++;
        const run = groupUnits.slice(index, end);
        if (run.length >= 2 && new Set(run.map(item => item.speakerId)).size >= 2) {
            const groupedResult = await classifyDialogueGroup({ identity, units: run });
            if (groupedResult.status === "classified" && groupedResult.candidates.every(item => item.candidate.tier !== "routine")) {
                const added = await addDialogueGroup(next, groupedResult.candidates);
                if (["stored", "unchanged"].includes(added.status)) {
                    next = added.plane;
                    for (const item of run) { groupedSources.add(item.source.messageId); clearReview(item.source, item.startOffset, item.endOffset); }
                } else if (added.status === "capacity-review-required") {
                    for (let memberIndex = 0; memberIndex < run.length; memberIndex++) {
                        const item = run[memberIndex]; rejectedGroupSources.add(item.source.messageId);
                        addReview(item.source, item.startOffset, item.endOffset, { groupId: groupedResult.groupId, memberIndex, memberCount: run.length });
                    }
                }
            }
        }
        index = end;
    }
    for (const source of sources) {
        if (scanIds && !scanIds.has(source.messageId)) continue;
        if (groupedSources.has(source.messageId) || rejectedGroupSources.has(source.messageId) || typeof source.text !== "string" || !source.text.trim()) continue;
        const ranges = quoteRanges(source.text);
        const spans = ranges.length ? ranges : (source.text.length <= DIALOGUE_LIMITS.maxExcerptLength ? [[0, source.text.length]] : callbackSentenceSpans(source.text).map(item => [item.start, item.end]));
        for (const [startOffset, endOffset] of spans) {
            if (existingRanges.has(JSON.stringify([source.messageId, startOffset, endOffset]))) continue;
            if (endOffset <= startOffset || endOffset - startOffset > DIALOGUE_LIMITS.maxExcerptLength) continue;
            const later = sources.filter(item => item.sourceOrdinal > source.sourceOrdinal).slice(0, 6);
            const result = await classifyDialogueUnit({ identity, source, startOffset, endOffset, contextSources: later, canonicalSources: sources });
            if (result.status !== "classified" || result.candidate.tier === "routine") continue;
            const added = await addDialogueCandidate(next, result);
            if (added.status === "stored") { next = added.plane; existingRanges.add(JSON.stringify([source.messageId, startOffset, endOffset])); clearReview(source, startOffset, endOffset); }
            else if (added.status === "capacity-review-required") addReview(source, startOffset, endOffset);
        }
    }
    const reviewChanged = JSON.stringify(next.reviewItems || []) !== JSON.stringify(reviewItems);
    if (reviewChanged) next = { ...next, reviewItems: structuredClone(reviewItems), revision: next.revision + 1 };
    else if (!Array.isArray(next.reviewItems)) next = { ...next, reviewItems: structuredClone(reviewItems) };
    const changed = next.revision !== (plane?.revision || 0);
    return { status: reviewItems.length ? "capacity-review-required" : "reconciled", plane: next, changed,
        diagnostics: { capacityReviewRequired: reviewItems.length > 0, omittedCount: reviewItems.length, reviewItems: structuredClone(reviewItems) } };
}
/** Permanent dialogue erasure delegates to the store's atomic ledger/backup scrub. */
export async function eraseDialogueEntries(store, identity, entryIds) {
    if (!store || typeof store.eraseClaims !== "function" || !Array.isArray(entryIds) || !entryIds.length) {
        return { status: "invalid-request", erased: 0 };
    }
    const selected = [...new Set(entryIds.filter(id => typeof id === "string" && id.length > 0))];
    if (!selected.length) return { status: "invalid-request", erased: 0 };
    return store.eraseClaims(identity, selected.map(id => "dialogue:" + id));
}


/** Verify current archive entries for deterministic prompt rendering. Candidates are never renderable. */
export async function verifyDialogueArchiveForRendering({ identity, plane, canonicalSources } = {}) {
    const reject = reason => ({ status: "rejected", reason, entries: [] });
    if (!identity?.valid || !plane || !Array.isArray(plane.archive) || !Array.isArray(plane.candidates) || !Array.isArray(canonicalSources)) return reject("archive-rendering-input-invalid");
    const schema = validateDialoguePlane(plane, identity);
    if (!schema.valid) return reject("archive-plane-invalid");
    const archiveOnly = { ...plane, candidates: [], archive: plane.archive };
    const verified = await verifyDialoguePublication({ identity, plane: archiveOnly, canonicalSources });
    if (verified.status !== "verified" || verified.rejectedEntryIds.length) return reject("archive-provenance-unverified");
    const byId = new Map(canonicalSources.map(source => [source.messageId, source]));
    const entries = [], rangesBySource = new Map();
    for (const item of plane.archive) {
        const source = byId.get(item.source.messageId);
        if (!source || !sourceValid(source, item.source, identity)) return reject("archive-source-stale");
        const exactText = source.text.slice(item.source.startOffset, item.source.endOffset);
        if (!["critical", "high"].includes(item.tier) || item.isVerbatim !== true || typeof item.verbatimText !== "string" || item.verbatimText !== exactText || hasUnpairedSurrogate(exactText)) return reject("archive-excerpt-mismatch");
        const list = rangesBySource.get(source.messageId) || [];
        list.push({ start: item.source.startOffset, end: item.source.endOffset, entryId: item.entryId });
        rangesBySource.set(source.messageId, list);
        const attribution = parseDialogueAttributions(source.text, { characterRegistry: trustedCharacterRegistry(source) })
            .find(record => record.start === item.source.startOffset && record.end === item.source.endOffset);
        const prefix = source.text.slice(0, item.source.startOffset);
        const sentenceStart = Math.max(prefix.lastIndexOf("."), prefix.lastIndexOf("!"), prefix.lastIndexOf("?"),
            prefix.lastIndexOf("\n"), prefix.lastIndexOf("\r"));
        const precedingClause = prefix.slice(sentenceStart + 1);
        const reportedFrame = reported.test(precedingClause) ||
            /\b(?!(?:i|we)\b)(?:you|she|he|they|[\p{L}][\p{L}'’-]{1,50})\s+(?:said|told|asked|replied|whispered|claimed|reported|insisted|wrote)\b/iu.test(precedingClause);
        const reportedSpeechStatus = reportedFrame || attribution?.mode === "reported" || attribution?.nested
            ? "reported" : attribution?.mode === "direct" ? "direct" : "unresolved";
        entries.push({ entryId: item.entryId, messageId: source.messageId, chatId: source.chatId, branchId: source.branchId,
            sourceHash: source.sourceHash, sourceRevision: source.sourceHash, sourceOrdinal: source.sourceOrdinal,
            startOffset: item.source.startOffset, endOffset: item.source.endOffset, exactText, tier: item.tier,
            speakerLabel: item.source.speakerLabel || attribution?.speaker || null,
            speakerIdentityStatus: item.source.speakerIdentityStatus || "unknown", reportedSpeechStatus });
    }
    for (const ranges of rangesBySource.values()) {
        ranges.sort((a,b)=>a.start-b.start||a.end-b.end||a.entryId.localeCompare(b.entryId));
        for(let n=1;n<ranges.length;n++) if(ranges[n].start<ranges[n-1].end || (ranges[n].start===ranges[n-1].start&&ranges[n].end===ranges[n-1].end)) return reject("archive-ranges-overlap-or-duplicate");
    }
    entries.sort((a,b)=>a.sourceOrdinal-b.sourceOrdinal||a.startOffset-b.startOffset||a.entryId.localeCompare(b.entryId));
    return { status: "verified", entries };
}
