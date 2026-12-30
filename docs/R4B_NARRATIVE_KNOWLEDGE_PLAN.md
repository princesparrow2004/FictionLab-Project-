# R4B Narrative Fidelity and Character-Knowledge Firewall

**Status (2026-12-31): Phase R4B implementation is complete for the authorized non-deferred scope** at exact baseline `9aa70ee4c923be141e2346951098ab989cb81550`, verified by GitHub Actions run #1301 (exact checkout SHA; 697/697 full extension suite; all focused suites and configured syntax checks passed). The dialogue, event/world-memory, summary, hierarchy, retrieval and narrative-fidelity requirements in this plan are closed for the current implementation scope. Trusted character `knows` acquisition remains explicitly **DEFERRED / FAIL-CLOSED**: every proposed trusted `knows` transition is rejected until a future, separately designed and independently accepted deterministic acquisition contract exists. That acquisition contract is a separate post-R4C stage, not an R4B or R4C deliverable. This plan remains the architectural firewall reference for preserving the distinction during R4C.

## 1. Objective and non-negotiable invariants

FictionLab must remember not only what happened, but also **who said what, who witnessed or learned what, and what each character is entitled to know**. A globally accurate plot summary must never become an omniscient character memory.

1. Preserve selected important dialogue verbatim, including exact wording and source location. A paraphrase is never labelled or rendered as a quotation.
2. Separate story/world events from each character's knowledge, beliefs, suspicions and misconceptions.
3. Candidate information channels include direct observation, hearing/overhearing, reading, being told, or a clearly marked inference. Recording a source-backed channel does not currently grant trusted character knowledge: `knows` admission is disabled and fail-closed. A future acquisition contract must establish actual character access; a model's assertion, an address/mention, scene membership, gossip, a news item, or the existence of an external source is not access evidence.
4. Knowledge is actor-specific, branch-specific and time-ordered. It is never copied to all characters because it exists in global memory.
5. Preserve competing accounts, uncertainty, corrections, lies and mistaken beliefs. Do not silently resolve them into one canonical truth.
6. Preserve canonical chat messages and their visible order. Derived memory never edits or deletes the transcript.
7. All derived dialogue, event, witness and knowledge records retain exact source provenance and obey edits, deletion, erasure tombstones and branch isolation.
8. If viewpoint, identity, source coverage or knowledge transfer is uncertain, fail closed: do not inject the disputed information into a character's prompt. Retrieve raw evidence or retain raw context instead.
9. Narrator/author-level truth is not automatically available to any in-world character.
10. No source text, quote, secret, knowledge record or prompt content is written to diagnostics or logs.

## 2. Separate memory planes

Do not represent all narrative state as one flat summary. Maintain logically distinct, versioned planes, even if a later storage design chooses shared physical stores.

### A. World/event ledger

Records what the current evidence says happened, without asserting that every character knows it:

- Event/claim ID, type, concise description, event-time qualifier and source chronology.
- Stable character/entity IDs for participants, subjects and locations. Display names and aliases are not identity keys.
- Evidence references and exact source ranges; source speaker and message role are derived from the host snapshot, not trusted from provider output.
- Certainty and polarity: explicit, reported, inferred or uncertain; affirmative, negative, mixed or unknown.
- Narrative status: asserted, alleged, planned, attempted, completed, disproven or unresolved where applicable.
- Relations to prior claims: supports, contradicts, corrects, updates or supersedes. Never delete a still-supported competing account merely to make a summary cleaner.

### B. Character-knowledge ledger

A knowledge assertion is scoped to one stable character identity and one proposition/event/claim. Required fields:

- characterId, claimId/proposition ID, branch/chat identity and knowledge revision.
- Epistemic state: knows, believes, suspects, mistaken, unaware or unknown. Unaware is allowed only when explicit narrative evidence establishes lack of awareness; absence of a record means unknown, not proof of ignorance.
- Acquisition channel: witnessed, heard, overheard, read, told, inferred, remembered or other-explicit.
- Acquisition event/source: exact message IDs/ranges and source hashes, chronological acquisition point, source speaker, information provider and recipient.
- Trusted acquisition proof: reserved for a future deterministic acquisition contract. No currently supported host receipt, perception, exposure, or model-generated assertion is accepted as proof. Until a separately designed and independently accepted mechanism exists, trusted `knows` admission is disabled and all proposed `knows` transitions remain rejected. Provider output cannot create or upgrade proof.
- Scope and limits: exactly what proposition/detail was learned. Learning that an event occurred does not imply knowledge of every hidden motive, participant, location or consequence.
- Confidence/certainty, whether the information may be false, and whether the character has since been corrected or has forgotten it (only with explicit evidence).
- Provenance for every transition. No transition may be created solely because a model says a character would know.

Knowledge is append/update history, not a global boolean. A later correction changes the character's belief state from its supported acquisition point onward; it must not rewrite what the character believed earlier.

### C. Verbatim dialogue archive

Preserve exact excerpts for narrative-significant speech:

- Exact quote text copied byte-for-byte/code-unit-for-code-unit from the canonical source slice; preserve punctuation, casing, line breaks and meaningful spacing.
- Stable quote ID; exact source message ID/hash and absolute UTF-16 start/end offsets; branch/chat identity; source ordinal.
- Speaker identity as supplied by host message metadata; addressee only when explicit in the text/context and separately grounded.
- Scene/chapter key, chronological position, dialogue purpose/tags (e.g. promise, threat, confession, revelation, instruction, correction, distinctive phrase) and linked event/claim/knowledge IDs.
- Importance/retrieval reason and bounded quote length. Keep the source pointer authoritative; quote text is a derived exact excerpt, not a replacement for the source.
- Distinguish verbatim from paraphrase and reconstruction. Only a validated exact source slice may be verbatim. Never silently repair grammar or punctuation.
- When a quote exceeds limits, split only at deterministic safe boundaries into linked segments or retain a source pointer for on-demand retrieval. Never truncate and still call it complete.

The system should preferentially preserve consequential dialogue, not indiscriminately duplicate every chat message. Important candidates include explicit promises, threats, confessions, revelations, instructions, consent/refusal, corrections, names/identifiers, secret phrases, distinctive recurring lines and emotionally consequential exchanges. Selection must be explainable and deterministic where possible. Actual credentials, API keys and other real-world secrets must not be copied into derived memory; narrative code words or fictional passphrases may be preserved only as story content under the app's ordinary privacy/erasure rules.


### D. Dialogue importance classification and preservation policy

Importance is a preservation decision, not a knowledge/disclosure decision. The classifier determines which dialogue deserves a durable verbatim excerpt; witness, disclosure and character-knowledge validation independently determine who could hear/read it and what they learned. A high-importance quote must never grant knowledge to a character without a separate evidenced information path.

Classify candidate dialogue units (one message or a bounded, source-ordered multi-message exchange) into four versioned tiers:

- **Critical:** decisive confessions or revelations, explicit threats, consequential promises, betrayals, consent/refusal, irreversible decisions or instructions, and other dialogue whose loss would materially change the story state.
- **High:** secrets and code phrases, relationship-defining exchanges, corrections that change an established belief, distinctive recurring lines, identifying names/terms, and dialogue that materially changes a character's goals, trust or understanding.
- **Contextual:** dialogue needed to interpret an event, decision, conflict, relationship transition or later callback, but not independently essential as a full verbatim excerpt.
- **Routine:** greetings, filler, repeated acknowledgements, ordinary logistics and small talk with no supported consequential effect.

Use a hybrid, auditable classifier rather than a model-only label:

