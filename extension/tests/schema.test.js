import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const schema = JSON.parse(await readFile(new URL("../../schema/canonical-package.schema.json", import.meta.url), "utf8"));
const pathPattern = new RegExp(schema.$defs.fileRecord.properties.path.pattern);

function schemaIssues(definition, value, path = "$", root = schema) {
    if (definition.$ref) {
        const target = definition.$ref.slice(2).split("/").reduce((node, key) => node[key], root);
        return schemaIssues(target, value, path, root);
    }
    if (definition.anyOf && !definition.anyOf.some(branch => schemaIssues(branch, value, path, root).length === 0)) return [path + " does not match any allowed schema"];
    if (definition.const !== undefined && value !== definition.const) return [path + " does not match const"];
    if (definition.enum && !definition.enum.includes(value)) return [path + " is outside enum"];
    if (definition.type) {
        const types = Array.isArray(definition.type) ? definition.type : [definition.type];
        const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
        if (!types.includes(actual) && !(actual === "integer" && types.includes("number"))) return [path + " has type " + actual + ", expected " + types.join("|")];
    }
    const issues = [];
    if (typeof value === "string") {
        if (definition.minLength && value.length < definition.minLength) issues.push(path + " is too short");
        if (definition.pattern && !new RegExp(definition.pattern).test(value)) issues.push(path + " does not match pattern");
        if (definition.format === "date-time" && !Number.isFinite(Date.parse(value))) issues.push(path + " is not date-time");
        if ((definition.format === "uri" || definition.format === "uri-reference") && value) {
            try { new URL(value, "https://fictionlab.ai/"); } catch { issues.push(path + " is not a URI reference"); }
        }
    }
    if (typeof value === "number" && definition.minimum !== undefined && value < definition.minimum) issues.push(path + " is below minimum");
    if (Array.isArray(value) && definition.items) value.forEach((item, i) => issues.push(...schemaIssues(definition.items, item, path + "[" + i + "]", root)));
    if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const required of definition.required || []) if (!Object.hasOwn(value, required)) issues.push(path + " is missing " + required);
        for (const [key, child] of Object.entries(value)) {
            const childSchema = definition.properties?.[key] ?? (definition.additionalProperties && typeof definition.additionalProperties === "object" ? definition.additionalProperties : null);
            if (childSchema) issues.push(...schemaIssues(childSchema, child, path + "." + key, root));
        }
    }
    return issues;
}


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
    assert.deepEqual(schemaIssues(envelope, fixture), [], "outer FictionLab export must satisfy its schema");
    assert.deepEqual(schemaIssues(schema.$defs.fictionLabScenarioSource, fixture.apiPackets[1].data), [], "selected scenario packet must satisfy its source schema");
    for (const piece of fixture.fullLoreAndCharacters) {
        assert.equal(typeof piece.id, "string");
        assert.equal(typeof piece.type, "string");
        assert.ok(Number.isInteger(piece.weight) && piece.weight >= 0);
        assert.ok(Array.isArray(piece.triggers));
        assert.ok(Array.isArray(piece.linkedPieces));
    }
});
