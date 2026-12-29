# SillyTavern Runtime — Build Plan

This plan covers only the SillyTavern extension/runtime that imports and executes structured scenarios. The dedicated FictionLab Scenario Exporter has its own plan at [FICTIONLAB_SCENARIO_EXPORTER_PLAN.md](FICTIONLAB_SCENARIO_EXPORTER_PLAN.md). Both workstreams use the shared [Canonical Package Format](CANONICAL_PACKAGE_FORMAT.md) and [manifest schema](../schema/canonical-package.schema.json).

## Verification baseline

**Automated CI baseline:** audited commit `4d18ead00bff751daa4381589cb4e73dc535cb29` on main, **254/254 tests passing**. This verifies Node-level regression behaviour only. Live SillyTavern host integration, browser lifecycle, and Android layout/performance checks remain open and are not marked complete by CI.

## Goal

Run authorized, exported scenario packages inside SillyTavern while preserving their structure and providing an independently implemented lore retrieval and playthrough runtime connected to SillyTavern's configured AI API. Optionally integrate standalone Inline Character Avatars (ICA) for inline character portraits without making ICA a dependency of the lore engine.

## Principles

- Keep the imported scenario blueprint immutable.
- Store mutable playthrough state separately per chat.
- Preserve unknown fields and unsupported structures.
- Never silently truncate or discard lore.
- No hardcoded 32k-character lore ceiling; Unlimited / Full-Match is the default.
- Respect actual provider context/request limits and report overflow.
- Start as a standalone extension; avoid modifying SillyTavern core.
- Validate hooks against the exact supported SillyTavern version rather than assuming event names.
- Do not depend on FictionLab private services or bypass its access controls.
- Keep ICA optional, independently manageable, and isolated behind an adapter contract.

## Phase R0 — SillyTavern integration validation

- [ ] Record supported SillyTavern versions and target browser/runtime.
- [ ] Inspect current extension APIs and prompt-generation lifecycle.
- [ ] Verify prompt interception and insertion points with a minimal test extension.
- [ ] Verify storage APIs and whether a server plugin is needed for durable scenario files.
- [ ] Test group chats, swipes, rerolls, continuations, and chat switching.
- [ ] Document hook order, payload shape, and compatibility risks.
- [ ] Audit standalone ICA interfaces, storage, character identity mapping, rendering hooks, import/export, and version compatibility.
- [x] Incorporate the verified FictionLab scenario/lore source fields and define the runtime semantics for customInstructions, smartActivation, hidden lore, and character-to-ICA mapping.

**Schema contract subtask: Complete.** Verified FictionLab source fields and the required runtime semantics are documented in the canonical format and represented in the source schema definition. This does not complete the full R0 phase: the SillyTavern hook, storage, prompt insertion, chat lifecycle, and standalone ICA audits still require implementation-time verification.

**Exit criteria:** a minimal extension loads without core modifications and tests prove where prompt content is inserted; ICA integration feasibility is documented before adapter implementation.

## Phase R1 — Blueprint storage and runtime binding

**Runtime status:** single-file JSON, canonical folder, and ZIP imports are implemented. Canonical packages receive manifest, safe-path, inventory, size, checksum, lore-ID, and cross-file validation. Immutable blueprints and normalized indexes are stored through SillyTavern localforage / IndexedDB; chat bindings and mutable playthrough state are stored in chat metadata. Host Character Card binding, backup/restore, and branch/rename migration are implemented. Cross-device transfer still requires an explicit chat backup/restore.

- [x] Define versioned scenario blueprint storage using the shared canonical package contract.
- [x] Validate the canonical manifest and declared package files before activation.
- [x] Store the complete imported source payload separately from normalized indexes.
- [x] Bind a blueprint to the active chat through chatMetadata without flattening it into World Info. Character association is checked when the host context exposes a characterId.
- [x] Add integrity checks, backup, restore, and explicit replacement.
- [x] Keep the blueprint read-only during play (deep-frozen imported source in the Thin-Slice MVP).
- [x] Preserve unknown fields and source asset references in the immutable imported source object.