1. Apply deterministic signals first: explicit speech-act patterns (promise, threat, confession, refusal, instruction, correction), configured narrative tags, direct links to validated consequential events/decisions, and repeated/callback references. Deterministic signals may establish a minimum tier but must not infer hidden intent from keywords alone.
2. Evaluate contextual features over the bounded dialogue unit and nearby scene context: whether the exchange changes a supported fact, belief, relationship, goal, conflict, commitment, risk, consent state or access to a secret; whether later source-backed dialogue refers back to it; and whether exact wording itself carries narrative meaning. A single message must not be classified in isolation when its importance depends on the exchange.
3. A model may propose a tier and concise reason/features, but cannot supply source identity, quote text, offsets, speaker attribution or knowledge grants. Deterministic validation checks the proposal against source-grounded features and tier rules. Model confidence alone is never sufficient to promote a quote.
4. Preserve Critical and High dialogue as exact, bounded source excerpts after exact-slice validation. Contextual dialogue should normally retain provenance-linked source pointers and a concise structured explanation; promote selected exact lines only when wording matters. Routine dialogue should not be copied into the derived quote archive, while remaining intact in the canonical transcript and available through ordinary source retrieval.
5. If classification is uncertain at a boundary, choose the more preserving plausible tier or retain a review/re-evaluation pointer; never silently discard a plausible consequential exchange. This fallback must not bypass privacy, secret-handling or erasure rules.
6. Re-evaluate classification when later dialogue, event/relationship changes, corrections or callbacks make an earlier exchange newly significant. Reclassification is append/versioned metadata over the immutable source; it must not rewrite or delete canonical messages. Down-classification may remove a derived excerpt only through normal dependency and erasure-safe reconciliation.
7. Store classifier/schema version, tier, score or ordered feature evidence, threshold/rule IDs, short rationale, source-unit IDs/ranges and re-evaluation revision. Do not store raw provider envelopes or log quote contents. Keep decisions deterministic for identical source snapshots and classifier versions; record any model-assisted proposal separately from the validated outcome.

Numeric weights and promotion thresholds must be explicitly specified and calibrated before production implementation; do not invent universal values or treat an untested score as acceptance. The initial implementation may use deterministic tier rules plus explicit contextual feature gates, provided boundary behaviour is tested and auditable.

## 3. Witness and information-flow model

For every important event, record observation and disclosure separately.

### Witness record

- Event/proposition ID and exact source evidence.
- Witness character IDs; observation mode (saw, heard, overheard, read, participated, or explicitly narrated to them).
- What portion of the event each witness could perceive. Presence in a scene does not prove sight/hearing; a closed door, distance, disguise, distraction, language barrier or blocked channel may limit perception.
- Time/order and source supporting the witness assignment.
- Distinguish direct witness from participant, later recipient, narrator, and inference.

### Disclosure record

- Information provider, recipient, proposition/details disclosed, time/order, channel and exact source evidence.
- Whether the disclosure was complete, partial, misleading, denied or contradicted.
- A character may learn only the disclosed scope, not all information held by the provider.
- A disclosure to one group member does not automatically disclose to every group member.
- Rumours, gossip and second-hand reports do not propagate character knowledge merely because they appear in world memory or a summary. They may be represented as world events/reports. Under the current deferred/fail-closed policy, no recipient gains trusted `knows` from them or from any other source. News, broadcasts, documents and other external sources likewise never grant NPC knowledge by their existence or publication.
- No automatic transitive propagation: a recipient of a report does not become a broadcaster to other characters. Trusted `knows` remains disabled for all recipients until a separate acquisition contract is accepted.

### Knowledge propagation rules

- No transitive propagation by default. If A tells B, C does not learn it unless a separate supported path exists.
- A witness knows only the observed portion, not hidden motives or off-screen events.
- Being in the same location or chat group does not establish awareness.
- Narrator text, stage directions and internal monologue are not automatically in-world knowledge. Classify them as narrator-only unless the story explicitly establishes perception/disclosure.
- A character's own statement is evidence of what they claim or believe, not proof that the claim is true.
- Lies and mistaken statements may update the recipient's belief while leaving world/event truth unresolved or contradictory.
- Inference must be explicitly marked, scoped and attributed to the character; never upgrade it to direct knowledge without new evidence.
- Knowledge cannot flow backward in time. Later disclosures do not alter earlier scenes.
- Ambiguous speaker/character identity, pronouns, aliases or group recipients remain unresolved; do not guess identity from display-name similarity.
- Conflicting evidence creates parallel attributed beliefs or an unresolved contradiction, not silent overwriting.

