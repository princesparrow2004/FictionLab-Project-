import { resolvePlaythroughIdentity } from "./playthrough-store.js";

function readWithFileReader(file, mode, options = {}) {
 const Reader = options.FileReaderImpl ?? globalThis.FileReader;
 if (typeof Reader !== "function") throw new Error("This browser cannot read the selected file: FileReader is unavailable.");
 return new Promise((resolve, reject) => {
  const reader = new Reader();
  reader.onload = () => {
   if (mode === "text") {
    if (typeof reader.result !== "string") { reject(new Error("The selected file could not be decoded as text.")); return; }
    resolve(reader.result);
    return;
   }
   if (!(reader.result instanceof ArrayBuffer)) { reject(new Error("The selected file could not be decoded as bytes.")); return; }
   resolve(new Uint8Array(reader.result));
  };
  reader.onerror = () => reject(reader.error || new Error("The selected file could not be read."));
  reader.onabort = () => reject(new Error("Reading the selected file was cancelled."));
  if (mode === "text") reader.readAsText(file);
  else reader.readAsArrayBuffer(file);
 });
}

export async function readScenarioFileText(file, options = {}) {
 if (!file) throw new Error("Selected import file is unavailable.");
 let modernError = null;
 if (typeof file.text === "function") {
  try { return await file.text(); } catch (error) { modernError = error; }
 }
 try { return await readWithFileReader(file, "text", options); }
 catch (fallbackError) {
  if (modernError) throw new Error("The selected file could not be read with File.text() or FileReader: " + (modernError?.message || String(modernError)));
  throw fallbackError;
 }
}

export async function readScenarioFileBytes(file, options = {}) {
 if (!file) throw new Error("Selected import file is unavailable.");
 let modernError = null;
 if (typeof file.arrayBuffer === "function") {
  try { return new Uint8Array(await file.arrayBuffer()); } catch (error) { modernError = error; }
 }
 try { return await readWithFileReader(file, "bytes", options); }
 catch (fallbackError) {
  if (modernError) throw new Error("The selected file could not be read with Blob.arrayBuffer() or FileReader: " + (modernError?.message || String(modernError)));
  throw fallbackError;
 }
}
export function selectScenarioImportFiles(inputFiles = []) {
 const files=Array.from(inputFiles||[]);
 const sourceFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("raw/source.json"))||files.find(f=>f.name==="source.json")||(files.length===1&&/\.json$/i.test(files[0].name)?files[0]:null);
 const manifestFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("manifest.json"))||null;
 return {sourceFile,manifestFile,isPackageFolder:!!manifestFile};
}
export function findScenarioCharacter(characters=[],scenarioId){return characters.findIndex(ch=>String(ch?.data?.extensions?.fictionlab?.scenarioId??"")===String(scenarioId));}
export async function findScenarioCharacterAfterUnshallow(context,scenarioId){const initial=context.characters||[];for(let i=0;i<initial.length;i++)if(initial[i]?.shallow&&typeof context.unshallowCharacter==="function")await context.unshallowCharacter(i);return findScenarioCharacter(context.characters||initial,scenarioId);}
export function getStableCharacterAvatar(character){return typeof character?.avatar==="string"&&character.avatar?character.avatar:null;}
export function readFictionLabSettings(root={}){const x=root.fictionlab||{};return{mode:["full-match","full-scenario"].includes(x.mode)?x.mode:"full-match",cap:Math.max(0,Number(x.cap)||0),capUnit:x.capUnit==="tokens"?"tokens":"characters",scanDepth:Math.max(1,Math.min(200,Number(x.scanDepth)||12)),scanGreetingForTriggers:x.scanGreetingForTriggers===true,futureLoreMode:x.futureLoreMode==="blocked"?"blocked":"concealed",adapters:structuredClone(x.adapters||{})};}
export function writeFictionLabSettings(root={},settings={}){root.fictionlab={...(root.fictionlab||{}),mode:settings.mode,cap:settings.cap,capUnit:settings.capUnit,scanDepth:settings.scanDepth,scanGreetingForTriggers:settings.scanGreetingForTriggers===true,futureLoreMode:settings.futureLoreMode==="blocked"?"blocked":"concealed",adapters:structuredClone(settings.adapters||root.fictionlab?.adapters||{})};return root.fictionlab;}