**Exit criteria:** importing and exporting a fixture preserves all source data; runtime state cannot mutate the blueprint; invalid packages are rejected before activation without affecting existing data.

## Phase R2 — Lore model and retrieval

**Runtime status (automated CI verified at f1c022a, 215/215):** deterministic trigger/keyword, cleaned-title, parsed-date, pinned, and Full-Scenario matching; one-hop primary-parent linked traversal with cycle protection and deduplication; hidden-lore and multi-window date gates; corpus-specific descriptive character matching (including demographic nouns, with > 2 tied-candidate suppression); deterministic non-overlapping score bands and merged provenance; immutable fingerprinted index caching/invalidation; and activation traces are implemented. The optional evaluateScenarioAsync() semantic-provider hook is tested for explicit external callers but is not invoked by the extension runtime. The player-facing lore browser/search UI remains open. This status does not claim live SillyTavern or Android verification.

- [x] Define a versioned normalized lore-record interface with source pointers.
- [x] Implement deterministic keyword/phrase matching (exact source trigger strings; no semantic retrieval in the MVP).
- [x] Implement pinned/always-include records with date gates. Undiscovered hidden entries remain excluded from the viewer; normal activation is allowed only for a currently matching parsed date window or a past window recalled by a direct non-date trigger/cleaned-title match. Future, inter-window-gap, and undated hidden entries may enter concealed context only after a direct match or one-hop active-parent link when futureLoreMode is concealed.
- [x] Implement explicit `linkedPieces` expansion with cycle protection and re-apply date/state/type gates at every expansion edge.
- [x] Implement optional intimacy variant eligibility only when explicit per-chat variant selection or type filters request it; linked intimacy entries are not suppressed by default.
- [x] Add optional pluggable `evaluateScenarioAsync()` semantic-provider hook (external callers only; not wired into extension runtime).
- [x] Enforce `smartActivation: false` as strict keyword/phrase/date matching only; exclude these entries from semantic/vector retrieval and any fuzzy model retrieval path (semantic retrieval is not implemented in this MVP).
- [x] Preserve leading/trailing whitespace boundary triggers and date-trigger representations exactly in the source and deterministic matcher.
- [x] Keep `hidden: true` entries out of player-facing lore browsers and search results until explicitly discovered. Undiscovered hidden entries follow the narrow current-date/past-recall exceptions and concealed-only future/gap/undated rules documented below.
- [x] Add deterministic ranking and deduplication.
- [x] Add activation explanations to the per-entry trace and `/fl-inspect` output.
- [x] Cache indexes and invalidate them on source/settings/state changes.

**Exit criteria:** retrieval paths are independently testable, explainable, and do not activate conflicting conditional variants together.

## Phase R3 — Prompt assembly and lore modes

**Runtime status (audited at `4d18ead00bff751daa4381589cb4e73dc535cb29`):** Stage 2.1 repairs are implemented and CI-verified. `prompt-assembler.js` builds ordered scenario-rules, backstory, static-lore, playthrough-state, active-character, activated-lore, and concealed-note sections; `inspect-ui.js` performs whole-entry provider-aware pruning, final accounting, atomic section injection/rollback, preview redaction, and overflow-warning deduplication. `index.js` passes the host context size and recognized output-reservation fields, and commits the preview/evaluation snapshot only after successful injection. Unlimited / Full-Match and cap `0` remain the defaults. This is Node-level verification only; no live SillyTavern or Android run is evidenced.

### Requirement status and evidence

