import test from "node:test";
import { deflateRawSync } from "node:zlib";

function createMemoryPlaythroughStateStore() {
    let record = null;
    return {
        async read() { return record ? { status: "valid", record: structuredClone(record) } : { status: "missing", record: null }; },
        async write(identity, proposal) {
            record = { ...identity, schemaVersion: 1, blueprintId: proposal.blueprintId,
                revision: (record?.revision || 0) + 1,
                generation: proposal.incrementGeneration ? (record?.generation || 0) + 1 : (record?.generation || 0),
                state: structuredClone(proposal.state), rawRecovery: structuredClone(proposal.rawRecovery || []),
                updatedAt: "2026-12-29T00:00:00.000Z" };
            return structuredClone(record);
        }
    };
}
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseDateTrigger, extractStoryDate, extractAutoHeaderStoryDate, evaluateScenario, createInitialState, isDateLikeTrigger } from "../lore-engine.js";
import { createBlueprintStorage, bindScenarioBlueprint, resolveScenarioBlueprint, validateCanonicalPackage, sha256Hex, buildNormalizedSearchIndex, loadOrRebuildNormalizedSearchIndex, migrateChatState, bindScenarioBlueprintAtomically, createScenarioBackup, restoreScenarioBackup, detachScenarioFromChat, getVisibleBlueprintRecords, FICTIONLAB_RECORD_TYPES, unwrapScenarioExport } from "../runtime-contract.js";
import { assemblePrompt } from "../prompt-assembler.js";
import { selectScenarioImportFiles, extractCanonicalZip, findScenarioCharacter, findScenarioCharacterAfterUnshallow, getStableCharacterAvatar, getUniqueScenarioAvatarFilename, startScenarioChatWithSource, resolveScenarioCoverUrl, setScenarioCoverForCharacter, fetchScenarioImageBlob, detectScenarioImageExtension, refreshScenarioAvatarImages, mergeDateExtractorConfig, readFictionLabSettings, writeFictionLabSettings, updateHostCharacterCardFromScenario } from "../scenario-helpers.js";

test("date triggers tolerate surrounding punctuation without changing raw trigger", () => {
    for (const trigger of [" Jul 1913,", "(Jul 1913)", "[Jul 1913].", " : 3 Sep 1912, "]) {
        assert.ok(parseDateTrigger(trigger), trigger);
    }
    const raw = " Jul 1913,";
    const result = evaluateScenario({ lorePieces: [{ id: "dated", triggers: [raw] }] }, "", {
        ...createInitialState("chat"), currentStoryDate: "1913-07-12"
    });
    assert.equal(result.activated[0]?.triggers[0], raw);
});

test("month-plus-ordinal without a year is not treated as a malformed date trigger", () => {
    assert.equal(isDateLikeTrigger("May 1st"), false);
    const result = evaluateScenario({ lorePieces: [{ id: "ordinal-text", triggers: ["May 1st"], pinned: true }] }, "",
        { ...createInitialState("ordinal-date"), currentStoryDate: "1912-09-02" });
    assert.deepEqual(result.activated.map(piece => piece.id), ["ordinal-text"]);
    assert.doesNotMatch(result.trace[0].reason, /malformed date-like trigger/i);
});

test("malformed date-like triggers are blocked and traced while date gating is active", () => {
    const result = evaluateScenario({ lorePieces: [
        { id: "bad-month-year", triggers: ["Sep 1912 extra"], pinned: true },
        { id: "bad-day", triggers: ["31 Sep 1912"], pinned: true }
    ] }, "", { ...createInitialState("chat"), currentStoryDate: "1912-09-02" });
    assert.deepEqual(result.activated, []);
    assert.match(result.trace[0].reason, /malformed date-like trigger/i);
    assert.match(result.trace[1].reason, /malformed date-like trigger/i);
});

test("date extractor sends captured human date through shared trigger parser", () => {
    assert.equal(extractStoryDate("Header: 3 Sep 1912", {
        pattern: "Header: (3 Sep 1912)"
    }), "1912-09-03");
    assert.equal(extractStoryDate("Header: Jul 1913,", {
        pattern: "Header: (Jul 1913,)"
    }), "1913-07-01");
});

test("blueprint storage deduplicates by scenario ID and content hash, metadata stores only ref", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "chat-a", characterId: 7, chatMetadata: {}, saveMetadata() {} };
    const source = { id: "scenario-a", displayName: "Scenario A", lorePieces: [{ id: "one", content: "x".repeat(1000) }] };
    const first = await bindScenarioBlueprint(context, source, storage);
    const second = await bindScenarioBlueprint(context, structuredClone(source), storage);
    assert.deepEqual(first, second);
    assert.deepEqual(Object.keys(context.chatMetadata.functionlabScenarioBinding).sort(), ["blueprintId", "characterAvatar", "characterId", "chatId", "contentHash"]);
    assert.equal(JSON.stringify(context.chatMetadata).includes(source.lorePieces[0].content), false);
    assert.equal((await resolveScenarioBlueprint(context, storage)).source.lorePieces[0].id, "one");
});

test("missing blueprint reference returns explicit re-import status and never a null-success fallback", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "chat-b", chatMetadata: {
        functionlabScenarioBinding: { chatId: "chat-b", characterId: null, blueprintId: "scenario-a", contentHash: "missing" }
    } };
    const resolved = await resolveScenarioBlueprint(context, storage);
    assert.equal(resolved.source, null);
    assert.match(resolved.error, /re-import this scenario/i);
});

test("blueprint storage failures surface an actionable error", async () => {
    const storage = createBlueprintStorage({ adapter: {
        async setItem() { throw new Error("quota exceeded"); },
        async getItem() { return null; }
    } });
    const context = { chatId: "chat-c", chatMetadata: {}, saveMetadata() {} };
    await assert.rejects(() => bindScenarioBlueprint(context, {
        id: "scenario-c", lorePieces: []
    }, storage), /Failed to save scenario blueprint.*quota exceeded/i);
});

test("root manifest installer paths exist and metadata matches extension manifest", async () => {
    const root = JSON.parse(await readFile(new URL("../../manifest.json", import.meta.url), "utf8"));
    const extension = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
    assert.equal(root.js, "extension/index.js");
    assert.equal(root.css, "extension/style.css");
    assert.equal(root.display_name, extension.display_name);
    assert.equal(root.version, extension.version);
    assert.equal(root.generate_interceptor, extension.generate_interceptor);
    await readFile(new URL("../../" + root.js, import.meta.url));
    await readFile(new URL("../../" + root.css, import.meta.url));
});

test("FictionLab drawer mounts in SillyTavern settings before storage loading and exposes load errors", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const style = await readFile(new URL("../style.css", import.meta.url), "utf8");
    const mountStart = source.indexOf("function mountDrawer()");
    const mountEnd = source.indexOf("function registerInspectCommand", mountStart);
    const mountCode = source.slice(mountStart, mountEnd);
    const startupCode = source.slice(source.indexOf("jQuery(async () =>"));
    assert.match(mountCode, /document\.querySelector\("#extensions_settings2"\)\s*\|\|\s*document\.querySelector\("#extensions_settings"\)/);
    assert.match(mountCode, /className\s*=\s*"inline-drawer"/);
    assert.match(mountCode, /inline-drawer-toggle inline-drawer-header/);
    assert.match(mountCode, /inline-drawer-content/);
    assert.match(mountCode, /mountPoint\.appendChild\(drawer\)/);
    assert.match(mountCode, /Scenario (?:load|import) failed:/);
    assert.match(mountCode, /setAttribute\("role", "alert"\)/);
    assert.ok(startupCode.indexOf("mountDrawer();") < startupCode.indexOf("resolveScenarioBlueprint(context, getBlueprintStorage())"));
    assert.match(startupCode, /catch \(error\)[\s\S]*Scenario load failed:/);
    assert.doesNotMatch(style, /position:\s*fixed/);
});


test("raw FictionLab browser export wrappers unwrap apiPackets data without changing source records", async () => {
    const { unwrapScenarioExport } = await import("../runtime-contract.js");
    const scenario = { id: "wrapped-1", displayName: "Wrapped Scenario", customGreeting: "Begin.", lorePieces: [{ id: "c1", type: "character" }] };
    const wrapped = { apiPackets: [{ url: "/api/scenario", data: { data: scenario } }] };
    assert.equal(unwrapScenarioExport(wrapped), scenario);
    assert.deepEqual(unwrapScenarioExport(JSON.stringify(wrapped)), scenario);
    assert.equal(unwrapScenarioExport({ unrelated: true }), null);
});

test("scenario import selection handles canonical packages and wrapped browser exports", async () => {
    const sourceFile = { name: "source.json", webkitRelativePath: "bundle/raw/source.json" };
    const manifestFile = { name: "manifest.json", webkitRelativePath: "bundle/manifest.json" };
    const selected = selectScenarioImportFiles([manifestFile, sourceFile]);
    assert.equal(selected.sourceFile, sourceFile);
    assert.equal(selected.manifestFile, manifestFile);
    assert.equal(selected.isPackageFolder, true);
    const arbitrary = { name: "scenario-export-2026.json" };
    assert.equal(selectScenarioImportFiles([arbitrary]).sourceFile, arbitrary);
    const { unwrapScenarioExport } = await import("../runtime-contract.js");
    const scenario = { id: "wrapped-behavior", lorePieces: [{ id: "entry" }] };
    assert.equal(unwrapScenarioExport({ apiPackets: [{ data: { data: scenario } }] }), scenario);
});

test("mobile scenario drawer exposes import, scenario card, start action and collapsed advanced controls", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const style = await readFile(new URL("../style.css", import.meta.url), "utf8");
    assert.match(source, /Import Scenario JSON \/ Package/);
    assert.match(source, /fl-import-json-button/);
    assert.match(source, /fl-runtime-source.*accept="application\/json/);
    assert.match(source, /fl-runtime-folder.*webkitdirectory/);
    assert.match(source, /unwrapScenarioExport\(parsed\)/);
    assert.match(source, /Start New Scenario Chat/);
    assert.match(source, /customGreeting/);
    assert.match(source, /Advanced &amp; Debug Overrides/);
    assert.match(source, /<details class="fl-advanced">/);
    assert.match(style, /\.menu_button[\s\S]*width: 100%/);
    assert.match(style, /\.fl-scenario-card/);
});

