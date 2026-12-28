import test from "node:test";
import assert from "node:assert/strict";
import { assemblePrompt } from "../prompt-assembler.js";

test("scheduled warning is prepended only to active date-matched non-News lore", () => {
    const records = [
        { id: "scheduled", title: "Future Meeting", content: "The meeting outcome.", matchedBy: ["date"], activationSource: { type: "date" } },
        { id: "news", title: "News: City Bulletin", content: "The bulletin.", matchedBy: ["date"], activationSource: { type: "date" } },
        { id: "past", title: "Old Meeting", content: "The old outcome.", matchedBy: ["date"], activationSource: { type: "date" }, pastDated: true },
        { id: "trigger", title: "Triggered Lore", content: "Ordinary lore.", matchedBy: ["trigger"], activationSource: { type: "trigger" } }
    ];
    const concealed = { id: "concealed-date", title: "Concealed Meeting", content: "Hidden outcome.", matchedBy: ["date"], activationSource: { type: "date" } };
    const before = structuredClone({ records, concealed });
    const result = assemblePrompt({}, { activated: records, concealed: [concealed] });
    const warning = "SCHEDULED: until the story reaches its DATE/time, nothing in it has happened. Do not narrate or reveal its outcomes.";
    assert.ok(result.lore.includes(warning + "\n[Future Meeting]"));
    assert.equal((result.lore.match(/SCHEDULED:/g) || []).length, 1);
    assert.ok(result.lore.includes("[News: City Bulletin]"));
    assert.ok(result.lore.includes("[Old Meeting]"));
    assert.ok(result.lore.includes("[Triggered Lore]"));
    assert.ok(!result.lore.includes(warning + "\n[News:"));
    assert.ok(!result.lore.includes(warning + "\n[Old Meeting]"));
    assert.ok(!result.lore.includes(warning + "\n[Triggered Lore]"));
    assert.ok(result.concealedLore.startsWith("NOT YET HAPPENED / SECRET. For consistency only. Characters do not know this. Never state or confirm it."));
    assert.ok(!result.concealedLore.includes("SCHEDULED:"));
    assert.deepEqual({ records, concealed }, before, "prompt assembly must not mutate evaluation records");
});
