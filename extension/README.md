# FunctionLab SillyTavern Runtime — Thin-Slice MVP

This is an independent SillyTavern extension. It does not modify SillyTavern core and does not call FictionLab services.

## Install for development

1. Place this folder at `SillyTavern/public/scripts/extensions/third-party/FunctionLab`.
2. Restart/reload SillyTavern and enable **FunctionLab Scenario Runtime** in the extension manager.
3. Open the FunctionLab drawer.
4. Select a canonical package folder (the folder picker reads `manifest.json` and `raw/source.json`, then verifies the raw source byte size and SHA-256) or select a standalone `source.json` fixture.
5. A loaded blueprint is bound to the active chat through `chatMetadata`; it is not automatically applied to other chats.

## Runtime behaviour

- Immutable source blueprints are stored once in browser storage, keyed by scenario ID plus SHA-256 content hash. SillyTavern's `SillyTavern.libs.localforage` is preferred; native IndexedDB is the fallback, with in-memory storage for Node tests. Each chat stores only `blueprintId`, `contentHash`, chat/character binding fields, and mutable playthrough state in `chatMetadata`.
- Per-chat `functionlabPlaythroughState` in `context.chatMetadata`, persisted with `context.saveMetadata()`: `currentStoryDate`, `discoveredIds`, and `stateOverlay`.
- Prompt injection uses SillyTavern's numeric enums: IN_CHAT position `1`, System role `0`; custom instructions at depth 1 and lore at depth 2.
- Deterministic trigger scanning covers a configurable recent-message window across user and assistant messages.
- Date gating applies to parseable date triggers on any lore type. ISO and English month-name formats are supported, with surrounding punctuation ignored during parsing while raw triggers remain unchanged. Date-extractor captures use the same parser, including `D MMM YYYY` and `MMM YYYY`. Day triggers fire only on that day; month triggers fire only within that month. Content text and titles are never used as date sources.
- Date gating is off unless a chat story date exists or a per-scenario date extractor is configured. When off, ordinary deterministic trigger matching applies.
- Optional per-scenario date-extractor regex and normalization map are configured from the drawer. The newest message containing a valid extracted date wins.
- Hidden entries stay marked hidden and are not intended for player-facing lists before discovery, but can activate for the model after deterministic trigger/date gates pass.
- Linked expansion is cycle-safe. Intimacy entries are not suppressed unless explicit variant selection or type filters request it.
- Unlimited / Full-Match is the default. Budget cap `0` means unlimited; optional caps measure rendered characters or approximate tokens (four characters per token). `/fl-inspect` reports omitted lore IDs.
- `/fl-inspect` prints the latest activation trace, date-gating status, budget usage, and omitted IDs.

## Deliberate MVP boundaries

- ZIP extraction, complete manifest/asset inventory verification, CDN portrait hydration, semantic retrieval, player-facing lore browser/search, and ICA message rendering are not implemented.
- Folder import currently verifies the manifest's raw source record size and SHA-256; it does not yet validate every manifest field or every asset checksum.
- Scenario-specific date formats must be normalized to ISO by an explicit adapter. Unsupported/custom calendars without a matching adapter use plain trigger matching rather than guessed calendar semantics.
- State overlay is explicit runtime-owned state. No undocumented conditional fields are read from FictionLab source records.
- Browser IndexedDB/localforage stores immutable scenario payloads; localStorage stores only optional per-scenario adapter configuration. Chat metadata stores the lightweight blueprint reference and mutable playthrough state. Storage failures are shown in the drawer and console. If the referenced blueprint is absent in another browser/device, generation is blocked and the drawer instructs the user to re-import the scenario; there is no silent lore-free fallback.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.

## Tests

Run:

```sh
npm test
```
