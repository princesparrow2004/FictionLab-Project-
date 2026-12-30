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


/** Quote-level speaker extraction. Host message-author metadata is intentionally ignored. */
const ATTRIBUTION_VERBS = new Set(["said","says","say","told","tell","tells","asked","asks","ask","replied","replies","whispered","whispers","muttered","called","shouted","answered","reminded","thought","thinks","wondered"]);
const ATTRIBUTION_PEOPLE = /\b(?:a|an|the)\s+(girl|boy|woman|man|person|guard|soldier|stranger|child|voice|doctor|teacher|sister|brother|mother|father|officer|friend|visitor|student)\b/giu;
function attrNorm(value) { return String(value || "").normalize("NFKC").replace(/[’‘]/gu,"'").trim(); }
function attrRegistry(name, registry) {
    const key=attrNorm(name).toLocaleLowerCase();
    const found=(Array.isArray(registry)?registry:[]).filter(item=>item && typeof item.id==="string" && item.id.trim() &&
        [item.name,...(Array.isArray(item.aliases)?item.aliases:[])].some(alias=>typeof alias==="string" && attrNorm(alias).toLocaleLowerCase()===key));
    return found.length===1?found[0]:null;
}
function attrQuotes(text) {
    const result=[], stack=[], pairs={"“":"”","‘":"’",'"':'"',"'":"'"};
    const word=ch=>Boolean(ch && /[\p{L}\p{N}]/u.test(ch));
    for(let i=0;i<text.length;i++){
        const ch=text[i];
        if(ch==="\n"||ch==="\r"){while(stack.length){const q=stack.pop();result.push({...q,end:i,closed:false});}continue;}
        if(stack.length && ch===stack[stack.length-1].close && !(ch==="'"&&word(text[i-1])&&word(text[i+1]))){
            const q=stack.pop();result.push({...q,end:i+1,closed:true});continue;
        }
        if(pairs[ch] && !(ch==="'"&&(word(text[i-1])||!word(text[i+1])))) stack.push({start:i,close:pairs[ch],depth:stack.length});
    }
    while(stack.length){const q=stack.pop();result.push({...q,end:text.length,closed:false});}
    for(const match of text.matchAll(/\*([^*\r\n]+)\*/gu)) result.push({start:match.index,end:match.index+match[0].length,depth:0,closed:true,italic:true});
    return result.sort((a,b)=>a.start-b.start||a.depth-b.depth);
}
function attrPeople(text, registry) {
    const people=[];
    const add=value=>{const key=attrNorm(value).toLocaleLowerCase();if(key&&!people.some(p=>attrNorm(p).toLocaleLowerCase()===key))people.push(value);};
    for(const item of Array.isArray(registry)?registry:[]) if(item?.name && text.toLocaleLowerCase().includes(item.name.toLocaleLowerCase())) add(item.name);
    for(const match of text.matchAll(ATTRIBUTION_PEOPLE)) add(match[1]);
    const nonNames=new Set(["the","a","an","if","when","while","you","your","she","he","they","it","no","yes","ready","move","close","stay","come","wait","enough","fine","go","i"]);
    for(const match of text.matchAll(/\b([A-Z][\p{L}'’-]{1,40})\b/gu)) if(!nonNames.has(match[1].toLocaleLowerCase())) add(match[1]);
    return people;
}
function attrPrefixTag(value) {
    return value.match(/(?:^|[\s.!?])\[([^\]\r\n]{1,80})\]\s*(?:\([^)\r\n]{1,80}\))?\s*:\s*$/u)?.[1]?.trim()
        || value.match(/(?:^|[\s.!?])\[([^\]\r\n]{1,80})\]\s*\([^)\r\n]{1,80}\)\s*$/u)?.[1]?.trim()
        || value.match(/(?:^|[\s.!?])([A-Z][\p{L}'’-]{1,50})\s*:\s*$/u)?.[1]?.trim() || null;
}
function attrTrailingTag(value) {
    const match=value.match(/^\s*,?\s*(?:\[([^\]]+)\]|([A-Z][\p{L}'’-]{1,50})|(she|he|they))\s+(said|says|asked|asks|told|replied|whispered|muttered|called|shouted|reminded|answered|thought)\b/iu)
        || value.match(/^\s*,?\s*(said|says|asked|asks|told|replied|whispered|called|shouted)\s+([A-Z][\p{L}'’-]{1,50})\b/iu);
    return match ? (match[4] ? {name:match[1]||match[2]||match[3],verb:match[4]} : {name:match[2],verb:match[1]}) : null;
}
function attrActionBeat(value) {
    const match=value.match(/(?:^|[.!?]\s+)([A-Z][\p{L}'’-]{1,50})\s+(?:set|glanced|shrugged|nodded|turned|looked|smiled|sighed|laughed|gestured|leaned|stood|sat|raised|lowered|folded|paused|watched|closed|opened)\b([^.!?]*)(?:[.!?]+)?\s*$/u);
    if(!match || /(?:,|\band\b)\s+[A-Z][\p{L}'’-]{1,50}\b/u.test(match[2])) return null;
    return match[1];
}
function attrResolve(name, registry) {
    if(!name) return {status:"unknown",speaker:null,speakerId:null};
    const literal = attrNorm(name);
    if (/^(?:she|he|they|a voice)$/iu.test(literal)) return {status:"unresolved",speaker:literal,speakerId:null};
    const match=attrRegistry(literal,registry);
    return match
        ? {status:"known",speaker:literal,speakerId:match.id}
        : {status:"unresolved",speaker:literal,speakerId:null};
}
/**
 * Returns one record per quoted span, including nested spans, plus unquoted
 * reported/negated speech acts. A character ID is emitted only for one exact
 * registry name/alias match. Message speaker fields are never consulted.
 */
export function parseDialogueAttributions(input,{characterRegistry=[]}={}) {
    const text=String(input||""), quotes=attrQuotes(text), records=[];
    const paragraphRanges=[];
    let start=0;
    for(const separator of text.matchAll(/\r?\n[ \t]*\r?\n/gu)){
        if(text.slice(start,separator.index).trim()) paragraphRanges.push({start,end:separator.index});
        start=separator.index+separator[0].length;
    }
    if(text.slice(start).trim()) paragraphRanges.push({start,end:text.length});
    for(const paragraph of paragraphRanges){
        const local=quotes.filter(q=>q.start>=paragraph.start&&q.end<=paragraph.end);
        let carried=null, previousEnd=paragraph.start;
        for(let i=0;i<local.length;i++){
            const q=local[i], parent=local.find(p=>p.depth<q.depth&&p.start<q.start&&p.end>=q.end);
            const before=text.slice(paragraph.start,q.start), after=text.slice(q.end,paragraph.end);
            const prefix=attrPrefixTag(before), trailing=attrTrailingTag(after), beat=attrActionBeat(before);
            const boundVerb=before.match(/(?:^|[.!?]\s+)([A-Z][\p{L}'’-]{1,50})\s+(?:said|says|asked|asks|told|replied|whispered|called|shouted|reminded|answered)\s+(?:the\s+)?(?:girl|boy|woman|man|guard|soldier|stranger|child|doctor|teacher|[A-Z][\p{L}'’-]{1,50})[^.!?]*[,;:]\s*$/u);
            const prefixContext=text.slice(previousEnd,q.start);
            const prefixTags=[...prefixContext.matchAll(/\[([^\]]+)\]\s*(?:\([^)]*\))?\s*:/gu)].map(match=>match[1].trim())
                .concat([...prefixContext.matchAll(/(?:^|[.!?]\s+)([A-Z][\p{L}'’-]{1,50})\s*:/gu)].map(match=>match[1].trim()));
            const distinctTags=new Set(prefixTags.map(name=>name.toLocaleLowerCase()));
            const namedConflict=(prefix && trailing?.name && !/^(she|he|they)$/iu.test(trailing.name) &&
                attrNorm(prefix).toLocaleLowerCase()!==attrNorm(trailing.name).toLocaleLowerCase()) ||
                (beat && trailing?.name && !/^(she|he|they)$/iu.test(trailing.name) &&
                attrNorm(beat).toLocaleLowerCase()!==attrNorm(trailing.name).toLocaleLowerCase()) ||
                (prefix && beat && attrNorm(prefix).toLocaleLowerCase()!==attrNorm(beat).toLocaleLowerCase());
            const conflict=distinctTags.size>1 || namedConflict || !q.closed;
            let label=conflict?null:(prefix || trailing?.name || beat || boundVerb?.[1] || null);
            if(label && /^(she|he|they)$/iu.test(label)){
                const people=attrPeople(text.slice(0,q.start),characterRegistry);
                label=people.length===1 && /^[A-Z][\p{L}'’-]{1,40}$/u.test(people[0])?people[0]:null;
            }
            if(!label && !parent && carried && !conflict && i>0 && local[i-1].closed){
                // Only an explicitly connected interrupted utterance may resume.
                const continuation=text.slice(previousEnd,q.start).match(/^\s*(?:\[([^\]]+)\]|([A-Z][\p{L}'’-]{1,50}))\s+(?:said|says|asked|asks|told|replied|whispered|muttered|called|shouted|answered)\b[^.!?]*,\s*$/u);
                const resumed=continuation && (continuation[1]||continuation[2]);
                if(resumed && attrNorm(resumed).toLocaleLowerCase()===attrNorm(carried.speaker).toLocaleLowerCase()) label=carried.speaker;
            }
            if(parent) label=null;
            const content=text.slice(q.start+1,Math.max(q.start+1,q.end-(q.closed?1:0)));
            const thought=Boolean(q.italic) || trailing?.verb?.toLowerCase()==="thought" || /\bthought\b/iu.test(after.slice(0,50));
            const hypothetical=/^\s*(?:if\s+(?!(?:you|i|we)\b)[^,]{1,80},|what if\b|suppose\b|supposing\b|imagine\b|hypothetically\b)/iu.test(content);
            const mode=parent?"reported":thought?"thought":hypothetical?"hypothetical":"direct";
            const resolved=attrResolve(label,characterRegistry);
            const listenerMatch=before.match(/\b(?:told|asked|asks|replied to|answered)\s+((?:the\s+)?(?:girl|boy|woman|man|guard|soldier|stranger|child|doctor|teacher)\b[^,.;!?]*)/iu)
                || before.match(/\b(?:told|asked|asks|answered)\s+([A-Z][\p{L}'’-]{1,50})\b/u);
            records.push({start:q.start,end:q.end,text:content,status:resolved.status,speaker:resolved.speaker,speakerId:resolved.speakerId,
                listener:parent?null:(listenerMatch?.[1]?.trim()||null),mode,nested:Boolean(parent),unverifiedClaim:Boolean(parent||hypothetical)});
            if(!parent && resolved.speaker) carried={ speaker: resolved.speaker, status: resolved.status, speakerId: resolved.speakerId };
            previousEnd=q.end;
        }
        if(!local.length){
            const negated=text.slice(paragraph.start,paragraph.end).match(/\b([A-Z][\p{L}'’-]{1,50})\s+(never|not|didn't|doesn't|don't)\s+(?:ever\s+)?(?:say|said|tell|told|ask|asked)\b/iu);
            const reported=text.slice(paragraph.start,paragraph.end).match(/\b([A-Z][\p{L}'’-]{1,50})\s+(told|said|asked)\s+([A-Z][\p{L}'’-]{1,50})\s+that\b/u);
            const act=negated||reported;
            if(act){
                const resolved=negated?{status:"unknown",speaker:null,speakerId:null}:attrResolve(act[1],characterRegistry);
                records.push({start:paragraph.start+act.index,end:paragraph.start+act.index+act[0].length,text:act[0],
                    status:resolved.status,speaker:resolved.speaker,speakerId:resolved.speakerId,
                    listener:reported?reported[3]:null,mode:negated?"negated":"reported",nested:false,unverifiedClaim:Boolean(negated)});
            }
        }
        const nonSpeech=text.slice(paragraph.start,paragraph.end).match(/\b(?:the\s+)?(?:sign|note|letter|book|screen|recording|poster|message|display|notice)\s+(?:read|reads|said|says)\b/iu);
        if(nonSpeech && local.length){
            const first=records.find(item=>item.start===local[0].start);
            if(first) Object.assign(first,{status:"unknown",speaker:null,speakerId:null,listener:null,mode:"non-speech"});
        }
    }
    return records.sort((a,b)=>a.start-b.start);
}

/** Identity-dependent callback links require two independently known matching registry IDs. */
export function attributionIdentityAllowsCallback(sourceAttribution, callbackAttribution) {
    return Boolean(sourceAttribution?.status==="known" && callbackAttribution?.status==="known" &&
        typeof sourceAttribution.speakerId==="string" && sourceAttribution.speakerId &&
        sourceAttribution.speakerId===callbackAttribution.speakerId);
}
