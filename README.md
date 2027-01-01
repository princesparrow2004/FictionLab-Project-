# FictionLab — FictionLab-Compatible Scenario Project

An independent project to preserve and run richly structured scenario packages in SillyTavern, with a dedicated FictionLab scenario exporter and an independently implemented lore/runtime engine.

This project does not attempt to copy FictionLab's proprietary backend or bypass subscription/access controls. It works with scenario data the user is authorized to export and use, and connects the runtime to the user's own supported AI API.

## Two separate workstreams

### 1. SillyTavern runtime

The extension that imports and runs structured scenarios: immutable blueprint storage, lore retrieval, prompt assembly, per-chat playthrough state, UI, and regression tests. It also has an optional integration boundary for standalone Inline Character Avatars (ICA).

**[Open SillyTavern Runtime Build Plan](docs/SILLYTAVERN_RUNTIME_PLAN.md)**

### 2. FictionLab Scenario Exporter

A dedicated exporter that captures authorized FictionLab scenario exports and supplied assets, preserves source structure and unknown fields, validates completeness, and produces a canonical package for the runtime.

**[Open FictionLab Scenario Exporter Build Plan](docs/FICTIONLAB_SCENARIO_EXPORTER_PLAN.md)**

## Shared package contract

Exporter and runtime use one versioned canonical package layout and shared manifest schema:

- `manifest.json`
- `raw/source.json` — untouched source payload
- `assets/` — supplied assets, including portrait/ICA assets where present
- `normalized/index.json` — derived searchable index

See [Canonical Package Format](docs/CANONICAL_PACKAGE_FORMAT.md) and [canonical-package.schema.json](schema/canonical-package.schema.json). JSON Schema validates the manifest; package-level validation also verifies referenced files, checksums, safe paths, and cross-file consistency.

## Shared project principles

- Preserve original source data and unknown fields.
- Never silently drop records, truncate lore, or overwrite user data.
- Keep immutable scenario blueprint separate from mutable per-chat playthrough state.
- No arbitrary 32k-character lore ceiling; Unlimited / Full-Match is the runtime default.
- Respect real provider context/request limits and report overflow.
- Keep the canonical scenario package richer than any optional Character Card / World Info projection.
- Validate every supported source format against real fixtures.
- Keep exporter and runtime independently testable and versioned.
- 

## Repository map

- `docs/BUILD_PLAN.md` — overall roadmap and project-wide decisions.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md` — runtime-specific checklist and acceptance criteria.
- `docs/FICTIONLAB_SCENARIO_EXPORTER_PLAN.md` — exporter-specific checklist and acceptance criteria.
- `docs/CANONICAL_PACKAGE_FORMAT.md` — shared package layout and validation contract.
- `schema/canonical-package.schema.json` — versioned JSON Schema for `manifest.json`.

## Current status

**Current main:** use the live `main` branch head and the latest exact-SHA verification recorded in `docs/PROJECT_CHECKPOINT.md`.

**Phase R5 — automated implementation and repair work present; full acceptance pending.** Scenario presentation, CRUD, compatibility handling and explicit asset/portrait mapping are implemented and covered by Node regressions. However, full 1:1 website visual parity and target SillyTavern/Android host acceptance have not been demonstrated; do not treat responsive CSS or string-level tests as screenshot evidence. Scenario ownership is exclusive by scenario ID across chats; a second chat must detach the scenario from its current owner before importing it. ICA is not required or in scope. See [R5 Post-Implementation Audit and Repair Assignment](docs/R5_POST_IMPLEMENTATION_AUDIT_AND_REPAIR_ASSIGNMENT.md).

**R5 implementation summary:**
- `extension/scenario-compatibility.js` — R5B compatibility layer: parses the real Lunmere FictionLab export envelope, preserves every top-level field and nested record, maps image/portrait references to explicit validated asset references via the `resolvedImages` catalogue, rejects unsafe paths/schemes/traversal, and accounts for every field as rendered, preserved, or rejected.
- `extension/fictionlab-ui.js` + `extension/style.css` — R5A UI: Details/Story/Lore/Settings tabs consuming captured `tabsData`, scenario header, character/portrait gallery, lore cards, empty/loading/error states, responsive desktop/narrow-Android layout, safe text rendering, unsupported-content accounting.
- `extension/index.js` — wires compatibility layer and scenario view into the drawer, with stable chat identity, atomic import, epoch-fenced async isolation, disposable UI event lifecycle, and per-chat data isolation on chat switch/detach.
- `extension/playthrough-store.js` — centralized stable chat-identity resolution (`resolvePlaythroughIdentity`) with fail-closed validation and actionable diagnostics.
- `extension/runtime-contract.js` — atomic scenario import (`importScenarioAtomically`) with rollback, plus `getChatKey` delegation to centralized identity.
- `extension/playthrough-runtime.js` — `chatIdOf` delegates to centralized identity resolver.
- Tests: `tests/r5-compatibility.test.js`, `tests/r5-assets.test.js`, `tests/r5-ui.test.js`, `tests/r5-isolation.test.js`, `tests/r5-identity.test.js`, `tests/r5-atomic-import.test.js`, `tests/r5-import-isolation.test.js`, `tests/r5-ui-lifecycle.test.js`, `tests/r5-tabsdata.test.js`, plus the later scenario ownership/rollback regressions. Current exact-SHA suite totals are recorded in the checkpoint.

**Boundaries:** R4C raw-turn replacement remains deferred/fail-closed. Trusted character `knows` acquisition remains fail-closed. R5 does not depend on either capability or on R4B memory prompt injection. No ICA scope, no SillyTavern core modification. Live browser/visual-regression verification requires a live SillyTavern/Android host and is deferred to the post-R6 integration milestone; Node tests cover structure, labels, responsive classes, and safe rendering.

Local tests and syntax checks are required during development; exact-SHA GitHub Actions is the authoritative acceptance gate. Live SillyTavern/provider/Android validation remains a later integration milestone.

See the runtime and exporter plans for detailed acceptance criteria.


**Conversation Memory worker audit:** the chunk worker restarts its pump when work remains after pump finalization and reports `planning-extraction` while a dequeued job is still preparing, rather than falsely showing `idle`. Concurrency/status regressions and exact-SHA verification are recorded in the build plan and project checkpoint.


### Standard SillyTavern Character Card V2 JSON import

A planned additional input adapter will normalize standard `chara_card_v2` JSON cards into the existing immutable blueprint/lore pipeline. It is not implemented yet. Scope, field mapping, preservation rules, safety boundaries, staged work, and acceptance criteria are documented in [SillyTavern Character Card V2 JSON Import Plan](docs/SILLYTAVERN_CHARACTER_CARD_V2_IMPORT_PLAN.md). V3, embedded-image cards, and standalone World Info JSON are explicitly outside the initial scope.