test("shallow character records are unshallowed before duplicate scenario matching", async () => {
    const characters = [{ avatar: "host.png", shallow: true }];
    const context = { characters, async unshallowCharacter(index) {
        characters[index] = { ...characters[index], shallow: false, data: { extensions: { fictionlab: { scenarioId: "scenario-a" } } } };
    } };
    assert.equal(await findScenarioCharacterAfterUnshallow(context, "scenario-a"), 0);
    assert.equal(findScenarioCharacter(context.characters, "scenario-a"), 0, "re-import reuses existing Host Character Card");
});
test("scenario binding resolves by stable avatar after character indexes shift", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "stable-chat", characterId: 0, characters: [{ avatar: "host-card.png" }], chatMetadata: {}, saveMetadata() {} };
    const source = { id: "stable-scenario", lorePieces: [] };
    await bindScenarioBlueprint(context, source, storage, { characterAvatar: "host-card.png" });
    context.characters = [{ avatar: "inserted-card.png" }, { avatar: "host-card.png" }];
    context.characterId = 1;
    assert.equal((await resolveScenarioBlueprint(context, storage)).source.id, "stable-scenario");
});
test("stable avatar binding survives insertion of another character", () => {
    const reordered = [{ avatar: "new-card.png" }, { avatar: "fictionlab-scenario.png" }];
    assert.equal(getStableCharacterAvatar(reordered[1]), "fictionlab-scenario.png");
});
test("scanGreetingForTriggers defaults off and persists only when explicitly enabled", () => {
    const root = {};
    assert.equal(readFictionLabSettings(root).scanGreetingForTriggers, false);
    writeFictionLabSettings(root, { mode: "full-match", cap: 0, capUnit: "characters", scanDepth: 12, scanGreetingForTriggers: true });
    assert.equal(readFictionLabSettings(root).scanGreetingForTriggers, true);
    writeFictionLabSettings(root, { mode: "full-match", cap: 0, capUnit: "characters", scanDepth: 12 });
    assert.equal(readFictionLabSettings(root).scanGreetingForTriggers, false);
});

test("pinned budget usage follows token units and includes static prompt sections", () => {
    const source = { customInstructions: "custom", backStory: "story", lorePieces: [] };
    const result = assemblePrompt(source, { activated: [
        { id: "pinned", title: "Pinned", content: "always", pinned: true },
        { id: "normal", title: "Normal", content: "maybe" }
    ] }, { cap: 1, capUnit: "tokens" });
    const pinnedOnlyCharacters = "custom".length + "story".length + "[Pinned]\\nalways".length + 4;
    assert.equal(result.budget.unit, "tokens");
    assert.equal(result.budget.pinnedUsed, Math.ceil(pinnedOnlyCharacters / 4));
    assert.equal(result.budget.pinnedExceedsCap, true);
});

test("zero prompt budget remains unlimited beyond 32k characters", () => {
    const content = "x".repeat(40000);
    const result = assemblePrompt({ lorePieces: [] }, { activated: [{ id: "large", title: "Large", content }] }, { cap: 0 });
    assert.equal(result.omittedIds.length, 0);
    assert.equal(result.budget.cap, 0);
    assert.equal(result.budget.usedCharacters, content.length + "[Large]\n".length);
    assert.ok(result.lore.length > 32000);
});

test("fl-inspect command uses the SillyTavern context text popup and returns the report without chat APIs", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const commandStart = source.indexOf('name: "fl-inspect"');
    const commandEnd = source.indexOf('returns: "FictionLab lore activation trace"', commandStart);
    const command = source.slice(commandStart, commandEnd);
    assert.match(command, /showInspectPopup\(getContext\(\), report\)/);
    assert.match(command, /return report/);
    assert.doesNotMatch(command, /sendSystemMessage/);
    const popupHelper = await readFile(new URL("../inspect-ui.js", import.meta.url), "utf8");
    assert.match(popupHelper, /context\?\.callGenericPopup/);
    assert.match(popupHelper, /context\?\.POPUP_TYPE\?\.TEXT/);
});

test("extension settings round-trip mode, cap, cap unit, and adapter configuration", () => {
    const root = {};
    writeFictionLabSettings(root, { mode: "full-scenario", cap: 4200, capUnit: "tokens", scanDepth: 30, adapters: { scenario: { scanDepth: 40 } } });
    const loaded = readFictionLabSettings(structuredClone(root));
    assert.equal(loaded.mode, "full-scenario");
    assert.equal(loaded.cap, 4200);
    assert.equal(loaded.capUnit, "tokens");
    assert.deepEqual(loaded.adapters.scenario, { scanDepth: 40 });
});

test("startScenarioChat keeps its captured blueprint across awaited CHAT_CHANGED during character selection", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const source = { id: "chat-switch-source", lorePieces: [{ id: "opening" }] };
    let currentBlueprint = source;
    const chatChangedHandlers = [];
    const context = { chatId: "new-chat", characterId: 0, characters: [{ avatar: "fictionlab-chat-switch-source.png" }], chat: [], chatMetadata: {}, saveMetadata() {} };
    context.eventSource = { on: (event, handler) => { if (event === "CHAT_CHANGED") chatChangedHandlers.push(handler); } };
    context.eventSource.on("CHAT_CHANGED", async () => { currentBlueprint = null; });
    context.selectCharacterById = async () => {
        // SillyTavern waits for the registered CHAT_CHANGED listeners before resolving selection.
        await Promise.all(chatChangedHandlers.map(handler => handler()));
    };
    const result = await startScenarioChatWithSource(source, {
        getContext: () => context,
        findCharacter: async () => 0,
        createCharacter: async () => { throw new Error("must reuse card"); },
        writeCharacterBinding: async () => {},
        selectCharacter: async (ctx, id) => await ctx.selectCharacterById(id),
        startNewChat: async () => {},
        bindBlueprint: bindScenarioBlueprint,
        persistState: async () => {},
        getStorage: () => storage,
        getStableAvatar: getStableCharacterAvatar,
        getChatKey: ctx => String(ctx.chatId)
    });
    assert.equal(currentBlueprint, null, "the event really cleared the ambient blueprint");
    assert.equal(result.chatKey, "new-chat");
    assert.equal((await resolveScenarioBlueprint(context, storage)).source.id, source.id, "the captured source is rebound after the awaited switch");
});

test("new Host Character Card filename never overwrites an avatar owned by another card", () => {
    const characters = [
        { avatar: "fictionlab-scenario-x.png", data: { extensions: { fictionlab: { scenarioId: "different-scenario" } } } },
        { avatar: "fictionlab-scenario-x-2.png" }
    ];
    assert.equal(getUniqueScenarioAvatarFilename(characters, "scenario-x"), "fictionlab-scenario-x-3");
});

test("legacy chat binding survives a shifted character index and migrates to avatar binding", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const source = { id: "legacy-shift", lorePieces: [] };
    const context = { chatId: "legacy-chat", characterId: 1, characters: [{ avatar: "new-card.png" }, { avatar: "original-card.png" }], chatMetadata: {
        functionlabScenarioBinding: { chatId: "legacy-chat", characterId: 0, characterAvatar: null, blueprintId: source.id }
    }, saveMetadata() { this.saved = true; } };
    // Store the referenced blueprint under the same scenario/hash via normal binding,
    // then restore the legacy shape that predates characterAvatar.
    await bindScenarioBlueprint(context, source, storage);
    context.chatMetadata.functionlabScenarioBinding.characterId = 0;
    context.chatMetadata.functionlabScenarioBinding.characterAvatar = null;
    const resolved = await resolveScenarioBlueprint(context, storage);
    assert.equal(resolved.source.id, source.id);
    assert.equal(context.chatMetadata.functionlabScenarioBinding.characterAvatar, "original-card.png");
    assert.equal(context.saved, true);
});

test("scenario cover URL resolves relative, leading-slash, and absolute references", () => {
    const source = path => ({ mainImage: path });
    assert.equal(resolveScenarioCoverUrl(source("covers/hero.webp")), "https://fictionlab.ai/image-cdn/covers/hero.webp");
    assert.equal(resolveScenarioCoverUrl(source("/covers/hero.webp")), "https://fictionlab.ai/image-cdn/covers/hero.webp");
    assert.equal(resolveScenarioCoverUrl(source("https://cdn.example/hero.webp")), "https://cdn.example/hero.webp");
    assert.equal(resolveScenarioCoverUrl(source("http://cdn.example/hero.webp")), "http://cdn.example/hero.webp");
    assert.equal(resolveScenarioCoverUrl(source("data:image/png;base64,abc")), "data:image/png;base64,abc");
    assert.equal(resolveScenarioCoverUrl(source("blob:https://fictionlab.ai/asset-id")), "blob:https://fictionlab.ai/asset-id");
});

test("manual cover upload targets only matching scenario card, confirms replacement, and refreshes avatar", async () => {
    const context = { characters: [
        { name: "Wrong card", avatar: "wrong.png", shallow: true },
        { name: "Scenario card", avatar: "scenario.png", data: { extensions: { fictionlab: { scenarioId: "cover-scenario" } } } }
    ] };
    const calls = [];
    const result = await setScenarioCoverForCharacter({ id: "cover-scenario", mainImage: "/covers/main.webp" }, {
        getContext: () => context,
        unshallowCharacter: async (_ctx, index) => { calls.push(["unshallow", index]); context.characters[index].shallow = false; },
        findCharacterByScenarioId: async (ctx, id) => findScenarioCharacter(ctx.characters, id),
        confirmReplace: async character => { calls.push(["confirm", character.avatar]); return true; },
        fetchImage: async url => { calls.push(["fetch", url]); return new Blob(["image"], { type: "image/webp" }); },
        getRequestHeaders: () => ({ "X-CSRF": "token" }),
        uploadAvatar: async args => { calls.push(["upload", args.character.avatar, args.headers]); },
        refreshAvatar: async args => { calls.push(["refresh", args.character.avatar]); },
        showStatus: message => calls.push(["status", message])
    });
    assert.equal(result.ok, true);
    assert.deepEqual(calls.find(x => x[0] === "confirm"), ["confirm", "scenario.png"]);
    assert.deepEqual(calls.find(x => x[0] === "upload"), ["upload", "scenario.png", { "X-CSRF": "token" }]);
    assert.deepEqual(calls.find(x => x[0] === "refresh"), ["refresh", "scenario.png"]);
    assert.equal(calls.some(x => x[0] === "upload" && x[1] === "wrong.png"), false);
});