## 4. Structured extraction and validation

Provider output is a proposal, never authority.

- Require typed schemas for world claims, dialogue excerpts, witness observations, disclosures and character-knowledge transitions.
- The provider may propose IDs/relations, but stable character IDs, speaker identity, message identity, source hashes, offsets, chat/branch identity and chronology must be validated against the captured source snapshot and canonical identity map.
- Exact dialogue/evidence must match the exact source slice at the declared offsets. Normalize neither quote text nor offsets before equality validation.
- Every evidence span must be inside the current chunk's owned ranges, not context overlap. Reject cross-chunk, foreign-branch, stale-hash, ambiguous or fabricated evidence.
- Require a source-backed information channel for every knowledge transition. If the provider cannot cite how a character learned a fact, store no knowledge assertion for that character.
- A character name in a quote is not proof that the named character heard it. A message addressed to a character is not proof they read it. `addressed-only`, unresolved delivery, provider claims, scene membership, message order, group membership, NPC presence, gossip, news, broadcasts, external documents, and inferred receipt cannot admit `knows`.
- **Current operational rule:** trusted `knows` admission is disabled and fail-closed. Reject every proposed `knows` transition, including otherwise plausible observations or disclosures, because no accepted deterministic acquisition contract currently exists. Do not synthesize receipt, perception, or exposure evidence. Preserve world/event facts and separately grounded reported beliefs or suspicions without converting them into `knows`. Revisit only through a separately scoped design and acceptance decision; do not block unrelated R4B work on that future capability.
- Do not trust model-generated speaker labels when host message metadata provides the speaker. If host identity is unavailable, preserve unresolved attribution.
- Reject malformed, partial, contradictory-schema or partially grounded records atomically at the proposal/group boundary; do not accept a claim after dropping its invalid witness/knowledge evidence.
- Semantic entailment is a separate gate: exact quote presence proves the words occurred, not that a proposed interpretation or event conclusion follows. Preserve the quote while marking interpretation uncertain or rejecting it.
- Preserve previous valid records on any validation, provider, storage, cancellation or publication failure.

## 5. Summaries and hierarchy

- Scene/chapter/arc summaries are derived navigation layers over validated claims, dialogue and knowledge records. They are never the sole source of truth.
- Keep a global/world summary separate from each character's knowledge-aware perspective summary.
- A world summary may describe a secret event with an explicit visibility label, but must not be injected into a character-perspective prompt unless that character has a valid knowledge path.
- Visibility and circulation annotations are separate from character-knowledge state and from audience size. `public` means broadly accessible/common-world information, not that more than a threshold number of characters know it; it can be public even when only one character has encountered it. `private` means access is restricted to a defined context/circle, not that only two people know it; a private fact may be shared with dozens or hundreds while remaining non-public. Never infer either scope from participant count, mention count, group size or number of recorded recipients.
- `rumor` identifies an informally circulating, potentially unverified report and its grounded origin/channel. It is not a synonym for private or public and does not prove that every member of the origin group received it. Preserve the distinction between the underlying event, the report, its truth status and its circulation.
- Candidate compact prompt annotations (illustrative syntax, not a committed storage schema): `[public]`, `[private | participants: … | location: …]`, and `[rumor | origin: …]`. Attach scope to the individual claim/event/report, never indiscriminately to a mixed-scope scene/chapter summary. Omit or mark unresolved any field not supported by validated evidence; do not fabricate participants, witnesses, locations, audience or origin.
- These annotations describe accessibility/context and narrative circulation only. They do not grant trusted `knows`, prove that a specific NPC encountered the information, or bypass the deferred/fail-closed knowledge validators. The narrative model may simulate plausible rumor/disclosure developments, but a hypothetical spread must remain hypothetical until represented as a source-grounded narrative event; it must not silently become historical fact or a trusted knowledge transition. Public availability likewise does not mean universal awareness.
- Character summaries include only claims/quotes available to that character by the requested story time. Distinguish knows, believes, suspects and mistaken.
- Preserve important verbatim quotes as linked excerpts; summaries may paraphrase surrounding context but cannot rewrite quote content.
- Hierarchical consolidation must preserve claim IDs, dialogue IDs, witness/disclosure paths, source ranges, contradiction relations and temporal order. Never flatten away the knowledge boundary.
- Summaries must not infer witnesses from scene membership, invent disclosure events, or make a character omniscient to simplify prose.
- Rebuild/invalidate all descendants when a supporting source, quote, character identity mapping, witness record, disclosure path or underlying claim changes.
- Retrieval must be able to return the exact quote and its source, the world event, and the per-character knowledge path independently.

