import { sha256Hex } from "./runtime-contract.js";
import { MEMORY_MODEL_VERSION, MEMORY_CLAIM_KINDS, buildIncrementalMemorySummaries, reconcileStructuredClaimAttribution } from "./conversation-memory-structured.js";
import { createEmptyDialoguePlane, validateDialoguePlane, filterDialoguePlaneByErasureLedger, reconcileDialoguePlaneSources } from "./conversation-memory-dialogue.js";
import {
    createEmptyKnowledgePlane, validateKnowledgePlane, reconcileKnowledgePlane, eraseKnowledgeRecords,
    applyKnowledgeErasureLedger as filterKnowledgePlaneByErasureLedger
} from "./conversation-memory-knowledge.js";
import { isModelGeneratedSummary } from "./conversation-memory-shared.js";

export const CONVERSATION_MEMORY_SCHEMA_VERSION = 1;
export const MEMORY_SOURCE_ID_FIELD = "fictionlabMemorySourceId";

export { isModelGeneratedSummary };

function encodeKeyPart(value) {
    const bytes = new TextEncoder().encode(String(value));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function createId() {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    return "flm-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

export function resolveConversationMemoryIdentity(context = {}) {
    let chatId = context.chatId ?? context.chatMetadata?.chatId;
    if ((chatId === null || chatId === undefined || String(chatId).trim() === "") && typeof context.getCurrentChatId === "function") {
        try { chatId = context.getCurrentChatId(); } catch { /* identity remains unavailable */ }
    }
    if (chatId === null || chatId === undefined || String(chatId).trim() === "") {
        return { valid: false, error: "SillyTavern did not provide a stable chat ID." };
    }
    let scopeKind, scopeId;
    if (context.groupId !== null && context.groupId !== undefined && String(context.groupId).trim()) {
        scopeKind = "group";
        scopeId = String(context.groupId);
    } else {
        const character = context.characters?.[context.characterId];
        scopeId = character?.avatar || context.characterAvatar || null;
        scopeKind = "character";
        if (typeof scopeId !== "string" || !scopeId.trim()) {
            return { valid: false, error: "A stable character avatar or group identity is unavailable." };
        }
    }
    const normalizedChatId = String(chatId);
    const normalizedScopeId = String(scopeId);
    const integrity = context.chatMetadata?.integrity;
    const hasIntegrity = typeof integrity === "string" && integrity.trim();
    const branchId = hasIntegrity ? integrity.trim() : "chat:" + normalizedChatId;
    const scopeKey = scopeKind + ":" + encodeKeyPart(normalizedScopeId);
    return {
        valid: true, scopeKind, scopeId: normalizedScopeId, chatId: normalizedChatId,
        branchId, branchIdentitySource: hasIntegrity ? "host-integrity" : "chat-id-fallback",
        scopeKey,
        storageKey: "memory:v1:" + scopeKind + ":" + encodeKeyPart(normalizedScopeId) + ":" +
            encodeKeyPart(normalizedChatId) + ":" + encodeKeyPart(branchId)
    };
}

function ensureExtra(owner) {
    if (!owner.extra || typeof owner.extra !== "object" || Array.isArray(owner.extra)) owner.extra = {};
    return owner.extra;
}

/**
 * Assigns an extension-owned stable ID to each host message. Message-array
 * indexes are deliberately not persisted as provenance. The ID is copied into
 * each swipe's extra metadata so changing the active swipe does not lose it.
 */
export function ensureMessageProvenance(chat, options = {}) {
    if (!Array.isArray(chat)) return { changed: false, messageIds: [] };
    const makeId = options.createId || createId;
    let changed = false;
    const messageIds = [];
    const usedIds = new Set();
    for (const message of chat) {
        if (!message || typeof message !== "object" || Array.isArray(message)) continue;
        const extra = ensureExtra(message);
        let id = typeof extra[MEMORY_SOURCE_ID_FIELD] === "string" && extra[MEMORY_SOURCE_ID_FIELD].trim()
            ? extra[MEMORY_SOURCE_ID_FIELD]
            : null;
        if (!id || usedIds.has(id)) {
            do { id = makeId(); } while (!id || usedIds.has(id));
            extra[MEMORY_SOURCE_ID_FIELD] = id;
            changed = true;
        }
        usedIds.add(id);
        if (Array.isArray(message.swipes)) {
            if (!Array.isArray(message.swipe_info)) {
                message.swipe_info = message.swipes.map(() => ({ extra: { [MEMORY_SOURCE_ID_FIELD]: id } }));
                changed = true;
            } else {
                for (let i = 0; i < message.swipes.length; i++) {
                    if (!message.swipe_info[i] || typeof message.swipe_info[i] !== "object") {
                        message.swipe_info[i] = {};
                        changed = true;
                    }
                    const swipeExtra = ensureExtra(message.swipe_info[i]);
                    if (swipeExtra[MEMORY_SOURCE_ID_FIELD] !== id) {
                        swipeExtra[MEMORY_SOURCE_ID_FIELD] = id;
                        changed = true;
                    }
                }
            }
        }
        messageIds.push(id);
    }
    return { changed, messageIds };
}

function buildCharacterRegistryFromList(list) {
    const byId = new Map();
    for (const character of Array.isArray(list) ? list : []) {
        if (!character || typeof character !== "object") continue;
        const avatar = typeof character.avatar === "string" ? character.avatar : "";
        if (!avatar.trim()) continue;
        const id = typeof character.id === "string" && character.id.trim() ? character.id : "character:" + avatar;
        const name = typeof character.name === "string" ? character.name.trim() : "";
        const aliases = [...new Set([name, ...(Array.isArray(character.aliases) ? character.aliases : []),
            ...(Array.isArray(character.alternate_names) ? character.alternate_names : [])]
            .filter(value => typeof value === "string" && value.trim()).map(value => value.trim()))];
        const existing = byId.get(id);
        const names = [...new Set([existing?.name, name].filter(Boolean))].sort((a, b) => a.localeCompare(b));
        byId.set(id, {
            id, name: names[0] || "", avatar,
            aliases: [...new Set([...(existing?.aliases || []), ...aliases])].sort((a, b) => a.localeCompare(b))
        });
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Builds a character registry scoped to the active chat/scenario. Unrelated
 * installed SillyTavern character cards are never auto-included, so they
 * cannot invalidate memories or disable the knowledge plane for other chats.
 *
 * The scoped list is derived from:
 *  - group scope: member avatars from options.groups matching scopeId/groupId.
 *  - the active chat's characters (options.characters) in full.
 *  - any options.scenarioCharacters records with type === "character".
 *  - active user persona (options.name1) when non-empty.
 */
function buildCharacterRegistry(characters, options = {}) {
    const { scopeKind, scopeId, name1, groups, scenarioCharacters } = options;
    let scoped = [];
    if (scopeKind === "group" && Array.isArray(groups)) {
        const group = groups.find(g => g && (g.groupId === scopeId || g.id === scopeId));
        if (group && Array.isArray(group.members)) {
            scoped = group.members.filter(c => c && typeof c.avatar === "string" && c.avatar.trim());
        }
    }
    // The active chat's character list is always included in full.
    if (Array.isArray(characters)) {
        scoped = [...scoped, ...characters];
    } else if (characters && typeof characters === "object") {
        scoped = [...scoped, ...Object.values(characters)];
    }
    if (Array.isArray(scenarioCharacters)) {
        scoped = [...scoped, ...scenarioCharacters.filter(c => c && c.type === "character")];
    }
    if (typeof name1 === "string" && name1.trim()) {
        scoped.push({ avatar: name1, name: name1.trim() });
    }
    return buildCharacterRegistryFromList(scoped);
}

function characterRegistryIsComplete(characters) {
    if (!Array.isArray(characters) || characters.length === 0) return false;
    const ids = new Set();
    for (const character of characters) {
        if (!character || typeof character !== "object" || typeof character.avatar !== "string" ||
            !character.avatar.trim() || ids.has(character.avatar) ||
            typeof character.name !== "string" || !character.name.trim()) return false;
        ids.add(character.avatar);
        for (const key of ["aliases", "alternate_names"]) {
            if (character[key] !== undefined && (!Array.isArray(character[key]) ||
                character[key].some(value => typeof value !== "string" || !value.trim()))) return false;
        }
    }
    return true;
}

function resolveHostSpeaker(message, role, identity, registry, options) {
    if (role === "user") return { id: "host:user", status: "host-role", label: "user" };
    if (role === "system") return { id: "host:system", status: "host-role", label: "system" };
    const explicit = message?.extra?.character_id ?? message?.character_id ?? message?.characterId;
    if (typeof explicit === "string" && explicit) {
        const match = registry.find(item => item.id === "character:" + explicit || item.id === explicit);
        if (match) return { id: match.id, status: "host-message-id", label: match.name || String(message.name || "") };
    }
    const label = typeof message?.name === "string" ? message.name.trim() : "";
    const matches = registry.filter(item => item.aliases.some(alias => alias.toLocaleLowerCase() === label.toLocaleLowerCase()));
    if (matches.length === 1) return { id: matches[0].id, status: "unique-host-name", label: matches[0].name || label };
    if (identity.scopeKind !== "group" && options.characterId != null) {
        const selected = options.characters?.[options.characterId];
        if (selected && typeof selected.avatar === "string" && selected.avatar) {
            const match = registry.find(item => item.id === "character:" + selected.avatar);
            const selectedName = typeof selected.name === "string" ? selected.name.trim() : "";
            if (match && (!label || selectedName.toLocaleLowerCase() === label.toLocaleLowerCase())) {
                return { id: match.id, status: "host-active-character", label: selectedName };
            }
        }
    }
    return { id: null, status: label && matches.length > 1 ? "ambiguous-host-name" : "unresolved-host-identity", label };
}

function stripNonNarrativeMarkup(value) {
    const text = String(value ?? "").replace(/<!--[\s\S]*?-->/gu, "");
    const nonNarrativeName = /(?:think(?:ing)?|thoughts?|reason(?:ing)?|analysis|scratch(?:pad)?|internal|tracker|status|metadata|meta|tool(?:[-_](?:call|result))?|function(?:[-_](?:call|result))?|easel|engine|render|state|json)/iu;
    const voidElements = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    const tag = /<\/?([A-Za-z][A-Za-z0-9:._-]*)(?:\s[^<>]*?)?\s*\/?>/gu;
    const stack = [];
    let hiddenDepth = 0, cursor = 0, output = "";
    for (const match of text.matchAll(tag)) {
        if (hiddenDepth === 0) output += text.slice(cursor, match.index);
        const name = match[1].toLowerCase();
        const closing = /^<\//u.test(match[0]);
        const selfClosing = /\/\s*>$/u.test(match[0]) || voidElements.has(name);
        if (closing) {
            let matching = -1;
            for (let i = stack.length - 1; i >= 0; i--) {
                if (stack[i].name === name) { matching = i; break; }
            }
            if (matching >= 0) {
                while (stack.length > matching) {
                    const entry = stack.pop();
                    if (entry.hidden) hiddenDepth--;
                }
            }
        } else if (!selfClosing) {
            const hidden = hiddenDepth > 0 || nonNarrativeName.test(name);
            stack.push({ name, hidden });
            if (hidden) hiddenDepth++;
        }
        cursor = match.index + match[0].length;
    }
    if (hiddenDepth === 0) output += text.slice(cursor);
    return output;
}

let memoryRegexEnginePromise = null;

async function resolveMemoryRegexer(options = {}) {
    if (typeof options.getRegexedString === "function") return options.getRegexedString;
    if (typeof globalThis.getRegexedString === "function") return globalThis.getRegexedString;
    if (!memoryRegexEnginePromise) {
        // SillyTavern 1.20.2 exports this from its built-in Regex engine module.
        // Dynamic import keeps the extension usable on hosts where that module
        // is unavailable; generic non-narrative markup cleanup remains active.
        memoryRegexEnginePromise = import("../../../regex/engine.js")
            .then(module => typeof module.getRegexedString === "function" ? module.getRegexedString : null)
            .catch(() => null);
    }
    return memoryRegexEnginePromise;
}

function canonicalMemoryMessageText(message, role, index, chat, regexer) {
    let text = typeof message.mes === "string" ? message.mes : "";
    if (typeof regexer === "function" && role !== "system") {
        const usable = (chat || []).map((item, sourceIndex) => ({ item, sourceIndex }))
            .filter(entry => entry.item && typeof entry.item === "object" && !entry.item.is_system);
        const position = usable.findIndex(entry => entry.sourceIndex === index);
        const depth = position < 0 ? undefined : usable.length - position - 1;
        try {
            const transformed = regexer(text, role === "user" ? 1 : 2, {
                isPrompt: true, depth, characterOverride: typeof message.name === "string" ? message.name : ""
            });
            if (typeof transformed === "string") text = transformed;
        } catch (error) {
            console.warn("[FictionLab] SillyTavern Regex cleaning was unavailable for a Memory source; applying non-narrative markup cleanup only.", error);
        }
    }
    return stripNonNarrativeMarkup(text);
}

function isOOCMessageText(text) {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) return false;
    // No dialogue quotes: OOC marker text must not contain spoken dialogue.
    if (/["\u201C\u201D\u2018\u2019]/.test(trimmed)) return false;
    return /^\s*(?:\(\s*OOC\b|\[\s*OOC\b|\/\/\s*OOC\b)/i.test(trimmed);
}

export async function collectConversationSources(chat, identity, options = {}) {
    if (!identity?.valid) throw new Error(identity?.error || "Conversation memory identity unavailable.");
    const provenance = ensureMessageProvenance(chat, options);
    const characterRegistry = buildCharacterRegistry(options.characters, {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        characterId: options.characterId, name1: options.name1,
        groups: options.groups, scenarioCharacters: options.scenarioCharacters
    });
    const characterRegistryTrusted = characterRegistryIsComplete(characterRegistry);
    const sources = [];
    const regexer = await resolveMemoryRegexer(options);
    for (let index = 0; index < (chat || []).length; index++) {
        const message = chat[index];
        if (!message || typeof message !== "object" || Array.isArray(message)) continue;
        const id = message.extra?.[MEMORY_SOURCE_ID_FIELD];
        if (typeof id !== "string" || !id) continue;
        const role = message.is_user ? "user" : message.is_system ? "system" : "assistant";
        const text = canonicalMemoryMessageText(message, role, index, chat, regexer);
        const speaker = typeof message.name === "string" ? message.name : "";
        const hostSpeaker = resolveHostSpeaker(message, role, identity, characterRegistry, options);
        const recipient = message?.extra?.recipient_character_id ?? message?.extra?.recipientCharacterId ??
            message?.extra?.target_character_id ?? message?.recipient_character_id ??
            message?.recipientCharacterId ?? message?.target_character_id ?? null;
        const recipientId = typeof recipient === "string" && characterRegistry.some(item =>
            item.id === recipient || item.id === "character:" + recipient) ?
            (characterRegistry.find(item => item.id === recipient || item.id === "character:" + recipient)?.id || null) : null;
        // Keep source ordinals and message IDs stable. The greeting preference is
        // read from an explicit option when supplied, otherwise from the persisted
        // FictionLab extension settings exposed by the SillyTavern context.
        let sourceKind = "narrative";
        let extractionEligible = true;
        if (role === "system") {
            sourceKind = "system";
            extractionEligible = false;
        } else if (index === 0 && role === "assistant") {
            sourceKind = "greeting";
            extractionEligible = typeof options.extractGreeting === "boolean"
                ? options.extractGreeting
                : options.extensionSettings?.fictionlab?.memoryExtractGreeting === true;
        } else if (isOOCMessageText(text)) {
            sourceKind = "ooc";
            extractionEligible = false;
        }
        // A disabled opening greeting must not enter extraction prompts. Its
        // original text remains in the hash, while the eligibility bit changes
        // the source revision so prior greeting claims are invalidated on toggle.
        const sourceHashPayload = { role, speaker, speakerId: hostSpeaker.id, recipientId, text };
        if (sourceKind === "greeting" && !extractionEligible) {
            // Preserve the established hash for eligible greetings so existing
            // manifests and evidence remain valid. Only the excluded state needs
            // a distinct revision to invalidate claims extracted while enabled.
            sourceHashPayload.sourceKind = sourceKind;
            sourceHashPayload.extractionEligible = false;
        }
        const sourceHash = await sha256Hex(JSON.stringify(sourceHashPayload));
        const dialogueSourceHash = await sha256Hex(JSON.stringify({ role, text }));
        // Keep canonical transcript text intact for dialogue, reconciliation and
        // publication evidence. Extraction eligibility is a separate policy field;
        // the chunk worker projects only eligible sources into provider prompts.
        sources.push({
            messageId: id, sourceHash, dialogueSourceHash, role, speaker, speakerId: hostSpeaker.id,
            speakerStatus: hostSpeaker.status, recipientId, characterRegistry, characterRegistryTrusted, text,
            sourceKind, extractionEligible,
            chatId: identity.chatId, branchId: identity.branchId,
            messageIndex: index, sourceOrdinal: sources.length
        });
    }
    const sourceFingerprint = await sha256Hex(sources.map(source =>
        source.messageId + ":" + source.sourceHash
    ).join("\n"));
    const registryFingerprint = await sha256Hex(JSON.stringify(characterRegistry.map(entry =>
        entry.id + ":" + entry.name + ":" + JSON.stringify(entry.aliases)
    ).join("\n")));
    return { sources, sourceFingerprint, registryFingerprint, provenanceChanged: provenance.changed };
}

export function createEmptyConversationMemory(identity) {
    if (!identity?.valid) throw new Error(identity?.error || "Conversation memory identity unavailable.");
    return {
        schemaVersion: CONVERSATION_MEMORY_SCHEMA_VERSION,
        modelVersion: MEMORY_MODEL_VERSION,
        identity: {
            scopeKind: identity.scopeKind, scopeId: identity.scopeId,
            chatId: identity.chatId, branchId: identity.branchId
        },
        sourceFingerprint: "",
        claims: [],
        summaries: [],
        dialoguePlane: createEmptyDialoguePlane(identity),
        knowledgePlane: createEmptyKnowledgePlane(identity),
        updatedAt: null,
        pendingGeneration: null
    };
}

export function validateConversationMemory(memory, identity) {
    const errors = [];
    if (!memory || typeof memory !== "object" || Array.isArray(memory)) return { valid: false, errors: ["Memory document must be an object."] };
    if (memory.schemaVersion !== CONVERSATION_MEMORY_SCHEMA_VERSION) errors.push("Unsupported conversation-memory schema version.");
    if (memory.modelVersion !== undefined && ![1, MEMORY_MODEL_VERSION].includes(memory.modelVersion)) errors.push("Unsupported structured memory model version.");
    if (!identity?.valid) errors.push(identity?.error || "Conversation memory identity unavailable.");
    const expected = identity?.valid ? {
        scopeKind: identity.scopeKind, scopeId: identity.scopeId,
        chatId: identity.chatId, branchId: identity.branchId
    } : null;
    if (!memory.identity || !expected || Object.keys(expected).some(key => memory.identity[key] !== expected[key])) {
        errors.push("Conversation memory identity does not match the active chat and branch.");
    }
    if (!Array.isArray(memory.claims) || !Array.isArray(memory.summaries)) errors.push("Memory claims and summaries must be arrays.");
    const claims = Array.isArray(memory.claims) ? memory.claims : [];
    const ids = new Set();
    const claimsById = new Map();
    for (const claim of claims) {
        if (!claim || typeof claim !== "object" || Array.isArray(claim) ||
            typeof claim.id !== "string" || !claim.id || ids.has(claim.id) ||
            typeof claim.kind !== "string" || typeof claim.text !== "string" ||
            !Array.isArray(claim.supportGroups) || !claim.supportGroups.length) {
            errors.push("A memory claim has an invalid ID, kind, text, or source-support structure.");
            continue;
        }
        if (claim.modelVersion === MEMORY_MODEL_VERSION) {
            if (!MEMORY_CLAIM_KINDS.includes(claim.kind) ||
                !["explicit", "reported", "inferred", "uncertain"].includes(claim.certainty) ||
                !["affirmative", "negative", "mixed", "unknown"].includes(claim.polarity) ||
                typeof claim.sceneKey !== "string" || !claim.sceneKey || claim.sceneKey.length > 120 ||
                typeof claim.chapterKey !== "string" || !claim.chapterKey || claim.chapterKey.length > 120 ||
                (claim.arcKey != null && (typeof claim.arcKey !== "string" || !claim.arcKey || claim.arcKey.length > 120)) ||
                (claim.volumeKey != null && (typeof claim.volumeKey !== "string" || !claim.volumeKey || claim.volumeKey.length > 120)) ||
                (claim.volumeKey && !claim.arcKey) ||
                (claim.location != null && (typeof claim.location !== "string" || claim.location.length > 120)) ||
                (claim.namedCharacters != null && (!Array.isArray(claim.namedCharacters) || claim.namedCharacters.length > 20 ||
                    claim.namedCharacters.some(value => typeof value !== "string" || value.length > 100))) ||
                (claim.isStaticProfile != null && typeof claim.isStaticProfile !== "boolean") ||
                (claim.groupingStatus !== undefined && !["model-proposed", "not-proposed"].includes(claim.groupingStatus)) ||
                !claim.attribution || !Array.isArray(claim.attribution.sourceSpeakers) ||
                claim.attribution.sourceSpeakers.some(value => typeof value !== "string") ||
                (claim.subject !== null && claim.subject !== undefined && typeof claim.subject !== "string") ||
                (claim.attribution.schemaVersion !== undefined && (claim.attribution.schemaVersion !== 2 ||
                    !["resolved-from-host-registry-and-evidence", "resolved-from-host-registry-and-role-evidence", "unresolved", "ambiguous", "not-mentioned-in-evidence", "not-named-in-claim", "role-not-established"].includes(claim.subjectAttributionStatus) ||
                    (claim.subjectCharacterId != null && typeof claim.subjectCharacterId !== "string") ||
                    !Array.isArray(claim.attribution.speakerIdentityStatuses) ||
                    claim.attribution.speakerIdentityStatuses.some(value => typeof value !== "string") ||
                    (claim.reportedSpeakerCharacterId != null && typeof claim.reportedSpeakerCharacterId !== "string") ||
                    (claim.addresseeCharacterId != null && typeof claim.addresseeCharacterId !== "string") ||
                    (claim.subjectCandidate != null && typeof claim.subjectCandidate !== "string") ||
                    (claim.reportedSpeakerCandidate != null && typeof claim.reportedSpeakerCandidate !== "string") ||
                    claim.attribution.reportedSpeakerCharacterId !== (claim.reportedSpeakerCharacterId || null) ||
                    claim.attribution.reportedSpeakerStatus !== claim.reportedSpeakerStatus ||
                    claim.attribution.addresseeCharacterId !== (claim.addresseeCharacterId || null) ||
                    !["host-recipient-metadata", "unresolved"].includes(claim.attribution.addresseeStatus) ||
                    claim.attribution.subjectCharacterId !== (claim.subjectCharacterId || null) ||
                    !Array.isArray(claim.attribution.speakerCharacterIds) ||
                    claim.attribution.speakerCharacterIds.some(value => typeof value !== "string") ||
                    !Array.isArray(claim.attribution.mentionedCharacterIds) ||
                    claim.attribution.mentionedCharacterIds.some(value => typeof value !== "string") ||
                    !Array.isArray(claim.participantCharacterIds) || claim.participantCharacterIds.length !== 0 ||
                    claim.participantAttributionStatus !== "unresolved" ||
                    !Array.isArray(claim.attribution.participantCharacterIds) || claim.attribution.participantCharacterIds.length !== 0 ||
                    claim.attribution.participantStatus !== "unresolved" ||
                    !Array.isArray(claim.attribution.witnessCharacterIds) || claim.attribution.witnessCharacterIds.length !== 0 ||
                    !Array.isArray(claim.witnessCharacterIds) || claim.witnessCharacterIds.length !== 0 ||
                    claim.sourceContentStatus !== "source-attested-truth-not-established")) ||
                (claim.visibility != null && !["public", "private", "rumor"].includes(claim.visibility)) ||
                (claim.circulationOrigin != null && (typeof claim.circulationOrigin !== "string" || !claim.circulationOrigin.trim() || claim.circulationOrigin.length > 240)) ||
                (claim.visibilityLocation != null && (typeof claim.visibilityLocation !== "string" || !claim.visibilityLocation.trim() || claim.visibilityLocation.length > 240)) ||
                !claim.relation || !["none", "correction", "contradiction", "update"].includes(claim.relation.type) ||
                !Number.isSafeInteger(claim.firstSourceOrdinal) || !Number.isSafeInteger(claim.firstSourceOffset)) {
                errors.push("A structured memory claim has invalid type, attribution, chronology or relationship metadata.");
            }
        }
        if (claim.groundingStatus !== undefined &&
            !["verified", "manual", "legacy-unverified"].includes(claim.groundingStatus)) {
            errors.push("A memory claim has an invalid grounding status.");
        }
        if (claim.modelVersion === MEMORY_MODEL_VERSION && claim.visibility != null) {
            const visibilityCues = {
                public: /\b(public(?:ly)?|common knowledge|open to (?:the )?public|everyone can access|publicly accessible)\b/i,
                private: /\b(private|secret|confidential|restricted|only (?:between|within|for)|not for public)\b/i,
                rumor: /\b(rumou?r|gossip|word is spreading|people are saying|heard that|unconfirmed report)\b/i
            };
            const refs = claim.supportGroups.flat();
            if (!visibilityCues[claim.visibility] || !refs.some(ref => {
                const quote = ref.evidenceQuote || "", match = visibilityCues[claim.visibility].exec(quote);
                const before = match ? quote.slice(Math.max(0, match.index - 32), match.index) : "";
                return Boolean(match) && !/(?:\bnot\b|\bnever\b|\bis not\b|\bno longer\b)[^.!?]{0,24}$/i.test(before);
            })) {
                errors.push("A visibility classification is not explicitly grounded in its support evidence.");
            }
            if ((claim.visibility !== "rumor" && claim.circulationOrigin != null) ||
                (claim.visibility !== "private" && claim.visibilityLocation != null)) {
                errors.push("A visibility metadata field is inconsistent with its classification.");
            }
        }
        if (claim.modelVersion === MEMORY_MODEL_VERSION) {
            const refs = claim.supportGroups.flat();
            for (const key of ["circulationOrigin", "visibilityLocation"]) if (claim[key] != null &&
                refs.reduce((count, ref) => {
                    if (typeof ref.evidenceQuote !== "string") return count;
                    let offset = 0;
                    while ((offset = ref.evidenceQuote.indexOf(claim[key], offset)) !== -1) {
                        count++; offset += Math.max(1, claim[key].length);
                    }
                    return count;
                }, 0) !== 1) {
                errors.push("A visibility metadata value is not uniquely grounded in a support quote.");
            }
        }
        ids.add(claim.id);
        claimsById.set(claim.id, claim);
        for (const group of claim.supportGroups) {
            if (!Array.isArray(group) || !group.length || group.some(ref =>
                !ref || typeof ref.messageId !== "string" || !ref.messageId ||
                typeof ref.sourceHash !== "string" || !ref.sourceHash ||
                ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
                (ref.evidenceQuote !== undefined && typeof ref.evidenceQuote !== "string") ||
                (ref.evidenceHash !== undefined && typeof ref.evidenceHash !== "string") ||
                (ref.evidenceAnchor !== undefined && !["exact-span", "message-fallback"].includes(ref.evidenceAnchor)) ||
                (claim.modelVersion === MEMORY_MODEL_VERSION && (!Number.isSafeInteger(ref.start) ||
                    !Number.isSafeInteger(ref.end) || ref.start < 0 || ref.end <= ref.start ||
                    !Number.isSafeInteger(ref.sourceOrdinal) || typeof ref.sourceRole !== "string" ||
                    typeof ref.sourceSpeaker !== "string" ||
                    (claim.attribution?.schemaVersion === 2 && (typeof ref.ownerChunkId !== "string" || !ref.ownerChunkId ||
                        (ref.sourceSpeakerId != null && typeof ref.sourceSpeakerId !== "string") ||
                        typeof ref.sourceSpeakerStatus !== "string" ||
                        (ref.recipientId != null && typeof ref.recipientId !== "string"))))) ||
                (claim.groundingStatus === "verified" &&
                    (typeof ref.evidenceQuote !== "string" || !ref.evidenceQuote.trim() ||
                        typeof ref.evidenceHash !== "string" || !ref.evidenceHash))
            )) errors.push("A memory claim contains invalid or foreign source provenance.");
        }
    }
    for (const summary of Array.isArray(memory.summaries) ? memory.summaries : []) {
        let invalid = !summary || typeof summary.id !== "string" || !summary.id ||
            !["scene", "chapter", "arc", "volume"].includes(summary.kind) || !Array.isArray(summary.claimIds) || !summary.claimIds.length ||
            summary.claimIds.some(id => !ids.has(id));
        if (!invalid && summary.modelVersion === MEMORY_MODEL_VERSION) {
            if ((summary.boundaryStatus !== undefined && !["model-proposed", "unassigned"].includes(summary.boundaryStatus)) ||
                typeof summary.text !== "string" || summary.text.length > 10000 ||
                (summary.sourceFingerprint !== memory.sourceFingerprint) ||
                (summary.schemaVersion !== undefined && summary.schemaVersion !== 1) ||
                (summary.groupingKey !== undefined && (typeof summary.groupingKey !== "string" || !summary.groupingKey.trim() || summary.groupingKey.length > 120)) ||
                (summary.partIndex !== undefined && !Number.isSafeInteger(summary.partIndex)) ||
                (summary.origin != null && !["model", "deterministic"].includes(summary.origin)) ||
                (summary.title != null && (typeof summary.title !== "string" || summary.title.length > 160)) ||
                (summary.location != null && (typeof summary.location !== "string" || summary.location.length > 120)) ||
                (summary.namedCharacters != null && (!Array.isArray(summary.namedCharacters) || summary.namedCharacters.length > 30 ||
                    summary.namedCharacters.some(value => typeof value !== "string" || value.length > 100))) ||
                (summary.compressionWarning != null && typeof summary.compressionWarning !== "boolean") ||
                !Array.isArray(summary.sourceRanges) || !summary.sourceRanges.length ||
                !Number.isSafeInteger(summary.revision) || summary.revision < 1 ||
                typeof summary.createdAt !== "string" || !summary.createdAt ||
                typeof summary.updatedAt !== "string" || !summary.updatedAt ||
                typeof summary.contentHash !== "string" ||
                !([JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges }),
                    JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId: summary.parentId || null }),
                    JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId: summary.parentId || null,
                        kind: summary.kind, key: summary.key, partIndex: summary.partIndex })]
                    .includes(summary.contentHash))) {
                invalid = true;
            } else {
                const supportedRanges = summary.claimIds.flatMap(id => {
                    const claim = claimsById.get(id);
                    return (claim?.supportGroups || []).flat().map(ref => ({
                        messageId: ref.messageId, sourceHash: ref.sourceHash,
                        chatId: ref.chatId, branchId: ref.branchId,
                        start: ref.start, end: ref.end, sourceOrdinal: ref.sourceOrdinal
                    }));
                });
                const expectedRanges = [...new Map(supportedRanges.map(range => [JSON.stringify(range), range])).values()];
                const actualRanges = [...new Map(summary.sourceRanges.map(range => [JSON.stringify(range), range])).values()];
                invalid = actualRanges.length !== summary.sourceRanges.length || expectedRanges.length !== actualRanges.length ||
                    actualRanges.some(range =>
                        !range || typeof range.messageId !== "string" || !range.messageId ||
                        typeof range.sourceHash !== "string" || !range.sourceHash ||
                        range.chatId !== identity.chatId || range.branchId !== identity.branchId ||
                        !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
                        range.start < 0 || range.end <= range.start || !Number.isSafeInteger(range.sourceOrdinal) ||
                        !expectedRanges.some(ref => JSON.stringify(ref) === JSON.stringify(range)));
            }
        }
        if (invalid) errors.push("A memory summary contains invalid, ungrounded or dangling claim/source references.");
    }
    const summariesById = new Map((Array.isArray(memory.summaries) ? memory.summaries : [])
        .filter(summary => summary && typeof summary.id === "string").map(summary => [summary.id, summary]));
    for (const summary of Array.isArray(memory.summaries) ? memory.summaries : []) {
        if (!summary || summary.modelVersion !== MEMORY_MODEL_VERSION) continue;
        if (summary.parentId) {
            const parent = summariesById.get(summary.parentId);
            const expectedParent = { scene: "chapter", chapter: "arc", arc: "volume" }[summary.kind] || null;
            if (!parent || !expectedParent || parent.modelVersion !== MEMORY_MODEL_VERSION ||
                parent.kind !== expectedParent || summary.claimIds.some(id => !parent.claimIds.includes(id))) {
                errors.push("A hierarchy summary has a dangling, cyclic, mismatched or incomplete parent relationship.");
            }
        }
        const expectedBase = "memory-summary:" + summary.kind + ":" + encodeURIComponent(summary.key) + ":";
        const expectedId = typeof summary.key === "string" && Number.isSafeInteger(summary.part)
            ? (summary.parentId ? expectedBase + "parent:" + encodeURIComponent(summary.parentId) + ":" + summary.part
                : expectedBase + summary.part) : null;
        if (expectedId && summary.id !== expectedId) errors.push("A hierarchy summary has a non-deterministic ID.");
    }
    for (const summary of Array.isArray(memory.summaries) ? memory.summaries : []) {
        const visited = new Set(); let current = summary;
        while (current?.parentId) {
            if (visited.has(current.id)) { errors.push("Summary hierarchy contains a cycle."); break; }
            visited.add(current.id); current = summariesById.get(current.parentId);
            if (!current) break;
        }
    }
    if (memory.extractionCoverage !== undefined) {
        if (!Array.isArray(memory.extractionCoverage)) errors.push("Extraction coverage must be an array.");
        else {
            const bySource = new Map();
            for (const range of memory.extractionCoverage) {
                if (!range || typeof range.messageId !== "string" || !range.messageId ||
                    typeof range.sourceHash !== "string" || !range.sourceHash ||
                    range.chatId !== identity.chatId || range.branchId !== identity.branchId ||
                    !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
                    range.start < 0 || range.end <= range.start ||
                    typeof range.schemaHash !== "string" || !/^[a-f0-9]{64}$/.test(range.schemaHash) ||
                    typeof range.plannerVersion !== "string" || !range.plannerVersion) {
                    errors.push("Extraction coverage contains invalid source ownership.");
                    continue;
                }
                const list = bySource.get(range.messageId) || [];
                list.push(range);
                bySource.set(range.messageId, list);
            }
            for (const list of bySource.values()) {
                list.sort((a, b) => a.start - b.start || a.end - b.end);
                for (let index = 1; index < list.length; index++) {
                    if (list[index].start < list[index - 1].end) {
                        errors.push("Extraction coverage contains overlapping owned ranges.");
                        break;
                    }
                }
            }
        }
    }
    if (memory.dialoguePlane !== undefined) {
        const dialogueValidation = validateDialoguePlane(memory.dialoguePlane, identity);
        if (!dialogueValidation.valid) errors.push("Dialogue preservation plane failed schema or identity validation.");
    }
    // Legacy documents without a knowledge plane remain readable and are not migrated by validation.
    if (Object.hasOwn(memory, "knowledgePlane")) {
        const knowledgeValidation = validateKnowledgePlane(memory.knowledgePlane, claims, identity);
        if (!knowledgeValidation.valid) errors.push("Character-knowledge plane failed schema, evidence or referential validation.");
    }
    if (typeof memory.sourceFingerprint !== "string") errors.push("Memory source fingerprint must be a string.");
    if (memory.pendingGeneration !== null && memory.pendingGeneration !== undefined &&
        (!memory.pendingGeneration || typeof memory.pendingGeneration !== "object" ||
            typeof memory.pendingGeneration.sourceFingerprint !== "string" ||
            memory.pendingGeneration.status !== "pending")) {
        errors.push("Pending memory generation marker is malformed.");
    }
    return { valid: errors.length === 0, errors };
}

/**
 * Reconciles each atomic claim against independent evidence groups. A group is
 * retained only when every source in that group still exists at the same
 * revision. Alternate groups allow surviving messages to continue supporting
 * a claim after one source is removed. Preserve policy applies only to deleted
 * sources, never edited or truncated sources.
 */
export function reconcileConversationMemory(memory, currentSources, options = {}) {
    const identity = options.identity;
    const checked = validateConversationMemory(memory, identity);
    if (!checked.valid) throw new Error("Cannot reconcile invalid conversation memory: " + checked.errors.join("; "));
    const current = new Map((currentSources || []).map(source => [source.messageId, source]));
    const preserveDeleted = options.preserveDeleted === true;
    const sourceOrdinal = new Map((currentSources || []).map((source, index) => [source.messageId, index]));
    const nextClaims = [];
    const removedClaimIds = [];
    const changedClaimIds = [];
    for (const claim of memory.claims) {
        const retainedGroups = [];
        let deletedOnly = false;
        let editedOrTruncated = false;
        for (const group of claim.supportGroups) {
            const matches = group.map(ref => {
                const source = current.get(ref.messageId);
                if (!source) return { ref, reason: "deleted" };
                if (source.sourceHash !== ref.sourceHash || source.chatId !== ref.chatId || source.branchId !== ref.branchId ||
                    (typeof ref.evidenceQuote === "string" && !source.text.includes(ref.evidenceQuote))) {
                    return { ref, reason: "changed" };
                }
                return { ref, source };
            });
            if (matches.every(item => item.source)) {
                retainedGroups.push(group);
            } else if (matches.some(item => item.reason === "deleted")) {
                deletedOnly = deletedOnly || matches.every(item => item.reason === "deleted" || item.source);
                editedOrTruncated = editedOrTruncated || matches.some(item => item.reason === "changed");
            } else {
                editedOrTruncated = true;
            }
        }
        if (retainedGroups.length) {
            const orderedGroups = retainedGroups.map(group => group.map(ref => claim.attribution?.schemaVersion === 2
                ? { ...ref, sourceOrdinal: sourceOrdinal.get(ref.messageId) } : ref));
            const orderedRefs = orderedGroups.flat().sort((a, b) =>
                a.sourceOrdinal - b.sourceOrdinal || a.start - b.start);
            const refreshed = reconcileStructuredClaimAttribution({
                ...claim, supportGroups: orderedGroups,
                firstSourceOrdinal: orderedRefs[0]?.sourceOrdinal ?? claim.firstSourceOrdinal,
                firstSourceOffset: orderedRefs[0]?.start ?? claim.firstSourceOffset
            }, currentSources || []);
            nextClaims.push({ ...refreshed, preserved: false });
            if (retainedGroups.length !== claim.supportGroups.length ||
                orderedRefs.some((ref, index) => ref.sourceOrdinal !== claim.supportGroups.flat()[index]?.sourceOrdinal)) {
                changedClaimIds.push(claim.id);
            }
        } else if (preserveDeleted && deletedOnly && !editedOrTruncated) {
            nextClaims.push({ ...claim, preserved: true });
            changedClaimIds.push(claim.id);
        } else {
            removedClaimIds.push(claim.id);
        }
    }
    const survivingIds = new Set(nextClaims.map(claim => claim.id));
    let summaries = [];
    const summariesToRegenerate = [];
    for (const summary of memory.summaries) {
        const claimIds = summary.claimIds.filter(id => survivingIds.has(id));
        if (!claimIds.length) continue;
        if (claimIds.length !== summary.claimIds.length) summariesToRegenerate.push(summary.id);
        summaries.push({ ...summary, claimIds });
    }
    let knowledgePlane = memory.knowledgePlane;
    if (knowledgePlane) {
        const reconciledKnowledge = reconcileKnowledgePlane(knowledgePlane, memory.claims, currentSources || [], identity);
        if (reconciledKnowledge.invalid) {
            throw new Error("Cannot reconcile invalid character-knowledge plane: " + reconciledKnowledge.errors.join("; "));
        }
        const survivingClaimIds = new Set(nextClaims.map(claim => claim.id));
        const basePlane = reconciledKnowledge.plane;
        const observations = basePlane.observations.filter(item => survivingClaimIds.has(item.claimId) &&
            validateKnowledgePlane({ ...basePlane, observations: [item], disclosures: [], transitions: [] },
                nextClaims, identity).valid);
        const disclosures = basePlane.disclosures.filter(item => survivingClaimIds.has(item.claimId) &&
            validateKnowledgePlane({ ...basePlane, observations: [], disclosures: [item], transitions: [] },
                nextClaims, identity).valid);
        const transitions = basePlane.transitions.filter(item => {
            if (!survivingClaimIds.has(item.claimId)) return false;
            const parent = item.acquisition.kind === "observation"
                ? observations.find(record => record.id === item.acquisition.recordId)
                : disclosures.find(record => record.id === item.acquisition.recordId);
            if (!parent) return false;
            return validateKnowledgePlane({
                ...basePlane,
                observations: item.acquisition.kind === "observation" ? [parent] : [],
                disclosures: item.acquisition.kind === "disclosure" ? [parent] : [],
                transitions: [item]
            }, nextClaims, identity).valid;
        });
        knowledgePlane = { ...basePlane,
            revision: basePlane.revision + (observations.length !== basePlane.observations.length ||
                disclosures.length !== basePlane.disclosures.length || transitions.length !== basePlane.transitions.length ? 1 : 0),
            observations, disclosures, transitions };
        if (!validateKnowledgePlane(knowledgePlane, nextClaims, identity).valid) {
            throw new Error("Reconciled character-knowledge plane failed referential validation.");
        }
    }
    const currentSourceMap = new Map((currentSources || []).map(source => [source.messageId, source]));
    const extractionCoverage = (memory.extractionCoverage || []).filter(range => {
        const source = currentSourceMap.get(range.messageId);
        return Boolean(source && source.sourceHash === range.sourceHash &&
            range.chatId === identity.chatId && range.branchId === identity.branchId &&
            Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) &&
            range.start >= 0 && range.end <= source.text.length && range.end > range.start);
    });
    const sourceChanged = options.sourceFingerprint !== undefined && options.sourceFingerprint !== memory.sourceFingerprint;
    if (memory.modelVersion === MEMORY_MODEL_VERSION) {
        const legacySummaries = summaries.filter(summary => summary.modelVersion !== MEMORY_MODEL_VERSION);
        const deterministicPrevious = summaries.filter(summary => !isModelGeneratedSummary(summary));
        const preservedModelGenerated = preserveModelGeneratedSummaries(memory.summaries, nextClaims, identity);
        const coveredClaimIds = new Set(preservedModelGenerated.flatMap(s => s.claimIds));
        const uncoveredClaims = nextClaims.filter(c => !coveredClaimIds.has(c.id));
        const rebuilt = buildIncrementalMemorySummaries(deterministicPrevious, uncoveredClaims, {
            sourceFingerprint: options.sourceFingerprint ?? memory.sourceFingerprint, now: options.now
        });
        const retainedLegacy = legacySummaries.map(summary => {
            const claimIds = summary.claimIds.filter(id => survivingIds.has(id));
            return { ...summary, claimIds,
                ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
        }).filter(summary => summary.claimIds.length);
        summaries = [...retainedLegacy, ...rebuilt.summaries, ...preservedModelGenerated];
        summariesToRegenerate.push(...new Set([...rebuilt.changedIds, ...rebuilt.removedIds]));
    }
    return {
        memory: {
            ...memory, modelVersion: memory.modelVersion || 1, claims: nextClaims, summaries,
            sourceFingerprint: options.sourceFingerprint ?? memory.sourceFingerprint, extractionCoverage,
            ...(memory.dialoguePlane ? { dialoguePlane: reconcileDialoguePlaneSources(memory.dialoguePlane, currentSources || [], identity) } : {}),
            ...(knowledgePlane ? { knowledgePlane } : {}),
            updatedAt: options.now?.() ?? new Date().toISOString()
        },
        removedClaimIds, changedClaimIds, summariesToRegenerate, sourceChanged,
        needsRegeneration: sourceChanged || removedClaimIds.length > 0 || changedClaimIds.length > 0 || summariesToRegenerate.length > 0
    };
}

function summaryRangeKey(range) {
    return JSON.stringify([range.messageId, range.sourceHash, range.chatId, range.branchId, range.start, range.end]);
}

/**
 * Preserves model-generated hierarchy summaries (id "memory-summary:*" with no
 * deterministic key/partIndex) whose claims all survive erasure or
 * reconciliation and whose source ranges, parent links and content hashes
 * remain valid. Prunes any summary whose claims or ancestors were removed and
 * cascade-removes orphaned children. Deterministic summaries (with a key and
 * partIndex) are intentionally left to buildIncrementalMemorySummaries.
 */
export function preserveModelGeneratedSummaries(summaries, survivingClaims, identity) {
    const survivingIds = new Set((Array.isArray(survivingClaims) ? survivingClaims : [])
        .map(claim => claim.id).filter(Boolean));
    const claimRefs = [];
    for (const claim of Array.isArray(survivingClaims) ? survivingClaims : []) {
        for (const group of claim.supportGroups || []) for (const ref of group) claimRefs.push(ref);
    }
    const validRefKeys = new Set(claimRefs.map(summaryRangeKey));
    const modelGenerated = [];
    for (const summary of Array.isArray(summaries) ? summaries : []) {
        if (isModelGeneratedSummary(summary)) modelGenerated.push(summary);
    }
    const byId = new Map(modelGenerated.map(summary => [summary.id, summary]));
    const expectedParent = { scene: "chapter", chapter: "arc", arc: "volume" };
    const selfValid = new Set();
    for (const summary of modelGenerated) {
        if (!Array.isArray(summary.claimIds) || !summary.claimIds.length ||
            !summary.claimIds.every(id => survivingIds.has(id))) continue;
        if (!Array.isArray(summary.sourceRanges) || !summary.sourceRanges.length) continue;
        let rangesValid = true;
        for (const range of summary.sourceRanges) {
            if (!range || typeof range.messageId !== "string" || !range.messageId ||
                typeof range.sourceHash !== "string" || !range.sourceHash ||
                range.chatId !== identity.chatId || range.branchId !== identity.branchId ||
                !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
                range.start < 0 || range.end <= range.start || !Number.isSafeInteger(range.sourceOrdinal) ||
                !validRefKeys.has(summaryRangeKey(range))) {
                rangesValid = false; break;
            }
        }
        if (!rangesValid) continue;
        const expectedHash = JSON.stringify({ text: summary.text, sourceRanges: summary.sourceRanges, parentId: summary.parentId || null });
        if (typeof summary.contentHash !== "string" || summary.contentHash !== expectedHash) continue;
        selfValid.add(summary.id);
    }
    const preserved = new Set(selfValid);
    let changed = true;
    while (changed) {
        changed = false;
        for (const id of [...preserved]) {
            const summary = byId.get(id);
            if (!summary || !summary.parentId) continue;
            const parent = byId.get(summary.parentId);
            if (!parent || !preserved.has(parent.id)) { preserved.delete(id); changed = true; continue; }
            if (expectedParent[summary.kind] !== parent.kind ||
                !summary.claimIds.every(childId => parent.claimIds.includes(childId))) {
                preserved.delete(id); changed = true;
            }
        }
    }
    return modelGenerated.filter(summary => preserved.has(summary.id));
}

function normalizeEvidenceQuote(quote) {
    return String(quote || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

async function hashEvidenceQuote(quote) {
    return sha256Hex(normalizeEvidenceQuote(quote));
}

/**
 * Accepts only claims with exact evidence spans from the supplied current
 * source revisions. Invalid alternative evidence groups are discarded; a
 * claim is rejected when no complete valid support group remains.
 */
export async function validateGroundedMemoryClaims(proposedClaims, sources, identity) {
    if (!identity?.valid) return { accepted: [], rejected: (proposedClaims || []).map((claim, index) => ({ index, id: claim?.id, errors: [identity?.error || "Chat identity unavailable."] })) };
    if (!Array.isArray(proposedClaims) || !Array.isArray(sources)) {
        return { accepted: [], rejected: [{ index: -1, errors: ["Claims and source messages must be arrays."] }] };
    }
    const sourceMap = new Map(sources.map(source => [source.messageId, source]));
    const accepted = [];
    const rejected = [];
    const seen = new Set();
    for (let index = 0; index < proposedClaims.length; index++) {
        const proposal = proposedClaims[index];
        const errors = [];
        if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
            rejected.push({ index, errors: ["Claim must be an object."] });
            continue;
        }
        if (typeof proposal.id !== "string" || !proposal.id || seen.has(proposal.id)) errors.push("Claim ID is missing or duplicated.");
        if (typeof proposal.kind !== "string" || !proposal.kind.trim()) errors.push("Claim kind is missing.");
        if (typeof proposal.text !== "string" || !proposal.text.trim()) errors.push("Claim text is missing.");
        if (!Array.isArray(proposal.supportGroups) || !proposal.supportGroups.length) errors.push("Claim has no evidence groups.");
        if (errors.length) {
            rejected.push({ index, id: proposal.id, errors });
            continue;
        }
        seen.add(proposal.id);
        const validGroups = [];
        const rejectedGroups = [];
        for (let groupIndex = 0; groupIndex < proposal.supportGroups.length; groupIndex++) {
            const group = proposal.supportGroups[groupIndex];
            const groupErrors = [];
            const groundedRefs = [];
            if (!Array.isArray(group) || !group.length) {
                rejectedGroups.push({ groupIndex, errors: ["Evidence group is empty or malformed."] });
                continue;
            }
            for (const ref of group) {
                if (!ref || typeof ref !== "object" || Array.isArray(ref)) {
                    groupErrors.push("Evidence reference is malformed.");
                    continue;
                }
                const source = sourceMap.get(ref.messageId);
                if (!source || typeof source.text !== "string" || ref.chatId !== identity.chatId || ref.branchId !== identity.branchId ||
                    source.chatId !== identity.chatId || source.branchId !== identity.branchId) {
                    groupErrors.push("Evidence refers to a missing or foreign source message.");
                    continue;
                }
                if (ref.sourceHash !== source.sourceHash) {
                    groupErrors.push("Evidence refers to a stale source revision.");
                    continue;
                }
                const quote = typeof ref.evidenceQuote === "string" ? ref.evidenceQuote.trim() : "";
                if (!quote || !source.text.includes(quote)) {
                    groupErrors.push("Evidence quote is not an exact substring of the supplied source message.");
                    continue;
                }
                groundedRefs.push({
                    messageId: source.messageId, sourceHash: source.sourceHash,
                    chatId: identity.chatId, branchId: identity.branchId,
                    evidenceQuote: quote, evidenceHash: await hashEvidenceQuote(quote)
                });
            }
            if (groupErrors.length === 0 && groundedRefs.length === group.length) validGroups.push(groundedRefs);
            else rejectedGroups.push({ groupIndex, errors: groupErrors });
        }
        if (!validGroups.length) {
            rejected.push({ index, id: proposal.id, errors: ["No complete evidence group passed grounding validation."], rejectedGroups });
            continue;
        }
        accepted.push({
            id: proposal.id, kind: proposal.kind.trim(), text: proposal.text.trim(),
            supportGroups: validGroups, groundingStatus: "verified"
        });
    }
    return { accepted, rejected };
}

function normalizeClaimForErasure(claim) {
    const text = String(claim?.text || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    return JSON.stringify({ text });
}

async function hashMemoryClaim(claim) {
    return sha256Hex(normalizeClaimForErasure(claim));
}

export async function eraseMemoryClaims(memory, claimIds, options = {}) {
    const selected = new Set(Array.isArray(claimIds) ? claimIds : [claimIds]);
    const erased = memory.claims.filter(claim => selected.has(claim.id));
    const retained = memory.claims.filter(claim => !selected.has(claim.id));
    const erasedHashes = await Promise.all(erased.map(hashMemoryClaim));
    const claimTombstones = await Promise.all(erased.map(async (claim, index) => ({
        claimHash: erasedHashes[index],
        sourceHashes: [...new Set(claim.supportGroups.flat().map(ref => ref.sourceHash))],
        evidenceHashes: [...new Set(await Promise.all(claim.supportGroups.flat()
            .filter(ref => ref.evidenceAnchor !== "message-fallback")
            .map(ref => ref.evidenceQuote).filter(quote => typeof quote === "string" && quote.trim())
            .map(hashEvidenceQuote)))]
    })));
    const dialogueIds = new Set([...selected].filter(id => typeof id === "string" && id.startsWith("dialogue:"))
        .map(id => id.slice("dialogue:".length)));
    const allDialogue = memory.dialoguePlane ? [...memory.dialoguePlane.candidates, ...memory.dialoguePlane.archive] : [];
    // Bounded exchanges are atomic: erasing one member erases (and tombstones) the whole group.
    const erasedGroups = new Set(allDialogue.filter(item => dialogueIds.has(item.entryId) && item.group)
        .map(item => item.group.groupId));
    for (const item of allDialogue) if (item.group && erasedGroups.has(item.group.groupId)) dialogueIds.add(item.entryId);
    const dialogueEntries = allDialogue.filter(item => dialogueIds.has(item.entryId));
    const dialoguePlane = memory.dialoguePlane && dialogueEntries.length
        ? {
            ...memory.dialoguePlane,
            candidates: memory.dialoguePlane.candidates.filter(item => !dialogueIds.has(item.entryId)),
            archive: memory.dialoguePlane.archive.filter(item => !dialogueIds.has(item.entryId)),
            revision: memory.dialoguePlane.revision + 1
        }
        : memory.dialoguePlane;
    const dialogueTombstones = dialogueEntries.map(item => ({
        claimHash: "dialogue-entry:" + item.entryId,
        sourceHashes: [item.source.sourceHash],
        evidenceHashes: []
    }));
    const knowledgeErasure = memory.knowledgePlane
        ? await eraseKnowledgeRecords(memory.knowledgePlane, { claimIds: [...selected] }) : null;
    const survivingIds = new Set(retained.map(claim => claim.id));
    const deterministicPrevious = memory.summaries.filter(summary => !isModelGeneratedSummary(summary));
    const legacySummaries = deterministicPrevious.filter(summary => summary.modelVersion !== MEMORY_MODEL_VERSION);
    const preservedModelGenerated = preserveModelGeneratedSummaries(memory.summaries, retained, memory.identity);
    const summaries = memory.modelVersion === MEMORY_MODEL_VERSION
        ? [
            ...legacySummaries.map(summary => {
                const claimIds = summary.claimIds.filter(id => survivingIds.has(id));
                return { ...summary, claimIds,
                    ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
            }).filter(summary => summary.claimIds.length),
            // When model-generated hierarchy summaries survive, they are preserved
            // as-is and deterministic summaries are not regenerated on top of them.
            ...(preservedModelGenerated.length ? [] : buildIncrementalMemorySummaries(deterministicPrevious, retained, {
                sourceFingerprint: memory.sourceFingerprint, now: options.now
            }).summaries),
            ...preservedModelGenerated
        ]
        : memory.summaries.map(summary => {
            const claimIds = summary.claimIds.filter(id => survivingIds.has(id));
            return { ...summary, claimIds,
                ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
        }).filter(summary => summary.claimIds.length);
    return {
        memory: {
            ...memory, claims: retained, summaries,
            ...(dialoguePlane ? { dialoguePlane } : {}),
            ...(knowledgeErasure ? { knowledgePlane: knowledgeErasure.plane } : {}),
            updatedAt: options.now?.() ?? new Date().toISOString()
        },
        tombstones: [...claimTombstones, ...dialogueTombstones, ...(knowledgeErasure?.tombstones || [])]
    };
}

export async function applyMemoryErasureLedger(memory, ledger) {
    const erased = new Set((ledger?.tombstones || []).map(item => item.claimHash));
    const erasedEvidence = new Set((ledger?.tombstones || []).flatMap(item => item.evidenceHashes || []));
    const hashes = await Promise.all(memory.claims.map(hashMemoryClaim));
    const evidenceHashes = await Promise.all(memory.claims.map(async claim => Promise.all(
        claim.supportGroups.flat()
            .filter(ref => ref.evidenceAnchor !== "message-fallback")
            .map(ref => ref.evidenceQuote)
            .filter(quote => typeof quote === "string" && quote.trim()).map(hashEvidenceQuote)
    )));
    const retained = memory.claims.filter((claim, index) =>
        !erased.has(hashes[index]) && !evidenceHashes[index].some(hash => erasedEvidence.has(hash)));
    const ids = new Set(retained.map(claim => claim.id));
    const deterministicPrevious = memory.summaries.filter(summary => !isModelGeneratedSummary(summary));
    const legacySummaries = deterministicPrevious.filter(summary => summary.modelVersion !== MEMORY_MODEL_VERSION);
    const preservedModelGenerated = preserveModelGeneratedSummaries(memory.summaries, retained, memory.identity);
    const summaries = memory.modelVersion === MEMORY_MODEL_VERSION
        ? [
            ...legacySummaries.map(summary => {
                const claimIds = summary.claimIds.filter(id => ids.has(id));
                return { ...summary, claimIds,
                    ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
            }).filter(summary => summary.claimIds.length),
            ...(preservedModelGenerated.length ? [] : buildIncrementalMemorySummaries(deterministicPrevious, retained, {
                sourceFingerprint: memory.sourceFingerprint
            }).summaries),
            ...preservedModelGenerated
        ]
        : memory.summaries.map(summary => {
            const claimIds = summary.claimIds.filter(id => ids.has(id));
            return { ...summary, claimIds,
                ...(claimIds.length !== summary.claimIds.length ? { projectionMode: "claims" } : {}) };
        }).filter(summary => summary.claimIds.length);
    let knowledgePlane = memory.knowledgePlane
        ? await filterKnowledgePlaneByErasureLedger(memory.knowledgePlane, ledger) : undefined;
    if (knowledgePlane) {
        const danglingClaimIds = [...new Set([
            ...knowledgePlane.observations, ...knowledgePlane.disclosures, ...knowledgePlane.transitions
        ].map(item => item.claimId).filter(id => !ids.has(id)))];
        if (danglingClaimIds.length) {
            knowledgePlane = (await eraseKnowledgeRecords(knowledgePlane, { claimIds: danglingClaimIds })).plane;
        }
    }
    return {
        ...memory, claims: retained,
        summaries,
        ...(memory.dialoguePlane ? { dialoguePlane: filterDialoguePlaneByErasureLedger(memory.dialoguePlane, ledger) } : {}),
        ...(knowledgePlane ? { knowledgePlane } : {})
    };
}

export function buildMemorySummaryText(memory, summaryId) {
    const summary = memory.summaries.find(item => item.id === summaryId);
    if (!summary) return "";
    if (summary.modelVersion === MEMORY_MODEL_VERSION && typeof summary.text === "string") return summary.text;
    const claims = new Map(memory.claims
        .filter(claim => Array.isArray(claim.supportGroups) && claim.supportGroups.length > 0)
        .map(claim => [claim.id, claim]));
    return summary.claimIds.map(id => claims.get(id)?.text).filter(Boolean).join("\n");
}
