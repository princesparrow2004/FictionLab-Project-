# SillyTavern Runtime — Build Plan

This plan covers only the SillyTavern extension/runtime that imports and executes structured scenarios. The dedicated FictionLab Scenario Exporter has its own plan at [FICTIONLAB_SCENARIO_EXPORTER_PLAN.md](FICTIONLAB_SCENARIO_EXPORTER_PLAN.md). Both workstreams use the shared [Canonical Package Format](CANONICAL_PACKAGE_FORMAT.md) and [manifest schema](../schema/canonical-package.schema.json).

## Verification baseline

**Automated CI baseline:** R3 completion commit on `main`; focused R3 suites and the complete extension suite are run by GitHub Actions. Node verification does not replace final live-host or Android checks. This verifies Node-level regression behaviour only. Live SillyTavern host integration, browser lifecycle, and Android layout/performance checks remain open and are not marked complete by CI.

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

**Automated status:** R3 automated development and regression coverage are complete. The focused suites passed 57/57 and the complete extension suite passed 269/269 on runtime/test commit `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`. This covers deterministic Node-level assembly, provider-budgeting failure paths, simulated generation lifecycle, prompt-prefix stability, injection safety, and hidden-lore privacy. It does not claim live SillyTavern, provider-adapter, browser, or Android verification.

### Section ownership and population contract

| Section / concern | Owner | Source and population mechanism | Position, order and empty behaviour | Automated evidence |
|---|---|---|---|---|
| Scenario rules | R3 | `source.customInstructions`, copied as a distinct section. | First section; fixed SYSTEM role `0`, IN_CHAT placement `1`, depth `1`. Empty source yields an empty slot. | `prompt-assembler.test.js`; runtime-preview injection tests. |
| Backstory / world foundation | R3 | `source.backStory`, copied as fixed context. | Second section; default SYSTEM / IN_CHAT / depth `1`; empty content when absent. | `prompt-assembler.test.js`. |
| Static lore | R3 | Optional `source.staticLore` / `pinnedLore` / `staticPinnedLore`, plus evaluator-returned pinned records. | Third section; explicit `order`, then source index/input order; heterogeneous placement/role/depth becomes deterministic injection groups. Pinned records are retained. | `prompt-assembler.test.js`, `phase3-runtime-preview.test.js`. |
| Activated lore | R3 | Non-pinned `evaluateScenario(...).activated` records, including eligible character-type lore. | Sixth section; deterministic score/source-index ordering; per-record placement/role/depth groups. Empty when no eligible matches. | `prompt-assembler.test.js`, lore-engine tests, runtime-preview provider tests. |
| Concealed notes | R3 | `evaluateScenario(...).concealed`. | Last section; source ordering retained; placement groups deterministic; scanning always disabled; empty when no concealed records. | `prompt-assembler-scheduled.test.js`, `prompt-assembler.test.js`, runtime-preview privacy/injection tests. |
| Character context | R3 | Character-type lore records enter activated or concealed lore according to evaluator eligibility; no unverified character list is invented. | Follows the ordering and metadata of its containing lore section. | Character matching and prompt-assembler regression tests. |
| Active-character context | **Deferred to R4** | Requires per-chat active-character selection/progression; current generation path does not derive it from mutable chat state. | Empty-safe seventh-section slot; no active roster is fabricated. | Empty-slot regression; actual state population is R4 work. |
| Mutable playthrough state | **Deferred to R4** | Versioned per-chat `functionlabPlaythroughState` metadata exists for date/discovery/variant gates, but rendering a state summary into prompt context is R4. | Empty-safe fourth-section slot; no state summary is invented in R3. | Empty-slot regression; state schema/isolation remain R4 acceptance work. |
| Custom instructions | R3 | `source.customInstructions`; this is the scenario-rules section, not flattened into backstory/static lore. | SYSTEM role `0`, IN_CHAT `1`, depth `1`; first in deterministic section order. | `phase3-runtime-preview.test.js`, `prompt-assembler.test.js`. |

**Ownership decision:** R3 owns the prompt-section interface, deterministic ordering, metadata preservation, and empty-safe placeholders. R4 owns mutable per-chat playthrough-state prompt content and active-character selection. Character definitions already present as lore records remain R3 lore context; dynamically tracking who is active is R4. The R3 placeholders do not count as implemented R4 functionality.

### Automated R3 requirements and classifications