test("cover CORS failure gives a visible manual-save URL fallback", async () => {
    const messages = [];
    const context = { characters: [{ name: "Target", avatar: "target.png", data: { extensions: { fictionlab: { scenarioId: "cors-scenario" } } } }] };
    const result = await setScenarioCoverForCharacter({ id: "cors-scenario", mainImage: "images/cover.webp" }, {
        getContext: () => context,
        findCharacterByScenarioId: async ctx => findScenarioCharacter(ctx.characters, "cors-scenario"),
        confirmReplace: async () => true,
        fetchImage: async () => { throw new TypeError("Failed to fetch"); },
        getRequestHeaders: () => ({}),
        uploadAvatar: async () => assert.fail("must not upload after CORS failure"),
        refreshAvatar: async () => assert.fail("must not refresh after CORS failure"),
        showStatus: message => messages.push(message)
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "cover-fetch-or-upload-failed");
    assert.equal(result.url, "https://fictionlab.ai/image-cdn/images/cover.webp");
    assert.match(messages[0], /browser CORS/i);
    assert.match(messages[0], /https:\/\/fictionlab\.ai\/image-cdn\/images\/cover\.webp/);
});

test("cover action aborts clearly when no Host Character Card matches the scenario ID", async () => {
    const messages = [];
    const result = await setScenarioCoverForCharacter({ id: "missing-card", mainImage: "cover.webp" }, {
        getContext: () => ({ characters: [{ avatar: "selected-but-unrelated.png" }] }),
        findCharacterByScenarioId: async () => -1,
        confirmReplace: async () => assert.fail("must not ask to replace unrelated card"),
        fetchImage: async () => assert.fail("must not fetch for unrelated card"),
        getRequestHeaders: () => ({}), uploadAvatar: async () => {}, refreshAvatar: async () => {},
        showStatus: message => messages.push(message)
    });
    assert.equal(result.reason, "character-not-found");
    assert.match(messages[0], /No Host Character Card matches this scenario ID/);
});


test('real avatar refresh reloads SillyTavern thumbnail and full image URLs while preserving query parameters', async () => {
 const calls=[];
 const images=[
  {src:'/thumbnail?type=avatar&file=fictionlab-demo.png',getAttribute(){return this.src;},setAttribute(_k,v){this.src=v;}},
  {src:'/characters/fictionlab-demo.png',getAttribute(){return this.src;},setAttribute(_k,v){this.src=v;}},
  {src:'/thumbnail?type=avatar&file=other.png',getAttribute(){return this.src;},setAttribute(_k,v){this.src=v;}}
 ];
 const context={getThumbnailUrl:(type,file)=>'/thumbnail?type='+type+'&file='+encodeURIComponent(file)};
 const result=await refreshScenarioAvatarImages({context,character:{avatar:'fictionlab-demo.png'},document:{querySelectorAll:()=>images},fetchImpl:async(url,options)=>{calls.push([url,options.cache]);return {ok:true};},cacheBust:123});
 assert.deepEqual(calls,[['/thumbnail?type=avatar&file=fictionlab-demo.png','reload'],['/characters/fictionlab-demo.png','reload']]);
  assert.ok(images[0].src.includes('type=avatar')); assert.ok(images[0].src.includes('file=fictionlab-demo.png')); assert.match(images[0].src,/flcb=123/);
  assert.ok(images[1].src.includes('/characters/fictionlab-demo.png')); assert.match(images[1].src,/flcb=123/);
 assert.equal(images[2].src,'/thumbnail?type=avatar&file=other.png');
  assert.ok(result.thumbnailUrl.includes('type=avatar')); assert.ok(result.thumbnailUrl.includes('file=fictionlab-demo.png'));
});


function fakeImageBytes(ext="png") {
 if(ext==="png")return new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4]);
 if(ext==="webp")return new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);
 if(ext==="jpg")return new Uint8Array([0xff,0xd8,0xff,1]);
 return new Uint8Array([0x47,0x49,0x46,0x38,0x39,0x61]);
}
test("scenario image signature detection accepts real PNG, WebP, JPEG and GIF bytes only",()=>{
 for(const ext of ["png","webp","jpg","gif"])assert.equal(detectScenarioImageExtension(fakeImageBytes(ext)),ext);
 for(const bytes of [new Uint8Array(),new TextEncoder().encode("<html>not an image</html>"),new TextEncoder().encode("image/png")])assert.equal(detectScenarioImageExtension(bytes),"");
});
test("shared scenario image downloader tries direct, ST proxy, then wsrv in order",async()=>{
 const calls=[];
 const blob=await fetchScenarioImageBlob("https://cdn.example/path/cover.png?x=1",{context:{power_user:{proxy_enabled:true}},timeoutMs:10000,fetchImpl:async(url,options)=>{
  calls.push({url,signal:!!options.signal});
  if(calls.length<3)return {ok:false,status:403};
  return {ok:true,arrayBuffer:async()=>fakeImageBytes("webp").buffer};
 }});
 assert.deepEqual(calls.map(x=>x.url),[
  "https://cdn.example/path/cover.png?x=1",
  "/proxy/"+encodeURIComponent("https://cdn.example/path/cover.png?x=1"),
  "https://wsrv.nl/?url="+encodeURIComponent("cdn.example/path/cover.png?x=1")+"&output=webp&q=85"
 ]);
 assert.ok(calls.every(x=>x.signal));
 assert.equal(blob.type,"image/webp");
});
test("shared scenario image downloader continues from a 404 ST proxy to wsrv",async()=>{
 const calls=[];
 const blob=await fetchScenarioImageBlob("https://cdn.example/cover.png",{fetchImpl:async url=>{
  calls.push(url);
  if(calls.length===1)return {ok:false,status:403};
  if(calls.length===2)return {ok:false,status:404};
  return {ok:true,arrayBuffer:async()=>fakeImageBytes("png").buffer};
 }});
 assert.deepEqual(calls,["https://cdn.example/cover.png","/proxy/"+encodeURIComponent("https://cdn.example/cover.png"),"https://wsrv.nl/?url=cdn.example%2Fcover.png&output=webp&q=85"]);
 assert.equal(blob.type,"image/png");
});
test("shared scenario image downloader rejects HTML even when response status is successful",async()=>{
 const calls=[];
 await assert.rejects(fetchScenarioImageBlob("https://cdn.example/cover.png",{fetchImpl:async url=>{
  calls.push(url);
  return {ok:true,arrayBuffer:async()=>new TextEncoder().encode("<html>blocked</html>").buffer};
 }}),/All scenario image download methods failed/);
 assert.equal(calls.length,3);
});
test("each scenario image download attempt receives its own 10-second abort timeout",async()=>{
 const signals=[];
 await fetchScenarioImageBlob("https://cdn.example/cover.png",{fetchImpl:async(_url,options)=>{
  signals.push(options.signal);
  return {ok:true,arrayBuffer:async()=>fakeImageBytes("png").buffer};
 }});
 assert.equal(signals.length,1);
 assert.ok(signals[0] instanceof AbortSignal);
});


test("real FictionLab export retains exact raw wrapper while selecting only the scenario packet", async () => {
    const rawText = await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json", import.meta.url), "utf8");
    const payload = JSON.parse(rawText);
    assert.equal(typeof payload.scenarioRoot.scenario, "string");
    const { unwrapScenarioExport } = await import("../runtime-contract.js");
    const source = unwrapScenarioExport(payload);
    assert.equal(source.id, payload.apiPackets[1].data.id);
    assert.equal(source.lorePieces.length, 275);
    assert.equal(new Set(payload.fullLoreAndCharacters.map(piece => piece.type)).size, 11);
    assert.equal(new Set(payload.fullLoreAndCharacters.map(piece => String(piece.id))).size, 275);
    const fixtureIds = new Set(payload.fullLoreAndCharacters.map(piece => String(piece.id)));
    const fixtureLinks = payload.fullLoreAndCharacters.flatMap(piece => piece.linkedPieces || []);
    assert.equal(fixtureLinks.length, 129);
    assert.ok(fixtureLinks.every(id => fixtureIds.has(String(id))), "all 129 linkedPieces targets must resolve");
    assert.equal(source.lorePieces.reduce((n, piece) => n + (piece.linkedPieces?.length || 0), 0), 129);
    assert.notEqual(source, payload.apiPackets[0].data, "homepage packet must not become the active scenario");
    assert.equal(payload.apiPackets[0].data.lorePieces, undefined);
    assert.equal(Object.keys(payload.resolvedImages).length, 154);
    assert.equal(payload.fullLoreAndCharacters.reduce((n, piece) => n + (piece.linkedPieces?.length || 0), 0), 129);
    assert.equal(new Set(payload.fullLoreAndCharacters.map(piece => String(piece.id))).size, 275);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const context = { chatId: "raw-fixture", chatMetadata: {}, saveMetadata() {} };
    await bindScenarioBlueprint(context, source, storage, { rawSourceText: rawText });
    const binding = context.chatMetadata.functionlabScenarioBinding;
    const key = "functionlab.blueprints.v2:" + encodeURIComponent(binding.blueprintId) + ":" + binding.contentHash;
    assert.equal(binding.rawSourceHash, await sha256Hex(rawText));
    assert.equal(await storage.getItem(key + ":raw-source:" + binding.rawSourceHash), rawText);
    const active = JSON.parse(await storage.getItem(key));
    assert.equal(active.lorePieces.length, 275);
    assert.equal(active.resolvedImages, undefined);
    assert.equal(active.apiPackets, undefined);
});

test("canonical package integrity checks files, hashes, IDs, paths, and dangling links", async () => {
    const raw = JSON.stringify({ id: "canonical-test", lorePieces: [{ id: "one", type: "lore", linkedPieces: ["missing"] }] });
    const index = JSON.stringify({ lorePieces: [{ sourceId: "one" }] });
    const rawBytes = new TextEncoder().encode(raw), indexBytes = new TextEncoder().encode(index);
    const manifest = { packageSchemaVersion: "1.0.0", packageId: "test", createdAt: "2026-12-28T00:00:00Z", source: { platform: "fictionlab" },
        files: { rawSource: { path: "raw/source.json", sizeBytes: rawBytes.length, sha256: await sha256Hex(rawBytes) },
            normalizedIndex: { path: "normalized/index.json", sizeBytes: indexBytes.length, sha256: await sha256Hex(indexBytes) }, assets: [] } };
    const result = await validateCanonicalPackage(manifest, new Map([["raw/source.json", raw], ["normalized/index.json", index]]));
    assert.equal(result.valid, true);
    assert.equal(result.warnings.length, 1);
    const unsafe = structuredClone(manifest); unsafe.files.assets.push({ path: "../escape.webp", sizeBytes: 0, sha256: "0".repeat(64), role: "portrait" });
    const rejected = await validateCanonicalPackage(unsafe, new Map([["raw/source.json", raw], ["normalized/index.json", index]]));
    assert.equal(rejected.valid, false);
    assert.match(rejected.errors.join(" "), /Unsafe package path/);
});


