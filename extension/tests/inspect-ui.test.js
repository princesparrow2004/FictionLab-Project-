import test from "node:test";
import assert from "node:assert/strict";
import { formatBudgetUsage, escapeInspectHtml, showInspectPopup } from "../inspect-ui.js";

test("zero budget cap displays as unlimited and includes character and approximate token counts", () => {
    assert.equal(formatBudgetUsage({ used: 150, cap: 0, unit: "characters", usedCharacters: 150, approximateTokens: 38 }),
        "150 / unlimited (0) characters · 150 characters · ~38 tokens");
});

test("inspect popup uses SillyTavern text popup API with escaped HTML and returns plain report", () => {
    const calls = [];
    const context = { POPUP_TYPE: { TEXT: "text" }, callGenericPopup(...args) { calls.push(args); } };
    const report = "FIRED | <entry> & details";
    assert.equal(showInspectPopup(context, report), report);
    assert.deepEqual(calls, [[
        '<pre style="white-space: pre-wrap; text-align: left; max-height: 70vh; overflow-y: auto; overflow-wrap: anywhere; margin: 0;">' + escapeInspectHtml(report) + '</pre>',
        "text", "", { wide: true, large: true, leftAlign: true, allowVerticalScrolling: true }
    ]]);
    assert.match(calls[0][0], /FIRED \| &lt;entry&gt; &amp; details/);
});

test("inspect popup rejects contexts without the SillyTavern 1.20.1 popup API", () => {
    assert.throws(() => showInspectPopup({}, "report"), /text popup API is unavailable/);
});
