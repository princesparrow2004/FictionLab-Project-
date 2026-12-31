import test from "node:test";
import assert from "node:assert/strict";
import { readScenarioFileText, selectScenarioImportFiles } from "../scenario-helpers.js";

test("import reads files with the modern File.text API", async () => {
 const file = { async text() { return '{"lorePieces":[]}'; } };
 assert.equal(await readScenarioFileText(file), '{"lorePieces":[]}');
});

test("import falls back to FileReader when File.text is unavailable", async () => {
 class FakeFileReader {
  readAsText(file) { this.result = file.payload; this.onload(); }
 }
 const file = { payload: '{"lorePieces":[{"id":"a"}]}' };
 assert.equal(await readScenarioFileText(file, { FileReaderImpl: FakeFileReader }), file.payload);
});

test("import reports a clear error when neither browser file reader exists", async () => {
 await assert.rejects(
  () => readScenarioFileText({}, { FileReaderImpl: null }),
  /File\.text\(\) and FileReader are unavailable/
 );
});

test("file selection recognizes a standalone JSON export and package source", () => {
 const standalone = { name: "scenario-export.json" };
 assert.equal(selectScenarioImportFiles([standalone]).sourceFile, standalone);
 const packageSource = { name: "source.json", webkitRelativePath: "package/raw/source.json" };
 const manifest = { name: "manifest.json", webkitRelativePath: "package/manifest.json" };
 const selected = selectScenarioImportFiles([packageSource, manifest]);
 assert.equal(selected.sourceFile, packageSource);
 assert.equal(selected.manifestFile, manifest);
 assert.equal(selected.isPackageFolder, true);
});
