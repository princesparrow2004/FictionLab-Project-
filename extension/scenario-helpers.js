export function selectScenarioImportFiles(inputFiles = []) {
 const files=Array.from(inputFiles||[]);
 const sourceFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("raw/source.json"))||files.find(f=>f.name==="source.json")||(files.length===1&&/\.json$/i.test(files[0].name)?files[0]:null);
 const manifestFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("manifest.json"))||null;
 return {sourceFile,manifestFile,isPackageFolder:!!manifestFile};
}
export function findScenarioCharacter(characters=[],scenarioId){return characters.findIndex(ch=>String(ch?.data?.extensions?.fictionlab?.scenarioId??"")===String(scenarioId));}
export async function findScenarioCharacterAfterUnshallow(context,scenarioId){const initial=context.characters||[];for(let i=0;i<initial.length;i++)if(initial[i]?.shallow&&typeof context.unshallowCharacter==="function")await context.unshallowCharacter(i);return findScenarioCharacter(context.characters||initial,scenarioId);}
export function getStableCharacterAvatar(character){return typeof character?.avatar==="string"&&character.avatar?character.avatar:null;}
export function readFictionLabSettings(root={}){const x=root.fictionlab||{};return{mode:["full-match","full-scenario"].includes(x.mode)?x.mode:"full-match",cap:Math.max(0,Number(x.cap)||0),capUnit:x.capUnit==="tokens"?"tokens":"characters",scanDepth:Math.max(1,Math.min(200,Number(x.scanDepth)||12)),adapters:structuredClone(x.adapters||{})};}
export function writeFictionLabSettings(root={},settings={}){root.fictionlab={...(root.fictionlab||{}),mode:settings.mode,cap:settings.cap,capUnit:settings.capUnit,scanDepth:settings.scanDepth,adapters:structuredClone(settings.adapters||root.fictionlab?.adapters||{})};return root.fictionlab;}

export function getUniqueScenarioAvatarFilename(characters = [], scenarioId = "") {
 const safe=String(scenarioId).replace(/[^a-z0-9_-]+/gi,"-").slice(0,48)||"scenario";
 const used=new Set((characters||[]).map(ch=>String(ch?.avatar||"").split("/").pop().replace(/\.[^.]+$/,"").toLowerCase()));
 const base="fictionlab-"+safe;
 if(!used.has(base.toLowerCase()))return base;
 let suffix=2;
 while(used.has((base+"-"+suffix).toLowerCase()))suffix++;
 return base+"-"+suffix;
}
export async function startScenarioChatWithSource(source,deps) {
 const {getContext,findCharacter,createCharacter,writeCharacterBinding,selectCharacter,startNewChat,bindBlueprint,persistState,getStorage,getStableAvatar,getChatKey}=deps;
 let context=getContext();
 let characterId=await findCharacter(context,source);
 if(characterId<0)characterId=await createCharacter(context,source);
 context=getContext();
 if(!context.characters?.[characterId])throw new Error("Host Character Card could not be loaded.");
 await writeCharacterBinding(context,characterId,source);
 await selectCharacter(context,characterId);
 const selected=getContext();
 if(Array.isArray(selected.chat)&&(selected.chat.length>1||selected.chat.some(message=>message.is_user)))await startNewChat(selected);
 const finalContext=getContext();
 await bindBlueprint(finalContext,source,getStorage(),{characterAvatar:getStableAvatar(finalContext.characters?.[characterId])});
 await persistState(finalContext);
 return {context:finalContext,chatKey:getChatKey(finalContext),characterId};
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
export async function fetchScenarioImageBlob(url,{context={},fetchImpl=globalThis.fetch,timeoutMs=10000,proxyEnabled}={}) {
 if(typeof url!=="string"||!/^https?:\/\//i.test(url))throw new Error("Scenario image URL must use HTTP or HTTPS.");
 const enabled=proxyEnabled??context?.power_user?.proxy_enabled??globalThis.power_user?.proxy_enabled??false;
 const candidates=[url];
 if(enabled)candidates.push("/proxy/"+encodeURIComponent(url));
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

export async function refreshScenarioAvatarImages({ context, character, document: doc = globalThis.document, fetchImpl = globalThis.fetch, cacheBust = Date.now() }) {
 const file=String(character?.avatar||'').split('/').pop();
 if(!file) throw new Error('Character avatar filename is missing.');
 const thumbnail=typeof context?.getThumbnailUrl==='function' ? context.getThumbnailUrl('avatar',file) : '';
 const full='/characters/'+encodeURIComponent(file);
 const bust=value=>{if(!value)return '';const url=new URL(value,globalThis.location?.href||'http://localhost/');url.searchParams.set('flcb',String(cacheBust));return url.href;};
 const thumbnailUrl=bust(thumbnail), fullUrl=bust(full);
 await Promise.all([thumbnail,full].filter(Boolean).map(url=>fetchImpl(url,{cache:'reload'})));
 for(const image of doc?.querySelectorAll?.('img[src]')||[]) {
  const current=image.getAttribute('src')||image.src||'';
  let url; try{url=new URL(current,globalThis.location?.href||'http://localhost/');}catch{continue;}
  const queryFile=url.searchParams.get('file');
  let pathFile='';try{pathFile=decodeURIComponent(url.pathname.split('/').pop()||'');}catch{}
  if(queryFile===file||pathFile===file){url.searchParams.set('flcb',String(cacheBust));image.setAttribute('src',url.href);}
 }
 return {thumbnailUrl,fullUrl};
}