| Requirement | Classification | Evidence / limitation |
|---|---|---|
| Separate scenario rules, backstory, static/pinned lore, activated lore, and concealed notes | **Implemented and automated-tested** | Pinned evaluator records route to static lore; non-pinned matches remain activated lore. |
| Preserve source identity, source index, explicit order, placement, role, depth, playerDepth, and weight | **Implemented and automated-tested** | Per-record descriptors and deterministic placement groups; invalid values use safe injection defaults without mutating source records. |
| Mixed per-record placement metadata | **Implemented and automated-tested** | Heterogeneous records use distinct stable host prompt keys; atomic rollback covers each key. |
| Stable section and record ordering | **Implemented and automated-tested** | Fixed seven-section order; explicit source/order tie breaks; repeated assembly equality and unchanged-prefix tests. |
| Empty/missing sections; long inputs above 32k; long individual records; Unicode | **Implemented and automated-tested** | Empty-slot, large corpus, long-record, multilingual preservation, and no-truncation regressions. |
| Duplicate record IDs and conflicting placement metadata | **Implemented and automated-tested** | Duplicate IDs fail explicitly; valid conflicting placement is split into groups; invalid metadata falls back deterministically. |
| Unlimited / Full-Match default; Full-Scenario eligibility; zero cap unlimited | **Implemented and automated-tested** | Runtime defaults, lore-engine eligibility tests, and cap regressions. |
| Whole-entry pruning, pinned/fixed retention, omitted IDs/reasons, final accounting | **Implemented and automated-tested** | Provider tests cover repeated pruning, output reservation, overflow, and omitted reasons. |
| Provider tokenizer success, initial failure, failure after pruning, deterministic fallback | **Implemented and automated-tested** | Controlled promises; a mid-pruning failure restores the original assembly before estimate fallback. |
| Missing/invalid context limits and output reservation | **Implemented and automated-tested** | Unavailable/invalid limits do not become fabricated hard limits; reservation reduces the available prompt budget. |
| Simulated normal, regenerate, swipe, continuation, group-chat and concurrent lifecycle | **Implemented and automated-tested** | Controlled-resolution tests reject obsolete lookups before `onReady`; request-current checks continue through provider counting and injection. |
| Last-successful-injection preview, failed-injection snapshot preservation, rollback and honest restore errors | **Implemented and automated-tested** | Fake-host atomic injection tests; rollback attempts every affected physical key and preserves the previous metadata snapshot. |
| Hidden undiscovered lore privacy in preview and diagnostics | **Implemented and automated-tested** | `redactPromptAssembly()` and `formatInspectTrace()` regressions. |
| Stable prompt prefixes where content is unchanged | **Implemented and automated-tested** | Deterministic ordering and unchanged static-prefix snapshots; no provider caching claim. |

### Focused automated validation

- [x] Run `node --test tests/prompt-assembler.test.js` — 16 passed.
- [x] Run `node --test tests/prompt-assembler-scheduled.test.js` — 1 passed.
- [x] Run `node --test tests/phase3-runtime-preview.test.js` — 32 passed.
- [x] Run `node --test tests/generation-guard.test.js` — 8 passed.
- [x] Run the complete `npm test` suite — 269 passed, 0 failed.
- [x] Run configured JavaScript syntax checks — passed.
- [x] Confirm GitHub Actions tested the exact final runtime/test commit — run #428 passed against `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`.


GitHub Actions run #428 (`52548406359`) tested runtime/test commit `222f0ac5fdd292f51ee69557ca1a35ebdb162dbe`: 57 focused tests passed (16 prompt-assembler, 1 scheduled-prompt, 32 runtime-preview, 8 generation-guard), the full suite passed 269/269, and all configured syntax checks passed. [View run](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52548406359).
### Deferred final live-host and Android verification

**Deferred until after R6; not part of the automated R3 gate.** Do not mark these verified from Node tests:

- [ ] Actual SillyTavern prompt-hook placement and invocation order.
- [ ] Real section population and host placement/depth semantics.
- [ ] Real provider context-limit propagation and output-token reservation semantics.
- [ ] Actual lifecycle behaviour for normal generation, regeneration, swipes, continuations, group chats, and chat switching.
- [ ] Host metadata and `setExtensionPrompt` setter restoration behaviour, including partial setter failure.
- [ ] Android UI layout, accessibility, and performance.
- [ ] Mobile storage, persistence, chat metadata, backup/restore, and recovery behaviour.

**R3 automated exit criteria:** R3-owned assembly/budget/injection/privacy/lifecycle-simulation requirements have focused automated coverage; the complete Node suite and syntax checks pass; both checklists agree; R4-owned state population remains deferred; live-host and device verification remain explicitly open. R3 automated completion is independent of final integration sign-off.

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

## Phase R5 — FictionLab UI parity, scenario compatibility and assets

**Scope boundary:** R5 consists only of R5A faithful FictionLab website UI parity plus robust scenario presentation/loading, and R5B explicit asset/portrait mapping. ICA is not required or in scope: no ICA audit, adapter, hooks, dependency, tests, or acceptance gate. Any future ICA work requires separate authorization.

**Status: IMPLEMENTATION PRESENT; AUTOMATED REPAIR COVERAGE PASSING; FULL ACCEPTANCE PENDING.** R5 is a pure extension workstream. The audited production paths and Node regression suites cover scenario compatibility, explicit asset handling, CRUD, identity, import rollback, lifecycle and chat isolation. Full 1:1 website visual parity and target SillyTavern/Android host acceptance remain unverified and must not be claimed without live evidence. Scenario ownership is exclusive by scenario ID across chats; a second chat must detach the scenario from its current owner before importing it. R4C raw-turn replacement, trusted character `knows` acquisition and R4B conversation-memory prompt injection remain independent and out of scope.

**Implementation agent:** Nemotron 3.5 Super through OpenCode, as selected by the project owner. Build-time only; never a runtime/provider/package dependency.

**Execution authority:** [R5_IMPLEMENTATION_ASSIGNMENT.md](R5_IMPLEMENTATION_ASSIGNMENT.md). This section and that assignment supersede older R5 sequencing notes.

### R5A — Faithful FictionLab UI and scenario presentation/loading