export function getUniqueScenarioAvatarFilename(characters = [], scenarioId = "") {
 const safe=String(scenarioId).replace(/[^a-z0-9_-]+/gi,"-").slice(0,48)||"scenario";
 const used=new Set((characters||[]).map(ch=>String(ch?.avatar||"").split("/").pop().replace(/\.[^.]+$/,"").toLowerCase()));
 const base="fictionlab-"+safe;
 if(!used.has(base.toLowerCase()))return base;
 let suffix=2;
 while(used.has((base+"-"+suffix).toLowerCase()))suffix++;
 return base+"-"+suffix;
}
export function buildScenarioImportConfirmation(context) {
 const character=context?.characters?.[context?.characterId];
 const characterName=String(character?.name||character?.avatar||"current character");
 const chatName=String(context?.chatId||context?.chatMetadata?.chatName||"current chat");
 return `Import this scenario into ${characterName} / ${chatName}? The active chat context may be replaced; existing scenario blueprints and playthrough data will be retained.`;
}

/** Snapshot the pre-switch scenario binding/lock so a force rebind can be
 *  validated against the exact previous state after startNewChat(). */
function capturePreviousLock(context) {
 const metadata = context && context.chatMetadata ? context.chatMetadata : {};
 const binding = metadata.functionlabScenarioBinding;
 if (!binding) return null;
 return {
  blueprintId: binding.blueprintId,
  contentHash: binding.contentHash,
  chatId: binding.chatId || null,
  characterId: binding.characterId || null,
  characterAvatar: binding.characterAvatar || null,
  rawSourceHash: binding.rawSourceHash || null
 };
}

export async function updateHostCharacterCardFromScenario(context, character, source, { fetchImpl = globalThis.fetch } = {}) {
 if (!character?.avatar) throw new Error("Host Character Card avatar is required for updating.");
 const headerFactory=context?.getRequestHeaders||globalThis.getRequestHeaders;
 if(typeof headerFactory!=="function")throw new Error("SillyTavern request headers are unavailable.");
 const fields={
  first_mes:String(source?.customGreeting??source?.first_mes??""),
  description:String(source?.description||""),
  personality:String(source?.personality||""),
  scenario:String(source?.scenario||""),
  mes_example:String(source?.mes_example||"")
 };
 // SillyTavern 1.20.1 readFromV2 gives data.* precedence over top-level attributes.
 // Send both representations so the persisted V2 card and legacy view stay in sync.
 const body={avatar:String(character.avatar),...fields,data:{...fields}};
 const response=await fetchImpl("/api/characters/merge-attributes",{
  method:"POST",headers:headerFactory.call(context),body:JSON.stringify(body),cache:"no-cache"
 });
 if(!response?.ok)throw new Error("SillyTavern could not update the Host Character Card ("+(response?.status??"request failed")+").");
 const refresh=context.getCharacters||globalThis.getCharacters;
 if(typeof refresh!=="function")throw new Error("SillyTavern could not refresh the Host Character Card after updating it.");
 const refreshedList=await refresh.call(context);
 let characters=Array.isArray(refreshedList)?refreshedList:(context.characters||[]);
 let index=characters.findIndex(item=>item?.avatar===character.avatar);
 if(index<0)throw new Error("Updated Host Character Card was not found after refreshing.");
 if(characters[index]?.shallow) {
  if(typeof context.unshallowCharacter!=="function")throw new Error("Updated Host Character Card could not be unshallowed for verification.");
  await context.unshallowCharacter(index);
  characters=context.characters||characters;
  index=characters.findIndex(item=>item?.avatar===character.avatar);
 }
 const refreshed=characters[index];
 if(!refreshed||refreshed.shallow)throw new Error("Updated Host Character Card could not be fully loaded for verification.");
 const mismatches=Object.entries(fields).filter(([key,value])=>refreshed.data?.[key]!==value);
 if(mismatches.length)throw new Error("SillyTavern did not persist the updated Host Character Card fields: "+mismatches.map(([key])=>key).join(", ")+". The previous FictionLab content hash was retained.");
 return body;
}

