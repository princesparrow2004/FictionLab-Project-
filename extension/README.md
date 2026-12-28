# FunctionLab SillyTavern Runtime — Thin-Slice MVP

This is an independent SillyTavern extension. It does not modify SillyTavern core and does not call FictionLab services.

## Install for development

1. Place this folder at `SillyTavern/public/scripts/extensions/third-party/FunctionLab`.
2. Restart/reload SillyTavern and enable **FunctionLab Scenario Runtime** in the extension manager.
3. Open the FunctionLab drawer.
4. Select a canonical package folder (the folder picker reads `manifest.json` and `raw/source.json`, then verifies the raw source byte size and SHA-256) or select a standalone `source.json` fixture.
5. A loaded blueprint is bound to the active chat through `chatMetadata`; it is not automatically applied to other chats.

## Runtime behaviour

- Immutable source blueprint stored separately and bound per chat through `chatMetadata.functionlabScenarioBinding`; changing chats resolves only that chat's binding.
- Per-chat `functionlabPlaythroughState` in `context.chatMetadata`, persisted with `context.saveMetadata()`: `currentStoryDate`, `discoveredIds`, and `stateOverlay`.
- Prompt injection uses SillyTavern's numeric enums: IN_CHAT position `1`, System role `0`; custom instructions at depth 1 and lore at depth 2.
- Deterministic trigger scanning covers a configurable recent-message window across user and assistant messages.
- Date gating applies to parseable date triggers on any lore type. ISO and English month-name formats are supported. Day triggers fire only on that day; month triggers fire only within that month. Content text and titles are never used as date sources.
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
- Browser localStorage stores immutable scenario payloads and optional per-scenario adapter configuration; the chat's metadata stores the binding and playthrough state. This is not a cross-device/server backup.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.

## Tests

Run:

```sh
npm test
```