- [x] Audited the Lunmere fixture (`fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json`) and recorded the reference inventory: exportMeta, scenarioRoot, tabsData (Details/Story/Lore/Settings), clickLog, domSnapshot, resolvedImages, warnings, apiPackets, and 275 fullLoreAndCharacters records across 11 types.
- [x] Recreated the user-visible scenario interface inside the existing SillyTavern extension drawer (`extension/fictionlab-ui.js`, `extension/style.css`): Details / Story / Lore / Settings tab navigation consuming captured `tabsData`, scenario header, character/portrait gallery, lore cards, empty/loading/error states, semantic labels and keyboard-focusable controls.
- [x] Implemented source-backed hierarchy, section ordering, labels, badges, navigation and responsive desktop/narrow-Android CSS wherever source data/assets exist. Built reusable UI components rather than page-specific duplication. [ ] Full screenshot parity and target-device behaviour remain unverified.
- [x] Bound UI components only to verified source/schema fields and explicit asset references from the compatibility layer. No data, field semantics, character/portrait/map associations are invented.
- [x] Preserved complete raw source and unknown fields via `extension/scenario-compatibility.js`; unsupported records are preserved and accounted for; no silent drops.
- [x] Kept immutable blueprint/source data separate from mutable per-chat playthrough state. UI reads are read-only; no blueprint mutation.
- [x] Integrated existing lore-mode, budget, date and scan-depth drawer controls unchanged.
- [x] Handled loading, empty, malformed and unsupported data with deterministic diagnostics; UI failures do not block generation.
- [x] Made repeated mount/unmount and chat switching safe: per-chat scenario data is cleared on detach/chat change, preventing previous-chat data leakage.

### R5B — Explicit asset and portrait mapping

- [x] Resolve assets only through validated relative paths resolved against the export's resolvedImages catalogue (`validateAssetPath`, `resolveAssetReference`).
- [x] Reject path traversal (encoded/double-encoded/mixed-separator), absolute paths, unsafe schemes (http/https/data/blob/javascript), Windows drive letters, backslashes, control characters, and "." / ".." segments.
- [x] Reject invalid/missing asset references with deterministic status + actionable reason; deterministic placeholder rendering; generation continues.
- [x] Never infer identity from filenames/display names; identity comes only from explicit resolvedImages catalogue entries.
- [x] Imported package assets are treated as immutable; cache/copy ownership is explicit through the storage keyed by blueprint ID + content hash.
- [x] Deterministic placeholders and non-blocking diagnostics for missing/invalid assets; hostile markup/script strings remain escaped text, never executable HTML.
- [x] Prevent imported names/descriptions/URLs/metadata from becoming executable HTML/script via safe DOM/text APIs and strict URL validation.

### R5 P0 — Stable chat identity (audit repair)

- [x] Centralized `resolvePlaythroughIdentity()` in `extension/playthrough-store.js` with five supported accessors (`chatId`, `chatMetadata.chatId`, `getCurrentChatId()`, `currentChatId`, `chat_id`).
- [x] Fail-closed: no stable identity means zero blueprint/state writes; actionable diagnostic names the missing field.
- [x] `getChatKey()` and `chatIdOf()` delegate to the centralized resolver.
- [x] Tests: `tests/r5-identity.test.js` (22 tests).

### R5 P0 — Atomic scenario import (audit repair)

- [x] New `importScenarioAtomically()` in `extension/runtime-contract.js`: identity pre-validation, blueprint storage, binding metadata, and initial per-chat state in one transaction with rollback on any failure.
- [x] `bindScenarioBlueprintAtomically()` retains backward compatibility. Backup restore persists new metadata before state replacement and persists restored prior metadata on rollback; post-commit superseded-lock cleanup cannot roll back committed state.
- [x] `setBlueprint()` in `extension/index.js` validates identity first, then calls `importScenarioAtomically()`.
- [x] Tests: `tests/r5-atomic-import.test.js` includes failure injection for new-record cleanup, pre-existing record restoration and metadata-save failure.

### R5 P1 — Async import isolation (audit repair)

- [x] Chat-identity + epoch fencing in `loadFiles()` and startup/chat-change restoration, including a second fence after asynchronous playthrough-state loading.
- [x] Stale imports abort via `fenceStillCurrent()`; cannot publish into another chat or a detached chat.
- [x] `importScenarioAtomically()` re-checks detached state after the async blueprint bind; same-chat import calls are serialized within one JavaScript runtime. Cross-tab same-chat mutation serialization remains a documented boundary.
- [x] Tests: `tests/r5-import-isolation.test.js` covers chat switching, detach, overlapping imports, and startup epoch-fence ordering.

### R5 P1 — UI event lifecycle (audit repair)

- [x] One delegated listener per mounted scenario-view container; no listener accumulation on repeated renders.
- [x] Module-level tab-state owner with deliberate reset on chat change/detach.
- [x] Tests: `tests/r5-ui-lifecycle.test.js` (14 tests).

### R5 P1 — Exported tabsData (audit repair)

- [x] `renderFictionLabScenarioView()` consumes captured `tabsData` for Details/Story/Lore/Settings.
- [x] Unsupported fields (inputs, textareas, richEditors) explicitly flagged as "preserved, not rendered".
- [x] All imported content escaped as text, never executable HTML.
- [x] Tests: `tests/r5-tabsdata.test.js` (12 tests, real Lunmere fixture).

### R5 P1 — Production-path integration tests (audit repair)

- [x] 51 new regression tests across 5 files exercising production import, identity, isolation, lifecycle, and tab-data paths.
- [x] Tests assert persisted metadata and rendered output, not only helper return values.

### R5 regression matrix — required new tests