## 6. R4C prompt reconstruction firewall

For every generation, resolve the intended viewpoint before selecting memory:

R4C must keep three independent dimensions separate: (a) visibility/access scope (`public` or `private`), (b) report/circulation character (including `rumor` and its origin), and (c) each character's epistemic state. These are not interchangeable and none is derivable from audience/participant counts. A private fact can have a large authorized circle; public availability can coexist with an individual character's ignorance. Rumour origin is not proof of receipt by every person in that origin group.

Compact scope annotations are prompt-rendering hints over individually validated claims, not a new knowledge ledger or authority mechanism. Example forms are `[public]`, `[private | participants: Julian, Marcus | location: Locked Study]`, and `[rumor | origin: Dorm B]`. The labels must be backed by source-grounded classification; participants/location/origin fields are emitted only when validated. Do not infer private/public from headcount, infer participants from mentions, or infer witnesses from scene presence. A single summary containing claims with different scopes must retain per-claim boundaries or omit the aggregate annotation.

The narrative model may reason about plausible future rumor/disclosure spread and propose story developments, but must distinguish possibility from an established event. Do not treat an unplayed hypothetical as already circulated, and do not write model-proposed spread into trusted `knows` state. Gossip, news, broadcasts and documents remain unable to grant trusted knowledge while admission is deferred/fail-closed. Any future character-awareness feature requires its own separately accepted design; scope tags alone are not that feature.

1. Determine whether the generation is narrator/author-level, single-character POV, or group/ensemble POV. Use explicit host/extension identity and configured POV; do not guess from display names.
2. Snapshot chat, branch, target character(s), story time, memory generation, knowledge ledger, dialogue archive, settings and retrieval inputs.
3. For character POV, retrieve only facts/quotes that the target character knows, believes, suspects or is explicitly unaware of at that point. Keep epistemic labels in the prompt.
4. For group POV, include the union only for explicitly identified participants, but preserve per-character attribution; never turn one member's private knowledge into shared group knowledge.
5. Keep narrator-only facts in a separate channel. Do not leak them through scene summaries, chapter summaries, hidden metadata, retrieval snippets, diagnostics or fallback context.
6. Retrieve original dialogue/source turns for exact wording, ambiguity, contested facts or provenance-sensitive details.
7. Revalidate every knowledge path and source revision before returning the prompt. If a path is stale or incomplete, omit that memory item and retain the relevant raw turns; never silently replace it with an omniscient summary.
8. Include diagnostics that explain which character-knowledge records and quotes were admitted/rejected, without exposing secret content in logs.

A mode explicitly configured as omniscient narrator may access the world ledger. This permission must not leak into subsequent character POV requests or be cached across viewpoint changes.

## 7. Erasure, privacy, lifecycle and concurrency