| Requirement | Audit classification | Evidence / remaining limitation |
|---|---|---|
| Separate scenario rules, static lore, activated lore, character context, and playthrough-state sections | **Partially implemented** | `prompt-assembler.js` defines all seven sections. Runtime source currently maps `customInstructions` to scenario rules and only consumes `source.staticLore/pinnedLore`, `source.playthroughState/state`, and `source.activeCharacters/characters`; it does not yet demonstrate population of live per-chat playthrough state or active-character context from chat metadata. |
| Preserve source placement/depth/order metadata | **Implemented but insufficiently tested** | Per-record descriptors retain source index, placement, role, depth, playerDepth, weight, and order; injection applies section order and section-level placement/depth. Mixed per-record placement within one section is not independently injected. Existing descriptor regression covers preservation, not every live host placement combination. |
| Custom instructions as a distinct System section at intended depth | **Implemented and verified** | `scenarioRules` is emitted as SYSTEM role (0), IN_CHAT (1), depth 1; regression: “custom instructions use SillyTavern numeric IN_CHAT and SYSTEM enums.” |
| Unlimited / Full-Match default; Full-Scenario eligibility; zero cap unlimited | **Implemented and verified** | Defaults in `index.js`; eligibility gates in lore-engine tests; prompt cap and Full-Scenario regressions pass in full suite. |
| Configurable caps and whole-entry deterministic pruning | **Implemented and verified** | `assemblePrompt()` and `applyProviderTokenBudget()`; regressions cover zero/nonzero cap, whole-entry pruning, repeated provider pruning, pinned/fixed overflow. |
| No silent truncation/drop; omitted records and reasons reported | **Implemented and verified** | Entries are pruned as whole records and appended to `droppedEntries` / `omittedIds` with reasons; overflow preview and inspect diagnostics report omissions. This does not guarantee every impossible provider request can be made to fit. |
| Pinned/fixed content retained and unavoidable overflow reported | **Implemented and verified** | Provider pruning candidates exclude pinned lore; fixed sections are not candidates; pinned/fixed overflow is surfaced in `overflowReport`. |
| Provider token counting and deterministic fallback | **Implemented and verified** | Host async token counter is used when it returns valid counts; otherwise deterministic four-characters-per-token estimates remain labelled as estimates. Rejection/invalid-count regressions pass. |
| Provider context propagation and output reservation | **Partially implemented** | Runtime uses `contextSize` as the available context limit and reserves the first positive value among `maxResponseLength`, `maxResponseTokens`, and `amount_gen`. Other provider-specific limit/reservation contracts are not normalized or verified; live host semantics remain open. |
| Repeated pruning and final overflow/accounting recalculation | **Implemented and verified** | Provider-aware assembly repeats complete-entry pruning and recalculates final counts/overflow; regressions cover repeated passes and stale overflow resolution. |
| Overflow omitted-record reasons, warning deduplication/reactivation | **Implemented and verified** | `droppedEntries` carries IDs/reasons; `getPromptOverflowNotice()` signature suppresses duplicates and permits reactivation after resolution/material change. |
| Prompt preview reflects last successfully injected prompt | **Implemented and verified** | `injectPromptAndCommit()` commits `lastEvaluation` only after atomic injection succeeds; failure and successful-snapshot regressions pass. |
| Rollback of partial injection and metadata; honest failed-restore reporting | **Implemented but insufficiently tested** | Atomic injection attempts restoration for every touched section and prior metadata snapshot; restoration failures are logged. Fake-host tests cover partial failure and rollback failure, but actual SillyTavern setter/metadata behaviour requires live verification. |
| Stale async requests and chat-switch invalidation | **Implemented and verified** | Request/chat epochs and chat-key checks in `index.js`; controlled-promise regressions cover obsolete provider work and chat switching. |
| `/fl-preview` and `/fl-inspect` compatibility | **Implemented and verified** | Legacy command registration test confirms both aliases remain registered. |
| Hidden-lore privacy in previews and diagnostics | **Implemented and verified** | `redactPromptAssembly()` and `formatInspectTrace()` filter undiscovered hidden records/IDs and recalculate visible accounting; regression tests cover hidden IDs, titles, content, and omitted metadata. |
| Stable prompt prefixes where practical | **Implemented but insufficiently tested** | Stable section ordering is deterministic; no dedicated cross-generation prefix snapshot or provider caching guarantee is tested. |
| Rerolls, swipes, continuations, group chats and full host prompt placement | **Requires live SillyTavern verification** | Node tests do not prove the actual host invokes the interceptor consistently for each generation path or that the final host prompt contains exactly the expected sections. |