function zipCrc32(bytes) {
 let crc=0xffffffff;
 for(const byte of bytes){crc^=byte;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return (crc^0xffffffff)>>>0;
}
function makeZip(entries,{deflate=false}={}) {
 const locals=[],centrals=[];let offset=0;
 for(const [name,value] of entries) {
  const nameBytes=new TextEncoder().encode(name),data=typeof value==="string"?new TextEncoder().encode(value):new Uint8Array(value);
  const compressed=deflate?new Uint8Array(deflateRawSync(data)):data,method=deflate?8:0,crc=zipCrc32(data);
  const local=new Uint8Array(30+nameBytes.length+compressed.length),lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x800,true);lv.setUint16(8,method,true);lv.setUint32(14,crc,true);lv.setUint32(18,compressed.length,true);lv.setUint32(22,data.length,true);lv.setUint16(26,nameBytes.length,true);local.set(nameBytes,30);local.set(compressed,30+nameBytes.length);locals.push(local);
  const central=new Uint8Array(46+nameBytes.length),cv=new DataView(central.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(10,method,true);cv.setUint32(16,crc,true);cv.setUint32(20,compressed.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,nameBytes.length,true);cv.setUint32(42,offset,true);central.set(nameBytes,46);centrals.push(central);
  offset+=local.length;
 }
 const centralSize=centrals.reduce((n,x)=>n+x.length,0),end=new Uint8Array(22),ev=new DataView(end.buffer);
 ev.setUint32(0,0x06054b50,true);ev.setUint16(8,entries.length,true);ev.setUint16(10,entries.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
 const all=new Uint8Array(offset+centralSize+22);let p=0;for(const part of [...locals,...centrals,end]){all.set(part,p);p+=part.length;}
 return all;
}
function fakeZipFile(bytes,name="fixture.zip"){return{name,arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};}
async function makeCanonicalZipEntries(prefix="") {
 const source=JSON.stringify({id:"zip-scenario",displayName:"ZIP Scenario",lorePieces:[{id:"one",type:"lore",triggers:["academy"],linkedPieces:[]} ]});
 const normalized=JSON.stringify({lorePieces:[{sourceId:"one"}]});
 const rawBytes=new TextEncoder().encode(source),indexBytes=new TextEncoder().encode(normalized);
 const manifest={packageSchemaVersion:"1.0.0",packageId:"zip-test",createdAt:"2026-12-28T00:00:00Z",source:{platform:"fictionlab"},files:{
  rawSource:{path:"raw/source.json",sizeBytes:rawBytes.length,sha256:await sha256Hex(rawBytes)},
  normalizedIndex:{path:"normalized/index.json",sizeBytes:indexBytes.length,sha256:await sha256Hex(indexBytes)},assets:[]
 }};
 return [[prefix+"manifest.json",JSON.stringify(manifest)],[prefix+"raw/source.json",rawBytes],[prefix+"normalized/index.json",indexBytes]];
}

test("ZIP extraction fallback imports stored root canonical packages without JSZip", async()=>{
 const entries=await makeCanonicalZipEntries();
 const archive=await extractCanonicalZip(fakeZipFile(makeZip(entries)),{window:{}});
 assert.ok(archive.has("manifest.json"));assert.ok(archive.has("raw/source.json"));
 const manifest=JSON.parse(new TextDecoder().decode(archive.get("manifest.json")));
 assert.equal((await validateCanonicalPackage(manifest,archive)).valid,true);
});

test("ZIP extraction supports deflate, one top-level folder, and ignores __MACOSX",async()=>{
 const entries=await makeCanonicalZipEntries("ScenarioBundle/");
 entries.push(["ScenarioBundle/__MACOSX/._manifest.json","junk"]);
 const archive=await extractCanonicalZip(fakeZipFile(makeZip(entries,{deflate:true})),{window:{}});
 assert.ok(archive.has("manifest.json"));assert.equal(archive.has("__MACOSX/._manifest.json"),false);
 const manifest=JSON.parse(new TextDecoder().decode(archive.get("manifest.json")));
 assert.equal((await validateCanonicalPackage(manifest,archive)).valid,true);
});

test("ZIP extraction rejects malformed archives, traversal, and unpacked-size bombs",async()=>{
 await assert.rejects(extractCanonicalZip(fakeZipFile(new Uint8Array([0x50,0x4b,1,2,3]))),/Malformed ZIP/);
 const malicious=makeZip([["../escape.txt","x"],...await makeCanonicalZipEntries()]);
 await assert.rejects(extractCanonicalZip(fakeZipFile(malicious),{window:{}}),/Unsafe ZIP archive path/);
 const tooLarge=makeZip([["manifest.json","x".repeat(200)]]);
 await assert.rejects(extractCanonicalZip(fakeZipFile(tooLarge),{window:{},maxUnpackedBytes:64}),/size limit/i);
});

test("rawSourceHash persists through new chat creation and Host Card binding callbacks",async()=>{
 const source={id:"hash-propagation",lorePieces:[],resolvedImages:[{label:"kept-image",url:"assets/kept.webp"}]},hash="a".repeat(64),storage=createBlueprintStorage({memoryOnly:true});
 const context={chatId:"hash-chat",characterId:0,characters:[{avatar:"hash.png"}],chat:[],chatMetadata:{},saveMetadata(){}};
 let cardOptions,bindingOptions;
 await bindScenarioBlueprint(context,source,storage);
 const result=await startScenarioChatWithSource(source,{
  rawSourceHash:hash,getContext:()=>context,findCharacter:async()=>0,createCharacter:async()=>0,
  writeCharacterBinding:async(_ctx,_id,_source,options)=>{cardOptions=options;},
  selectCharacter:async()=>{},startNewChat:async()=>{},
  bindBlueprint:async(ctx,src,store,options)=>{bindingOptions=options;await bindScenarioBlueprint(ctx,src,store,options);},
  persistState:async()=>{},getStorage:()=>storage,getStableAvatar:getStableCharacterAvatar,getChatKey:ctx=>ctx.chatId
 });
 assert.equal(cardOptions.rawSourceHash,hash);assert.equal(bindingOptions.rawSourceHash,hash);
 assert.equal(result.context.chatMetadata.functionlabScenarioBinding.rawSourceHash,hash);
 const indexKey="functionlab.blueprints.v2:"+encodeURIComponent(source.id)+":"+result.context.chatMetadata.functionlabScenarioBinding.contentHash+":normalized-index:v1";
 assert.equal(JSON.parse(await storage.getItem(indexKey)).resolvedImages[0].label,"kept-image");
});

test("chat rename does not silently migrate state and legacy bindings remain loadable",async()=>{
 const storage=createBlueprintStorage({memoryOnly:true}),source={id:"branch-hash",lorePieces:[]};
 const context={chatId:"old-name",chatMetadata:{},saveMetadata(){}};
 await bindScenarioBlueprint(context,source,storage,{rawSourceText:"{ raw export }"});
 const expected=context.chatMetadata.functionlabScenarioBinding.rawSourceHash;
 context.chatId="renamed-chat";context.chatMetadata.functionlabPlaythroughState={schemaVersion:1,chatId:"old-name"};
 assert.equal(migrateChatState(context),false);
 assert.equal(context.chatMetadata.functionlabScenarioBinding.chatId,"old-name");
 assert.equal(context.chatMetadata.functionlabPlaythroughState.chatId,"old-name");
 assert.equal(context.chatMetadata.functionlabScenarioBinding.rawSourceHash,expected);
 context.chatId="old-name";
 const contentHash = context.chatMetadata.functionlabScenarioBinding.contentHash;
 await detachScenarioFromChat(context, null, { volatileStorage: true, volatileKey: storage });
 const legacy={chatId:"legacy",chatMetadata:{functionlabScenarioBinding:{chatId:"legacy",blueprintId:source.id,contentHash}}};
 const resolved=await resolveScenarioBlueprint(legacy,storage);
 assert.equal(resolved.source.id,source.id);assert.equal("rawSourceHash" in legacy.chatMetadata.functionlabScenarioBinding,false);
});

test("Host Character Card recovery restores rawSourceHash without requiring it on older cards",async()=>{
 const storage=createBlueprintStorage({memoryOnly:true}),source={id:"card-hash",lorePieces:[]},raw="{card raw}";
 const temp={chatId:"card-chat",characterId:0,characters:[{avatar:"card.png"}],chatMetadata:{}};
 await bindScenarioBlueprint(temp,source,storage,{rawSourceText:raw});
 const binding=temp.chatMetadata.functionlabScenarioBinding;
 const context={chatId:"card-chat",characterId:0,characters:[{avatar:"card.png",data:{extensions:{fictionlab:{blueprintId:source.id,contentHash:binding.contentHash,rawSourceHash:binding.rawSourceHash}}}}],chatMetadata:{}};
 const resolved=await resolveScenarioBlueprint(context,storage);
 assert.equal(resolved.source.id,source.id);
 assert.equal(context.chatMetadata.functionlabScenarioBinding.rawSourceHash,binding.rawSourceHash);
});

test("normalized searchable index covers fixture IDs, all record types, triggers, links and resolved images, and rebuilds",async()=>{
 const raw=await readFile(new URL("../../fixtures/source-exports/lunmere_magic_academy_FictionLab_2084KB_1797645291263.json",import.meta.url),"utf8");
 const payload=JSON.parse(raw),source=(await import("../runtime-contract.js")).unwrapScenarioExport(payload);
 const index=buildNormalizedSearchIndex(source,raw);
 assert.equal(index.recordCount,275);assert.equal(Object.keys(index.byType).length,11);
 assert.equal(Object.keys(index.byId).length,275);assert.ok(Object.keys(index.byTrigger).length>0);
 assert.equal(Object.values(index.relationships).reduce((n,x)=>n+x.length,0),129);
 assert.equal(index.resolvedImages.length,154);
 assert.equal(index.lorePieces.some(x=>x.sourceId===String(payload.apiPackets[0].data.id)),false);
 const values=new Map(),storage={setItem:async(k,v)=>values.set(k,v),getItem:async k=>values.get(k)??null};
 const context={chatId:"index-rebuild",chatMetadata:{}};
 await bindScenarioBlueprint(context,source,storage,{rawSourceText:raw});
 const binding=context.chatMetadata.functionlabScenarioBinding,key="functionlab.blueprints.v2:"+encodeURIComponent(binding.blueprintId)+":"+binding.contentHash+":normalized-index:v1";
 values.delete(key);
 const resolved=await resolveScenarioBlueprint(context,storage);
 assert.equal(resolved.source.id,source.id);
 const rebuilt=JSON.parse(values.get(key));assert.equal(rebuilt.recordCount,275);assert.equal(rebuilt.resolvedImages.length,154);
});

test("legacy functionlab storage keys and saved chat metadata are preserved",async()=>{
 const values=new Map([["functionlab.adapters.v1:old","legacy adapter"],["functionlab.blueprints.v2:legacy:oldhash",JSON.stringify({id:"legacy",lorePieces:[]})],["functionlab.blueprints.v2:legacy:oldhash:raw-source",JSON.stringify({resolvedImages:[{label:"legacy-image",url:"assets/legacy.webp"}]})]]);
 const storage={setItem:async(k,v)=>values.set(k,v),getItem:async k=>values.get(k)??null};
 const context={chatId:"legacy-chat",chatMetadata:{functionlabScenarioBinding:{chatId:"legacy-chat",blueprintId:"legacy",contentHash:"oldhash"},functionlabPlaythroughState:{schemaVersion:1,chatId:"legacy-chat",currentStoryDate:"1912-09-02"}}};
 assert.equal((await storage.getItem("functionlab.adapters.v1:old")),"legacy adapter");
 assert.equal((await resolveScenarioBlueprint(context,storage)).source.id,"legacy");
 assert.equal(context.chatMetadata.functionlabScenarioBinding.contentHash,"oldhash");
 assert.equal(context.chatMetadata.functionlabPlaythroughState.currentStoryDate,"1912-09-02");
 const legacyIndex=JSON.parse(await storage.getItem("functionlab.blueprints.v2:legacy:oldhash:normalized-index:v1"));
 assert.equal(legacyIndex.resolvedImages[0].label,"legacy-image");
 assert.equal(values.has("functionlab.blueprints.v2:legacy:oldhash"),true);
});


test("normalized index build and persistence failures warn but never block intact scenario binding",async()=>{
 const values=new Map(),warnings=[];const originalWarn=console.warn;console.warn=(...args)=>warnings.push(args);
 try{
  const storage={getItem:async k=>values.get(k)??null,setItem:async(k,v)=>{if(k.endsWith(":normalized-index:v1"))throw new Error("index quota");values.set(k,v);}};
  const context={chatId:"index-write-failure",chatMetadata:{}};
  const source={id:"index-write-failure",lorePieces:[{id:"entry",triggers:[" fog"]}]};
  const binding=await bindScenarioBlueprint(context,source,storage);
  assert.equal(binding.blueprintId,source.id);assert.ok(values.has("functionlab.blueprints.v2:"+encodeURIComponent(source.id)+":"+binding.contentHash));
  assert.ok(warnings.some(args=>String(args[0]).includes("normalized search index")));
  const loaded=await resolveScenarioBlueprint(context,storage);
  assert.equal(loaded.source.id,source.id);assert.equal(loaded.error,null);
 }finally{console.warn=originalWarn;}
});

test("canonical raw source accepts a full FictionLab export envelope without changing raw text or integrity checks",async()=>{
 const scenario={id:"envelope-package",displayName:"Envelope",lorePieces:[{id:"one",type:"lore"}]};
 const raw=JSON.stringify({apiPackets:[{url:"/api/scenario",data:{data:scenario}}],resolvedImages:[{label:"portrait",url:"assets/a.webp"}]});
 const index=JSON.stringify({lorePieces:[{sourceId:"one"}]});
 const rawBytes=new TextEncoder().encode(raw),indexBytes=new TextEncoder().encode(index);
 const manifest={packageSchemaVersion:"1.0.0",packageId:"envelope",createdAt:"2026-12-28T00:00:00Z",source:{platform:"fictionlab"},files:{rawSource:{path:"raw/source.json",sizeBytes:rawBytes.length,sha256:await sha256Hex(rawBytes)},normalizedIndex:{path:"normalized/index.json",sizeBytes:indexBytes.length,sha256:await sha256Hex(indexBytes)},assets:[]}};
 const result=await validateCanonicalPackage(manifest,new Map([["raw/source.json",raw],["normalized/index.json",index]]));
 assert.equal(result.valid,true);assert.equal(result.source.id,scenario.id);assert.equal(result.source.lorePieces[0].id,"one");
 assert.equal(new TextDecoder().decode(rawBytes),raw);
 const damaged={...manifest,files:{...manifest.files,rawSource:{...manifest.files.rawSource,sha256:"0".repeat(64)}}};
 assert.equal((await validateCanonicalPackage(damaged,new Map([["raw/source.json",raw],["normalized/index.json",index]]))).valid,false);
});

test("ZIP inflater aborts on actual streamed output when ZIP headers understate size and never calls sync fallback",async()=>{
 const entries=makeZip([["manifest.json","x".repeat(4096)]],{deflate:true});
 const view=new DataView(entries.buffer,entries.byteOffset,entries.byteLength),eocd=entries.length-22,centralOffset=view.getUint32(eocd+16,true);
 view.setUint32(22,1,true);view.setUint32(centralOffset+24,1,true);
 let fallbackCalls=0;
 await assert.rejects(extractCanonicalZip(fakeZipFile(entries),{window:{},maxUnpackedBytes:64,inflateRawSync(){fallbackCalls++;return new Uint8Array(4096);}}),/size limit/i);
 assert.equal(fallbackCalls,0);
});

test("JSZip rejects unsafeOriginalName before trusting its sanitized entry name",async()=>{
 const entry={name:"safe/manifest.json",unsafeOriginalName:"../manifest.json",dir:false,internalStream(){throw new Error("must reject before extraction");}};
 const JSZip={loadAsync:async()=>({files:{"safe/manifest.json":entry}})};
 const bytes=makeZip([["manifest.json","{}"]]);
 await assert.rejects(extractCanonicalZip(fakeZipFile(bytes),{JSZip,window:{}}),/Unsafe ZIP archive path/);
});

test("normalized index preserves trigger boundary spaces and rebuilds schema version 1 cache",async()=>{
 const source={id:"spaced-triggers",lorePieces:[{id:"one",triggers:[" fog","pub "," pub"," fog "]}]};
 const index=buildNormalizedSearchIndex(source);
 assert.equal(index.schemaVersion,3);
 assert.deepEqual(Object.keys(index.byTrigger).sort(),[" fog"," fog ","pub "," pub"].sort());
 const values=new Map(),storage={getItem:async k=>values.get(k)??null,setItem:async(k,v)=>values.set(k,v)};
 const binding={blueprintId:source.id,contentHash:"hash"};
 const key="functionlab.blueprints.v2:"+encodeURIComponent(source.id)+":hash:normalized-index:v1";
 values.set(key,JSON.stringify({schemaVersion:1,sourceId:source.id,recordCount:1,byTrigger:{"fog":["one"]}}));
 const rebuilt=await loadOrRebuildNormalizedSearchIndex(source,binding,storage);
 assert.equal(rebuilt.schemaVersion,3);assert.ok(Object.hasOwn(rebuilt.byTrigger," fog"));assert.ok(Object.hasOwn(rebuilt.byTrigger,"pub "));
 assert.equal(JSON.parse(values.get(key)).schemaVersion,3);
});


test("re-import stores immutable content versions and never overwrites the prior blueprint",async()=>{
 const storage=createBlueprintStorage({memoryOnly:true}),context={chatId:"versioned-chat",chatMetadata:{}};
 const first={id:"same-scenario",lorePieces:[{id:"one",type:"lore",content:"old"}]};
 const second={id:"same-scenario",lorePieces:[{id:"one",type:"lore",content:"new"}]};
 const oldBinding=await bindScenarioBlueprint(context,first,storage,{rawSourceText:JSON.stringify(first)});
 const newBinding=await bindScenarioBlueprint(context,second,storage,{rawSourceText:JSON.stringify(second)});
 assert.notEqual(oldBinding.contentHash,newBinding.contentHash);
 const oldStored=await storage.getItem("functionlab.blueprints.v2:"+encodeURIComponent(first.id)+":"+oldBinding.contentHash);
 const newStored=await storage.getItem("functionlab.blueprints.v2:"+encodeURIComponent(second.id)+":"+newBinding.contentHash);
 assert.equal(JSON.parse(oldStored).lorePieces[0].content,"old");
 assert.equal(JSON.parse(newStored).lorePieces[0].content,"new");
});

test("failure injected midway through re-import preserves previous binding and playthrough state",async()=>{
 const storage=createBlueprintStorage({memoryOnly:true});
 const context={chatId:"atomic-import",chatMetadata:{functionlabScenarioBinding:{blueprintId:"prior",contentHash:"prior-hash",chatId:"atomic-import"},functionlabPlaythroughState:{schemaVersion:1,chatId:"atomic-import",currentStoryDate:"1912-09-03",discoveredIds:["known"],stateOverlay:{disabledIds:[],activeVariantIds:[],variantSelectionEnabled:false,values:{}}}},saveMetadata:async()=>{throw new Error("metadata write failed");}};
 const before=structuredClone(context.chatMetadata),source={id:"next",lorePieces:[{id:"one",type:"lore"}]};
 await assert.rejects(bindScenarioBlueprintAtomically(context,source,storage,{rawSourceText:JSON.stringify(source)}),/previous chat binding and playthrough state were preserved/i);
 assert.deepEqual(context.chatMetadata,before);
});

test("backup preserves raw source exactly, warns about homepage packet, and restores state across chat IDs",async()=>{
 const source={id:"cross-device",lorePieces:[{id:"secret-one",type:"secret",hidden:true},{id:"x",type:"lore"},{id:"v",type:"intimacy"}]};
 const raw=JSON.stringify({apiPackets:[{url:"homepage",data:{featured:[{id:"unrelated"}]}},{url:"scenario",data:source}],exportMeta:{captured:true}});
 const storage=createBlueprintStorage({memoryOnly:true}),origin={chatId:"old-chat",chatMetadata:{}};
 const binding=await bindScenarioBlueprint(origin,source,storage,{rawSourceText:raw});
 const state={schemaVersion:1,chatId:"old-chat",currentStoryDate:"1912-09-03",discoveredIds:["secret-one"],stateOverlay:{disabledIds:["x"],activeVariantIds:["v"],variantSelectionEnabled:true,values:{mood:"calm"}}};
 const backup=await createScenarioBackup(raw,binding,state);
 await detachScenarioFromChat(origin, null, { volatileStorage: true, volatileKey: storage });
 assert.equal(backup.rawSourceText,raw);assert.match(backup.warnings.join(" "),/homepage packets/i);
 let metadataSaves=0;
 const target={chatId:"new-device-chat",characterId:0,characters:[{avatar:"a.png"}],chatMetadata:{functionlabPlaythroughState:{schemaVersion:1,chatId:"new-device-chat",discoveredIds:["existing"],stateOverlay:{disabledIds:[],activeVariantIds:[],values:{}}}},async saveMetadata(){metadataSaves++;}};
 const restored=await restoreScenarioBackup(target,backup,storage,{confirmed:true,stateStore:createMemoryPlaythroughStateStore()});
 assert.equal(metadataSaves,1,"successful backup restore durably saves the new scenario binding");
 assert.equal(restored.binding.chatId,"new-device-chat");assert.equal(target.chatMetadata.functionlabPlaythroughState.chatId,"new-device-chat");
 assert.deepEqual(target.chatMetadata.functionlabPlaythroughState.discoveredIds,["secret-one"]);
 assert.equal(target.chatMetadata.functionlabScenarioBinding.rawSourceHash,backup.rawSourceHash);
 assert.equal((await resolveScenarioBlueprint(target,storage)).source.id,source.id);
});

test("restore hash failure and injected second storage write failure preserve existing chat metadata",async()=>{
 const source={id:"restore-atomic",lorePieces:[{id:"one",type:"lore"}]},raw=JSON.stringify(source);
 const base=createBlueprintStorage({memoryOnly:true}),origin={chatId:"origin",chatMetadata:{}};
 const binding=await bindScenarioBlueprint(origin,source,base,{rawSourceText:raw});
 const backup=await createScenarioBackup(raw,binding,{schemaVersion:1,chatId:"origin",discoveredIds:["one"],stateOverlay:{disabledIds:[],activeVariantIds:[],values:{}}});
 await detachScenarioFromChat(origin, null, { volatileStorage: true, volatileKey: base });
 const existing={functionlabScenarioBinding:{blueprintId:"keep",contentHash:"keep-hash",chatId:"restore-target"},functionlabPlaythroughState:{schemaVersion:1,chatId:"restore-target",discoveredIds:["keep"],stateOverlay:{disabledIds:[],activeVariantIds:[],values:{}}}};
 const target={chatId:"restore-target",chatMetadata:structuredClone(existing)};
 const corrupt={...backup,rawSourceHash:"f".repeat(64)};
 await assert.rejects(restoreScenarioBackup(target,corrupt,base,{confirmed:true}),/hash verification failed/i);
 assert.deepEqual(target.chatMetadata,existing);
 const empty=createBlueprintStorage({memoryOnly:true});let writes=0;
 const failing={getItem:key=>empty.getItem(key),setItem:async(key,value)=>{writes++;if(writes===2)throw new Error("injected raw sidecar failure after blueprint write");return empty.setItem(key,value);},removeItem:key=>empty.removeItem(key)};
 await assert.rejects(restoreScenarioBackup(target,backup,failing,{confirmed:true}),/failed atomically/i);
 assert.equal(writes,2);assert.equal(await empty.getItem("functionlab.blueprints.v2:"+encodeURIComponent(source.id)+":"+binding.contentHash),null);
 assert.deepEqual(target.chatMetadata,existing);
});

test("viewer exposes all 11 known types and unknown types but hides undiscovered hidden records",()=>{
 assert.equal(FICTIONLAB_RECORD_TYPES.length,11);
 const source={lorePieces:[...FICTIONLAB_RECORD_TYPES.map((type,i)=>({id:"id-"+i,type})),{id:"future",type:"future-kind"},{id:"locked",type:"secret",hidden:true}]};
 const visible=getVisibleBlueprintRecords(source,{discoveredIds:[]});
 assert.equal(visible.length,12);assert.ok(visible.some(piece=>piece.type==="future-kind"));assert.ok(!visible.some(piece=>piece.id==="locked"));
 assert.ok(getVisibleBlueprintRecords(source,{discoveredIds:["locked"]}).some(piece=>piece.id==="locked"));
});


test("blueprint viewer refreshes after startup, chat changes, unlock, restore, and scenario start", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const discover = source.slice(source.indexOf("async function discoverId"), source.indexOf("function inspectText"));
    const viewer = source.slice(source.indexOf("function renderBlueprintViewer"), source.indexOf("function renderScenarioCard"));
    const start = source.slice(source.indexOf("async function startScenarioChat"), source.indexOf("function renderAdapterControls"));
    const chat = source.slice(source.indexOf("function bindChatGuards"), source.indexOf("jQuery(async () =>"));
    const startup = source.slice(source.indexOf("jQuery(async () =>"));
    assert.match(discover, /await persistChatState\(context\);\s*renderBlueprintViewer\(\);/);
    assert.match(start, /renderBlueprintViewer\(\)/);
    assert.match(chat, /blueprint = null;[\s\S]*renderBlueprintViewer\(\);[\s\S]*await resolveScenarioBlueprint/);
    assert.match(chat, /renderScenarioCard\(\);\s*renderBlueprintViewer\(\);/);
    assert.match(startup, /renderScenarioCard\(\);\s*renderBlueprintViewer\(\);/);
    assert.match(viewer, /if\(!blueprint\)[\s\S]*No scenario is bound to this chat/);
    assert.match(source, /renderBlueprintViewer\(drawer\);[\s\S]*FictionLab backup restored/);
});

test("blueprint viewer never leaks unlocked hidden records across chat changes", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const { getVisibleBlueprintRecords } = await import("../runtime-contract.js");
    const scenario = { id: "shared-scenario", lorePieces: [
        { id: "public", type: "lore", content: "visible everywhere" },
        { id: "secret-a", type: "secret", hidden: true, content: "chat A only" }
    ] };
    const chatA = { discoveredIds: [] };
    const chatB = { discoveredIds: [] };
    chatA.discoveredIds.push("secret-a");
    assert.deepEqual(getVisibleBlueprintRecords(scenario, chatA).map(piece => piece.id), ["public", "secret-a"]);
    assert.deepEqual(getVisibleBlueprintRecords(scenario, chatB).map(piece => piece.id), ["public"]);
    const change = source.slice(source.indexOf("function bindChatGuards"), source.indexOf("jQuery(async () =>"));
    assert.match(change, /blueprint = null;[\s\S]*renderBlueprintViewer\(\);[\s\S]*await resolveScenarioBlueprint/);
});