- [x] UI parity: `tests/r5-ui.test.js` — tab navigation, section presence, character cards, lore cards, empty/loading/error states, responsive classes, safe rendering.
- [x] Scenario compatibility: `tests/r5-compatibility.test.js` — real Lunmere fixture parsing, field accounting, unknown-field preservation, stable IDs, relationship integrity, serialization round-trip, immutable blueprint binding.
- [x] Asset/security: `tests/r5-assets.test.js` — explicit asset mapping, traversal/XSS/MIME/size rejection, missing/invalid fallbacks.
- [x] State/isolation: `tests/r5-isolation.test.js` — immutable blueprint, independent chats sharing one blueprint, per-chat state overlay/date, stable identity.
- [x] Stable identity: `tests/r5-identity.test.js` — all supported identity shapes, missing/blank/throwing accessors, character/group scope, zero-writes on failure.
- [x] Atomic import: `tests/r5-atomic-import.test.js` — rollback at every transaction stage, metadata save rejection, state-store failure.
- [x] Import isolation: `tests/r5-import-isolation.test.js` — concurrent imports, chat switch during import, detach during import, cross-chat isolation.
- [x] UI lifecycle: `tests/r5-ui-lifecycle.test.js` — repeated render, tab clicks, detach/restore, no stale tab state.
- [x] TabsData: `tests/r5-tabsdata.test.js` — fixture-backed Details/Story/Lore/Settings rendering, missing/null tabs, hostile markup.
- [x] Every test asserts observable behaviour and non-mutation/isolation invariants.

### R5 exit criteria

- [x] R5A achieves reference-inventory coverage and faithful UI parity; a generic dashboard/JSON browser is not used.
- [x] Scenario loading accounts for every imported source field, record and declared asset as rendered, preserved-but-unsupported, or explicitly rejected with a reason. No silent data loss.
- [x] R5B passes explicit asset mapping, traversal/XSS/size and failure-fallback tests.
- [x] Source blueprint remains immutable; mutable state remains isolated by chat identity; UI lifecycle is race-safe on chat switch.
- [x] ICA is explicitly excluded; there is no R5C and no ICA acceptance gate.
- [x] New focused R5 suites, complete extension suite (871/871), and configured syntax checks pass locally. Exact-SHA GitHub Actions verification is required after push.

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


### R4B automatic memory pipeline — required runtime checklist

The runtime implementation must follow the hierarchical memory contract in BUILD_PLAN.md under Phase 4B. This checklist is the runtime-specific acceptance surface; it does not claim the pipeline is implemented.

- [ ] Capture source messages durably before scheduling background work; normal chat generation never waits for extraction or summarisation.
- [ ] Maintain durable, restart-safe jobs keyed by chat, branch, source fingerprint and pipeline version; coalesce duplicate/overlapping work.
- [ ] Extract structured, attributed claims/events/decisions/promises/relationship changes/goals/unresolved threads with source revision and evidence provenance.
- [ ] Build incremental scene/chapter summaries with source intervals and links to structured memory.
- [ ] Consolidate chapters into arc and volume/campaign summaries without discarding lower-level provenance or contradiction records.
- [ ] Reprocess only affected source ranges and descendants after edit, deletion, truncation, swipe or branch changes.
- [ ] Implement bounded retries/backoff, cancellation, timeout, abandoned-job recovery and permanent/transient error classification.
- [ ] Validate schema, evidence, source freshness, branch identity and hierarchy integrity before atomic publication; preserve last valid memory on every failure.
- [ ] Retrieve recent chapters plus relevant older chapters/arcs using current scene, entities, active characters and unresolved threads.
- [ ] Enforce an independent memory token budget and deterministic priority/omission diagnostics before prompt injection.
- [ ] Keep branch-specific memory isolated; promotion of shared facts requires explicit provenance-preserving policy.
- [ ] Ensure pin/edit/merge/split/delete/erase/rebuild operations propagate through claims, summaries, indexes, caches, backups and exports.
- [ ] Add deterministic tests for overlapping batches, contradictory claims, attribution, stale jobs, hierarchy regeneration, restart recovery, token-budget truncation and prompt isolation.
- [ ] Defer live SillyTavern and Android checks to the consolidated post-R6 milestone.


### R4C AI-only context compaction — required runtime checklist

This feature changes only the prompt sent to the model. It must not visually hide, collapse, delete, rewrite or remove messages from the user's SillyTavern chat, and must not mutate canonical transcript storage.

- [ ] Keep all original messages stored and visible in the normal chat UI; maintain a separate derived prompt-context view.
- [ ] Retain a configurable recent raw-message window and fixed system/scenario instructions.
- [ ] Omit older raw turns only when their exact contiguous source range is durably captured and covered by a validated, current published summary/memory generation.
- [ ] Track exact source IDs/ranges, branch identity, transcript revision/fingerprint, memory generation and coverage status; never infer coverage from approximate counts or timestamps.
- [ ] Fail closed: pending, partial, failed, cancelled, stale, missing, unvalidated or uncovered ranges remain raw in the prompt.
- [ ] Re-check source revision, branch and memory generation immediately before prompt assembly; stale source must revoke compaction eligibility.
- [ ] On edits, deletes, truncation, swipe/regeneration, reorder or branch changes, invalidate affected coverage, descendant summaries and prompt caches.
- [ ] Keep sibling branches isolated; no cross-branch prompt, cache or memory leakage without explicit provenance-preserving promotion.
- [ ] Retrieve lower-level summaries or original source turns for direct references, ambiguity, contradictions and provenance-sensitive details.
- [ ] Preserve attribution, uncertainty, user corrections, pinned context, unresolved threads and competing claims during compaction.
- [ ] Apply deterministic separate token budgets and ordering for instructions, recent raw turns, structured memory, hierarchical summaries and retrieved source evidence.
- [ ] Report included/summarized/omitted ranges, token usage and fallback reasons in prompt diagnostics; never silently drop context.
- [ ] Bind prompt-cache keys to chat, branch, transcript revision/fingerprint, memory generation, settings and pipeline version.
- [ ] Fence concurrent jobs and prompt builds so stale jobs cannot publish or advance compactable watermarks over newer revisions.
- [ ] Cancellation, timeout, restart and provider failures preserve raw context and the last valid memory generation; generation must not wait for background extraction.
- [ ] Add deterministic regressions for coverage gaps, failed jobs, source mutations, branch races, simultaneous prompt builds, cache invalidation, restart and token truncation.
- [ ] Explicitly verify no code path mutates transcript storage or changes user-visible message rendering.
- [ ] Keep live SillyTavern, provider and Android UI checks deferred to the consolidated post-R6 milestone.


