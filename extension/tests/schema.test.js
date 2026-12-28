import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const schema = JSON.parse(await readFile(new URL("../../schema/canonical-package.schema.json", import.meta.url), "utf8"));
const pathPattern = new RegExp(schema.$defs.fileRecord.properties.path.pattern);

test("package path pattern accepts Unicode and spaces", () => {
    assert.equal(pathPattern.test("assets/Portraits/Élodie March.webp"), true);
    assert.equal(pathPattern.test("assets/characters/name.webp"), true);
});

test("package path pattern rejects absolute paths and traversal", () => {
    assert.equal(pathPattern.test("/etc/passwd"), false);
    assert.equal(pathPattern.test("assets/../secret.txt"), false);
    assert.equal(pathPattern.test("assets\\..\\secret.txt"), false);
});