test("automatic story-date header detection uses the real evaluation path", () => {
    const source = { lorePieces: [{ id: "dated", type: "lore", triggers: ["3 Sep 1912"] }] };
    const chat = [{ is_user: false, mes: "📅 Mon, 2 Sep 1912\nThe scene begins." }];
    const result = evaluateScenario(source, chat, createInitialState("chat"));
    assert.equal(result.currentStoryDate, "1912-09-02");
    assert.equal(result.currentStoryDateSource, "auto-header");
    assert.equal(result.dateGatingActive, true);
});

test("automatic date detection ignores ordinary prose and user messages", () => {
    const source = { lorePieces: [{ id: "plain", triggers: ["arrival"] }] };
    const prose = evaluateScenario(source, [{ is_user: false, mes: "I remember September 2, 1912 vividly." }], createInitialState("chat"));
    const user = evaluateScenario(source, [{ is_user: true, mes: "📅 1912-09-02" }], createInitialState("chat"));
    assert.equal(prose.currentStoryDate, "");
    assert.equal(user.currentStoryDate, "");
    assert.equal(prose.dateGatingActive, false);
    assert.equal(user.dateGatingActive, false);
});

test("manual story date always overrides detected headers", () => {
    const state = { ...createInitialState("chat"), currentStoryDate: "1910-01-01", currentStoryDateSource: "manual" };
    const result = evaluateScenario({ lorePieces: [] }, [{ is_user: false, mes: "Date: September 2, 1912" }], state);
    assert.equal(result.currentStoryDate, "1910-01-01");
    assert.equal(result.currentStoryDateSource, "manual");
});

