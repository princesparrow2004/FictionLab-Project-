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


test("scene background and start location flags accept boolean or null", () => {
    const lore = schema.$defs.fictionLabScenarioSource.properties.lorePieces.items.$ref;
    assert.equal(lore, "#/$defs/lorePiece");
    const flags = schema.$defs.lorePiece.properties;
    assert.deepEqual(flags.isSceneBackground.type, ["boolean", "null"]);
    assert.deepEqual(flags.isStartLocation.type, ["boolean", "null"]);
});


test("real FictionLab export envelope schema preserves string scenario root and all observed lore types", async () => {
    const fixture = JSON.parse(await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url), "utf8"));
    const envelope = schema.$defs.fictionLabExportEnvelope;
    assert.equal(envelope.properties.scenarioRoot.properties.scenario.type, "string");
    for (const key of Object.keys(fixture)) assert.ok(envelope.properties[key] || envelope.additionalProperties === true, key);
    assert.equal(fixture.fullLoreAndCharacters.length, 275);
    assert.equal(envelope.properties.resolvedImages.type, "array");
    assert.ok(Array.isArray(fixture.resolvedImages));
    assert.ok(fixture.resolvedImages.every(image => typeof image.label === "string" && typeof image.url === "string"));
    assert.equal(new Set(fixture.fullLoreAndCharacters.map(piece => piece.type)).size, 11);
    assert.equal(Object.keys(fixture.resolvedImages).length, 154);
    assert.equal(fixture.fullLoreAndCharacters.reduce((n, piece) => n + piece.linkedPieces.length, 0), 129);
    for (const piece of fixture.fullLoreAndCharacters) {
        assert.equal(typeof piece.id, "string");
        assert.equal(typeof piece.type, "string");
        assert.ok(Number.isInteger(piece.weight) && piece.weight >= 0);
        assert.ok(Array.isArray(piece.triggers));
        assert.ok(Array.isArray(piece.linkedPieces));
    }
});
