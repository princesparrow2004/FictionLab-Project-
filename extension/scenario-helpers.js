export function selectScenarioImportFiles(inputFiles = []) {
 const files=Array.from(inputFiles||[]);
 const sourceFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("raw/source.json"))||files.find(f=>f.name==="source.json")||(files.length===1&&/\\.json$/i.test(files[0].name)?files[0]:null);
 const manifestFile=files.find(f=>String(f.webkitRelativePath||"").endsWith("manifest.json"))||null;
 return {sourceFile,manifestFile,isPackageFolder:!!manifestFile};
}
export function findScenarioCharacter(characters=[],scenarioId){return characters.findIndex(ch=>String(ch?.data?.extensions?.fictionlab?.scenarioId??"")===String(scenarioId));}
export async function findScenarioCharacterAfterUnshallow(context,scenarioId){const initial=context.characters||[];for(let i=0;i<initial.length;i++)if(initial[i]?.shallow&&typeof context.unshallowCharacter==="function")await context.unshallowCharacter(i);return findScenarioCharacter(context.characters||initial,scenarioId);}
export function getStableCharacterAvatar(character){return typeof character?.avatar==="string"&&character.avatar?character.avatar:null;}
export function readFictionLabSettings(root={}){const x=root.fictionlab||{};return{mode:["full-match","full-scenario"].includes(x.mode)?x.mode:"full-match",cap:Math.max(0,Number(x.cap)||0),capUnit:x.capUnit==="tokens"?"tokens":"characters",scanDepth:Math.max(1,Math.min(200,Number(x.scanDepth)||12)),adapters:structuredClone(x.adapters||{})};}
export function writeFictionLabSettings(root={},settings={}){root.fictionlab={...(root.fictionlab||{}),mode:settings.mode,cap:settings.cap,capUnit:settings.capUnit,scanDepth:settings.scanDepth,adapters:structuredClone(settings.adapters||root.fictionlab?.adapters||{})};return root.fictionlab;}