test("newest assistant header wins and swipe to an earlier date recalculates", () => {
    const source = { lorePieces: [] };
    const chat = [{ is_user: false, mes: "📅 2 Sep 1912" }, { is_user: false, mes: "Date: 3 Sep 1912" }];
    const newest = evaluateScenario(source, chat, createInitialState("chat"));
    assert.equal(newest.currentStoryDate, "1912-09-03");
    const swiped = evaluateScenario(source, [chat[0]], { ...createInitialState("chat"), currentStoryDate: newest.currentStoryDate, currentStoryDateSource: newest.currentStoryDateSource });
    assert.equal(swiped.currentStoryDate, "1912-09-02");
    assert.equal(swiped.currentStoryDateSource, "auto-header");
});

test("regex source has priority over auto-header and scans beyond trigger depth", () => {
    const chat = [{ is_user: false, mes: "Date: 2 Sep 1912" }, { is_user: true, mes: "story marker 1912-09-04" }, { is_user: false, mes: "story marker 1912-09-05" }];
    const result = evaluateScenario({ lorePieces: [] }, chat, createInitialState("chat"), { dateExtractor: { pattern: "story marker ([0-9]{4}-[0-9]{2}-[0-9]{2})" }, scanDepth: 1 });
    assert.equal(result.currentStoryDate, "1912-09-05");
    assert.equal(result.currentStoryDateSource, "regex");
});

test("no matching header clears a prior auto date and leaves date gating off", () => {
    const state = { ...createInitialState("chat"), currentStoryDate: "1912-09-02", currentStoryDateSource: "auto-header" };
    const result = evaluateScenario({ lorePieces: [] }, [{ is_user: false, mes: "The afternoon was warm." }], state);
    assert.equal(result.currentStoryDate, "");
    assert.equal(result.currentStoryDateSource, "");
    assert.equal(result.dateGatingActive, false);
});

test("legacy date source is inferred as manual or regex", () => {
    const legacy = { ...createInitialState("chat"), currentStoryDate: "1912-09-02" };
    const manual = evaluateScenario({ lorePieces: [] }, [], legacy);
    const regex = evaluateScenario({ lorePieces: [] }, [{ is_user: false, mes: "story 1912-09-03" }], legacy, { dateExtractor: { pattern: "story ([0-9]{4}-[0-9]{2}-[0-9]{2})" } });
    assert.equal(manual.currentStoryDateSource, "manual");
    assert.equal(regex.currentStoryDate, "1912-09-03");
    assert.equal(regex.currentStoryDateSource, "regex");
});


test("prompt budget counts custom instructions and computes token usage from exact combined characters", () => {
    const source = { customInstructions: "custom", backStory: "story", lorePieces: [] };
    const result = assemblePrompt(source, { activated: [
        { id: "small", title: "Small", content: "x" },
        { id: "large", title: "Large", content: "1234567" }
    ] }, { cap: 0, capUnit: "tokens" });
    const combinedLength = "custom".length + "story".length + result.lore.length + 4;
    assert.equal(result.customInstructions, "custom");
    assert.equal(result.budget.usedCharacters, combinedLength);
    assert.equal(result.budget.approximateTokens, Math.ceil(combinedLength / 4));
    assert.equal(result.budget.used, Math.ceil(combinedLength / 4));
});

test("non-pinned lore is weight-sorted before a nonzero prompt cap", () => {
    const result = assemblePrompt({ lorePieces: [] }, { activated: [
        { id: "low", title: "Low", content: "low", weight: 1 },
        { id: "high", title: "High", content: "high", weight: 10 }
    ] }, { cap: "[High]\\nhigh".length, capUnit: "characters" });
    assert.deepEqual(result.includedIds, ["high"]);
    assert.deepEqual(result.omittedIds, ["low"]);
});

test("weight ties preserve original activation order and custom instructions stay untruncated under a cap", () => {
    const customInstructions = "Always preserve this full system instruction.";
    const cap = customInstructions.length + 2 + "[Tie first]".length + 1 + "one".length + 2 + "[Tie second]".length + 1 + "two".length + 5;
    const result = assemblePrompt({ customInstructions, lorePieces: [] }, { activated: [
        { id: "low", title: "Low", content: "low", weight: 1 },
        { id: "tie-first", title: "Tie first", content: "one", weight: 8 },
        { id: "tie-second", title: "Tie second", content: "two", weight: 8 }
    ] }, { cap, capUnit: "characters" });
    assert.equal(result.customInstructions, customInstructions);
    assert.deepEqual(result.includedIds, ["tie-first", "tie-second"]);
    assert.deepEqual(result.omittedIds, ["low"]);
});

test("pinned budget warning includes backStory and retains all pinned content", () => {
    const result = assemblePrompt({ backStory: "long static background" }, { activated: [
        { id: "pinned", title: "Pinned", content: "always", pinned: true }
    ] }, { cap: 3, capUnit: "characters" });
    assert.equal(result.includedIds[0], "pinned");
    assert.equal(result.budget.pinnedExceedsCap, true);
});