/**
 * Bounded poll until `resolveIdentity(getContext()).valid === true`, or until
 * `timeoutMs` elapses, or `isCurrent()` returns false (cancellation).
 * Returns true when a valid host identity was observed, false otherwise.
 * Never invents or fabricates a chat ID.
 */
export async function waitForPlaythroughIdentity(getContext, resolveIdentity, { timeoutMs = 4000, intervalMs = 50, isCurrent = () => true } = {}) {
    if (typeof getContext !== "function" || typeof resolveIdentity !== "function") return false;
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    const delay = Math.max(1, Number(intervalMs) || 50);
    for (;;) {
        if (!isCurrent()) return false;
        const identity = resolveIdentity(getContext());
        if (identity && identity.valid === true) return true;
        if (Date.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, delay));
    }
}

export async function startScenarioChatWithSource(source, deps) {
    const {
        getContext, findCharacter, createCharacter, writeCharacterBinding,
        selectCharacter, startNewChat, bindBlueprint, persistState, getStorage,
        getStableAvatar, getChatKey, rawSourceHash, contentHash,
        confirmCharacterUpdate, updateCharacterCard,
        forceNewChat = false,
        rawSourceText = null,
        normalizedIndex = null,
        ensureValidIdentity = false,
        resolveIdentity = null,
        waitOptions = {},
        onAfterSelect = null,
    } = deps;

    const resolve = typeof resolveIdentity === "function" ? resolveIdentity : resolvePlaythroughIdentity;

    let context = getContext();
    let characterId = await findCharacter(context, source);
    const createdCard = characterId < 0;
    if (characterId < 0) characterId = await createCharacter(context, source);
    context = getContext();
    // Check the card loads after creation.
    if (!context.characters?.[characterId]) throw new Error("Host Character Card could not be loaded.");
    const hostCard = context.characters[characterId];
    const oldContentHash = hostCard?.data?.extensions?.fictionlab?.contentHash ?? null;
    const newContentHash = contentHash || null;
    const cardVersionChanged = !!(oldContentHash && newContentHash && oldContentHash !== newContentHash);

    if (cardVersionChanged) {
        const accepted = typeof confirmCharacterUpdate === "function"
            ? await confirmCharacterUpdate(hostCard, source, { oldContentHash, newContentHash })
            : false;
        if (accepted) {
            if (typeof updateCharacterCard !== "function") throw new Error("Host Character Card update handler is unavailable.");
            await updateCharacterCard(context, characterId, source);
            context = getContext();
            await writeCharacterBinding(context, characterId, source, { rawSourceHash });
        }
    } else {
        await writeCharacterBinding(context, characterId, source, { rawSourceHash });
    }

    let transitionStarted = false;
    const startTransition = () => {
        if (transitionStarted) return;
        if (typeof deps.beginChatTransition === "function") { deps.beginChatTransition(); transitionStarted = true; }
    };
    const releaseTransition = async () => {
        if (!transitionStarted) return;
        if (typeof deps.endChatTransition === "function") {
            try { await deps.endChatTransition(); } catch { /* best-effort fence release */ }
        }
        transitionStarted = false;
    };

    try {
        // Fence CHAT_CHANGED before selectCharacter when bootstrapping from no
        // active chat; the fence is always released in the finally below.
        if (ensureValidIdentity) startTransition();
        await selectCharacter(context, characterId);
        if (typeof onAfterSelect === "function") await onAfterSelect();

        if (ensureValidIdentity) {
            let identity = resolve(getContext());
            if (!identity.valid) {
                await waitForPlaythroughIdentity(getContext, resolve, waitOptions);
                identity = resolve(getContext());
            }
            if (!identity.valid) {
                if (typeof startNewChat === "function") await startNewChat(getContext());
                await waitForPlaythroughIdentity(getContext, resolve, waitOptions);
                identity = resolve(getContext());
            }
            if (!identity.valid) {
                throw new Error("Cannot import scenario: no host chat identity is available after selecting the Host Character Card and starting a new chat. SillyTavern did not provide a stable chat ID; no chat ID was invented and no scenario binding was published to this chat.");
            }
        }

        const selected = getContext();
        // Re-verify the card still loads after any character/chat refresh.
        if (!selected.characters?.[characterId]) throw new Error("Host Character Card could not be loaded after selection.");
        const previousLock = capturePreviousLock(selected);
        const currentBinding = selected.chatMetadata?.functionlabScenarioBinding;
        const rebinding = Boolean(currentBinding && currentBinding.blueprintId &&
            currentBinding.blueprintId !== String(source.id ?? source.displayName ?? ''));
        const shouldStartNewChat = cardVersionChanged || forceNewChat || (Array.isArray(selected.chat) && (selected.chat.length > 1 || selected.chat.some(message => message.is_user)));

        if (shouldStartNewChat) startTransition();
        try {
            if (shouldStartNewChat) await startNewChat(selected);
            const finalContext = getContext();
            finalContext.chatMetadata ||= {}; delete finalContext.chatMetadata.functionlabScenarioDetached;
            await bindBlueprint(finalContext, source, getStorage(), {
                characterAvatar: getStableAvatar(selected.characters?.[characterId]),
                rawSourceHash,
                ...(typeof rawSourceText === "string" ? { rawSourceText } : {}),
                ...(normalizedIndex != null ? { normalizedIndex } : {}),
                forceRebind: rebinding,
                expectedPreviousLock: rebinding ? previousLock : null,
                ...(shouldStartNewChat ? { expectedRebindOwner: getChatKey(selected) } : {}),
            });
            if (deps.persistStateAfterBind !== false) await persistState(finalContext);
            return { context: finalContext, chatKey: getChatKey(finalContext), characterId };
        } catch (error) {
            if (createdCard) {
                throw new Error("Scenario import failed: the Host Character Card was created but binding the scenario to the new chat failed (" + (error?.message || String(error)) + "). On retry, the existing Host Character Card will be reused instead of creating a duplicate.");
            }
            throw error;
        } finally {
            await releaseTransition();
        }
    } finally {
        await releaseTransition();
    }
}