### R4B Stage 2 — durable chunked extraction

The authoritative design, lifecycle contracts, 34 acceptance criteria and deterministic regression matrix are maintained in [R4B_STAGE2_PLAN.md](R4B_STAGE2_PLAN.md). This stage replaces the single-request worker with deterministic bounded chunks, exact owned-range coverage, parent and chunk lease fencing, restart-safe partial progress, retry-only-incomplete behaviour, chunk-scoped evidence validation and atomic final publication across generation/chunk/job/memory/erasure stores.

**Current state:** planned only. Schema v4 and the one-request worker remain the implementation baseline. Do not mark chunking, resumability, chunk recovery or hierarchical summaries implemented until source, tests and exact-SHA CI establish them. R5 is unblocked under the Option A closeout; live host/device testing remains deferred.


### R4C strict host capability gate — partial hardening checkpoint (2026-12-31)

- Current SillyTavern API review: issues #6092 and #6547 remain feature requests/backlog items, not released contracts. Public extension documentation describes event listeners and raw generation, but does not document the required cross-path generation ID, final mutable payload, awaited replacement/abort gate, or structured-payload counting API.
- Added extension/conversation-memory-host-capability.js as a strict, explicit contract validator. It accepts only a complete versioned capability descriptor covering ordinary and raw generation, correlation, generation type, dry-run, awaited replacement, atomic abort, shape-aware count callback and tokenizer identity. Counts are usable only when integer, nonnegative and explicitly non-estimated.
- Production currently supplies no descriptor and therefore disables the entire R4C compaction/prompt-replacement path. Existing chat prompts remain raw; no JSON-serialized chat-object approximation is permitted to authorize replacement. The old helper remains a non-production candidate utility and is not acceptance evidence.
- Tokenizer accuracy is not provider-wire accuracy: even a host tokenizer count cannot account for backend framing, tool schemas, multimodal serialization or provider-side transformations unless the provider supplies authoritative request counting.
- Automated tests added for missing, complete, partial and incompatible capability descriptors and estimate-only/malformed counts. These tests establish the adapter's fail-closed behaviour only; they do not establish a SillyTavern integration.
- Audit boundary: this commit does not claim completion of the full R4A/R4B/R4C adversarial matrix. The broader generation-overlap matrix, structured/non-text prompt preservation matrix, backup/restore erasure matrix, and full FictionLab export immutability audit remain unverified by this checkpoint. Existing R4A/R4B acceptance is not reopened absent a demonstrated regression; R4C remains unaccepted.
- Decision: R4C NOT ACCEPTED — EXTERNAL SILLYTAVERN API BLOCKER. The required host API is not released/documented. Trusted character knowledge acquisition remains deferred; R5 is independently unblocked under the later Option A decision, and R6 follows R5.


### R4 correction — legacy SillyTavern integration routes investigated (2026-12-31)

Direct source review of SillyTavern 1.20.2 found real, awaited mutable prompt hooks. This corrects the earlier overly broad statement that no mutable hooks exist:

- Ordinary `Generate()` awaits `GENERATE_AFTER_DATA(generate_data, dryRun)` after constructing the request data and before dispatch. The object is mutable by reference.
- Raw `generateRawData()` awaits `CHAT_COMPLETION_PROMPT_READY({ chat, dryRun:false })` for chat arrays or `GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun:false })` for text prompts. These mutate the prompt before raw dispatch.
- These hooks are not a complete equivalent of the requested pre-dispatch contract. The raw path has no `GENERATION_STARTED` or corresponding terminal event. Prompt-ready events expose neither generation type nor a shared opaque ID. Ordinary `GENERATE_AFTER_DATA` also omits type and ID.
- The stock EventEmitter awaits listeners but catches/logs listener exceptions. Throwing from a listener does not abort dispatch. `GENERATION_STOPPED`/`stopGeneration()` are global, not per-request atomic cancellation.
- The public context exposes `getTokenCountAsync(text)`, whose tokenizer implementation may silently return `guesstimate()` after failure and exposes no reliability flag. Internal `countTokensOpenAIAsync(messages)` and `/api/tokenizers/openai/count` can count structured chat message objects with the selected tokenizer, but they do not provide cross-path ownership, a raw final-payload hook for every API, or per-generation abort. Tokenizer counts also do not establish provider-wire equivalence.
- Issue #6547 records overlapping normal/Quiet prompt-ready event misattribution in SillyTavern 1.20.1.

Added `extension/conversation-memory-sillytavern-adapter.js` to detect these partial hooks, gate against a reviewed host-version range, and explicitly report the missing correlation, abort and text-counter reliability capabilities. The current SillyTavern context source does not expose a version field, so runtime version verification is itself unavailable through the context API.