### Stage 2.1 regression evidence

The dedicated `phase3-runtime-preview.test.js` suite contains 29 cases covering structured section mapping, metadata, hidden-lore redaction, caps, provider token counting/fallback, repeated whole-entry pruning, pinned/fixed overflow, injection rollback, failed rollback reporting, retry, stale requests, chat switching, warning deduplication/reactivation, command compatibility, and successful-injection preview snapshots. The full repository suite passed 254/254 tests on the audited commit. CI syntax checks passed for `index.js`, `lore-engine.js`, `prompt-assembler.js`, and `generation-guard.js`. Individual test files were not separately invoked in that CI run.

### Remaining R3 exit work

- [ ] Populate and verify the playthrough-state and active-character sections from the intended per-chat runtime state, or explicitly narrow the R3 contract to static section plumbing and keep state injection in R4.
- [ ] Verify actual SillyTavern provider context/output reservation semantics and final prompt placement on the supported host version.
- [ ] Verify rerolls, swipes, continuations, group chats, chat switching, and Android behaviour in live SillyTavern.
- [ ] Add focused tests for large (>32k) eligible scenarios, long single entries/Unicode, and mixed section metadata placement if those remain in the R3 acceptance scope.
- [ ] Decide/document whether stable-prefix behaviour is an explicit R3 acceptance requirement; do not claim provider caching.

**Exit criteria:** Node-level assembly, budgeting, injection safety, preview, and privacy checks pass; live SillyTavern prompt-hook/provider behaviour is verified; any remaining section-scope limitations are explicitly resolved or moved to the correct later phase without weakening acceptance criteria.

## Phase R4 — Per-chat playthrough state

**R1–R3 Thin-Slice MVP state contract:** `currentStoryDate` is the in-world date (not device time); `discoveredIds` is a per-chat set of unlocked lore IDs; `stateOverlay` stores explicit conditional/variant selections and values. These fields are runtime-owned and never written back into `raw/source.json`.

- [ ] Define a versioned state schema stored in chat metadata or a verified per-chat store, including `currentStoryDate`, `discoveredIds`, and an explicit `stateOverlay` for conditional variants.
- [ ] Track discoveries, current scene/location, active characters, and progression only where supported/configured.
- [x] Keep state isolated across chats and playthroughs using per-chat metadata and explicit blueprint bindings.
- [ ] Define and test branch/duplicate state-copy behaviour.
- [ ] Support manual edits, reset confirmation, snapshots, and recovery.
- [ ] Allow optional model-proposed state changes only after schema validation and user/configured policy checks.
- [ ] Add migration handling for older state versions.

**Exit criteria:** two chats sharing one blueprint maintain independent state; reset never changes the blueprint or another chat.

## Phase R4B — Per-chat conversation memory and deletion integrity

Conversation memory is distinct from lore retrieval and the mechanical playthrough state in R4. Lore describes the scenario; playthrough state tracks structured progression; conversation memory records what actually happened in this chat. This is a planned workstream and is not implemented by the current thin-slice runtime.

### Dedicated Memory API configuration

Conversation memory must use an independent generation configuration rather than inheriting ordinary SillyTavern chat-generation settings.

- [ ] Enumerate SillyTavern saved connection profiles and expose a dedicated dropdown to select the memory/summarisation profile, after verifying a supported extension-facing API for doing so.
- [ ] Persist the selected memory profile independently from the active chat connection; changing one must not change the other.
- [ ] Use dedicated memory-only sampler and generation settings. Do not inherit chat presets, preset sampler values, or ordinary chat-generation settings.
- [ ] Provide a separate Memory API settings panel and ensure its controls affect only memory summarisation/extraction.
- [ ] Support provider-specific options. For Gemini, request OFF / BLOCK_NONE safety thresholds for supported categories when the selected model and endpoint accept them; clearly report unsupported or rejected settings.
- [ ] Do not send Gemini-only or other provider-specific parameters to incompatible providers. Disable or omit unnecessary generation features that are not needed for faithful memory extraction, subject to provider/API capabilities and applicable platform restrictions.
- [ ] Keep credentials managed by SillyTavern connection profiles; never duplicate API keys in extension storage, chat metadata, logs, or memory records.
- [ ] Keep memory generation asynchronous and isolated from normal chat generation. A failed, pending, or unavailable memory request must not block chat generation or replace the last valid memory.
- [ ] Validate model output against the versioned memory schema and require source-message provenance for extracted claims; reject unsupported/invented claims.
- [ ] Implement bounded retry/backoff, cancellation, job deduplication, and source-fingerprint checks to avoid redundant requests.