test("resolveScenarioBlueprint does not rebind a renamed chat from foreign state metadata", async () => {
    const storage = createBlueprintStorage({ memoryOnly: true });
    const source = { id: "migration-persist", lorePieces: [] };
    const oldContext = { chatId: "before-rename", chatMetadata: {} };
    await bindScenarioBlueprint(oldContext, source, storage);
    const context = { chatId: "after-rename", chatMetadata: oldContext.chatMetadata, saveCount: 0,
        async saveMetadata() { this.saveCount++; } };
    context.chatMetadata.functionlabPlaythroughState = { schemaVersion: 1, chatId: "before-rename", currentStoryDate: "1912-09-02", discoveredIds: [], stateOverlay: {} };
    const resolved = await resolveScenarioBlueprint(context, storage);
    assert.equal(resolved.source, null);
    assert.equal(context.chatMetadata.functionlabScenarioBinding.chatId, "before-rename");
    assert.equal(context.chatMetadata.functionlabPlaythroughState.chatId, "before-rename");
    assert.equal(context.saveCount, 0);
});

test("canonical package requires exact core paths and safely normalizes encoded asset paths", async () => {
    const raw = JSON.stringify({ id: "encoded-paths", lorePieces: [{ id: "one", type: "lore" }] });
    const index = JSON.stringify({ lorePieces: [{ sourceId: "one" }] });
    const asset = "image";
    const makeRecord = async (path, value) => ({ path, sizeBytes: new TextEncoder().encode(value).length, sha256: await sha256Hex(value), role: "portrait" });
    const manifest = { packageSchemaVersion: "1.0.0", packageId: "encoded", createdAt: "2026-12-28T00:00:00Z", source: { platform: "fictionlab" },
        files: { rawSource: await makeRecord("raw/source.json", raw), normalizedIndex: await makeRecord("normalized/index.json", index),
            assets: [await makeRecord("assets/portrait%20one.webp", asset)] } };
    const files = new Map([["raw/source.json", raw], ["normalized/index.json", index], ["assets/portrait%20one.webp", asset]]);
    const valid = await validateCanonicalPackage(manifest, files);
    assert.equal(valid.valid, true, valid.errors.join("; "));
    const wrongCore = structuredClone(manifest);
    wrongCore.files.rawSource.path = "raw/other.json";
    const invalidCore = await validateCanonicalPackage(wrongCore, files);
    assert.ok(invalidCore.errors.some(error => /rawSource.path must be raw\/source.json/.test(error)));
    const unsafe = structuredClone(manifest);
    unsafe.files.assets = ["assets/%00bad.webp", "assets/%0Aline.webp", " assets/space.webp", "assets/trailing.webp "]
        .map(path => ({ path, sizeBytes: 0, sha256: "0".repeat(64), role: "portrait" }));
    const invalidPaths = await validateCanonicalPackage(unsafe, files);
    assert.ok(invalidPaths.errors.filter(error => /Unsafe package path/.test(error)).length >= 4);
});

test("canonical validation reports duplicate lore IDs only once", async () => {
    const raw = JSON.stringify({ id: "duplicates", lorePieces: [{ id: "same", type: "lore" }, { id: "same", type: "event" }] });
    const index = JSON.stringify({ lorePieces: [] });
    const bytes = value => new TextEncoder().encode(value);
    const manifest = { packageSchemaVersion: "1.0.0", packageId: "duplicate", createdAt: "2026-12-28T00:00:00Z", source: { platform: "fictionlab" },
        files: { rawSource: { path: "raw/source.json", sizeBytes: bytes(raw).length, sha256: await sha256Hex(raw) },
            normalizedIndex: { path: "normalized/index.json", sizeBytes: bytes(index).length, sha256: await sha256Hex(index) }, assets: [] } };
    const result = await validateCanonicalPackage(manifest, new Map([["raw/source.json", raw], ["normalized/index.json", index]]));
    assert.equal(result.errors.filter(error => /Duplicate lore ID/.test(error)).length, 1);
});

test("normalized search index extracts values from trigger objects", () => {
    const index = buildNormalizedSearchIndex({ id: "object-triggers", lorePieces: [{ id: "one", triggers: [
        { value: "Silver Key" }, { trigger: "Moon Gate" }, { text: "Hidden Path" }
    ] }] });
    assert.deepEqual(Object.keys(index.byTrigger).sort(), ["hidden path", "moon gate", "silver key"]);
    assert.equal(Object.hasOwn(index.byTrigger, "[object object]"), false);
});

test("scenario export unwrapping ignores feed keys inside real scenario data but skips homepage packets", () => {
    const feedScenario = { id: "feed-not-scenario", lorePieces: [{ id: "feed" }] };
    const actualScenario = { id: "actual-scenario", announcements: [{ title: "scenario field" }], lorePieces: [{ id: "real", metadata: { popular: true } }] };
    const payload = { apiPackets: [
        { data: { featured: [{ scenario: feedScenario }] } },
        { data: { popular: [{ scenario: feedScenario }] } },
        { data: { data: actualScenario } }
    ] };
    assert.equal(unwrapScenarioExport(payload), actualScenario);
    const topLevelScenario = { id: "top-level-feed-key", popular: { note: "scenario property" }, lorePieces: [{ id: "top" }] };
    assert.equal(unwrapScenarioExport({ apiPackets: [{ data: topLevelScenario }] }), topLevelScenario);
});

test("restore rejects duplicate lore IDs before any storage write", async () => {
    const source = { id: "restore-duplicates", lorePieces: [{ id: "same" }, { id: "same" }] };
    const rawSourceText = JSON.stringify(source);
    const rawSourceHash = await sha256Hex(rawSourceText);
    const sourceContentHash = await sha256Hex(JSON.stringify(source));
    const backup = { format: "fictionlab-chat-backup", schemaVersion: 1, rawSourceText, rawSourceHash, sourceContentHash,
        binding: { blueprintId: source.id, contentHash: sourceContentHash, chatId: "origin" },
        playthroughState: { schemaVersion: 1, chatId: "origin", discoveredIds: [], stateOverlay: {} } };
    let writes = 0;
    const storage = { getItem: async () => null, setItem: async () => { writes++; }, removeItem: async () => {} };
    await assert.rejects(restoreScenarioBackup({ chatId: "target", chatMetadata: {} }, backup, storage, { confirmed: true }), /Duplicate lore ID/);
    assert.equal(writes, 0);
});

test("adapter date pattern edits preserve regex flags, group, and normalization", () => {
    const existing = { dateExtractor: { pattern: "old", flags: "im", group: 2, normalize: { "next": "1912-09-02" } }, scanDepth: 24 };
    assert.deepEqual(mergeDateExtractorConfig(existing, " new pattern "), {
        pattern: "new pattern", flags: "im", group: 2, normalize: { "next": "1912-09-02" }
    });
    assert.equal(mergeDateExtractorConfig(existing, ""), null);
});

test("avatar cache preload partial failure does not block visible image refresh", async () => {
    const images = [
        { src: "/thumbnail?type=avatar&file=partial.png", getAttribute() { return this.src; }, setAttribute(_key, value) { this.src = value; } },
        { src: "/characters/partial.png", getAttribute() { return this.src; }, setAttribute(_key, value) { this.src = value; } }
    ];
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
        const result = await refreshScenarioAvatarImages({ context: { getThumbnailUrl: () => "/thumbnail?type=avatar&file=partial.png" },
            character: { avatar: "partial.png" }, document: { querySelectorAll: () => images },
            fetchImpl: async url => { if (url.startsWith("/thumbnail")) throw new Error("thumbnail unavailable"); return { ok: true }; }, cacheBust: 456 });
        assert.match(images[0].src, /flcb=456/);
        assert.match(images[1].src, /flcb=456/);
        assert.ok(result.fullUrl.includes("/characters/partial.png"));
    } finally { console.warn = originalWarn; }
});