- Dialogue excerpts, witness records and knowledge records are derived memory and must be covered by ordinary deletion, explicit erase, backup scrubbing, restore filtering and tombstone enforcement.
- Erasing a proposition must remove or rebuild its dialogue links, witness/disclosure paths, character summaries, hierarchy nodes, retrieval indexes, prompt caches and exports. Do not retain a quote that reveals the erased proposition.
- If a quote supports multiple surviving claims, retain it only if remaining support and policy explicitly allow it; otherwise rebuild from surviving sources.
- Source edit/delete/swipe/truncation/regeneration invalidates affected quote offsets, claims, witness/disclosure paths and descendants. Never shift offsets heuristically to a new message revision.
- Branch duplication/copy semantics must explicitly define whether provenance and knowledge transfer. Never assume copied messages imply shared memories or knowledge.
- Persist no raw provider envelope, prompt, credential, endpoint, or raw error. Persist only validated bounded derived records and necessary provenance.
- Exact quote text and character-knowledge records are sensitive content. Keep them out of logs, analytics, telemetry and error messages; bound retention and provide deterministic cleanup.
- Use memory/ledger revision CAS, generation fencing and complete snapshot fingerprints so concurrent extraction, edits, erasure, branch switches and prompt builds cannot mix revisions or resurrect erased knowledge.
- Cross-system transcript/IndexedDB atomicity must not be claimed. Revalidate the available source snapshot immediately before publication and document residual host-side races.

## 8. Required acceptance criteria

- [ ] Important dialogue can be retrieved verbatim with exact source message, speaker, branch, offsets and chronological placement.
- [ ] Dialogue importance is classified into Critical/High/Contextual/Routine using versioned, auditable deterministic signals and bounded multi-message context; model output is only a proposal.
- [ ] Classification uncertainty preserves plausible consequential dialogue for review/re-evaluation, and later reclassification never mutates canonical source messages.
- [ ] Every preserved excerpt records its tier, classifier version, source-unit provenance and concise validated rationale; classification never grants character knowledge.
- [ ] No paraphrase or reconstruction is labelled as a verbatim quote.
- [ ] Exact quote validation rejects modified punctuation, casing, whitespace, fabricated text, stale offsets and evidence outside owned ranges.
- [ ] World/event truth and per-character knowledge are stored/retrieved separately.
- [ ] Belief/suspicion records retain explicit source-backed attribution, scope and time. Trusted `knows` admission is currently deferred and fail-closed: every proposed `knows` transition is rejected until a future acquisition contract is separately designed and accepted.
- [ ] A character does not know a secret merely because it exists in world memory or a summary.
- [ ] Witnesses are not inferred from scene presence; sensory/visibility limits are respected.
- [ ] A disclosure reaches only its evidenced recipients and only the disclosed details.
- [ ] Group-chat membership does not broadcast private knowledge to all members.
- [ ] Narrator-only facts and internal monologue do not leak into character POV.
- [ ] Lies, rumours, uncertainty, mistaken beliefs, corrections and contradictory accounts remain attributed and time-ordered.
- [ ] Public/private scope is independent of audience size: public does not require a minimum number of knowers, and private may have any supported restricted-circle size.
- [ ] Rumour origin/circulation is distinct from truth and individual receipt; no group-wide awareness is inferred from an origin label.
- [ ] Scope annotations are per-claim, source-grounded prompt hints and never grant trusted `knows`; hypothetical propagation is not recorded as an established event.
- [ ] Character POV prompt reconstruction cannot access another character's private knowledge without an evidenced transfer.
- [ ] Group/ensemble POV preserves per-character knowledge boundaries.
- [ ] Viewpoint changes invalidate prompt caches and cannot reuse an omniscient context in character POV.
- [ ] Edits, deletes, swipes, regeneration, truncation, branch changes and erasure invalidate affected dialogue/knowledge descendants.
- [ ] Summaries and hierarchy preserve links to quotes, claims, witnesses, disclosures and exact source ranges.
- [ ] Failure or uncertainty fails closed without silently omitting raw context or leaking hidden facts.
- [ ] Dialogue/knowledge data obey erasure tombstones, backup/restore, retention and privacy rules.
- [ ] No chat transcript or visible message list is mutated by extraction, summarisation or compaction.

## 9. Required deterministic regression matrix

