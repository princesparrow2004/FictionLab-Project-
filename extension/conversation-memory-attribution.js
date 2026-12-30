const SPEECH_VERBS = new Set(["say","says","said","tell","tells","told","ask","asks","asked","reply","replies","replied","answer","answers","answered","whisper","whispers","whispered","shout","shouts","shouted","write","writes","wrote","text","texts","texted","announce","announces","announced","claim","claims","claimed"]);
const CLAUSE_BREAKS = /\b(?:while|when|because|although|whereas|after|before|since|unless|that|but)\b/iu;
const IRREGULAR = new Map([
    ["stole","steal"],["stolen","steal"],["took","take"],["taken","take"],["gave","give"],["given","give"],
    ["went","go"],["gone","go"],["was","be"],["were","be"],["is","be"],["are","be"],["been","be"],
    ["has","have"],["had","have"],["heard","hear"],["saw","see"],["seen","see"],["said","say"],["noticed","notice"],
    ["told","tell"],["asked","ask"],["wrote","write"],["written","write"],["ran","run"],["bought","buy"],
    ["brought","bring"],["left","leave"],["found","find"],["kept","keep"],["made","make"],["sent","send"],
    ["listened","listen"],["watched","watch"],["observed","observe"],["replied","reply"],["answered","answer"],
    ["whispered","whisper"],["shouted","shout"],["texted","text"],["announced","announce"],["claimed","claim"],
    ["returned","return"],["entered","enter"],["agreed","agree"],["refused","refuse"],["promised","promise"],
    ["opened","open"],["described","describe"],["received","receive"],["waited","wait"],["held","hold"],
    ["holding","hold"],["taking","take"],["giving","give"],["finding","find"],["making","make"],["keeping","keep"]
]);
const PREDICATE_ROOTS = new Set([
    "say","tell","ask","reply","answer","whisper","shout","write","text","announce","claim",
    "take","steal","give","go","be","have","hear","see","notice","watch","observe","listen",
    "run","buy","bring","leave","find","keep","make","send","hold","return","enter","agree",
    "refuse","promise","open","describe","receive","wait","speak","speak","come","get","put",
    "move","walk","look","turn","break","choose","know","think","feel","become","remain",
    "start","stop","finish","arrive","depart","meet","call","show","tell","ask","allow",
    "help","need","want","try","use","carry","throw","catch","lock","unlock","hide","reveal",
    "sign","record","confirm","deny","accept","reject","remember","forget","decide","plan",
    "explain","report","warn","admit","confess","vow","threaten","promise","agree","refuse"
]);
const PREDICATE_FORMS = new Map();
function addPredicateForm(form, root) { PREDICATE_FORMS.set(form, root); }
for (const root of PREDICATE_ROOTS) {
    addPredicateForm(root, root);
    if (root.endsWith("e")) {
        addPredicateForm(root + "s", root);
        addPredicateForm(root + "d", root);
        addPredicateForm(root.slice(0, -1) + "ing", root);
    } else if (/[bcdfghjklmnpqrstvwxyz]y$/u.test(root)) {
        addPredicateForm(root.slice(0, -1) + "ies", root);
        addPredicateForm(root.slice(0, -1) + "ied", root);
        addPredicateForm(root + "ing", root);
    } else {
        addPredicateForm(root + "s", root);
        addPredicateForm(root + "ed", root);
        addPredicateForm(root + "ing", root);
    }
    if (/[sxz]$/.test(root) || /(ch|sh|o)$/.test(root)) addPredicateForm(root + "es", root);
}
for (const [form, root] of IRREGULAR) addPredicateForm(form, root);
const AUXILIARIES = new Set(["had","has","have","was","were","is","are","been","being","will","would","could","should","might","may","must","did","does","do","not","never"]);
const SUBJECT_ADVERBS = new Set(["still","also","already","again","just","even","quietly","quickly","suddenly","reportedly"]);
const PERCEPTION_VERBS = new Set(["hear","heard","see","saw","notice","noticed","watch","watched","observe","observed","listen","listened"]);
const STOP_WORDS = new Set(["the","a","an","to","of","for","from","with","at","in","on","into","onto","by","as","that","this","these","those","it","he","she","they","them","his","her","their","was","were","is","are","be","been","being","has","have","had","will","would","could","should","might","may","must","not","never","and","or","but","while","when","because","although","whereas","after","before","since","unless"]);
function words(value) {
    return String(value || "").toLocaleLowerCase().normalize("NFKC").match(/[\p{L}\p{N}']+/gu) || [];
}
function predicateRoot(value) {
    if (IRREGULAR.has(value)) return IRREGULAR.get(value);
    return PREDICATE_FORMS.get(value) || null;
}
function splitClauses(text) {
    return String(text || "").replace(/[“”]/g, '"').split(/[.!?;]+/u)
        .flatMap(part => part.split(CLAUSE_BREAKS))
        .map(part => part.trim()).filter(Boolean);
}
function aliasesForReference(candidate, ref, sourceMap) {
    const supplied = sourceMap.get(ref.messageId);
    const registry = Array.isArray(supplied?.characterRegistry) ? supplied.characterRegistry : [];
    const key = candidate.trim().toLocaleLowerCase().normalize("NFKC");
    const matches = registry.filter(item => item && typeof item.id === "string" &&
        typeof item.name === "string" && Array.isArray(item.aliases) &&
        [item.name, ...item.aliases].some(alias => typeof alias === "string" &&
            alias.trim().toLocaleLowerCase().normalize("NFKC") === key));
    if (matches.length > 1) return { ambiguous: true, aliases: matches.flatMap(item => [item.name, ...item.aliases]).filter(Boolean) };
    return matches.length === 1 ? { character: matches[0], aliases: [matches[0].name, ...matches[0].aliases].filter(Boolean) } : null;
}
function tokenSpans(value) {
    const spans = [];
    const regex = /[\p{L}\p{N}']+/gu;
    let match;
    while ((match = regex.exec(String(value || "").normalize("NFKC")))) spans.push({ value: match[0].toLocaleLowerCase(), start: match.index, end: regex.lastIndex });
    return spans;
}
function occurrences(tokens, alias) {
    const name = words(alias);
    if (!name.length) return [];
    const found = [];
    for (let i = 0; i <= tokens.length - name.length; i++) {
        if (name.every((token, offset) => tokens[i + offset] === token)) found.push({ start: i, end: i + name.length });
    }
    return found;
}
function isVocative(clause, match) {
    const spans = tokenSpans(clause);
    if (match.start !== 0 || !spans[match.end - 1]) return false;
    return /^\s*,/u.test(String(clause).slice(spans[match.end - 1].end));
}
function claimPredicates(claimText) {
    return new Set(words(claimText).filter(token => !STOP_WORDS.has(token))
        .map(predicateRoot).filter(Boolean));
}
function hasPredicateAfter(tokens, start, predicates, allowInfinitive = false) {
    let index = start;
    while (index < tokens.length && index < start + 5 &&
        (AUXILIARIES.has(tokens[index]) || SUBJECT_ADVERBS.has(tokens[index]))) index++;
    if (allowInfinitive && tokens[index] === "to") index++;
    if (index < tokens.length && predicates.has(predicateRoot(tokens[index]))) return true;
    const conjunction = tokens.indexOf("and", index);
    if (conjunction >= 0 && conjunction - index <= 6) {
        let coordinated = conjunction + 1;
        while (coordinated < tokens.length && (AUXILIARIES.has(tokens[coordinated]) ||
            SUBJECT_ADVERBS.has(tokens[coordinated]))) coordinated++;
        return coordinated < tokens.length && predicates.has(predicateRoot(tokens[coordinated]));
    }
    return false;
}
function subjectRoleInClause(clause, aliases, predicates) {
    const tokens = words(clause);
    for (const alias of aliases) for (const match of occurrences(tokens, alias)) {
        if (isVocative(clause, match)) continue;
        const before = tokens.slice(0, match.start);
        const atClauseStart = before.length === 0;
        const explicitPassiveAgent = tokens[match.start - 1] === "by" &&
            before.some(token => ["was","were","is","are","been","being"].includes(token));
        if (explicitPassiveAgent) {
            const passivePrefix = tokens.slice(0, match.start - 1);
            const auxiliaryIndex = passivePrefix.reduce((last, token, index) =>
                ["was","were","is","are","been","being"].includes(token) ? index : last, -1);
            if (auxiliaryIndex >= 0) {
                let passiveVerbIndex = auxiliaryIndex + 1;
                while (passiveVerbIndex < passivePrefix.length &&
                    (AUXILIARIES.has(passivePrefix[passiveVerbIndex]) ||
                        SUBJECT_ADVERBS.has(passivePrefix[passiveVerbIndex]))) passiveVerbIndex++;
                if (passiveVerbIndex < passivePrefix.length &&
                    predicates.has(predicateRoot(passivePrefix[passiveVerbIndex]))) return true;
            }
        }
        if (atClauseStart && hasPredicateAfter(tokens, match.end, predicates, false)) return true;
        const preceding = before.slice(-2).map(predicateRoot);
        // A by-phrase agent of a passive speech act does not inherit the
        // understood subject of that speech act's infinitive complement.
        const isPassiveSpeechAgent = tokens[match.start - 1] === "by" &&
            before.some(token => ["was","were","is","are","been","being"].includes(token)) &&
            preceding.some(token => token && SPEECH_VERBS.has(token));
        if (!isPassiveSpeechAgent &&
            preceding.some(token => token && (PERCEPTION_VERBS.has(token) || SPEECH_VERBS.has(token))) &&
            hasPredicateAfter(tokens, match.end, predicates, true)) return true;
    }
    return false;
}
function reportedSpeakerInClause(clause, aliases) {
    const tokens = words(clause);
    for (const alias of aliases) for (const match of occurrences(tokens, alias)) {
        if (isVocative(clause, match)) continue;
        let index = match.end;
        let hasPassiveBe = false;
        while (index < tokens.length && index < match.end + 4 && AUXILIARIES.has(tokens[index])) {
            if (["be","been","being","was","were","is","are"].includes(tokens[index])) hasPassiveBe = true;
            index++;
        }
        // A be-auxiliary followed by a speech verb marks the candidate as a
        // passive recipient/subject, not the grammatical speaker.
        if (hasPassiveBe && SPEECH_VERBS.has(tokens[index])) continue;
        if (SPEECH_VERBS.has(tokens[index])) return true;
    }
    return false;
}
/** Bounded deterministic role resolver. Every reference in a conjunctive group must independently prove identity and role. */
export function resolveCharacterRole(candidate, refs, sourceMap, role, claimText = null) {
    if (typeof candidate !== "string" || !candidate.trim()) return { id: null, name: null, status: "unresolved", evidence: [] };
    const predicates = claimPredicates(claimText);
    if (role === "subject" && !predicates.size) return { id: null, name: null, status: "role-not-established", evidence: [] };
    const references = Array.isArray(refs) ? refs : [];
    if (!references.length) return { id: null, name: null, status: role === "reported-speaker" ? "reported-speech-not-established" : "role-not-established", evidence: [] };
    let resolvedCharacter = null;
    const evidence = [];
    for (const ref of references) {
        if (!ref || typeof ref.messageId !== "string" || typeof ref.evidenceQuote !== "string") {
            return { id: null, name: null, status: "role-not-established", evidence: [] };
        }
        const identity = aliasesForReference(candidate, ref, sourceMap);
        if (!identity) return { id: null, name: null, status: "role-not-established", evidence: [] };
        if (identity.ambiguous) return { id: null, name: null, status: "ambiguous", evidence: [] };
        if (resolvedCharacter && resolvedCharacter.id !== identity.character.id) {
            return { id: null, name: null, status: "ambiguous", evidence: [] };
        }
        const validClauses = splitClauses(ref.evidenceQuote).filter(clause => role === "reported-speaker"
            ? reportedSpeakerInClause(clause, identity.aliases)
            : subjectRoleInClause(clause, identity.aliases, predicates));
        if (!validClauses.length) return { id: null, name: null,
            status: role === "reported-speaker" ? "reported-speech-not-established" : "role-not-established", evidence: [] };
        resolvedCharacter = identity.character;
        for (const clause of validClauses) evidence.push({ messageId: ref.messageId, sourceHash: ref.sourceHash,
            start: ref.start, end: ref.end, role, clause });
    }
    return { id: resolvedCharacter.id, name: resolvedCharacter.name || candidate.trim(),
        status: "resolved-from-host-registry-and-role-evidence", evidence };
}
