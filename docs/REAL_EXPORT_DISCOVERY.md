# FictionLab real-export discovery

**Fixture:** `fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json`  
**Source export version:** `6.2.1`  
**Scenario:** Lunmere Magic Academy  
**Captured:** 2026-12-19  
**Purpose:** Observations from one real FictionLab scenario export. This is a discovery record, not a normative schema.

## 1. Export envelope

The export is valid JSON and is approximately 2.1 MB (2,109,228 UTF-8 characters in the retrieved representation). Its top-level keys are:

- `exportMeta`
- `fullLoreAndCharacters`
- `openedModalLore`
- `resolvedImages`
- `streamedMessages`
- `domMessages`
- `domChatTurns`
- `domSnapshot`
- `tabsData`
- `scenarioRoot`
- `apiPackets`
- `clickLog`
- `warnings`

This sample is a **scenario/editor capture**, not a chat/save export: `streamedMessages`, `domMessages`, and `domChatTurns` are all empty.

## 2. Lore and character records

`fullLoreAndCharacters` contains 275 records. Every record in this sample has the same 18 keys:

`id`, `title`, `type`, `content`, `description`, `triggers`, `linkedPieces`, `weight`, `pinned`, `smartActivation`, `hidden`, `avatarURL`, `isSceneBackground`, `areaNotification`, `isStartLocation`, `isPlayable`, `traits`, `color`.

Observed type distribution:

| Type | Count |
|---|---:|
| character | 58 |
| intimacy | 58 |
| event | 56 |
| lore | 35 |
| location | 23 |
| rule | 16 |
| faction | 13 |
| monster | 11 |
| starts | 3 |
| item | 1 |
| secret | 1 |
| **Total** | **275** |

Important consequences for the importer:

- `character` and `intimacy` are separate record types and have matching counts in this sample. Do not collapse them into one character record.
- `event`, `starts`, `monster`, `secret`, and `item` occur in real data and must not be discarded as unknown or unsupported types.
- The sample contains dedicated booleans/values for hidden, pinned, smart activation, scene background, start location, playability, area notification, weight, color, and traits. Preserve these as source data even where runtime support is not yet implemented.
- Keep IDs and linked-piece references intact. Resolve relationship semantics from the actual values before normalizing them; do not assume that linked pieces are only one direction or only character links.

## 3. Scenario root and source cache

`scenarioRoot` contains `description`, `customGreeting`, `title`, and `scenario`. In this capture, `scenario` is an ordinary string (186 characters), not a numeric-keyed object. Preserve its original value and type; do not reinterpret it as an object.

The second captured IndexedDB/localForage packet is the active scenario packet and is selected by its `lorePieces` array. The first packet is unrelated homepage/discovery data and must remain raw-capture-only; it must never be merged into the active scenario or normalized index. The original outer export text is retained byte-for-byte in a separate raw-source storage sidecar while the selected packet alone becomes the active scenario blueprint.\n\nThe second captured IndexedDB/localForage packet is at:

`idb://localforage/keyvaluepairs/3`

Its data includes scenario-level fields such as `id`, `displayName`, `backStory`, `customGreeting`, `customInstructions`, `lorePieces`, `genres`, `hiddenFields`, `sensitiveFlags`, `playerDepth`, `revision`, and publication/ownership metadata. This packet is valuable for comparing editor state with the cached source object.

## 4. Images and UI capture

- `resolvedImages` contains 154 labelled image references, including the scenario cover and character/intimacy portraits. Labels include the entry type and title, which may help associate assets with lore IDs; verify association by URL/reference rather than relying on label parsing alone.
- `domSnapshot` contains `rawText`, `images`, `inputs`, `textareas`, and `richEditors`.
- `tabsData` has the editor tabs `Details`, `Story`, `Lore`, and `Settings`.
- `clickLog` records 33 exploratory UI clicks.
- `warnings` reports that the capture stopped clicking in the Lore category after three consecutive non-lore clicks. Treat UI-derived data as potentially incomplete; the full structured lore array is the stronger source for records.

## 5. API/IndexedDB packets

There are two packets, both using localForage IndexedDB key URLs:

1. `idb://localforage/keyvaluepairs/1` — cached home/discovery data (featured, trending, announcements, popular, carousels, and related timestamps). This is not scenario content and includes metadata for unrelated public scenarios.
2. `idb://localforage/keyvaluepairs/3` — the current scenario's cached data, including the fields listed above.

Do not import packet 1 as part of the scenario. It is incidental capture noise and creates unrelated records/creator metadata.

## 6. Credential and privacy review

A targeted scan found no obvious email addresses, bearer tokens, JWT-shaped values, cookie/authorization keys, password keys, or token-like URL query parameters in this file. This is not a guarantee that the export contains no personal or account-related information.

The DOM snapshot includes account/navigation UI text (including profile, settings, and log-out labels), and the unrelated home cache contains public creator usernames and account/scenario metadata. Keep this fixture in the private repository and do not publish it unchanged. No credential values were found by the checks above.

## 7. Implementation implications

1. Build the importer around the actual export envelope and preserve the untouched source JSON.
2. Parse `fullLoreAndCharacters` as the main structured lore collection, retaining all 11 observed types and all 18 fields.
3. Keep `scenarioRoot`, the current-scenario IndexedDB packet, `tabsData`, and `resolvedImages` as distinct source layers until their precedence and overlap are verified.
4. Explicitly exclude unrelated cached home-feed packet data from the imported scenario.
5. Add this fixture to regression tests for record counts, type preservation, unknown-field preservation, relationships, image mapping, and deterministic round-trip.
6. Treat empty chat arrays as absence of chat data, not as a valid empty conversation export.

## 8. Scope limitations

This is one scenario, one export version, and one editor capture. It does not establish all FictionLab variants, runtime chat/save formats, every lore subtype's semantics, asset download behaviour, or the full relationship/trigger rules. A separate chat/save export and at least one scenario with different combinations of lore settings would still be useful later.
