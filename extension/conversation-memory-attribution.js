const SPEECH_VERBS = new Set(["say","says","said","tell","tells","told","ask","asks","asked","reply","replies","replied","answer","answers","answered","whisper","whispers","whispered","shout","shouts","shouted","write","writes","wrote","text","texts","texted","announce","announces","announced","claim","claims","claimed"]);
const IRREGULAR = new Map([["stole","steal"],["stolen","steal"],["took","take"],["taken","take"],["gave","give"],["given","give"],["went","go"],["gone","go"],["was","be"],["were","be"],["is","be"],["are","be"],["has","have"],["had","have"]]);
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
function mentions(text, alias) {
    const haystack = words(text).join(" "), needle = words(alias).join(" ");
    return Boolean(needle) && (" " + haystack + " ").includes(" " + needle + " ");
}
function clauses(text) {
    return String(text || "").replace(/[“”]/g, '"').split(/(?:[.!?;]+|,\s*(?=[A-Z]))/u)
        .flatMap(part => part.split(/\b(?:that|while|when|because|although|whereas|after|before|since|unless)\b/iu))
        .map(part => part.trim()).filter(Boolean);
}
function aliasMatches(candidate, refs, sourceMap) {
    const registry = new Map();
    for (const ref of refs) for (const item of sourceMap.get(ref.messageId)?.characterRegistry || []) {
        if (!item || typeof item.id !== "string" || typeof item.name !== "string" || !Array.isArray(item.aliases)) continue;
        registry.set(item.id, item);
    }
    const key = candidate.trim().toLocaleLowerCase();
    return [...registry.values()].filter(item => [item.name, ...item.aliases].some(alias =>
        typeof alias === "string" && alias.trim().toLocaleLowerCase() === key));
}
function subjectRoleInClause(clause, aliases, claimText) {
    const claimWords = new Set(words(claimText).map(stem));
    const tokens = words(clause);
    const claimHasReportedPredicate = /\b(?:promis(?:e|ed|es)|vow(?:ed|s)?|threaten(?:ed|s)?|confess(?:ed|es)?|admit(?:ted|s)?|warn(?:ed|s)?)\b/i.test(claimText);
    for (const alias of aliases) {
        const name = words(alias);
        if (!name.length) continue;
        for (let i = 0; i <= tokens.length - name.length; i++) {
            if (!name.every((token, offset) => tokens[i + offset] === token)) continue;
            const after = tokens.slice(i + name.length, i + name.length + 4);
            const before = tokens.slice(Math.max(0, i - 4), i);
            const verb = after.find(token => !["the","a","an","had","has","have","was","were","is","are","will","would","could","should","to","not"].includes(token));
            const actorBefore = before.some(token => token === "by");
            const passiveAgent = actorBefore && /\b(?:was|were|is|are|been|being)\b/i.test(clause);
            const predicateMatches = after.some(token => claimWords.has(stem(token))) ||
                (passiveAgent && tokens.some(token => claimWords.has(stem(token)))) ||
                (claimHasReportedPredicate && after.some(token => SPEECH_VERBS.has(token)));
            if ((passiveAgent || (i === 0 && verb && !["listened","heard","watched","saw","noticed","followed"].includes(verb))) &&
                predicateMatches) return true;
        }
    }
    return false;
}
function reportedSpeakerInClause(clause, aliases) {
    const tokens = words(clause);
    for (const alias of aliases) {
        const name = words(alias);
        for (let i = 0; i <= tokens.length - name.length; i++) {
            if (!name.every((token, offset) => tokens[i + offset] === token)) continue;
            const next = tokens.slice(i + name.length, i + name.length + 3);
            if (next.some(token => SPEECH_VERBS.has(token))) return true;
        }
    }
    return false;
}
/** Conservative role resolver. Evidence references are never combined to satisfy a role. */
export function resolveCharacterRole(candidate, refs, sourceMap, role, claimText = null) {
    if (typeof candidate !== "string" || !candidate.trim()) return { id: null, name: null, status: "unresolved", evidence: [] };
    const matches = aliasMatches(candidate, refs, sourceMap);
    if (matches.length !== 1) return { id: null, name: null, status: matches.length > 1 ? "ambiguous" : "unresolved", evidence: [] };
    const character = matches[0], aliases = [character.name, ...character.aliases].filter(Boolean);
    const evidence = [];
    for (const ref of refs) {
        const quote = ref.evidenceQuote;
        if (typeof quote !== "string") continue;
        for (const clause of clauses(quote)) {
            const valid = role === "reported-speaker"
                ? reportedSpeakerInClause(clause, aliases)
                : subjectRoleInClause(clause, aliases, claimText);
            if (valid) evidence.push({ messageId: ref.messageId, sourceHash: ref.sourceHash,
                start: ref.start, end: ref.end, role, clause });
        }
    }
    if (!evidence.length) return { id: null, name: null,
        status: role === "reported-speaker" ? "reported-speech-not-established" : "role-not-established", evidence: [] };
    return { id: character.id, name: character.name || candidate.trim(),
        status: "resolved-from-host-registry-and-role-evidence", evidence };
}
