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
- Keep ICA optional and independently maintainable; FictionLab must work when ICA is disabled.

## Repository map

- `docs/BUILD_PLAN.md` — overall roadmap and project-wide decisions.
- `docs/SILLYTAVERN_RUNTIME_PLAN.md` — runtime-specific checklist and acceptance criteria.
- `docs/FICTIONLAB_SCENARIO_EXPORTER_PLAN.md` — exporter-specific checklist and acceptance criteria.
- `docs/CANONICAL_PACKAGE_FORMAT.md` — shared package layout and validation contract.
- `schema/canonical-package.schema.json` — versioned JSON Schema for `manifest.json`.

## Current status

The repository contains a standalone SillyTavern runtime with single-file JSON, canonical package-folder, and ZIP import; package manifest, path, checksum, and cross-file validation; immutable IndexedDB/localforage blueprint storage; per-chat binding and backup/restore; normalized search indexing; deterministic lore activation, linked-record expansion, date/hidden/state gates; prompt assembly and budget accounting; activation inspection; and a read-only blueprint viewer.

**Not yet verified:** the extension has not been manually exercised inside the target SillyTavern 1.20.1 / Android installation. Semantic retrieval, a player-facing lore search/browser, the dedicated exporter workstream, and inline character portrait rendering/ICA integration remain outside the implemented runtime.

See the runtime plan for remaining acceptance criteria. Passing automated tests does not imply host-runtime or Android device verification.
See the runtime plan for the implemented thin-slice scope and remaining acceptance criteria. Passing automated tests does not imply host-runtime or Android device verification.
