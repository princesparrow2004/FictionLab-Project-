# FictionLab SillyTavern Runtime — Thin-Slice MVP

**CI verification baseline:** the Node regression suite (`npm test`) passes with 0 failures. This is Node-level verification, not confirmation of live SillyTavern or Android runtime behaviour.

This is an independent SillyTavern extension. It does not modify SillyTavern core and does not call FictionLab services.

## Install for development

1. Place this folder at `SillyTavern/public/scripts/extensions/third-party/FictionLab`.
2. Restart/reload SillyTavern and enable **FictionLab Scenario Runtime** in the extension manager.
3. Open the FictionLab drawer.
4. Select a canonical package folder or ZIP archive (the runtime validates the manifest, declared paths, file sizes, SHA-256 checksums, and cross-file references), or select a standalone scenario JSON export.
5. A loaded blueprint is bound to the active chat through `chatMetadata`; it is not automatically applied to other chats.

## Runtime behaviour

- Immutable source blueprints are stored once in browser storage, keyed by scenario ID plus SHA-256 content hash. SillyTavern's `SillyTavern.libs.localforage` is preferred; native IndexedDB is the fallback, with in-memory storage for Node tests. Each chat stores only `blueprintId`, `contentHash`, chat/character binding fields, and mutable playthrough state in `chatMetadata`.
- Per-chat `functionlabPlaythroughState` in `context.chatMetadata`, persisted with `context.saveMetadata()`: `currentStoryDate`, `discoveredIds`, and `stateOverlay`.
- Prompt injection uses SillyTavern's numeric enums: IN_CHAT position `1`, System role `0`; custom instructions at depth 1 and lore at depth 2.
- Deterministic trigger scanning covers a configurable recent-message window across user and assistant messages.
- Date gating applies to parseable date triggers on any lore type. ISO and English month-name formats are supported, with surrounding punctuation ignored during parsing while raw triggers remain unchanged. Date-extractor captures use the same parser, including `D MMM YYYY` and `MMM YYYY`. Day triggers fire only on that day; month triggers fire only within that month. Content text and titles are never used as date sources.
- Story-date precedence is manual date, then per-scenario regex, then automatic assistant-header detection. Manual dates persist until cleared; regex and auto-header dates are recalculated from the newest matching message in the full chat. Auto-header detection reads only marked, labeled, or pipe-structured header lines in the first three non-empty lines of assistant messages. Date gating is off when no valid date is available.
- Optional per-scenario date-extractor regex, flags, capture group, and normalization map are configured from the drawer. The newest matching date anywhere in the chat wins; a configured regex disables auto-header fallback.
- ### Hidden lore and discovery

- Hidden entries remain excluded from the viewer, search, previews, and ordinary discovery lists until their stable ID is in this chat's `discoveredIds`.
- Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates.
- The only normal-activation exceptions are: (a) a valid parsed date window currently matches `currentStoryDate` (for any title prefix or record type, including when futureLoreMode is `blocked`); or (b) the valid date window has fully passed and a direct non-date trigger or cleaned-title match recalls the past public event.
- Future-dated, inter-window-gap, and undated undiscovered hidden entries may enter only the separate concealed consistency section after a direct trigger/cleaned-title match or a one-hop link from an active primary parent, and only when `futureLoreMode` is `concealed`. In `blocked` mode they remain excluded.
- A future window is before the earliest parsed date; a past window is after the latest parsed date; a gap between parsed windows is neither. Undated `News:` titles and `type: "event"` records retain the fail-closed date guard.
- Hidden entries never add themselves to `discoveredIds`. Once explicitly discovered, they follow ordinary activation rules. Concealed lore never cascades as a link parent.


- Linked expansion is cycle-safe. Intimacy entries are not suppressed unless explicit variant selection or type filters request it.
- Unlimited / Full-Match is the default. Budget cap `0` means unlimited; optional caps measure rendered characters or approximate tokens (four characters per token). `/fl-inspect` reports omitted lore IDs.
- `/fl-inspect` prints the latest activation trace, date-gating status, budget usage, and omitted IDs.

## FictionLab Scenario View

The Scenario View (Details / Story / Lore / Settings inside the SillyTavern drawer) renders the FictionLab export as follows:

**Authoritative rendered content**
- Details: scenario title, tags and description from the export metadata; the introduction from `customIntroduction` (Quill HTML, sanitized at render time) or `description`; record, character, monster and asset counts; the character/monster portrait gallery.
- Story: structured story fields (`customGreeting`, `scenario`, `description`).
- Lore: the 11 structured record types (character, intimacy, rule, lore, faction, location, item, monster, starts, event, secret), grouped into collapsible type-based category accordions with live item counts, in source order.
- Settings: scenario ID, source format, record/asset/added/modified/deleted counts and the edit actions (Add Entry, Bulk Pin/Unpin, Export, Reset).

**Preserved snapshots, not authored content**
`tabsData.*.rawText` and `tabsData.*.images` are full-page website captures (navigation, page controls, scenario fields). Every tab of the real export captures the same page, so they cannot be segmented into reliable per-tab authored content. They are preserved on the blueprint for diagnostics, compatibility and data recovery (never deleted), and the view shows them as "preserved, not rendered" notices instead of dumping the same capture into every tab. The 154-image catalogue is never repeated once per tab; only validated assets from the resolved catalogue render as images. Unsupported captured structures (inputs, textareas, rich editors) remain preserved and are explicitly flagged as not rendered. All imported content is escaped text, never executable HTML.

**Lore cards and actions**
Each record is a distinct card in its type category: title, type pill, optional short description, optional long content behind an explicit Show/Hide toggle (text is never destroyed), status badges (Pinned, Hidden, Smart off, weight), linked-piece navigation buttons, and an action area with explicit labeled buttons — Edit, Pin/Unpin, Hide/Show, Smart on/off, Delete — plus aria labels and focus-visible states. Add Entry opens the editor; Edit pre-fills it; Save persists through per-chat edits and re-renders from fresh state; Delete requires confirmation and removes only the selected record. Unknown record types fall back to a visible UNKNOWN category.

**Image rendering rules**
- Rich-text images: `fl-image-inline` — max-width 100%, height: auto, never cropped, bounded max-height, removed on load failure.
- Scenario/gallery portraits: `fl-image` inside explicit aspect-ratio frames; `object-fit: cover` only where cropping is intentional.
- Lore thumbnails: compact 64px `fl-lore-thumb`, removed on load failure, never full viewport.
- No image may overflow its container; verified at 320/360/393/430px viewports.

**Mobile verification (manual; no browser harness is installed)**
The repository has no browser automation dependency, so mobile behaviour is verified by unit/layout tests plus the following repeatable SillyTavern check:
1. Install the extension, import the Lunmare fixture, open the FictionLab drawer on a phone (or DevTools at 320–430px width).
2. Open each tab: no horizontal overflow, no image wider than its parent, no giant blank image areas, no repeated full-page text, no repeated image catalogue.
3. Lore tab: categories show headings and counts; every card is distinct with visible Edit/Pin/Hide/Smart/Delete buttons that are tappable without zoom and not hidden behind accordions.
4. Open Add Entry, edit a record, toggle Pin/Hide/Smart, delete a record: the view re-renders from the persisted state and shows the change immediately.
5. Open the editor; trigger a save failure (e.g. storage unavailable): an inline error shows and the editor input is retained.

## Verified Phase 0–2 retrieval and prompt behaviour

The automated suite at f1c022a covers deterministic trigger/keyword, cleaned-title, parsed-date, pinned, and Full-Scenario matching; one-hop primary-parent linked traversal with cycle protection and deduplication; hidden-lore and multi-window date gates; corpus-specific descriptive character matching (including demographic nouns, with suppression when more than two character candidates tie); deterministic non-overlapping score bands and merged provenance; immutable fingerprinted index caching; and the optional external `evaluateScenarioAsync()` hook.

Prompt regressions cover immutable pinned-safe trimming, the active date-matched event `SCHEDULED:` prefix (excluding `News:` and past-dated entries), the concealed consistency header ending “Never state or confirm it.”, and per-line `/fl-inspect` skipped-record trace formatting.

## Deliberate MVP boundaries