1. Exact quote round-trip: punctuation, casing, Unicode, emoji, combining marks, CRLF/LF, whitespace and repeated identical phrases at different offsets.
2. Reject one-character quote changes, altered whitespace, wrong speaker, wrong message, stale source hash, wrong branch, out-of-range offsets and context-overlap-only evidence.
3. Preserve multiple important quotes from one message with independent offsets and chronology.
4. Promise/threat/confession/revelation/instruction/correction tags link to the right event and source.
5. Secret event witnessed by A and B only: C must not receive it in character POV.
6. A overhears only part of a conversation: A learns only the supported portion.
7. A tells B but not C: under the current fail-closed policy, neither B nor C receives a trusted `knows` grant; the world ledger may preserve the disclosure event and any separately grounded reported belief. Addressed-only metadata never implies receipt.
8. B lies to C: C may believe the false report; world truth remains separately unresolved/contradictory.
9. A suspects X: suspicion does not become knowledge or objective fact.
10. A witnesses an action but cannot observe the hidden motive: motive remains unknown to A.
11. A character enters/leaves a scene, is behind a closed door, distracted or unable to hear: presence alone grants no witness status.
12. Group chat with one private side conversation: no automatic propagation to other participants; no participant receives a trusted `knows` grant under the current deferred/fail-closed policy.
13. Narrator-only stage direction/internal monologue is excluded from character knowledge. Gossip, rumours, news, broadcasts and external documents do not grant NPC knowledge. No later disclosure grants trusted `knows` while admission remains deferred/fail-closed.
14. Later disclosure: knowledge begins at disclosure time and does not leak into earlier prompt snapshots.
15. Correction/contradiction: prior belief remains represented historically; later state changes only with grounded evidence.
16. Ambiguous aliases/pronouns/speaker identities: unresolved identity fails closed.
17. Branch duplication and cross-chat isolation: no inherited knowledge unless explicit copy semantics and evidence support it.
18. Edit/delete/swipe/truncate/regenerate a source: invalidate exact quote and all dependent knowledge/summary/cache nodes.
19. Erase a fact supported by a quote: scrub quote, witness/disclosure records, hierarchy, indexes, caches and backups as required.
20. Inject failure during multi-record publication: preserve prior valid state and do not publish partial quote/knowledge paths.
21. Concurrent extraction, erasure and prompt assembly: stale workers cannot resurrect records or leak a superseded viewpoint.
22. Character POV vs omniscient narrator: same world event is available to narrator but not to uninformed characters.
23. Group POV: each member's knowledge remains individually labelled; no union-to-each-character contamination.
24. Cache invalidation: switching target character, branch, story time, memory revision or POV mode changes cache identity.
25. Dialogue classification: deterministic speech-act signals and contextual features place fixtures in the correct tier; model-only unsupported promotions are rejected.
26. Multi-message importance: an exchange whose significance emerges across turns is classified as one bounded dialogue unit, while unrelated adjacent routine messages are not swept into the excerpt.
27. Boundary/uncertainty handling: ambiguous consequential dialogue is retained for review, routine false positives are bounded, and exact source provenance remains mandatory.
28. Later callback/reclassification: a previously contextual exchange can be promoted after a grounded callback without changing the source transcript or inventing retroactive character knowledge.
29. Repeated phrases and classifier versioning: identical phrases at different source locations remain distinct; identical snapshots and classifier versions produce repeatable validated outcomes.

## 10. Implementation order and ownership

1. Extend the versioned memory schema with explicit event, dialogue, witness, disclosure and character-knowledge records; define migrations and erasure semantics.
2. Implement exact-range quote extraction/validation and stable character identity resolution.
3. Implement event/witness/disclosure/knowledge validation and temporal transitions.
4. Integrate chunked extraction and atomic publication; preserve retry/recovery and last-valid-memory guarantees.
5. Build separate world and character-aware scene/chapter summaries, then hierarchy and retrieval.
6. Add R4C viewpoint resolution, prompt firewall, cache fencing and diagnostics.
7. Implement and test the versioned dialogue-importance classifier, bounded multi-message units, conservative uncertainty handling and later reclassification; then add the full deterministic regression matrix and inspect exact-SHA CI before accepting each gate.

Builder owns production implementation. Auditor owns this architecture, acceptance criteria, test design/test files and independent verification. Preserve main-only workflow and the backup branch. Do not start R5 or live host/device testing out of sequence.