**Required regression tests**
- [ ] Saved-profile discovery, profile selection/persistence, and deleted/unavailable profile behaviour.
- [ ] Memory profile and active chat connection remain independent in both directions.
- [ ] Requests use dedicated sampler settings and do not inherit chat presets or sampler settings.
- [ ] Gemini safety parameters are sent only to compatible Gemini endpoints/models; unsupported settings are surfaced.
- [ ] Provider-specific options are isolated and never sent to incompatible providers.
- [ ] API credentials do not appear in extension state, chat metadata, logs, or memory records.
- [ ] Provider unavailable, timeout, malformed/schema-invalid output, retries, cancellation, and recovery preserve the last valid memory.
- [ ] Duplicate jobs and unchanged source messages do not generate duplicate work or memory records.
- [ ] Ordinary chat generation continues while memory generation is pending or failing.


- [ ] Define a versioned per-chat memory schema for scene/chapter summaries, events, decisions/promises, relationship changes, and durable conversational facts.
- [ ] Keep conversation memory separate from immutable blueprint data and structured playthrough state.
- [ ] Attach stable source message IDs (plus branch identity and source ranges when needed) to every derived memory record and summary.
- [ ] Reconcile derived memories when source messages are deleted, edited, truncated, or moved through chat branching.
- [ ] Make memory-aware deletion the default: deleting a source message invalidates or regenerates all memories that depend on it.
- [ ] Add an explicit opt-in preserve-memory policy for users who want a deleted/hidden chat message's remembered information to remain.
- [ ] Add an explicit erase-memory operation that removes the selected information from all dependent summaries, event/fact/relationship records, indexes, and caches.
- [ ] When a memory has multiple source messages, remove only unsupported claims and retain claims independently supported by surviving sources.
- [ ] Regenerate affected summaries from remaining valid source messages; never silently keep stale details.
- [ ] Provide manual review, edit, delete, and regeneration controls with source provenance.
- [ ] Isolate memory across chats, branches, duplicates, and playthroughs; define explicit copy semantics.
- [ ] Define backup/restore and migration rules that cannot resurrect deleted or explicitly erased information.

**Acceptance criteria**
- Under the default policy, deleting a message cannot leave a memory supported only by that message.
- Multi-source memories retain only details supported by surviving messages.
- Preserve-memory is explicit and opt-in; it is not confused with full erasure.
- Explicit erasure removes the information from every derived layer and prevents later regeneration from restoring it.
- Memory is isolated per chat/branch and survives supported lifecycle operations without stale or resurrected content.

**Required regression tests**
- [ ] Sole-source message deletion invalidates its dependent fact/event/relationship memory.
- [ ] Partial-source deletion preserves still-supported claims and removes unsupported claims.
- [ ] Scene/chapter summaries regenerate after source deletion.
- [ ] Preserve-memory opt-in retains the intended memory while documenting the distinction from erase.
- [ ] Explicit erase removes content from summaries, records, indexes, caches, and subsequent regeneration.
- [ ] Message edits/truncation reconcile dependent memories.
- [ ] Branch/duplicate isolation and provenance remain correct.
- [ ] Backup/restore/migration do not resurrect deleted or erased information.

## Phase R5 — Runtime UI, portraits, assets, and standalone ICA integration