- Runtime-wired semantic retrieval, built-in embedding models, a player-facing lore browser/search, and ICA message-stream rendering are not implemented. Only the optional pluggable `evaluateScenarioAsync()` hook exists for explicit external callers; the extension runtime does not invoke it. NexusMemory-ICA portrait hooks are not wired into the core extension. ZIP extraction and complete canonical manifest/file inventory validation are implemented; the blueprint viewer is a read-only developer-facing view, not a player-facing lore browser.
- Canonical folder and ZIP imports validate required core paths, safe paths, file inventory, declared sizes and SHA-256 checksums, lore IDs, normalized-index references, and asset bindings. Standalone JSON imports do not have a canonical manifest to validate.
- Scenario-specific date formats must be normalized to ISO by an explicit adapter. Unsupported/custom calendars without a matching adapter use plain trigger matching rather than guessed calendar semantics.
- State overlay is explicit runtime-owned state. No undocumented conditional fields are read from FictionLab source records.
- Browser IndexedDB/localforage stores immutable scenario payloads; SillyTavern extension settings store optional per-scenario adapter configuration (with legacy localStorage configuration still readable). Chat metadata stores the lightweight blueprint reference and mutable playthrough state. Storage failures are shown in the drawer and console. If the referenced blueprint is absent in another browser/device, generation is blocked and the drawer instructs the user to re-import the scenario; there is no silent lore-free fallback.
- The first-name dialogue tag is not used as an identity matcher. Character identity helper matching requires the full title or explicit aliases and flags first-name collisions.

## Verification limits

The automated result is Node/CI coverage only. It does not mark live SillyTavern prompt-hook compatibility, group-chat/swipe/continuation behaviour in the host, or Android layout/performance checks complete. The dedicated FictionLab exporter is a separate unimplemented workstream. Live SillyTavern/provider/Android verification for Conversation Memory remains outstanding after R6.

## Conversation Memory

FictionLab Conversation Memory records what actually happened in a particular chat: scene and chapter summaries, notable events, decisions and promises, relationship changes, and persistent conversational facts. Every accepted claim is validated against exact source evidence spans before publication, and previously valid memory is never replaced by a failed generation.

### Automatic memory generation

Automatic extraction is connected to chat lifecycle events (message sent/received/edited/deleted, chat changed/created/loaded). When the conversation source fingerprint changes, the runtime reconciles evidence, invalidates stale claims, and schedules a durable extraction job through the independent Memory profile worker. Automatic generation is **enabled by default**.

Automatic generation does not regenerate unchanged sources unnecessarily. Ordinary source reconciliation (evidence invalidation, deletion handling, erasure protection) continues regardless of the automatic-generation setting.

### Manual generation

A **Generate Memories** button in the Memory panel triggers forced regeneration of the recent conversation history (not merely the last message). It:
- Requires a valid chat and branch identity.
- Requires a valid, supported Memory profile.
- Captures a fresh canonical source snapshot and source fingerprint.
- Reuses the existing durable job store and chunk workers.
- Supports forced regeneration of unchanged sources.
- Preserves existing valid memory until successful replacement publication.
- Prevents duplicate concurrent manual requests (in-flight deduplication).
- Prevents stale jobs from publishing into another chat (storage-key and lease fencing).
- Preserves revision, lease and erasure-ledger fencing.
- Supports cancellation where safely supported.
- Displays meaningful failure information.

For large conversations, the chunk worker splits the source range into bounded chunks, extracts each independently with lease fencing, and publishes atomically only after all chunks complete and evidence validation passes.

### Automatic generation toggle

A persistent automatic-generation toggle is stored in FictionLab-owned extension settings (`memoryAutoGeneration`). It is enabled by default.

- Disabled: no new automatic extraction jobs are scheduled on chat/message events.
- Enabled (default): automatic extraction jobs are scheduled when sources change.
- Manual generation remains available regardless of the toggle.
- Source reconciliation, message edit/deletion invalidation, and erasure protection continue while disabled.
- Pending work is not silently discarded; re-enabling resumes eligible work.
- Chat switching does not transfer settings or jobs across chat identities.

### Execution status

The Memory panel displays live execution status scoped to the active chat identity:

Idle, Waiting for profile, Queued, Planning extraction, Extracting chunks, Generating summaries, Publishing, Completed, Retry scheduled, Failed, Cancelled.

Manual generation publishes `Queued` immediately when the job is enqueued, and the panel refreshes execution status periodically while a job is queued or active so worker transitions (queued → extracting → publishing → completed/failed) appear without a page reload. Progress is shown only where the worker can establish it (completed/total chunks); no percentages are fabricated. Polling stops when the operation reaches a terminal state or the active chat identity changes, and stale status reads never overwrite another chat's UI. On completion, the saved claims and summaries are re-rendered from the newly published memory.

Form controls in the Memory panel (such as the Automatic memory generation checkbox) use compact native checkbox dimensions and dark-themed inputs, selects, textareas and buttons with visible borders and high-contrast text.

### Provider compatibility

