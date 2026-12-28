# FunctionLab SillyTavern Runtime — Thin-Slice MVP

This is an independent SillyTavern extension. It does not modify SillyTavern core and does not call FictionLab services.

## Install for development

1. Place this folder at `SillyTavern/public/scripts/extensions/third-party/FunctionLab`.
2. Restart/reload SillyTavern and enable **FunctionLab Scenario Runtime** in the extension manager.
3. Open the FunctionLab drawer.
4. Select a canonical package folder (the folder picker reads `manifest.json` and `raw/source.json`, then verifies the raw source byte size and SHA-256) or select a standalone `source.json` fixture.
5. Set the in-world current story date before generating dated events/news.

## Thin-Slice behaviour

- Immutable in-memory blueprint; local browser storage keeps the selected source between reloads.
- Per-chat `functionlabPlaythroughState` in SillyTavern chat metadata: `currentStoryDate`, `discoveredIds`, and `stateOverlay`.
- Pinned entries, deterministic exact trigger matching, date-trigger eligibility, and cycle-safe `linkedPieces` expansion.
- Date and hidden-discovery gates run before pinned, linked, and Full-Scenario activation.
- `customInstructions` is injected separately at IN_CHAT depth 1 with System role; lore is injected at depth 2.
- Unlimited / Full-Match is the default; cap `0` means unlimited.
- `/fl-inspect` prints the most recent activation trace.

## Deliberate MVP boundaries

- ZIP extraction, complete manifest/asset inventory verification, CDN portrait hydration, semantic retrieval, and ICA message rendering are not implemented in this first slice.
- Folder import currently verifies the manifest's raw source record size and SHA-256; it does not yet validate every manifest field or every asset checksum.
- State overlay is explicit runtime-owned state. No undocumented conditional fields are read from FictionLab source records.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.
- Browser localStorage is a development persistence layer, not a cross-device/server backup. Per-chat state relies on SillyTavern chat metadata persistence.

## Tests

Run:

```sh
npm test
```
