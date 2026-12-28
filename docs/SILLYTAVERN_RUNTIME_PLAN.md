# SillyTavern Runtime — Build Plan

This plan covers only the SillyTavern extension/runtime that imports and executes structured scenarios. The dedicated FunctionLab Scenario Exporter has its own plan at [FUNCTIONLAB_SCENARIO_EXPORTER_PLAN.md](FUNCTIONLAB_SCENARIO_EXPORTER_PLAN.md).

## Goal

Run authorized, exported scenario packages inside SillyTavern while preserving their structure and providing an independently implemented lore retrieval and playthrough runtime connected to SillyTavern's configured AI API.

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

## Phase R0 — SillyTavern integration validation

- [ ] Record supported SillyTavern versions and target browser/runtime.
- [ ] Inspect current extension APIs and prompt-generation lifecycle.
- [ ] Verify prompt interception and insertion points with a minimal test extension.
- [ ] Verify storage APIs and whether a server plugin is needed for durable scenario files.
- [ ] Test group chats, swipes, rerolls, continuations, and chat switching.
- [ ] Document hook order, payload shape, and compatibility risks.

**Exit criteria:** a minimal extension loads without core modifications and tests prove where prompt content is inserted.

## Phase R1 — Blueprint storage and runtime binding

- [ ] Define versioned scenario blueprint storage.
- [ ] Store the complete imported source payload separately from normalized indexes.
- [ ] Bind a blueprint to a host character/chat without flattening it into World Info.
- [ ] Add integrity checks, backup, restore, and explicit replacement.
- [ ] Keep the blueprint read-only during play.
- [ ] Preserve unknown fields and source asset references.

**Exit criteria:** importing and exporting a fixture preserves all source data; runtime state cannot mutate the blueprint.

## Phase R2 — Lore model and retrieval

- [ ] Define a versioned normalized lore-record interface with source pointers.
- [ ] Implement deterministic keyword/phrase matching.
- [ ] Implement pinned/always-include records where represented by source data.
- [ ] Implement explicit links and parent/child expansion with cycle protection.
- [ ] Implement conditional eligibility and mutually exclusive state variants.
- [ ] Add optional semantic retrieval behind a provider interface.
- [ ] Add deterministic ranking, deduplication, and activation explanations.
- [ ] Cache indexes and invalidate them on source/settings/state changes.

**Exit criteria:** retrieval paths are independently testable, explainable, and do not activate conflicting conditional variants together.

## Phase R3 — Prompt assembly and lore modes

- [ ] Build separate prompt sections for scenario rules, static lore, activated lore, character context, and playthrough state.
- [ ] Preserve verified source placement/depth/order metadata.
- [ ] Implement **Unlimited / Full-Match** as the default, with no extension-imposed lore cap.
- [ ] Implement **Full-Scenario** mode for eligible static knowledge.
- [ ] Implement **Configurable Cap**, where zero means unlimited.
- [ ] Estimate tokens using provider/tokenizer information where available.
- [ ] Never silently truncate an entry or drop a matched record.
- [ ] Report provider-context overflow and explain which content cannot fit.
- [ ] Reserve output/context space where provider limits are known.
- [ ] Provide prompt preview and section-level accounting.
- [ ] Keep stable prompt prefixes where practical without promising caching.

**Exit criteria:** unlimited mode injects all eligible matches in full when the provider can accept them; any overflow is visible and actionable.

## Phase R4 — Per-chat playthrough state

- [ ] Define a versioned state schema stored in chat metadata or a verified per-chat store.
- [ ] Track discoveries, current scene/location, active characters, and progression only where supported/configured.
- [ ] Keep state isolated across chats and playthroughs.
- [ ] Define and test branch/duplicate state-copy behaviour.
- [ ] Support manual edits, reset confirmation, snapshots, and recovery.
- [ ] Allow optional model-proposed state changes only after schema validation and user/configured policy checks.
- [ ] Add migration handling for older state versions.

**Exit criteria:** two chats sharing one blueprint maintain independent state; reset never changes the blueprint or another chat.

## Phase R5 — Runtime UI and assets

- [ ] Add a compact mobile-friendly scenario dashboard.
- [ ] Display characters, NPCs, locations, factions, items, lore, links, and conditions based on verified schema.
- [ ] Show source blueprint and mutable playthrough state separately.
- [ ] Add search, filters, activation trace, and manual state controls.
- [ ] Map portraits/assets using explicit references, not filename guesses.
- [ ] Add missing/ambiguous asset diagnostics and safe path validation.
- [ ] Add retrieval provider, lore mode, budget, and placement settings.
- [ ] Verify AMOLED/dark theme and narrow Android layout.

**Exit criteria:** assets are mapped correctly or reported unresolved; controls remain usable on mobile.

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
- [ ] Confirm no FictionLab runtime dependency and no silent data loss.
- [ ] Document supported schema versions and known limitations.

## Runtime decisions

| Decision | Current position |
|---|---|
| Integration | Standalone SillyTavern extension first |
| Default lore mode | Unlimited / Full-Match |
| Full-Scenario | Optional mode; conditional conflicts still filtered |
| Configurable cap | Zero means no extension-level cap |
| Canonical data | Immutable source blueprint |
| Mutable data | Per-chat playthrough state |
| Retrieval | Independent, pluggable keyword/link/semantic strategies |
| Provider | SillyTavern's configured API |

## Open questions

- [ ] Which SillyTavern versions will be supported initially?
- [ ] Which prompt hook is stable and appropriate for each target version?
- [ ] Is browser storage enough, or is a server plugin required?
- [ ] Which state fields can be reliably inferred from actual exported scenarios?