Memory generation uses SillyTavern's public-but-undocumented `ConnectionManagerRequestService` to send requests to an independently selected saved profile. The active chat connection, credentials and sampler settings are never switched. Minimum verified host release: SillyTavern 1.20.2.

### Verified host request contract

Memory generation routes through SillyTavern's public `ConnectionManagerRequestService` (`public/scripts/extensions/shared.js`, installed with SillyTavern core). The authoritative contract used by the adapter:

- `ConnectionManagerRequestService.sendRequest(profileId, prompt, maxTokens, custom = { stream, signal, extractData, includePreset, includeInstruct, instructSettings }, overridePayload = {})`
  - `profileId` selects a saved connection profile; the host resolves endpoint, credentials and sampler isolation from that profile only.
  - `prompt` is the message(s) sent to the provider.
  - `maxTokens` maps to `max_tokens` in the request payload.
  - `custom.stream=false`, `custom.signal` (AbortSignal), `custom.extractData: false`, `custom.includePreset=false`, `custom.includeInstruct=false`, `custom.instructSettings={}` prevent the host from inheriting the active chat preset/instruct/sampler settings.
    `extractData: false` is deliberate: the adapter inspects `finish_reason` and Gemini candidate parts directly rather than relying on host data extraction, so the raw candidate evidence is preserved for exact-span validation.
  - `overridePayload` is spread into the chat-completion payload (sampler fields, `provider` routing, etc.) and wins over profile defaults.
- Response shape: `{ content: string, reasoning?: string }` when `extractData: false`; content is read from the candidate parts directly rather than via `extractMessageFromData`.
- Failure: the host throws plain `Error` objects on provider HTTP/transport failures. It does **not** attach an HTTP status code to the thrown error (verified against `ChatCompletionService.sendRequest` → `/api/backends/chat-completions/generate` → provider backend). Classification therefore derives from the error code/message, not a status header.
- Abort propagation: the supplied `signal` aborts the host fetch; the adapter races a bounded timeout and an abort promise against `sendRequest`.

Host source inspected: `public/scripts/extensions/shared.js` (`ConnectionManagerRequestService`, `validateProfile`, `getSupportedProfiles`, `getProfile`), `public/scripts/custom-request.js` (`ChatCompletionService.processRequest`/`sendRequest`, `createRequestData`), `src/endpoints/backends/chat-completions.js` (server-side Makersuite/VertexAI/OpenRouter/NanoGPT backends), `public/scripts/slash-commands.js` (`CONNECT_API_MAP`), `public/scripts/openai.js` (`chat_completion_sources`).

### Gemini (Makersuite) `gemini-3.5-flash-lite` root cause

The reported `unknown-provider-error` for Google AI Studio / Makersuite Gemini 3.5 Flash Lite was investigated against the real host contract and is **not** caused by sampler rejection, incorrect `sendRequest()` arguments, or an unexpected response shape.

Root cause: Gemini 3.5 Flash Lite and Gemini 4 models are "no sampling" models. The host's `sendMakerSuiteRequest` (`src/endpoints/backends/chat-completions.js`) deletes `temperature`, `topP`, `topK`, and `candidateCount` from the Gemini `generationConfig` for `noSamplingModel` models (`/gemini-3\.5-flash-lite/` and `/^gemini-4-/`). The FictionLab sampler allowlist for `makersuite`/`vertexai` already sends only `temperature` and `top_p` (no `top_k`), so the sampler payload is compatible. The `unknown-provider-error` classifies genuine provider HTTP/transport failures (network, 5xx, 401, etc.) and is now surfaced as a structured diagnostic rather than a generic message.

The adapter continues to gate Gemini on a `gemini-*` model ID. Gemini safety settings are user-controlled through the Memory profile's `geminiSafetyMode` (`default`, `block-none`, or `off`): `default` sends no safety settings, while `block-none` / `off` emit `BLOCK_NONE` / `OFF` thresholds for Makersuite and Vertex AI. `gemini-3.5-flash-lite` remains a supported configuration.

### Provider diagnostics (sanitized)

Provider failures now produce a bounded, structured diagnostic that survives the adapter → worker → UI boundary and is safe to persist:

| Field | Meaning |
|-------|---------|
| `code` | Stable machine-readable code (e.g. `authentication-failed`, `network-error`, `provider-server-error`, `invalid-response`, `missing-profile`, `unsupported-profile`, `manager-disabled`, `unsupported-host-api`, `unknown-provider-error`). |
| `httpStatus` | HTTP status when the host attaches one; otherwise `null`. |
| `httpStatusText` | Reserved for future host status text; currently `null`. |
| `phase` | Where the failure occurred: `before-dispatch`, `transport`, `parsing`, or `extraction`. |
| `provider` | Safe host-derived provider display name (e.g. `OpenAI`, `Google AI Studio`); never provider output or conversation content. |
| `message` | Human-readable, sanitized, length-bounded (<= 220 chars) diagnostic. |
| `retryable` | Whether the worker should schedule a retry. |

Redaction guarantees (never exposed or persisted):
- API keys, bearer tokens, `Authorization` headers, credential-bearing URL query parameters (`api_key`, `access_token`, `secret`, `token`, `password`).
- Raw request payloads, raw provider response bodies, private provider output, conversation content.
- Unbounded messages; control characters and unsafe markup are stripped; messages are HTML-escaped and truncated with `…`.

Machine-readable codes are kept separate from human-readable messages. A useful fallback ("No safe diagnostic information was available.") is provided when the provider or host exposes none.

### Execution status and progress presentation

Status text, progress percentages and error details are rendered in a `.fl-memory-status-line` flex row with consistent spacing and alignment:
- Progress percentages never run into labels.
- Error codes never run into the word `Failed`.
- The sanitized human-readable diagnostic is displayed when available (not hidden behind hover).
- Readable at narrow mobile viewports (flex-wrap, bounded error detail width).
- Accessible status semantics preserved; polling stops at terminal states and on chat identity changes.

### Memory profile checkbox

The Memory panel checkboxes use compact native dimensions. The host stylesheet declares `input[type='checkbox'] { display: grid; width: var(--mainFontSize); ... }`, which a bare `width: auto` cannot override on a grid cell. FictionLab's scoped rule resets extension checkboxes to `display: inline-grid; place-content: center;` so they stay compact and aligned with their labels, without affecting unrelated checkboxes in the extension or SillyTavern core.

### Redesigned Memory pipeline

The Conversation Memory pipeline was redesigned in R6:

- **Static cards and personas excluded from episodic summaries.** Character-sheet/persona bios (age, height, build, static skill lists, pre-story backstory) are not extracted as episodic claims unless newly revealed, changed, or acted upon; such static claims are marked `isStaticProfile` and excluded from Scene summaries. Evidence uses exact-span verbatim quotes (capped at 600 characters with full-message provenance fallback), and surgical erasure removes a single claim from a message without touching sibling claims from the same source.
- **Scoped character registry.** The per-chat character registry is built only from the active chat's characters, scenario characters, and the active user persona (`name1`); unrelated installed SillyTavern cards never invalidate `sourceHash`/`sourceFingerprint` or disable the knowledge plane.
- **Compressing Scene → Chapter → Arc → Volume hierarchy.** Summaries are generated bottom-up: Scene summaries cite exact claim spans, Chapter summaries receive child summaries only, and Arc/Volume consolidate children, with host-attached provenance (chronology, speaker attribution, source ranges) added server-side and structured location/cast chips. The LLM receives a slim payload (no `supportGroups`) and returns slim JSON (no `sourceRanges`/`claimIds` echo); boilerplate footers and generic crowds are stripped, static-profile-only scenes are skipped, and a soft contraction retry triggers when a draft exceeds its combined children.
- **Non-blocking additive memory injection on stock SillyTavern.** Memory injection is additive and non-blocking on stock SillyTavern, gated by `memoryMaxPromptTokens`, `memoryRecentWindow`, and `memoryCompactionEnabled` (default `false`). Turns inside the recent window are excluded from compaction and `scan: false` keeps the raw transcript intact; the cache invalidates immediately on `write()`/`eraseClaims()`.
- **Manual Generate Memories performs true forced regeneration.** `Generate Memories` re-extracts chunks on an unchanged chat via `forceRegenerate: true` / `ignoreReusedRanges: true`, bypassing cached summaries while preserving existing valid memory until atomic replacement.

Node-level regression tests pass (`npm test`); live SillyTavern drawer mounting, provider behavior, and Android visual checks remain manual and are not covered by the Node suite.

### Provider compatibility

Provider integrations are supported only when endpoint, credentials, model selection, request options and sampler behavior can be isolated from active chat settings. Credentials never fall back to active-chat settings, and active-chat provider settings are never mutated during memory generation.