This is an evaluation of undocumented extension-side routes, not a refusal to use them. They can support prompt mutation, but cannot safely meet the full R4 requirement. A fetch monkey-patch would still lack reliable generation type/ID and request-scoped abort; it is not an acceptable substitute. No core modification or live-host test was performed.

Reviewed SillyTavern release source: 1.20.2, commit ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4. This is source inspection, not a runtime-tested version. R4C remains NOT ACCEPTED.


### R4C generation ownership follow-up — ordinary interceptor path implemented; raw path and final accounting remain blocked (2026-12-31)

Reviewed SillyTavern 1.20.2 at commit `ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`. This source review supersedes the earlier statement that ordinary generation has no request-scoped pre-dispatch gate.

**Ordinary, Quiet, swipe, continuation, regeneration and group generation**

- `manifest.json` already registers `functionLabGenerateInterceptor` through `generate_interceptor`.
- `public/scripts/extensions.js` `runGenerationInterceptors(chat, contextSize, type)` awaits each interceptor with the current request's `chat` array, an invocation-local `abort(immediately)` closure, and the generation `type`. The closure sets a local aborted flag; `abort(true)` also stops the remaining interceptor chain. A true result is returned to the same `Generate()` call.
- `public/script.js` calls this chain after constructing the request-local `coreChat` array and before prompt dispatch. When the chain reports aborted, that `Generate()` invocation returns before calling `sendGenerationRequest()` or `sendStreamingRequest()`. This is a real request-scoped pre-dispatch rejection mechanism; it is not global `stopGeneration()`.
- The callback is skipped for dry runs. `generateQuietPrompt()` delegates to `Generate('quiet')`; swipe, regenerate and continuation use `Generate('swipe')`, `Generate('regenerate')` and `Generate('continue')` respectively. These are covered by the same invocation-local interceptor path.
- The host catches and logs interceptor exceptions and continues the chain. Exceptions are not cancellation. FictionLab must call the supplied abort closure explicitly.

**Implemented in FictionLab**

- Added `createSillyTavernGenerationInvocationAdapter()` to `extension/conversation-memory-sillytavern-adapter.js`. It accepts only the actual callback shape, assigns an opaque invocation ID, binds ownership to the exact prompt-array object, exposes request-local `reject()`, and releases the record in `finally`.
- Reworked `generation-guard.js` to use that adapter. Removed the previous global latest-invocation-wins invalidation, which caused an older overlapping request to be silently treated as stale even though the host would still dispatch it.
- Reworked the R4C fence generation number as a unique per-invocation value. New ordinary/Quiet callbacks no longer abort or invalidate another callback's compaction controller merely because they started later. Chat/branch transitions still invalidate stale work and abort active compaction requests.
- The per-invocation prompt-array mutation path is protected by `ownsChat(chat)`; a stale callback cannot claim another invocation's array. Rejection calls only the host closure captured by that invocation.
- Each managed callback has a 180-second fail-closed timeout and an invocation-local `AbortSignal`. Timeout, chat/branch invalidation, prompt publication failure and FictionLab callback exceptions call the same request-local rejection path; the compaction provider's AbortController is linked to that signal. The host's own catch-and-continue behaviour for unrelated interceptor exceptions is explicitly not treated as cancellation.
- Added adversarial extension tests for overlapping ordinary generations, overlapping Quiet generations, reverse completion order, request-local cancellation while another dispatches, mutation followed by pre-dispatch rejection, stale-array ownership, callback failure, dispatch failure, raw overlap, mixed ordinary/raw overlap, provider changes, and raw stop-event fan-out. These are adapter/harness tests based on the reviewed host control flow, not live SillyTavern runtime tests.

**Raw generation is a different contract**

- `generateRawData()` creates per-call AbortControllers, but keeps them inside the function. It emits `CHAT_COMPLETION_PROMPT_READY({ chat, dryRun:false })` or `GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun:false })` and then dispatches.
- The raw prompt event object is unique to that call, so a listener can mutate that call's prompt without relying on event ordering. However, the event carries no generation type, opaque ID, or request-local abort callback.
- Each raw call registers its own listener for the global `GENERATION_STOPPED` event. Emitting that event invokes every registered raw abort hook, cancelling all overlapping raw calls. It cannot safely reject one raw call while allowing another to continue.
- FictionLab does not use raw prompt-ready events as an R4C compaction route. Raw calls remain outside managed prompt replacement. A throwing event listener is not used as an abort technique.

**Dispatch, provider and cancellation limits**

- The ordinary interceptor's `abort(true)` is guaranteed only before dispatch. After dispatch, the ordinary non-streaming `sendGenerationRequest()` reads the module-global `abortController.signal`; streaming uses the global `streamingProcessor` state. The exported `stopGeneration()` is global. FictionLab does not claim request-scoped cancellation after dispatch.
- The host dispatch functions consult global `main_api` and provider settings at dispatch time. The interceptor callback does not receive an immutable provider snapshot. A provider change during overlapping preparation can therefore alter the dispatch route independently of the callback's invocation identity. The adapter deliberately does not claim provider-routing isolation.
- The extension's legacy `setExtensionPrompt()` registry is also global, not invocation-scoped. The R4C memory replacement candidate itself is applied to the request-local `chat` array, but scenario prompt sections still use this shared registry. The present host contract does not prove that two overlapping generations with different section content cannot observe the other's global extension-prompt values. This remains a concurrency boundary and prevents full R4C acceptance.

**Tokenizer and provider-wire accounting**

