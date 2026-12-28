# Initial Testing Issue Log

**Repository:** `princesparrow2004/FictionLab-Project-`  
**Branch:** `main`  
**Purpose:** Record issues discovered during the initial manual testing phase of the SillyTavern runtime. This log is the source of truth for the issues we will review and address before resuming feature development.

## Testing status

- [ ] Initial testing in the target SillyTavern environment completed.
- [ ] Every reported issue has a reproducible description and expected behaviour.
- [ ] Issues have been triaged and prioritised.
- [ ] Fixes and regression tests completed.
- [ ] Retesting confirms the reported issues are resolved.
- [ ] Feature development may resume.

## Issue register

_No issues have been recorded yet. Add each issue below as it is reported; do not pre-fill speculative issues._

### Open issues

<!-- New issues are added here, one entry per confirmed report. -->

### Resolved issues

<!-- Move an issue here only after its fix and relevant regression/retest are verified. -->

## Issue entry template

Use this structure for each issue:

```markdown
### [TEST-001] Short descriptive title
- **Status:** Open
- **Priority:** Critical / High / Medium / Low (triage after understanding impact)
- **Area:** Import / Retrieval / Prompt assembly / State / UI / Storage / Compatibility / Other
- **Environment:** SillyTavern version, device/browser, and relevant configuration
- **Scenario / fixture:** Scenario and chat conditions needed to reproduce
- **Steps to reproduce:**
  1. ...
- **Expected behaviour:** ...
- **Actual behaviour:** ...
- **Evidence:** Screenshots, logs, prompt excerpts, or relevant /fl-inspect output
- **Frequency:** Always / Intermittent / Once
- **Data-loss or safety impact:** None / Possible / Confirmed — explain
- **Notes / suspected cause:** Keep hypotheses separate from confirmed facts.
- **Regression test required:** Yes / No — explain
- **Resolution:** Pending
```

## Triage and handling rules

1. Record user-reported behaviour faithfully. Do not convert an unverified suspicion into a confirmed defect.
2. Assign sequential IDs (TEST-001, TEST-002, ...); never reuse an ID.
3. Keep separate issues separate unless investigation proves they share one root cause.
4. Prioritise data loss, incorrect prompt injection, hidden/future lore disclosure, and cross-chat state leakage above cosmetic issues.
5. Do not mark an issue resolved merely because a code change was made. Require a regression test where practical and a successful retest.
6. Preserve reproduction details and evidence when moving an issue to Resolved.
7. During the initial testing phase, focus on identifying and documenting defects. Avoid unrelated feature additions until the logged issues have been reviewed and the agreed fixes verified.
8. Update this file incrementally as issues are reported; do not replace earlier reports with a summary.

## Initial testing scope

Use this as a coverage guide, not as a list of assumed defects:

- Scenario import and source-data preservation.
- Lore matching, scoring, ordering, and linked-record activation.
- Hidden, date-gated, event, secret, and intimacy eligibility.
- Full-Scenario and Unlimited / Full-Match behaviour.
- Prompt contents, ordering, placement, budget, and overflow handling.
- Per-chat state isolation and chat switching.
- Group chats, swipes, rerolls, and continuations.
- /fl-inspect explanations and skipped-record diagnostics.
- Portrait/ICA integration when enabled, and runtime operation when ICA is disabled.
- Android/mobile layout, responsiveness, and performance.

---
This is a live testing log. New reports should be appended as individual issue entries, with status changes and resolution evidence maintained here.