### Scenario UI and assets
- [ ] Add a compact mobile-friendly scenario dashboard.
- [ ] Display characters, NPCs, locations, factions, items, lore, links, and conditions based on verified schema.
- [ ] Show source blueprint and mutable playthrough state separately.
- [ ] Add search, filters, activation trace, and manual state controls.
- [ ] Map portraits/assets using explicit references, not filename guesses.
- [ ] Add missing/ambiguous asset diagnostics and safe path validation.
- [x] Add drawer controls for lore mode and character/approximate-token budget. Add optional date-extractor pattern and recent-message scan-depth controls.
- [ ] Verify AMOLED/dark theme and narrow Android layout.

### ICA adapter and feature set
- [ ] Audit the standalone ICA project and define a versioned, narrow adapter contract; do not couple the lore engine to ICA internals.
- [ ] Reuse compatible standalone ICA storage/resolution/rendering/management features instead of maintaining a duplicate portrait database.
- [ ] Resolve every `type: "character"` lore piece into the NexusMemory-ICA bridge using source `id`, full `title`, deterministic first-name dialogue tag `[Name]`, original `triggers`, nullable `avatarURL`, and explicitly declared aliases. Match messages only by full title or explicit alias; detect colliding first names and require disambiguation instead of guessing.
- [ ] Render character portraits inline in the SillyTavern message stream when enabled and a message identity resolves unambiguously.
- [ ] Support multiple portraits per character and deterministic selection rules, including safe fallback when a selected portrait is unavailable.
- [ ] Support group chats and distinct character identities; never infer identity from a coincidental filename or display-name match alone.
- [ ] Import portrait collections supplied in the canonical package while preserving character-to-portrait mappings and original asset paths.
- [ ] Handle missing, invalid, deleted, or ambiguous portrait references without blocking generation or breaking the chat.
- [ ] Keep ICA enable/disable independent of scenario import, lore retrieval, and prompt assembly.
- [ ] Define ownership and lifecycle rules for package assets versus ICA-managed copies/references.
- [ ] Provide explicit backup, restore, and deletion behaviour; deleting ICA mappings must not silently delete original package assets.
- [ ] Decide scenario-level versus globally reusable portrait storage after the standalone ICA audit; per-chat isolation is not assumed until explicitly implemented and tested.

**Exit criteria**
- Runtime works normally with ICA disabled or unavailable.
- With ICA enabled, inline portraits resolve through stable character identity and explicit portrait references.
- Multiple portraits, group chats, aliases, and missing-asset fallbacks have regression coverage.
- No duplicate storage owner, accidental cross-scenario mapping, or destructive asset deletion.

## Phase R6 — Runtime regression and release

- [ ] Test prompt hook compatibility on every supported SillyTavern version.
- [ ] Test unlimited lore above 32k characters.
- [ ] Test full-scenario and conditional state handling.
- [ ] Test large scenarios with hundreds of records.
- [ ] Test context overflow, Unicode, long entries, and tokenizer fallback.
- [ ] Test group chat, swipe, reroll, continuation, and chat switching.
- [ ] Test per-chat isolation, migration, reset, and recovery.
- [ ] Test provider disabled/unavailable behaviour.
- [ ] Test Android-class performance and memory use.
- [ ] Test ICA disabled/unavailable operation and verify no runtime regression.
- [ ] Test ICA identity mapping, aliases, multiple portraits, group chat, missing assets, and deterministic fallbacks.
- [ ] Test backup/restore and deletion ownership boundaries for ICA data.
- [ ] Test canonical package schema validation and cross-file integrity failures.
- [ ] Confirm no FictionLab runtime dependency and no silent data loss.
- [ ] Document supported schema versions and known limitations.

## Runtime decisions

### Thin-Slice MVP scope (R1–R3)

The first runnable slice is a standalone extension under `extension/`. It loads a canonical package directory or a verified `raw/source.json` fixture, builds an immutable in-memory blueprint, maintains versioned per-chat state, evaluates pinned and deterministic triggers, expands `linkedPieces` with cycle/date/hidden spoiler protection, and injects prompt sections through SillyTavern `setExtensionPrompt()`. Default mode is Unlimited / Full-Match; cap `0` means unlimited. `/fl-inspect` reports activated IDs and reasons. ZIP import, runtime-wired semantic retrieval, broad UI management, and ICA rendering remain subsequent increments unless explicitly implemented and tested; the pluggable `evaluateScenarioAsync()` hook is not called by the extension runtime.