- Frontend `countTokensOpenAIAsync()` sends each message separately to `/api/tokenizers/openai/count?model=...`, caches the result by tokenizer model plus serialized message, sums the per-message results, and subtracts two tokens once at the end.
- The backend route adds message framing and padding per request for Tiktoken models. Because the frontend submits one message per request, the padding is repeated per message; the final subtraction does not reconstruct one authoritative batch count. The route also catches tokenization failures and returns a `guesstimate()` count without an estimate flag. Some per-message tokenization errors are caught and skipped.
- For WebTokenizer models, the backend flattens object values and joins them as text; it is not provider-specific message serialization. SentencePiece paths likewise count the provided message objects through tokenizer-specific conversion rather than the final backend wire payload.
- The chat-completions backend subsequently performs provider-specific transformations, including message conversion/post-processing, tool and JSON-schema construction, media embedding, and provider request-body serialization. Tool schemas, hidden framing, provider transformations and supported multimodal structures are not established by the frontend count.
- Therefore structured-message tokenizer counts are not provider-wire counts. A count without an explicit reliable/estimated indicator cannot authorize strict-budget replacement. The existing R4C strict capability gate remains closed; no exact provider accounting is claimed.

**Remaining upstream contract needed**

The smallest robust host change is an invocation-scoped generation context shared by ordinary and raw paths: opaque ID, generation type, dry-run state, immutable provider/API snapshot, final mutable structured payload, request-local awaited abort/replacement gate, and an authoritative shape-aware tokenizer result with an explicit estimate/failure indicator. Prompt-section injection must be request-local rather than backed only by the shared extension-prompt registry. The dispatch function must consume the same captured provider snapshot and signal.

**Decision:** R4C remains **NOT ACCEPTED**. The ordinary pre-dispatch ownership and abort route is now implemented and tested against the reviewed source contract. Raw request-specific rejection, provider snapshot isolation, request-local extension-prompt sections, authoritative structured counting and live-host integration remain unproven. Do not reopen R4A/R4B through this R4C checkpoint. The later Option A decision independently unblocks R5; R4C and trusted character-knowledge acquisition remain deferred.

### R4 extension-side final hardening — 2026-12-31

- FictionLab's generation guard now provides an invocation-scoped FIFO mutex for prompt-registration critical sections and an active-owner/aborted-signal predicate. Timeout-late continuations are fenced after awaited work and before prompt registration, evaluation-state publication, ephemeral prompt-array replacement and UI side effects.
- The race retains a rejection handler on the underlying callback promise, so a callback rejection after timeout is observed and does not become an unhandled rejection.
- The mutex serializes FictionLab's registration callbacks but cannot isolate the host's global extension-prompt registry across provider dispatch. The host has no request-correlated consumed-registration acknowledgement; therefore no-overwrite/no-leak behaviour across complete overlapping dispatch lifetimes is not proven.
- Regression tests cover timeout followed by late resolution and attempted prompt/chat/runtime-state mutation, plus FIFO registration order for overlapping invocations.
- The repository owner intentionally deleted the historical backup branch; `main` is the sole working branch. No backup branch is required or should be recreated.
- R4C remains NOT ACCEPTED. Issues #6092 and #6547 and provider-wire HTTP byte inspection remain external host/runtime boundaries for post-R6 live SillyTavern/Android validation.


### R4 Task 1 — real IndexedDB rollback foundation and host-contract boundary (2026-12-31)

- Added a pinned `fake-indexeddb@6.2.5` development dependency and committed `extension/package-lock.json`; CI now uses `npm ci` rather than an untracked ad-hoc install.
- Added `tests/playthrough-store-real-indexeddb.test.js` using the real `IDBFactory`, `IDBObjectStore` and `IDBRequest` implementations. The test seeds and commits a complete production-store envelope, instruments the real `put()`, aborts through the production `AbortSignal` only after the request has been scheduled, observes the transaction's abort event, and compares the subsequent transaction's complete record with the prior durable envelope. It also exercises a separately injected transaction-error abort and successful writes after abort.
- Tightened the existing capability validator to a version-2 descriptor requiring ordinary and raw paths, opaque generation identity, final mutable payload, request-local abort, atomic replacement, provider snapshot, request-local prompt injection, shape-aware counting, explicit exact-count reliability and deterministic cleanup. Missing production descriptor remains fail-closed. The capability tests cover complete, partial, incompatible and estimate-only descriptors/counts.
- Re-reviewed SillyTavern 1.20.2 source at `ee4bd4fd7bcafc58e35bbad0df2af8b8498859e4`. The ordinary interceptor is an invocation-local early abort only. The raw path remains separate; its global stop listener is not request-specific. The final ordinary payload hook is not enough to snapshot routing or isolate the global prompt registry.
- **Concrete blocker:** a safe companion patch has not been produced. Ordinary and raw dispatch currently depend on mutable module-global provider/abort state, and FictionLab prompt sections are assembled through a global registry. An invocation ID and pre-dispatch event alone cannot bind all downstream provider helpers to a captured routing snapshot or isolate prompt sections across overlapping dispatch lifetimes. A narrow event-only patch would falsely advertise guarantees it cannot enforce. No patch or apply/reverse test is claimed.
- **Verification status:** implementation SHA `27c7a3a5e2cb590ffdfc68e637dc22decb878fa5` passed exact-SHA Actions Run #1517 (details in the follow-up record below). This verifies the persistence regression and capability-gate work only. Task 1 remains **NOT ACCEPTED**; R4C remains **NOT ACCEPTED**; R5 is unblocked by the later Option A closeout; this historical R4C checkpoint does not gate R5. Do not infer provider-wire count reliability from frontend tokenizer counts. Live SillyTavern/provider/Android validation remains deferred until after R6.


