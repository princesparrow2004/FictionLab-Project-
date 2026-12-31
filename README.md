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

**Current main baseline before the R5 implementation:** `39d17bb7eeeabce23c676a7458876e9ed37d684f`.

**Phase R5 — implemented.** R5A (faithful FictionLab scenario UI parity + scenario presentation/loading) and R5B (secure explicit asset/portrait mapping) are implemented on `main`. The selected build agent was **Nemotron 3.5 Super through OpenCode** (build-time only; not a runtime dependency). ICA is not required or in scope for R5. See [R5 Implementation Assignment](docs/R5_IMPLEMENTATION_ASSIGNMENT.md).

**R5 implementation summary:**
- `extension/scenario-compatibility.js` — R5B compatibility layer: parses the real Lunmere FictionLab export envelope, preserves every top-level field and nested record, maps image/portrait references to explicit validated asset references via the `resolvedImages` catalogue, rejects unsafe paths/schemes/traversal, and accounts for every field as rendered, preserved, or rejected.
- `extension/fictionlab-ui.js` + `extension/style.css` — R5A UI: Details/Story/Lore/Settings tabs, scenario header, character/portrait gallery, lore cards, empty/loading/error states, responsive desktop/narrow-Android layout, safe text rendering.
- `extension/index.js` — wires the compatibility layer and scenario view into the drawer, with per-chat data isolation on chat switch/detach.
- Tests: `tests/r5-compatibility.test.js`, `tests/r5-assets.test.js`, `tests/r5-ui.test.js`, `tests/r5-isolation.test.js` (34 new tests; complete suite 820/820).

**Boundaries:** R4C raw-turn replacement remains deferred/fail-closed. Trusted character `knows` acquisition remains fail-closed. R5 does not depend on either capability or on R4B memory prompt injection. No ICA scope, no SillyTavern core modification.

Local tests and syntax checks are required during development; exact-SHA GitHub Actions is the authoritative acceptance gate. Live SillyTavern/provider/Android validation remains a later integration milestone.

See the runtime and exporter plans for detailed acceptance criteria.
