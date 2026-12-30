const SPEECH_VERBS = new Set(["say","says","said","tell","tells","told","ask","asks","asked","reply","replies","replied","answer","answers","answered","whisper","whispers","whispered","shout","shouts","shouted","write","writes","wrote","text","texts","texted","announce","announces","announced","claim","claims","claimed"]);
const CLAUSE_BREAKS = /\b(?:while|when|because|although|whereas|after|before|since|unless|that|but)\b/iu;
const IRREGULAR = new Map([
    ["stole","steal"],["stolen","steal"],["took","take"],["taken","take"],["gave","give"],["given","give"],
    ["went","go"],["gone","go"],["was","be"],["were","be"],["is","be"],["are","be"],["been","be"],
    ["has","have"],["had","have"],["heard","hear"],["saw","see"],["seen","see"],["said","say"],["noticed","notice"],
    ["told","tell"],["asked","ask"],["wrote","write"],["written","write"],["ran","run"],["bought","buy"],
    ["brought","bring"],["left","leave"],["found","find"],["kept","keep"],["made","make"],["sent","send"]
]);
const AUXILIARIES = new Set(["had","has","have","was","were","is","are","been","being","will","would","could","should","might","may","must","did","does","do","not","never"]);
const SUBJECT_ADVERBS = new Set(["still","also","already","again","just","even","quietly","quickly","suddenly"]);
const PERCEPTION_VERBS = new Set(["hear","heard","see","saw","notice","noticed","watch","watched","observe","observed","listen","listened"]);
const STOP_WORDS = new Set(["the","a","an","to","of","for","from","with","at","in","on","into","onto","by","as","that","this","these","those","it","he","she","they","them","his","her","their","was","were","is","are","be","been","being","has","have","had","will","would","could","should","might","may","must","not","never","and","or","but","while","when","because","although","whereas","after","before","since","unless"]);
function words(value) {
    return String(value || "").toLocaleLowerCase().normalize("NFKC").match(/[\p{L}\p{N}']+/gu) || [];
}
function stem(value) {
    if (IRREGULAR.has(value)) return IRREGULAR.get(value);
    if (value.length > 5 && value.endsWith("ing")) return value.slice(0, -3);
    if (value.length > 4 && value.endsWith("ed")) return value.slice(0, -2);
    if (value.length > 4 && value.endsWith("es")) return value.slice(0, -2);
    if (value.length > 3 && value.endsWith("s")) return value.slice(0, -1);
    return value;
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
function occurrences(tokens, alias) {
    const name = words(alias);
    if (!name.length) return [];
    const found = [];
    for (let i = 0; i <= tokens.length - name.length; i++) {
        if (name.every((token, offset) => tokens[i + offset] === token)) found.push({ start: i, end: i + name.length });
    }
    return found;
}
function claimPredicates(claimText) {
    return new Set(words(claimText).filter(token => !STOP_WORDS.has(token)).map(stem));
}
function hasPredicateAfter(tokens, start, predicates, allowInfinitive = false) {
    let index = start;
    while (index < tokens.length && index < start + 5 && (AUXILIARIES.has(tokens[index]) || SUBJECT_ADVERBS.has(tokens[index]))) index++;
    if (allowInfinitive && tokens[index] === "to") index++;
    if (index < tokens.length && predicates.has(stem(tokens[index]))) return true;
    // A coordinated predicate may share the explicit subject: "Mira opened
    // the door and took the key". Do not cross a new noun phrase after "and".
    const conjunction = tokens.indexOf("and", index);
    if (conjunction >= 0 && conjunction - index <= 6) {
        let coordinated = conjunction + 1;
        while (coordinated < tokens.length && (AUXILIARIES.has(tokens[coordinated]) ||
            SUBJECT_ADVERBS.has(tokens[coordinated]))) coordinated++;
        return coordinated < tokens.length && predicates.has(stem(tokens[coordinated]));
    }
    return false;
}
function subjectRoleInClause(clause, aliases, predicates) {
    const tokens = words(clause);
    for (const alias of aliases) for (const match of occurrences(tokens, alias)) {
        const before = tokens.slice(0, match.start);
        const after = tokens.slice(match.end);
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
                    predicates.has(stem(passivePrefix[passiveVerbIndex]))) return true;
            }
        }
        if (atClauseStart && hasPredicateAfter(tokens, match.end, predicates, false)) return true;
        // A perception/communication predicate may introduce an infinitive
        // complement whose explicit subject is the candidate (Mira saw Celeste
        // take the key; Mira asked Celeste to take the key).
        const preceding = before.slice(-2).map(stem);
        if (preceding.some(token => PERCEPTION_VERBS.has(token) || SPEECH_VERBS.has(token)) &&
            hasPredicateAfter(tokens, match.end, predicates, true)) return true;
    }
    return false;
}
function reportedSpeakerInClause(clause, aliases) {
    const tokens = words(clause);
    for (const alias of aliases) for (const match of occurrences(tokens, alias)) {
        let index = match.end;
        while (index < tokens.length && index < match.end + 3 && AUXILIARIES.has(tokens[index])) index++;
        if (SPEECH_VERBS.has(tokens[index])) return true;
    }
    return false;
}
/** Bounded deterministic role resolver. Every identity and role proof is confined to one exact evidence reference. */
export function resolveCharacterRole(candidate, refs, sourceMap, role, claimText = null) {
    if (typeof candidate !== "string" || !candidate.trim()) return { id: null, name: null, status: "unresolved", evidence: [] };
    const predicates = claimPredicates(claimText);
    if (role === "subject" && !predicates.size) return { id: null, name: null, status: "role-not-established", evidence: [] };
    const resolvedCharacters = new Map(), evidence = [];
    for (const ref of Array.isArray(refs) ? refs : []) {
        if (!ref || typeof ref.messageId !== "string" || typeof ref.evidenceQuote !== "string") continue;
        const identity = aliasesForReference(candidate, ref, sourceMap);
        if (!identity) continue;
        if (identity.ambiguous) return { id: null, name: null, status: "ambiguous", evidence: [] };
        const validClauses = [];
        for (const clause of splitClauses(ref.evidenceQuote)) {
            const valid = role === "reported-speaker"
                ? reportedSpeakerInClause(clause, identity.aliases)
                : subjectRoleInClause(clause, identity.aliases, predicates);
            if (valid) validClauses.push(clause);
        }
        if (!validClauses.length) continue;
        resolvedCharacters.set(identity.character.id, identity.character);
        for (const clause of validClauses) evidence.push({ messageId: ref.messageId, sourceHash: ref.sourceHash,
            start: ref.start, end: ref.end, role, clause });
    }
    if (resolvedCharacters.size > 1) return { id: null, name: null, status: "ambiguous", evidence: [] };
    if (!resolvedCharacters.size) return { id: null, name: null,
        status: role === "reported-speaker" ? "reported-speech-not-established" : "role-not-established", evidence: [] };
    const character = [...resolvedCharacters.values()][0];
    return { id: character.id, name: character.name || candidate.trim(),
        status: "resolved-from-host-registry-and-role-evidence", evidence };
}