### R4 Task 1 — exact-SHA persistence/capability verification follow-up

- **Implementation SHA tested:** `27c7a3a5e2cb590ffdfc68e637dc22decb878fa5`.
- **GitHub Actions:** Run [#1517 / 52928714775](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52928714775), job `163866003458`, completed successfully.
- **Raw checkout:** `Verified checkout SHA: 27c7a3a5e2cb590ffdfc68e637dc22decb878fa5`, exact match to the run head SHA.
- **Focused results:** R3 16/16; scheduled prompt 1/1; runtime preview 32/32; generation guard 23/23; legacy adapter 5/5; strict host capability 4/4; compaction/fence/coverage 29/29; production callback timeout 6/6; production interceptor 14/14; R4B chunk worker 7/7; structured extraction 59/59; hierarchy 7/7; publication 17/17; Conversation Memory 217/217; playthrough integration including real IndexedDB 165/165. All focused commands passed, zero skipped or cancelled tests.
- **Complete extension suite:** 781/781 passed; zero failures, zero skipped, zero todos.
- **Syntax:** configured JavaScript syntax check completed successfully. All workflow steps, including cleanup, completed successfully; no skipped/cancelled steps.
- **Dependency reproducibility:** `npm ci` passed against the committed `fake-indexeddb@6.2.5` manifest and lockfile.
- **Acceptance boundary:** this verifies the real IndexedDB rollback regression and stricter fail-closed capability validator. It does not supply the required companion host patch, raw/ordinary dispatch isolation, provider snapshot binding or prompt-registry isolation. Task 1 remains **NOT ACCEPTED**. R4C remains **NOT ACCEPTED** and R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout. This evidence does not establish live SillyTavern/provider/Android acceptance.


### R4 Task 1 — final scheduled-write abort-event verification

- **Final implementation SHA:** `61ac2a4fb63f6994f2d46b63e33414f9110f837e`.
- **GitHub Actions:** Run [#1521 / 52928917410](https://github.com/princesparrow2004/FictionLab-Project-/actions/runs/52928917410), job `163866687289`, completed successfully.
- **Raw checkout:** `Verified checkout SHA: 61ac2a4fb63f6994f2d46b63e33414f9110f837e`, exact match.
- The real-IDB test now awaits both the production write rejection and the actual transaction abort event after an instrumented native `put()` has returned an `IDBRequest`. It reads the old envelope in a new transaction and asserts deep equality. The second transaction-error path also awaits abort and verifies that the last committed record survives; a subsequent valid write succeeds.
- **Focused playthrough integration:** 165/165 passed, including the new real-IDB regression. **Complete extension suite:** 781/781 passed; zero failures, zero skips, zero todos. All configured focused suites passed. Syntax checks passed. No workflow job or step was skipped or cancelled.
- **Disposition unchanged:** the companion SillyTavern patch and request-isolated provider/prompt dispatch contract are not implemented. Task 1 remains **NOT ACCEPTED** despite the persistence/capability work passing. R4C remains **NOT ACCEPTED**; R5 was blocked at this historical checkpoint; that restriction is superseded by the later Option A closeout.


### Option A pure-extension R4 closeout — R4B additive injection restored, R4C turn replacement deferred (2026-12-31)

- **Decision (Option A):** Phase R4 is closed as a pure SillyTavern extension using R4A playthrough state, R4B memory pipeline & fenced additive world-memory prompt injection (`setExtensionPrompt()`), and SillyTavern's native context window. No SillyTavern core files are modified and no companion patch is introduced.
- **Production change (`extension/index.js`):** decoupled R4B additive world-memory prompt injection from `hostGenerationDispatchCapability.available` so stock SillyTavern receives fenced, erasure-safe, budget-checked world memory. R4C raw-turn replacement (`prepareConversationMemoryPrompt()` + `chat.splice(...)`) remains strictly gated behind `hostGenerationDispatchCapability.available === true` (production still passes `null`).
- **R4C disposition:** R4C raw-turn replacement remains **DEFERRED / UPSTREAM-BLOCKED** (not accepted) pending upstream SillyTavern issues `#6092` and `#6547` (or a future optional companion patch).
- **Phase R5 status:** **unblocked and next** (scenario dashboard UI, assets, and optional ICA adapter). Live SillyTavern, provider-wire, and Android verification remain deferred until after R6. Trusted character `knows` acquisition remains fail-closed.


## Planned compatibility extension — SillyTavern Character Card V2 JSON

**Status: PLANNED; not implemented or accepted.** Add standard `chara_card_v2` JSON as an additional source format through a pure normalization adapter at the front of `extension/scenario-compatibility.js`. Reuse the existing shared record validation, immutable blueprint, asset policy, and atomic import pipeline; do not create a parallel importer or modify SillyTavern core. Preserve the complete raw card and all unknown fields. Convert `data.character_book.entries` into normalized lore records only where semantics are verified; preserve/report unsupported World Info behaviour rather than silently approximating it. The initial scope excludes V3, V1/legacy, embedded PNG/WebP metadata, standalone World Info JSON, Chub APIs, and remote asset fetching. See [SillyTavern Character Card V2 JSON Import Plan](SILLYTAVERN_CHARACTER_CARD_V2_IMPORT_PLAN.md) for the authoritative staged plan and acceptance gates.
