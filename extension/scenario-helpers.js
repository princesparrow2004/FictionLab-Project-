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
