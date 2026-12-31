import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolvePlaythroughIdentity } from "../playthrough-store.js";
import { resolveScenarioImportIdentity } from "../index.js";

const INDEX_URL = new URL("../index.js", import.meta.url);

test("index.js loadFiles identity preflight resolves the imported playthrough identity at runtime", async () => {
    const source = await readFile(INDEX_URL, "utf8");
    assert.match(source, /import\s*\{[^}]*\bresolvePlaythroughIdentity\b[^}]*\}\s*from\s*["']\.\/playthrough-store\.js["']/s,
        "index.js must bind resolvePlaythroughIdentity from its defining module");

    // Assert the production loadFiles path calls the same testable seam. This
    // prevents the integration test from passing while the handler bypasses it.
    const loadFilesStart = source.indexOf("const loadFiles = async files =>");
    const loadFilesEnd = source.indexOf("\n    };", loadFilesStart);
    assert.ok(loadFilesStart >= 0 && loadFilesEnd > loadFilesStart, "loadFiles implementation must exist");
    const loadFilesSource = source.slice(loadFilesStart, loadFilesEnd);
    assert.match(loadFilesSource, /resolveScenarioImportIdentity\(importContext0\)/);
    assert.match(loadFilesSource, /resolveScenarioImportIdentity\(current\)/);
    assert.match(loadFilesSource, /resolveScenarioImportIdentity\(importContext\)/);

    const context = {
        chatId: "load-files-integration-chat",
        characterId: "character-1",
        characters: { "character-1": { avatar: "load-files-integration.webp" } }
    };
    const expected = resolvePlaythroughIdentity(context);
    assert.equal(expected.valid, true);
    assert.deepEqual(resolveScenarioImportIdentity(context), expected);
    assert.equal(resolveScenarioImportIdentity({}).valid, false);
});