**Supported Chat Completion mappings** (sampler allowlists; isolated saved profile):
- OpenAI, OpenRouter, DeepSeek, Mistral, Groq, xAI: temperature, top_p, frequency_penalty, presence_penalty.
- Claude: temperature, top_p, top_k (requires a `claude-*` model ID).
- Gemini via Makersuite / Vertex AI: temperature, top_p only (requires a `gemini-*` model ID; no Gemini safety settings sent). `gemini-3.5-flash-lite` is supported.
- Azure OpenAI: temperature, top_p, frequency_penalty, presence_penalty (requires a saved endpoint/region URL).
- NanoGpt: temperature, top_p, top_k, min_p, repetition_penalty. NanoGpt is an OpenAI-compatible chat backend reached through a fixed provider endpoint with a saved bearer key (no saved-endpoint requirement); credentials and model are fully isolated from active chat.

**OpenRouter provider-routing overrides**: A saved `openrouter-providers` list on the Memory profile is validated at selection time (must be a JSON array of provider strings) and passed through isolated per-request as `payload.provider`. It is never merged into active chat settings. Malformed overrides are rejected fail-closed. Empty/absent routing overrides send no `provider` field.

**Text Completion backend mappings** (sampler allowlists; requires a saved endpoint):
- KoboldCpp: temperature, top_p, top_k, min_p, rep_pen.
- Ooba, Tabby, Aphrodite, vLLM: temperature, top_p, top_k, min_p, repetition_penalty.

**Intentionally unsupported (fail-closed, with specific UI explanation):**
- Custom / legacy Custom profiles: SillyTavern rebuilds Custom request settings from active chat settings, so independent sampler isolation and credential isolation cannot be guaranteed. Rejected with an explicit reason in the profile UI.
- Unsupported provider families: not in `ConnectionManagerRequestService.getAllowedTypes()`.
- OpenAI-compatible providers without a verified sampler map (e.g. AI Credits, CallMissed by display name alone): not mapped until endpoint, auth, model selection, request options and sampler behavior are verified against the host.
- Vertex AI / Azure OpenAI without a saved endpoint: rejected to avoid falling back to active chat connection settings.
- OpenRouter with malformed provider-routing overrides: rejected fail-closed.

Custom profiles are rejected because SillyTavern rebuilds Custom request settings from active chat settings, so independent sampler isolation cannot be guaranteed. This is an intentional isolation safeguard and is not weakened.

Provider-enforced JSON schema (responseSchema) support is not assumed. All provider responses are validated after return against exact source evidence, source hashes, branch identity, evidence spans, and claim ownership. Invalid or partially grounded output is never accepted merely because it is syntactically valid JSON.

AI Credits, CallMissed and NanoGpt are provider names; compatibility is established by host source inspection and sampler mapping, not by display name. NanoGpt is supported after verification; AI Credits and CallMissed remain unmapped pending verification.

## Tests

Run:

```sh
npm test
```


### Story-date headers, past events, and concealed lore

Automatic `Date:` labels are line-anchored in the first three non-empty assistant-header lines; a mid-line label such as `Letter | Date: 4 May 1920` is not a date header. A leading `📅` marker remains accepted, as do bare-date first pipe segments. Past-dated entries can be recalled when a non-date trigger or cleaned title is mentioned; generic category prefixes (such as `Event:`) and a leading English article (`The`, `A`, or `An`) are ignored for title matching.

`futureLoreMode` is a persisted extension setting: `concealed` is the default and `blocked` restores strict blocking. Undiscovered hidden entries never become normal active lore through pinning, Full-Scenario, links, descriptive matching, or semantic candidates. They activate normally only when a valid parsed date window currently matches the in-world date (even in blocked mode), or when a past date window is recalled by a direct non-date trigger/cleaned-title match. Future-dated, inter-window-gap, and undated hidden entries are consistency-only: direct trigger/title matches or one-hop links from active primary parents may place them in concealed context only in concealed mode; blocked mode excludes them. Undated `News:` and `type: "event"` entries remain fail-closed. Hidden entries never auto-discover themselves. The concealed section explicitly says characters do not know it, is injected at IN_CHAT position 1, Depth 1, System role 0 with `scan = false`, and concealed parents do not cascade.

### Semantic retrieval boundary

Semantic retrieval is not wired into the SillyTavern extension runtime. The only implemented semantic surface is the optional, pluggable `evaluateScenarioAsync()` provider hook for callers that explicitly invoke it; the extension generation interceptor continues to use deterministic `evaluateScenario()` and does not call a semantic provider.
