# FictionLab-Compatible Scenario Runtime for SillyTavern

An independent SillyTavern extension/runtime for importing, preserving, and running scenario packages with rich structured lore, character relationships, conditional sub-cards, and per-chat playthrough state.

This project is **not** an attempt to copy FictionLab's proprietary backend or bypass its subscription/access controls. It aims to build an independently implemented runtime that can consume scenario data the user is authorized to export and use, while connecting to the user's own supported AI API.

## Project principles

- **Preserve before interpreting.** Keep the original imported scenario payload byte-for-byte where practical, or as an immutable parsed JSON value with a checksum and original asset files. Derived/indexed data must never replace the source.
- **No silent data loss.** Unknown fields, metadata, relationships, and unsupported structures survive import/export unchanged.
- **Blueprint and playthrough are separate.** The imported scenario blueprint is read-only. Mutable discoveries, state transitions, current location, relationship progression, and chat-specific notes belong to an isolated per-chat playthrough state.
- **No arbitrary lore ceiling.** The extension must not impose FictionLab's product limits. Provide Unlimited/Full-Match, Full-Scenario, and Configurable modes. The provider's real context/request limits still apply and must be reported honestly.
- **Relevance still matters.** Unlimited mode removes artificial truncation; it does not mean activating mutually exclusive states or injecting every conditional card indiscriminately.
- **Provider-independent.** Use SillyTavern's configured API connection. Do not require FictionLab accounts, credentials, private endpoints, or backend services.
- **Modular and testable.** Separate import, storage, indexing, retrieval, state, prompt assembly, UI, and export.
- **Mobile-conscious.** Keep settings and scenario controls usable on Android/Termux and small screens.
- **No destructive migration.** Never overwrite existing SillyTavern character, chat, or World Info data without explicit user action and a recoverable backup.

## Current status

- [x] Repository identified: `princesparrow2004/FunctionLab-Project-`
- [x] Initial project scope and architecture recorded
- [ ] Phase 0 — inspect authorized FictionLab exports and validate SillyTavern extension hooks
- [ ] Phase 1 — lossless scenario import and immutable blueprint store
- [ ] Phase 2 — lore data model, relationships, and retrieval engine
- [ ] Phase 3 — prompt assembly and lore-loading modes
- [ ] Phase 4 — per-chat playthrough state
- [ ] Phase 5 — scenario UI and asset/portrait handling
- [ ] Phase 6 — export, compatibility, regression, and performance validation

See [BUILD_PLAN.md](docs/BUILD_PLAN.md) for the editable implementation checklist, acceptance criteria, and test plan.

## Important terminology

“FictionLab-compatible” means compatibility with scenario structures and user-visible behaviour that can be established from authorized exports and documentation. It does **not** imply access to or reproduction of FictionLab's private LoreEngine implementation. Any internal format or behaviour not evidenced by supplied exports must be treated as unknown until verified.

## Development status

Planning only. No runtime code or scenario schema has been implemented or verified yet.
