import { sha256Hex } from "./runtime-contract.js";

export const DIALOGUE_ARCHIVE_SCHEMA_VERSION = 1;
export const DIALOGUE_CLASSIFIER_VERSION = 1;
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
        a.text === b.text && a.role === b.role && a.speaker === b.speaker &&
        a.speakerId === b.speakerId && a.speakerStatus === b.speakerStatus &&
        a.recipientId === b.recipientId);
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
 *     same chat and branch, contain a callback marker outside a double-quoted
 *     passage, and the marker's sentence must not be third-party reported
 *     speech or a hypothetical.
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
const thirdPartyReportLower = /\b(?:he|she|they|someone|somebody|everyone|people|nobody)\s+(?:said|says|told|tells|claimed|claims|wrote|writes|asked|asks|insisted|reported|whispered|shouted)\b|\baccording to\b/iu;
const thirdPartyReportNamed = /(?<![\p{L}\p{N}])(?!(?:You|I|We|Remember|And|But|So|Then)\b)\p{Lu}\p{Ll}+\s+(?:said|says|told|tells|claimed|claims|wrote|writes|asked|asks|insisted|reported|whispered|shouted)\b/u;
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
function callbackSentences(text) {
    const sentences = [];
    let start = 0, inQuote = false;
    for (let index = 0; index < text.length; index++) {
        const ch = text[index];
        if (ch === "\"") inQuote = !inQuote;
        else if (ch === "\u201C") inQuote = true;
        else if (ch === "\u201D") inQuote = false;
        else if (ch === "\n" || ch === "\r") {
            sentences.push(text.slice(start, index));
            start = index + 1;
            inQuote = false;
        } else if (!inQuote && /[.!?\u2026]/u.test(ch)) {
            let end = index + 1;
            while (end < text.length && /[.!?\u2026'\u2019]/u.test(text[end])) end++;
            if (end >= text.length || /\s/u.test(text[end])) {
                sentences.push(text.slice(start, end));
                start = end;
                index = end - 1;
            }
        }
    }
    sentences.push(text.slice(start));
    return sentences;
}
function insideDoubleQuote(text, offset) {
    let inQuote = false;
    for (let index = 0; index < offset; index++) {
        if (text[index] === "\"") inQuote = !inQuote;
        else if (text[index] === "\u201C") inQuote = true;
        else if (text[index] === "\u201D") inQuote = false;
    }
    return inQuote;
}
function quotedSpans(text) {
    const spans = [];
    const pattern = /"([^"]*)"|\u201C([^\u201D]*)\u201D|\u2018([^\u2019]*)\u2019|(?<![\p{L}\p{N}])'(.+?)'(?![\p{L}\p{N}])/gu;
    for (const match of text.matchAll(pattern)) spans.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? "");
    return spans;
}
function sentenceLinksCandidate(sentence, phraseTokens) {
    for (const marker of sentence.matchAll(CALLBACK_MARKER)) {
        if (insideDoubleQuote(sentence, marker.index)) continue;
        const before = sentence.slice(0, marker.index);
        if (thirdPartyReportLower.test(before) || thirdPartyReportNamed.test(before) || callbackHypothetical.test(sentence)) continue;
        const remainder = sentence.slice(marker.index + marker[0].length);
        if (quotedSpans(remainder).some(span => sameTokens(linkTokens(span), phraseTokens))) return true;
        const tokens = linkTokens(remainder);
        while (tokens.length && CALLBACK_CONNECTORS.has(tokens[0])) tokens.shift();
        if (sameTokens(tokens, phraseTokens)) return true;
    }
    return false;
}
function callbackNamesCandidate(contextSources, exact, candidateOrdinal) {
    if (!isDistinctiveCallbackPhrase(exact) || !Number.isSafeInteger(candidateOrdinal)) return false;
    const phraseTokens = linkTokens(exact);
    return contextSources.some(item => Number.isSafeInteger(item?.sourceOrdinal) && item.sourceOrdinal > candidateOrdinal &&
        typeof item.text === "string" && callbackSentences(item.text).some(sentence => sentenceLinksCandidate(sentence, phraseTokens)));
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
        ref.messageId === source.messageId && ref.sourceHash === source.sourceHash &&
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
    return { schemaVersion: 1, classifierVersion: 1, identity: Object.fromEntries(KEYS.map(k => [k, identity[k]])), candidates: [], archive: [], revision: 0 };
}
export function validateDialoguePlane(plane, identity) {
    if (!plane || plane.schemaVersion !== 1 || plane.classifierVersion !== 1 || !sameIdentity(plane.identity, identity) ||
        !Array.isArray(plane.candidates) || !Array.isArray(plane.archive) || !Number.isSafeInteger(plane.revision) || plane.revision < 0 ||
        plane.candidates.length > DIALOGUE_LIMITS.maxCandidates || plane.archive.length > DIALOGUE_LIMITS.maxArchiveEntries) {
        return { valid: false, errors: ["Dialogue preservation plane identity or schema is invalid."] };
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
            item.source.endBoundary !== "exclusive" || !item.classification ||
            !["deterministic", "model-assisted-verified", "conservative-fallback"].includes(item.classification.source) ||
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
export async function classifyDialogueUnit({ identity, source, startOffset, endOffset, contextSources = [], canonicalSources = null, modelProposal = null, evaluationRevision = 1 }) {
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
    const callbackLinked = callbackNamesCandidate(groundedContext, exact, source.sourceOrdinal);
    const deterministic = classify(exact, callbackLinked ? contextText : contextText.replace(/\b(?:what you said (?:earlier|before)|your exact words|you promised me|remember when you said|that phrase you used)\b/ig, ""));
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
    const sourceRef = {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId, chatId: identity.chatId, branchId: identity.branchId,
        messageId: source.messageId, sourceHash: source.sourceHash, sourceOrdinal: source.sourceOrdinal,
        startOffset, endOffset, sourceLength: source.text.length,
        offsetUnit: "utf16-code-units", endBoundary: "exclusive",
        speakerCharacterId: source.speakerId || null, speakerStatus: source.speakerStatus || "unresolved",
        speakerLabel: source.speaker || null, addresseeCharacterId: source.recipientId || null,
        addresseeStatus: source.recipientId ? "host-recipient-metadata" : "unresolved",
        sceneId: source.sceneId || null
    };
    const entryId = "dialogue:" + await sha256Hex(JSON.stringify(sourceRef));
    const archive = tier === "critical" || tier === "high";
    if (containsCredential(exact)) return { status: "privacy-rejected", candidate: null };
    return { status: "classified", candidate: {
        entryId, source: sourceRef, tier, isVerbatim: archive,
        ...(archive ? { verbatimText: exact } : {}),
        classification: {
            version: 1, source: classificationSource, matchedRuleIds: deterministic.matchedRuleIds,
            contextualFeatures: groundedContext.map(item => ({
                messageId: item?.messageId || null, sourceHash: item?.sourceHash || null,
                sourceOrdinal: item?.sourceOrdinal ?? null,
                feature: callbackLinked && callbackNamesCandidate([item], exact, source.sourceOrdinal) ? "candidate-specific-later-callback" : "adjacent-context"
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
        contextSources, canonicalSources, modelProposal, evaluationRevision: (old.classification.evaluationRevision || 0) + 1 });
    if (next.status !== "classified") return { status: next.status, plane };
    const candidate = next.candidate;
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
    return withoutDialogueEntries(plane, item => hashes.has(item.source.sourceHash) || entryIds.has(item.entryId));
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
        evaluationRevision: item.classification.evaluationRevision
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
        if (JSON.stringify(others) !== JSON.stringify(featureIds)) return false;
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
        messageId: unit.source.messageId, sourceHash: unit.source.sourceHash,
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
        if (!source || source.sourceHash !== item.source.sourceHash ||
            source.chatId !== identity.chatId || source.branchId !== identity.branchId ||
            source.text.length !== item.source.sourceLength ||
            item.source.endOffset > source.text.length) return false;
        return item.verbatimText === undefined ||
            (item.isVerbatim === true &&
                source.text.slice(item.source.startOffset, item.source.endOffset) === item.verbatimText);
    };
    const candidates = plane.candidates.filter(retain);
    const archive = plane.archive.filter(retain);
    if (candidates.length === plane.candidates.length && archive.length === plane.archive.length) return plane;
    return { ...plane, candidates, archive, revision: plane.revision + 1 };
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