| Decision | Current position |
|---|---|
| Integration | Standalone SillyTavern extension first |
| Default lore mode | Unlimited / Full-Match |
| Full-Scenario | Optional mode; conditional conflicts still filtered |
| Configurable cap | Zero means no extension-level cap |
| Canonical data | Immutable source blueprint in shared canonical package |
| Mutable data | Per-chat playthrough state |
| Retrieval | Deterministic keyword/link runtime; optional external `evaluateScenarioAsync()` semantic hook is not runtime-wired |
| Custom instructions | Distinct System prompt section at Depth 1 near the bottom |
| Hidden lore | Excluded from viewer until discovered; only current-date/past-recall normal activation exceptions; future/gap/undated hidden lore is concealed or blocked |
| Character bridge | Character lore ID/title/[Name]/triggers/avatarURL mapped explicitly into optional NexusMemory-ICA |
| Provider | SillyTavern's configured API |
| ICA | Optional standalone integration through an adapter; not a core dependency |

## Open questions

- [ ] Which SillyTavern versions will be supported initially?
- [ ] Which prompt hook is stable and appropriate for each target version?
- [ ] Is browser storage enough, or is a server plugin required?
- [ ] Which state fields can be reliably inferred from actual exported scenarios?
- [ ] Which standalone ICA APIs/storage features can be reused without coupling or duplicate ownership?
- [ ] Should portrait collections support scenario-scoped and globally reusable ownership, with explicit user choice?


### Semantic retrieval boundary

Semantic retrieval is not wired into the SillyTavern extension runtime. The only implemented semantic surface is the optional, pluggable `evaluateScenarioAsync()` provider hook for callers that explicitly invoke it; the extension generation interceptor continues to use deterministic `evaluateScenario()` and does not call a semantic provider.


### Hidden lore and discovery

- Hidden entries remain excluded from the viewer, search, previews, and ordinary discovery lists until their stable ID is in this chat's `discoveredIds`.
- Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates.
- The only normal-activation exceptions are: (a) a valid parsed date window currently matches `currentStoryDate` (for any title prefix or record type, including when `futureLoreMode` is `blocked`); or (b) the valid date window has fully passed and a direct non-date trigger or cleaned-title match recalls the past public event.
- Future-dated, inter-window-gap, and undated undiscovered hidden entries may enter only the separate concealed consistency section after a direct trigger/cleaned-title match or a one-hop link from an active primary parent, and only when `futureLoreMode` is `concealed`. In `blocked` mode they remain excluded.
- A future window is before the earliest parsed date; a past window is after the latest parsed date; a gap between parsed windows is neither. Undated `News:` titles and `type: "event"` records retain the fail-closed date guard.
- Hidden entries never add themselves to `discoveredIds`. Once explicitly discovered, they follow ordinary activation rules. Concealed lore never cascades as a link parent.


### Automated verification and integration boundaries

At f1c022a, the repository's GitHub Actions extension suite reports **215/215 tests passing**. Coverage includes deterministic trigger/cleaned-title/date/pinned/Full-Scenario matching, one-hop primary-parent linked traversal and deduplication, hidden-lore and multi-window date gates, descriptive character matching with demographic nouns and > 2 tie suppression, deterministic score bands/provenance, the external `evaluateScenarioAsync()` hook, immutable pinned-safe trimming, active `SCHEDULED:` date-event prefixes, the concealed secrecy header, and per-line `/fl-inspect` trace formatting.

- Built-in embedding models and runtime semantic retrieval are not wired into the core extension; `evaluateScenarioAsync()` is only an optional external-call hook.
- NexusMemory-ICA portrait hooks and inline portrait rendering are not wired into the core extension. ICA remains optional and separate.
- Automated Node tests do not establish live SillyTavern compatibility or Android UI/performance acceptance; the remaining R0/R3–R6 host/device checks stay open.