export function resolveScenarioCoverUrl(source) {
 const cover=source?.mainImage||source?.avatarURL||source?.cover;
 const path=typeof cover==="object"?(cover.url||cover.path||cover.src):cover;
 if(typeof path!=="string"||!path.trim())return "";
 if(/^(https?:\/\/|data:|blob:)/i.test(path))return path;
 return "https://fictionlab.ai/image-cdn/"+path.replace(/^\/+/, "");
}
export async function setScenarioCoverForCharacter(source,deps) {
 const {getContext,unshallowCharacter,findCharacterByScenarioId,confirmReplace,fetchImage,getRequestHeaders,uploadAvatar,refreshAvatar,showStatus}=deps;
 let context=getContext();
 if(typeof unshallowCharacter==="function") {
  for(let i=0;i<(context.characters||[]).length;i++) if(context.characters[i]?.shallow) await unshallowCharacter(context,i);
 }
 context=getContext();
 const characterId=await findCharacterByScenarioId(context,String(source?.id??source?.displayName??""));
 if(characterId<0){showStatus("No Host Character Card matches this scenario ID. Import or start this scenario first.");return {ok:false,reason:"character-not-found"};}
 const character=context.characters?.[characterId];
 const url=resolveScenarioCoverUrl(source);
 if(!url){showStatus("This scenario does not contain a cover image.");return {ok:false,reason:"cover-missing"};}
 const approved=await confirmReplace(character);
 if(!approved)return {ok:false,reason:"cancelled"};
 let phase="download";
 try {
  const blob=await fetchImage(url);
  phase="upload";
  const headers=getRequestHeaders();
  await uploadAvatar({context,character,characterId,blob,url,headers});
  phase="refresh";
  await refreshAvatar({context,character,characterId});
  showStatus("Scenario cover updated for "+(character.name||character.avatar)+".");
  return {ok:true,characterId,url};
 } catch(error) {
  const message=phase==="download"?"Could not download the scenario cover (the image host may block browser CORS). Save this image and set it manually in SillyTavern: "+url:"The scenario cover could not be uploaded or refreshed in SillyTavern: "+(error?.message||String(error));
  showStatus(message);
  return {ok:false,reason:"cover-fetch-or-upload-failed",url,error};
 }
}



