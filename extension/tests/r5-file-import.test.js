import test from "node:test";
import assert from "node:assert/strict";
import { readScenarioFileText, readScenarioFileBytes, selectScenarioImportFiles } from "../scenario-helpers.js";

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
  () => readScenarioFileText({}, { FileReaderImpl: false }),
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

test("import falls back to FileReader when File.text exists but rejects", async () => {
 class FakeFileReader {
  readAsText() { this.result = '{"fallback":true}'; this.onload(); }
 }
 const file = { async text() { throw new Error("WebView text reader failed"); } };
 assert.equal(await readScenarioFileText(file, { FileReaderImpl: FakeFileReader }), '{"fallback":true}');
});

test("ZIP import byte reader falls back to FileReader when arrayBuffer is unavailable", async () => {
 const { readScenarioFileBytes } = await import("../scenario-helpers.js");
 class FakeFileReader {
  readAsArrayBuffer() {
   this.result = new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer;
   this.onload();
  }
 }
 assert.deepEqual([...await readScenarioFileBytes({}, { FileReaderImpl: FakeFileReader })], [0x50, 0x4b, 0x03, 0x04]);
});

test("ZIP import byte reader falls back when arrayBuffer rejects", async () => {
 const { readScenarioFileBytes } = await import("../scenario-helpers.js");
 class FakeFileReader {
  readAsArrayBuffer() { this.result = new Uint8Array([1, 2, 3]).buffer; this.onload(); }
 }
 const file = { async arrayBuffer() { throw new Error("WebView binary reader failed"); } };
 assert.deepEqual([...await readScenarioFileBytes(file, { FileReaderImpl: FakeFileReader })], [1, 2, 3]);
});