test("runtime UI keeps date controls and file inputs synchronized on lifecycle paths", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const chat = source.slice(source.indexOf("function bindChatGuards"), source.indexOf("jQuery(async () =>"));

    assert.match(chat, /lastEvaluation = null/);
    assert.match(chat, /nextContext\.chatMetadata\?\.functionlabPlaythroughState\?\.currentStoryDate/);
    const startup = source.slice(source.indexOf("jQuery(async () =>"));
    assert.ok(startup.indexOf("await loadChatState(context, resolution.source)") < startup.indexOf("initialDateControl.value = (readChatState(context) || {}).currentStoryDate"), "startup date sync must follow durable chat-state hydration");
    assert.match(source, /initialDateControl\.value = \(readChatState\(context\) \|\| \{\}\)\.currentStoryDate/);
    assert.ok(source.includes("dateExtractor: mergeDateExtractorConfig(existing, pattern)"), "saveDrawerAdapterConfig must use the tested preservation merge helper");
    const restoreStart = source.indexOf("const restored=await restoreScenarioBackup");
    const restoreSnippet = source.slice(restoreStart, restoreStart + 1200);
    assert.ok(restoreSnippet.includes("lastEvaluation=null"));
    assert.ok(restoreSnippet.includes("activeChatKey=getChatKey(getContext())"));
    assert.ok(restoreSnippet.includes("renderAdapterControls()"));
    assert.ok(restoreSnippet.includes("#fl-story-date"));
    assert.match(source, /await loadFiles\(\[\.\.\.\(event\.target\.files \|\| \[\]\)\]\); } catch \(error\) { showImportError\(error\); } finally { event\.target\.value = ""/);
    assert.match(source, /const backup=JSON\.parse\(await readScenarioFileText\(file\)\)/);
    const importStart = source.indexOf("const loadFiles = async files =>");
    const preflightStart = source.indexOf("const importContext0 = getContext()", importStart);
    const importTryStart = source.indexOf("try {", importStart);
    assert.ok(importTryStart >= 0 && importTryStart < preflightStart, "import preflight errors must be caught and displayed");
    assert.match(chat, /resolveStoryDateForEvaluation\(current\.chat \|\| \[\], state/);
    assert.match(source, /binding\.rawSourceHash\)throw new Error\("This scenario binding has no preserved raw-source hash/);
    assert.match(source, /showInspectPopup\(getContext\(\), report\)[\s\S]*catch \(error\)/);
    assert.doesNotMatch(source, /function escapeViewerText/);
});


test("auto-header Date labels are line-anchored while emoji and markdown labels remain supported", () => {

    assert.equal(extractAutoHeaderStoryDate([{is_user:false,mes:"Letter | Date: 4 May 1920"}]), null);

    assert.equal(extractAutoHeaderStoryDate([{is_user:false,mes:"Date: 4 May 1920"}]), "1920-05-04");

    assert.equal(extractAutoHeaderStoryDate([{is_user:false,mes:"📅 **Date:** 4 May 1920"}]), "1920-05-04");

});

test("MESSAGE_RECEIVED refreshes the live story date", async () => {

    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");

    const guards = source.slice(source.indexOf("function bindChatGuards"), source.indexOf("jQuery(async () =>"));

    assert.match(guards, /\["MESSAGE_RECEIVED", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED", "MESSAGE_UPDATED"\]/);

    assert.match(guards, /events\?\.on\?\.\(eventName, refreshStoryDate\)/);

});

test("past date-only events can be recalled by cleaned titles, including article-free matches", () => {

    const piece = {id:"past-event",type:"event",title:"Event: The Winter Ball",triggers:["2 Sep 1912","3 Sep 1912"],hidden:true};

    const state = {...createInitialState("past"),currentStoryDate:"1913-06-20"};

    const mentioned = evaluateScenario({lorePieces:[piece]},[{is_user:true,mes:"I remember a winter ball from years ago."}],state);

    const absent = evaluateScenario({lorePieces:[piece]},[{is_user:true,mes:"The weather is pleasant."}],state);

    assert.deepEqual(mentioned.activated.map(x=>x.id),["past-event"]);
    assert.deepEqual(mentioned.concealed,[]);
    assert.equal(mentioned.trace[0].activated,true);

    const discoveredState = {...state,discoveredIds:["past-event"]};
    const discovered = evaluateScenario({lorePieces:[piece]},[{is_user:true,mes:"I remember a winter ball from years ago."}],discoveredState);
    assert.deepEqual(discovered.activated.map(x=>x.id),["past-event"]);
    assert.deepEqual(discovered.concealed,[]);

    assert.deepEqual(absent.activated,[]);

});

test("concealed future and undiscovered hidden lore never enters activated or discovery state", () => {

    const source = {lorePieces:[{id:"future",type:"event",title:"Event: The Winter Ball",triggers:["20 Dec 1912","winter ball"],pinned:true},{id:"hidden",type:"secret",title:"Secret: Silver Key",triggers:["silver key"],hidden:true,pinned:true}]};

    const state = {...createInitialState("future"),currentStoryDate:"1912-09-02"};

    const result = evaluateScenario(source,[{is_user:true,mes:"The winter ball and silver key are mentioned."}],state);

    assert.deepEqual(result.activated,[]);
    assert.deepEqual(result.concealed.map(x=>x.id),["future","hidden"]);
    assert.equal(result.trace.find(x=>x.id==="hidden").concealed,true);

    assert.ok(result.trace.filter(x=>x.concealed).every(x=>x.status==="concealed"));

    assert.deepEqual(state.discoveredIds,[]);

});

test("concealed mode respects disabled IDs and explicit variant/type filters", () => {

    const source={lorePieces:[{id:"disabled",type:"event",title:"Event: Winter Ball",triggers:["winter ball"]},{id:"variant",type:"intimacy",title:"Intimacy: Secret",triggers:["secret"]}]};

    const state={...createInitialState("filters"),currentStoryDate:"1912-09-02",stateOverlay:{disabledIds:["disabled"],activeVariantIds:["other"],variantSelectionEnabled:true}};

    const result=evaluateScenario(source,[{is_user:true,mes:"winter ball secret"}],state,{typeFilters:["event","intimacy"]});

    assert.deepEqual(result.concealed,[]);

    assert.match(result.trace.find(x=>x.id==="disabled").reason,/disabledIds/);

    assert.match(result.trace.find(x=>x.id==="variant").reason,/variant not selected/);

});

test("concealed links are one hop and concealed parents never cascade", () => {

    const source={lorePieces:[{id:"active",title:"Active",triggers:["open"],linkedPieces:["future-parent"]},{id:"future-parent",type:"event",title:"Event: Future Parent",triggers:["20 Dec 1912"],linkedPieces:["grandchild"]},{id:"grandchild",type:"event",title:"Event: Grandchild",triggers:["grandchild"],hidden:true}]};

    const state={...createInitialState("links"),currentStoryDate:"1912-09-02"};

    const result=evaluateScenario(source,[{is_user:true,mes:"open"}],state);

    assert.deepEqual(result.activated.map(x=>x.id),["active"]);

    assert.deepEqual(result.concealed.map(x=>x.id),["future-parent"]);

});

test("blocked mode rejects future and undiscovered hidden lore even when pinned", () => {

    const source={lorePieces:[{id:"future",type:"event",title:"Event: Winter Ball",triggers:["20 Dec 1912","winter ball"],pinned:true},{id:"hidden",type:"secret",title:"Secret: Silver Key",triggers:["silver key"],hidden:true,pinned:true}]};

    const state={...createInitialState("blocked"),currentStoryDate:"1912-09-02"};

    const result=evaluateScenario(source,[{is_user:true,mes:"winter ball"}],state,{futureLoreMode:"blocked",mode:"full-scenario"});

    assert.deepEqual(result.activated,[]);assert.deepEqual(result.concealed,[]);

});

test("concealed lore is separately injected with scan disabled and removed before active lore at cap", async () => {

    const {injectPromptSections}=await import("../prompt-assembler.js");

    const result=assemblePrompt({lorePieces:[]},{activated:[{id:"active",title:"Active",content:"A".repeat(80),weight:1}],concealed:[{id:"low",title:"Low",content:"x".repeat(90),weight:1},{id:"high",title:"High",content:"y".repeat(90),weight:9}]},{cap:130,capUnit:"characters"});

    assert.deepEqual(result.omittedIds,["low","high"]);

    assert.deepEqual(result.includedIds,["active"]);

    const calls=[];injectPromptSections((...args)=>calls.push(args),{lore:"active",concealedLore:"secret"},"FictionLab",{scan:true});

    const concealed=calls.find(call=>call[0]==="FictionLab:concealed-lore");

    assert.ok(concealed);assert.equal(concealed[4],false);assert.equal(concealed[2],1);assert.equal(concealed[3],1);

});

test("Host Character Card update writes V2 data fields and verifies the unshallowed read-back before binding", async () => {
    const fields = { first_mes: "New greeting", description: "New description", personality: "New personality", scenario: "New scenario", mes_example: "New example" };
    const character = { avatar: "host-v2.png", first_mes: "old legacy greeting", data: Object.fromEntries(Object.keys(fields).map(key => [key, "old "+key])) };
    let persistedCard;
    const context = {
        characters: [{ avatar: character.avatar, shallow: true }],
        getRequestHeaders() { return { "X-CSRF-Token": "test" }; },
        async getCharacters() { this.characters = [{ avatar: character.avatar, shallow: true }]; },
        async unshallowCharacter(index) {
            assert.equal(index, 0);
            this.characters[index] = { avatar: character.avatar, shallow: false, ...structuredClone(persistedCard) };
        }
    };
    let requestBody;
    await updateHostCharacterCardFromScenario(context, character, {
        customGreeting: fields.first_mes, description: fields.description, personality: fields.personality,
        scenario: fields.scenario, mes_example: fields.mes_example
    }, { fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        assert.deepEqual(requestBody.data, fields);
        for (const [key, value] of Object.entries(fields)) assert.equal(requestBody[key], value);
        // Emulate merge-attributes and readFromV2: the persisted V2 data overrides legacy top-level values.
        const merged = { ...character, ...requestBody, data: { ...character.data, ...requestBody.data } };
        persistedCard = { ...merged, ...merged.data };
        return { ok: true, status: 200 };
    } });
    assert.equal(context.characters[0].data.first_mes, "New greeting", "re-read greeting must be the new greeting");
    for (const [key, value] of Object.entries(fields)) assert.equal(context.characters[0].data[key], value);
});
test("Host Character Card read-back mismatch rejects update before FictionLab binding is written", async () => {
    const context = { chatId: "verify-fail", characters: [{ avatar: "host.png", data: { extensions: { fictionlab: { contentHash: "old-hash" } } } }], chat: [], chatMetadata: {} };
    let bindingWrites = 0;
    await assert.rejects(startScenarioChatWithSource({ id: "new-version", lorePieces: [] }, {
        getContext: () => context, findCharacter: async () => 0, createCharacter: async () => 0,
        writeCharacterBinding: async () => { bindingWrites++; }, selectCharacter: async () => {},
        startNewChat: async () => {}, bindBlueprint: async () => {}, persistState: async () => {},
        getStorage: () => ({}), getStableAvatar: getStableCharacterAvatar, getChatKey: () => "verify-fail",
        contentHash: "new-hash", confirmCharacterUpdate: async () => true,
        updateCharacterCard: async () => { throw new Error("read-back verification failed"); }
    }), /read-back verification failed/);
    assert.equal(bindingWrites, 0, "old content hash remains because no binding write occurs");
});

test("chat-change epoch fence runs before publishing scenario raw-source metadata", async () => {
    const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
    const resolution = source.indexOf("const resolution = await resolveScenarioBlueprint(nextContext, getBlueprintStorage());");
    const fence = source.indexOf("if (eventEpoch !== chatEpoch || eventChatKey !== getChatKey(getContext())) return;", resolution);
    const rawHash = source.indexOf("activeRawSourceHash = resolution.source ?", resolution);
    assert.ok(resolution >= 0 && fence > resolution && rawHash > fence,
        "stale chat resolutions must be fenced before changing active raw-source metadata");
});


test("backup restore failure persists the previous binding after state replacement fails", async () => {
    const source = { id: "restore-metadata-rollback", lorePieces: [{ id: "one", type: "lore" }] };
    const raw = JSON.stringify(source);
    const storage = createBlueprintStorage({ memoryOnly: true });
    const origin = { chatId: "restore-origin", chatMetadata: {} };
    const binding = await bindScenarioBlueprint(origin, source, storage, { rawSourceText: raw });
    await detachScenarioFromChat(origin, null, { volatileStorage: true, volatileKey: storage });
    const backup = await createScenarioBackup(raw, binding, {
        schemaVersion: 1, chatId: "restore-origin", discoveredIds: ["one"],
        stateOverlay: { disabledIds: [], activeVariantIds: [], values: {} }
    });
    const previous = {
        functionlabScenarioBinding: { blueprintId: "existing-scenario", contentHash: "existing-hash", chatId: "restore-target" },
        functionlabPlaythroughState: { schemaVersion: 1, chatId: "restore-target", discoveredIds: ["keep"],
            stateOverlay: { disabledIds: [], activeVariantIds: [], values: {} } }
    };
    const persisted = [];
    const target = { chatId: "restore-target", characterId: 0, characters: [{ avatar: "target.png" }],
        chatMetadata: structuredClone(previous),
        async saveMetadata() { persisted.push(structuredClone(this.chatMetadata)); } };
    const failingStore = {
        async read() { return { status: "missing", record: null }; },
        async write() { throw new Error("playthrough replacement failed"); }
    };
    await assert.rejects(
        () => restoreScenarioBackup(target, backup, storage, { confirmed: true, stateStore: failingStore }),
        /playthrough replacement failed/
    );
    assert.equal(persisted.length, 2, "new metadata and restored metadata are both persisted");
    assert.equal(persisted[0].functionlabScenarioBinding.blueprintId, source.id);
    assert.deepEqual(persisted[1], previous);
    assert.deepEqual(target.chatMetadata, previous);
});