export function detectScenarioImageExtension(bytes) {
 if(!(bytes instanceof Uint8Array)) bytes=new Uint8Array(bytes||[]);
 if(bytes.length>=12&&bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50)return "webp";
 if(bytes.length>=8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a)return "png";
 if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return "jpg";
 if(bytes.length>=6&&bytes[0]===0x47&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x38&&(bytes[4]===0x37||bytes[4]===0x39)&&bytes[5]===0x61)return "gif";
 return "";
}
export async function fetchScenarioImageBlob(url,{fetchImpl=globalThis.fetch,timeoutMs=10000}={}) {
 if(typeof url!=="string"||!/^https?:\/\//i.test(url))throw new Error("Scenario image URL must use HTTP or HTTPS.");
 const candidates=[url,"/proxy/"+encodeURIComponent(url)];
 const withoutProtocol=url.replace(/^https?:\/\//i,"");
 candidates.push("https://wsrv.nl/?url="+encodeURIComponent(withoutProtocol)+"&output=webp&q=85");
 const failures=[];
 for(const candidate of candidates){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await fetchImpl(candidate,{signal:controller.signal,cache:"no-cache"});
   if(!response?.ok)throw new Error("HTTP "+(response?.status??"request failed"));
   const bytes=new Uint8Array(await response.arrayBuffer());
   const ext=detectScenarioImageExtension(bytes);
   if(!ext)throw new Error("Response did not contain a supported image signature.");
   const mime={webp:"image/webp",png:"image/png",jpg:"image/jpeg",gif:"image/gif"}[ext];
   return new Blob([bytes],{type:mime});
  }catch(error){failures.push(error?.message||String(error));}
  finally{clearTimeout(timer);}
 }
 throw new Error("All scenario image download methods failed: "+failures.join("; "));
}

export function mergeDateExtractorConfig(existing = {}, pattern = "") {
 const trimmed = String(pattern || "").trim();
 if (!trimmed) return null;
 const prior = existing?.dateExtractor && typeof existing.dateExtractor === "object" ? structuredClone(existing.dateExtractor) : {};
 return { ...prior, pattern: trimmed, group: prior.group ?? 1 };
}

export async function refreshScenarioAvatarImages({ context, character, document: doc = globalThis.document, fetchImpl = globalThis.fetch, cacheBust = Date.now() }) {
 const file=String(character?.avatar||'').split('/').pop();
 if(!file) throw new Error('Character avatar filename is missing.');
 const thumbnail=typeof context?.getThumbnailUrl==='function' ? context.getThumbnailUrl('avatar',file) : '';
 const full='/characters/'+encodeURIComponent(file);
 const bust=value=>{if(!value)return '';const url=new URL(value,globalThis.location?.href||'http://localhost/');url.searchParams.set('flcb',String(cacheBust));return url.href;};
 const thumbnailUrl=bust(thumbnail), fullUrl=bust(full);
 const preloadResults = await Promise.allSettled([thumbnail,full].filter(Boolean).map(url=>fetchImpl(url,{cache:'reload'})));
 for (const result of preloadResults) if (result.status === 'rejected') console.warn('[FictionLab] Avatar cache preload failed; refreshing visible images anyway.', result.reason);
 for(const image of doc?.querySelectorAll?.('img[src]')||[]) {
  const current=image.getAttribute('src')||image.src||'';
  let url; try{url=new URL(current,globalThis.location?.href||'http://localhost/');}catch{continue;}
  const queryFile=url.searchParams.get('file');
  let pathFile='';try{pathFile=decodeURIComponent(url.pathname.split('/').pop()||'');}catch{}
  if(queryFile===file||pathFile===file){url.searchParams.set('flcb',String(cacheBust));image.setAttribute('src',url.href);}
 }
 return {thumbnailUrl,fullUrl};
}


const DEFAULT_ZIP_UNPACK_LIMIT = 64 * 1024 * 1024;
function validateZipEntryPath(path) {
 if(typeof path!=="string"||!path||path.includes(String.fromCharCode(0))||path.startsWith("/")||/^[A-Za-z]:/.test(path)||path.includes(String.fromCharCode(92)))throw new Error("Unsafe ZIP archive path: "+String(path));
 const normalized=path.endsWith("/")?path.slice(0,-1):path;
 if(!normalized||normalized.split("/").some(part=>{let decoded;try{decoded=decodeURIComponent(part);}catch{return true;}return !decoded||decoded===".."||decoded==="."||decoded.includes("/")||decoded.includes(String.fromCharCode(92))||decoded.includes(String.fromCharCode(0));}))throw new Error("Unsafe ZIP archive path: "+path);
 return normalized;
}
function isZipJunkPath(path) {
 const clean=path.endsWith("/")?path.slice(0,-1):path;
 return clean.split("/").some(part=>part==="__MACOSX") || [".ds_store","thumbs.db"].includes(clean.split("/").pop().toLowerCase());
}
function findZipEnd(bytes) {
 const min=Math.max(0,bytes.length-65557);
 for(let i=bytes.length-22;i>=min;i--)if(bytes[i]===0x50&&bytes[i+1]===0x4b&&bytes[i+2]===0x05&&bytes[i+3]===0x06)return i;
 return -1;
}
async function inflateZipEntry(compressed,maxOutputBytes,options={}) {
 const DS=options.DecompressionStream||globalThis.DecompressionStream;
 if(typeof DS!=="function")throw new Error("Safe bounded ZIP inflation is unavailable; refusing deflated archive rather than risk an unpacked-size overflow.");
 let reader;
 try {
  reader=new Blob([compressed]).stream().pipeThrough(new DS("deflate-raw")).getReader();
  const chunks=[];let total=0;
  while(true){const {done,value}=await reader.read();if(done)break;const chunk=value instanceof Uint8Array?value:new Uint8Array(value);total+=chunk.byteLength;if(total>maxOutputBytes){try{await reader.cancel();}catch{}throw new Error("ZIP archive exceeds the configured unpacked size limit.");}chunks.push(chunk);}
  const output=new Uint8Array(total);let offset=0;for(const chunk of chunks){output.set(chunk,offset);offset+=chunk.length;}return output;
 } catch(error) {try{await reader?.cancel();}catch{}throw new Error(/size limit/i.test(error?.message||"")?error.message:"ZIP deflate extraction failed; no unbounded inflater fallback is permitted: "+(error?.message||String(error)));}
}
async function readZipEntryBounded(entry,maxOutputBytes) {
 if(typeof entry?.internalStream!=="function")throw new Error("JSZip does not expose a bounded streaming reader; refusing archive.");
 return await new Promise((resolve,reject)=>{const stream=entry.internalStream("uint8array"),chunks=[];let total=0,settled=false;
  const fail=error=>{if(settled)return;settled=true;try{stream.pause();}catch{}reject(error);};
  stream.on("data",chunk=>{if(settled)return;const bytes=chunk instanceof Uint8Array?chunk:new Uint8Array(chunk);total+=bytes.byteLength;if(total>maxOutputBytes){fail(new Error("ZIP archive exceeds the configured unpacked size limit."));return;}chunks.push(bytes);}).on("error",fail).on("end",()=>{if(settled)return;settled=true;const output=new Uint8Array(total);let offset=0;for(const chunk of chunks){output.set(chunk,offset);offset+=chunk.length;}resolve(output);});
  stream.resume();
 });
}
function crc32(bytes) {
 let crc=0xffffffff;
 for(const byte of bytes){crc^=byte;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return (crc^0xffffffff)>>>0;
}
async function readZipWithNativeInflater(bytes,options={}) {
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),end=findZipEnd(bytes);
 if(end<0)throw new Error("Malformed ZIP archive: end-of-central-directory record is missing.");
 const disk=view.getUint16(end+4,true),centralDisk=view.getUint16(end+6,true),entries=view.getUint16(end+10,true),centralSize=view.getUint32(end+12,true),centralOffset=view.getUint32(end+16,true);
 if(disk||centralDisk||view.getUint16(end+8,true)!==entries||entries===0xffff||centralOffset===0xffffffff||centralSize===0xffffffff)throw new Error("Unsupported ZIP archive layout (multi-disk or ZIP64).");
 if(centralOffset+centralSize>end||centralOffset+centralSize>bytes.length)throw new Error("Malformed ZIP archive: central directory is outside the file.");
 const max=options.maxUnpackedBytes??DEFAULT_ZIP_UNPACK_LIMIT;
 let offset=centralOffset,total=0;const files=new Map();
 for(let n=0;n<entries;n++){
  if(offset+46>bytes.length||view.getUint32(offset,true)!==0x02014b50)throw new Error("Malformed ZIP archive: invalid central directory entry.");
  const flags=view.getUint16(offset+8,true),method=view.getUint16(offset+10,true),crc=view.getUint32(offset+16,true),compressedSize=view.getUint32(offset+20,true),uncompressedSize=view.getUint32(offset+24,true);
  const nameLength=view.getUint16(offset+28,true),extraLength=view.getUint16(offset+30,true),commentLength=view.getUint16(offset+32,true),localOffset=view.getUint32(offset+42,true);
  if(offset+46+nameLength+extraLength+commentLength>bytes.length)throw new Error("Malformed ZIP archive: truncated filename or metadata.");
  const name=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(offset+46,offset+46+nameLength));
  const safeName=validateZipEntryPath(name);
  if(flags&1)throw new Error("Encrypted ZIP entries are not supported: "+safeName);
  if(compressedSize===0xffffffff||uncompressedSize===0xffffffff||localOffset===0xffffffff)throw new Error("ZIP64 entries are not supported.");
  if(uncompressedSize>max||total+uncompressedSize>max)throw new Error("ZIP archive exceeds the "+Math.round(max/1024/1024)+" MB unpacked size limit.");
  if(!name.endsWith("/")){
   if(localOffset+30>bytes.length||view.getUint32(localOffset,true)!==0x04034b50)throw new Error("Malformed ZIP archive: invalid local file header for "+safeName);
   const localFlags=view.getUint16(localOffset+6,true),localMethod=view.getUint16(localOffset+8,true),localNameLength=view.getUint16(localOffset+26,true),localExtraLength=view.getUint16(localOffset+28,true),localNameStart=localOffset+30,localNameEnd=localNameStart+localNameLength,dataStart=localNameEnd+localExtraLength,dataEnd=dataStart+compressedSize;
   if(localFlags!==flags||localMethod!==method)throw new Error("Malformed ZIP archive: local and central metadata do not match for "+safeName);
   if(localNameEnd>bytes.length||new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(localNameStart,localNameEnd))!==name)throw new Error("Malformed ZIP archive: local and central filenames do not match for "+safeName);
   if(dataEnd>centralOffset||dataEnd>bytes.length||dataStart<0)throw new Error("Malformed ZIP archive: truncated file data for "+safeName);
   const compressed=bytes.subarray(dataStart,dataEnd);
   let data;
   if(method===0)data=new Uint8Array(compressed);
   else if(method===8)data=await inflateZipEntry(compressed,max-total,options);
   else throw new Error("Unsupported ZIP compression method "+method+" for "+safeName);
   if(data.length!==uncompressedSize||crc32(data)!==crc)throw new Error("ZIP entry is corrupt or has an invalid checksum: "+safeName);
   total+=data.byteLength;
   if(!isZipJunkPath(safeName)){if(files.has(safeName))throw new Error("Duplicate ZIP entry path: "+safeName);files.set(safeName,data);}
  }
  offset+=46+nameLength+extraLength+commentLength;
 }
 if(offset!==centralOffset+centralSize)throw new Error("Malformed ZIP archive: central directory size does not match its entries.");
 return files;
}
export async function extractCanonicalZip(file,options={}) {
 if(!file)throw new Error("Choose a valid .zip archive.");
 const bytes=await readScenarioFileBytes(file,options);
 if(bytes.length<22||bytes[0]!==0x50||bytes[1]!==0x4b)throw new Error("Malformed ZIP archive: ZIP signature is missing.");
 const win=options.window||globalThis.window;
 const JSZip=options.JSZip??win?.SillyTavern?.libs?.JSZip??win?.JSZip??globalThis.SillyTavern?.libs?.JSZip??globalThis.JSZip;
 let files;
 if(JSZip?.loadAsync) {
  try {
   const archive=await JSZip.loadAsync(bytes,{checkCRC32:true});
   files=new Map();
   let totalUnpacked=0;
   const maxUnpacked=options.maxUnpackedBytes??DEFAULT_ZIP_UNPACK_LIMIT;
   for(const [name,entry] of Object.entries(archive.files)){
    if(typeof entry.unsafeOriginalName==="string")validateZipEntryPath(entry.unsafeOriginalName);
    const safe=validateZipEntryPath(name);
    if(entry.dir||isZipJunkPath(safe))continue;
    const declaredSize=entry._data?.uncompressedSize;
    if(Number.isFinite(declaredSize)&&totalUnpacked+declaredSize>maxUnpacked)throw new Error("ZIP archive exceeds the configured unpacked size limit.");
    const data=await readZipEntryBounded(entry,maxUnpacked-totalUnpacked);
    totalUnpacked+=data.byteLength;
    if(files.has(safe))throw new Error("Duplicate ZIP entry path: "+safe);
    files.set(safe,data);
   }
  } catch(error) { throw new Error("Could not extract ZIP archive: "+(error?.message||String(error))); }
 } else files=await readZipWithNativeInflater(bytes,options);
 const manifests=[...files.keys()].filter(path=>path==="manifest.json"||path.endsWith("/manifest.json"));
 if(manifests.length!==1)throw new Error("ZIP archive must contain exactly one manifest.json at its root or inside one top-level folder.");
 const manifestPath=manifests[0],prefix=manifestPath==="manifest.json"?"":manifestPath.slice(0,-"manifest.json".length);
 if(prefix&&prefix.split("/").filter(Boolean).length!==1)throw new Error("ZIP manifest must be at the root or one level inside a single top-level folder.");
 const stripped=new Map();
 for(const [path,data] of files){
  validateZipEntryPath(path);
  if(prefix&&!path.startsWith(prefix))throw new Error("ZIP archive contains files outside its manifest folder: "+path);
  const relative=prefix?path.slice(prefix.length):path;
  if(!relative)continue;
  validateZipEntryPath(relative);
  stripped.set(relative,data);
 }
 if(!stripped.has("manifest.json"))throw new Error("ZIP manifest could not be located after folder normalization.");
 return stripped;
}
