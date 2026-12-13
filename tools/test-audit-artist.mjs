// Offline regressions for independent audit #3, #4, #7, #8 and #9. No external requests.
// Usage: node tools/test-audit-artist.mjs [checkout]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const checkout=(process.argv[2]||fileURLToPath(new URL('../',import.meta.url)));
const app=fs.readFileSync(path.join(checkout,'src/Upload-Assistant.application.js'),'utf8');
const boot='    installArtistNetworkBridge();\n    bootWhenReady();';
const results={};
const ignore=()=>{};
class El {constructor(initial=''){this.value=initial} dispatchEvent(){}}
function runtime(extra={}) {
  const company=new El(),src=new El(),nodes=new Map([['#company',company],['#source',src]]);
  const data=new Map();
  const win={addEventListener:ignore};win.top=win.window=win;
  const context={window:win, document:{addEventListener:ignore,querySelector:(s)=>nodes.get(s)||null,querySelectorAll:()=>[],getElementById:(s)=>nodes.get('#'+s)||null},
   localStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},
   location:{pathname:'/offline-test',search:''}, navigator:{},
   Blob,TextEncoder,TextDecoder,URL,URLSearchParams,Event:class{}, Element:El, HTMLElement:El,HTMLInputElement:El,HTMLTextAreaElement:El,
   setInterval:ignore,clearInterval:ignore,setTimeout:ignore,clearTimeout:ignore,
   console:{log:ignore, debug:ignore,warn:ignore,error:console.error},
   company,src, environment: null, ...extra};
  assert(app.includes(boot));
  vm.runInNewContext(app.replace(boot,'    window.__run = (test) => eval("("+test+")()");'),context);
  const run=cb=>win.__run(String(cb));
  run(()=>{
    log = (type,label,e)=>{if(label==='Lookup failed')throw e;};
    showToast = (message,type,ms,actions)=>{window.lastToast=message;window.undo=actions?.[0]?.run;return {remove(){}};};
    noteActivity=renderDiscogsPanel=renderArtistCheck=markDiscogsAttention=autoCheckAlbumArtists=()=>{};
    checkNeteaseExisting=resolveCircleArtists=async()=>{};
    findAlbumFormInstance=()=>null;
    claimLinks=()=>{};
    Object.assign(state.discogs,{autoFill:true,token:'mock',bandcamp:false,musicbrainz:false,apple:false,deezer:false,vocadb:false});
    state.labContext={album:'Rainfall',artist:'Andrew Bell',releaseId:'111',tracks:[{key:'local1',trackNo:1,duration:176,title:'Rainfall'}]};
    window.single=(id,source='discogs',alt=false)=>({id:String(id),source,title:alt?'First Frost':'Rainfall',artists:[{name:alt?'Zoey Law':'Andrew Bell'}],year:'2020',labels:[{name:'Label '+id}],tracklist:[{position:'1',title:alt?'First Frost':'Rainfall',duration:'2:56'}],uri:source==='musicbrainz'?'https://musicbrainz.org/release/00000000-0000-0000-0000-000000000222':'https://www.discogs.com/release/'+id});
  });
  return run;
}
const log=(key,obj)=>{results[key]=JSON.parse(JSON.stringify(obj));console.log(key,JSON.stringify(obj));};
log('artistEvidence',await runtime()(async()=>{
  const sample=async({albumNames=['Dawnlight','Duskfall'],works=['Dawnlight','Duskfall'],rivals=false,library=false,strict=false,unlinked=false}={})=>{
    const name='Andrew Bell';
    state.artistPool.artists=library?[{artistId:17,artistName:name,normalizedName:normalizeArtistName(name)}]:[];
    state.artistCheck.items=[];
    persistArtistPool=()=>{};
    state.discogs.strictNames=strict;
    const release=window.single('111');
    release.artists[0].id='7890';
    state.discogs.releases.set(release.id,release);
    Object.assign(state.discogs,{status:unlinked?'idle':'ready',selectedId:unlinked?null:release.id});
    neteaseCandidates=async()=> (rivals?[17,28]:[17]).map(id=>({id,name,alias:[],albumSize:2}));
    neteaseAlbums=async id=>albumNames.map((name,i)=>({name,id:id*100+i,main:true,artists:['Andrew Bell']}));
    neteaseSongs=async()=>[];
    discogsWorks=async()=>works.map((title,i)=>({title,year:2012+i,role:'Main'}));
    discogsWorksPage=async()=>({pages:1,works:await discogsWorks()});
    discogsRequest=async()=>({results:[{id:'7890',title:'Andrew Bell'}]});
    for(const map of Object.values(state.artistCheck.cache))map.clear();
    const item=collectArtistItems()[0];
    await resolveArtistItem(item,()=>false);
    if(item.status==='error')throw new Error(item.note);
    state.artistCheck.expanded.add(item.key);
    const markup=artistItemMarkup(item);
    return {confidence:item.confidence,selected:item.chosenId,needsWork:artistNeedsWork(item),duplicatePages:item.duplicatePages,unconfirmed:item.worksUnconfirmed,
            verdict:item.library?.verdict,refs:state.artistPool.artists[0]?.refs,sourceCount:item.workCount,overlaps:item.candidates[0].albumOverlap,
            saysChoose:markup.includes('可能是重复页，请自己选'),nextMatch:poolMatchForItem({name,discogsId:'7890'})?.tier};
  };
  return {positive:await sample(),twoEditions:await sample({works:['Dawnlight'],albumNames:['Dawnlight','Dawnlight (Deluxe Edition)']}),
    duplicate:await sample({rivals:true}),duplicateLib:await sample({rivals:true,library:true}),
    strict:await sample({unlinked:true,strict:true}),strictLib:await sample({unlinked:true,strict:true,library:true})};
}));
assert.equal(results.artistEvidence.positive.confidence,'high');
assert.equal(results.artistEvidence.twoEditions.overlaps.length,1);
assert.notEqual(results.artistEvidence.twoEditions.confidence,'high');
assert.notEqual(results.artistEvidence.duplicateLib.nextMatch,'id');
assert.equal(results.artistEvidence.duplicateLib.needsWork,true);
assert.notEqual(results.artistEvidence.strictLib.nextMatch,'id');
assert.equal(results.artistEvidence.strictLib.needsWork,true);
log('failedRival',await runtime()(async()=>{
  state.discogs.strictNames=true;
  state.labContext.releaseId=null;
  const name='Andrew Bell';
  const calls=[];
  discogsRequest=async()=>({results:[{id:16,title:name},{id:27,title:name+' (2)'}]});
  let fails=true;
  discogsWorksAround=async id=>{calls.push(id);if(fails&&id==='27')throw new Error('503 mock');return [{title:'Rainfall'}]};
  discogsWorks=async()=>[{title:'Dawnlight'},{title:'Duskfall'}];
  neteaseCandidates=async()=>[{id:17,name}];
  neteaseAlbums=async()=>[{name:'Dawnlight',main:true},{name:'Duskfall',main:true}];
  moreArtistWorks=async()=>null;
  const sample=async()=>{
    state.artistCheck.items=[];
    const item=collectArtistItems()[0];
    await resolveArtistItem(item,()=>false);
    if(item.status==='error')throw new Error(item.note);
    return {id:item.discogsId,confidence:item.confidence,chosen:item.chosenId,ambiguous:item.discogsAmbiguous,failed:item.discogsFailed,calls:calls.slice()};
  };
  const first=await sample();fails=false;
  const retry=await sample();
  state.artistCheck.cache.discogsArtistByName.clear();
  return {first,retry,coldRetry:await sample()};
}));
assert.notEqual(results.failedRival.first.confidence,'high');
assert.equal(results.failedRival.first.failed,true);
assert.deepEqual(results.failedRival.retry.calls,['16','27','16','27']);
assert.equal(results.failedRival.retry.confidence,'medium');
assert.equal(results.failedRival.coldRetry.confidence,'medium');
log('partialSongPage',await runtime({fetch:()=>{throw new Error('unexpected')}})(async()=>{
  crossTabSlot=async()=>{};
  const item={key:'d:111',name:'Andrew Bell',aliases:new Set(),discogsId:'111',status:'done',candidates:[{id:7890,name:'Andrew Bell',albumCount:2}]};
  state.artistCheck.items=[item];
  let fail=true;const offsets=[];
  fetch=async path=>{
    const offset=Number(new URL(path,'https://example.invalid').searchParams.get('offset'));offsets.push(offset);
    return {ok:true,json:async()=>offset===0?{code:200,songs:Array.from({length:100},(_,i)=>({name:'Other '+i})),more:true}:fail?{code:500,message:'mock failure'}:{code:200,songs:[{name:'Dawnlight'},{name:'Duskfall'}],more:false}};
  };
  loadDiscogsRelease=async()=>({artists:[{id:'111'}],tracklist:[{title:'Dawnlight'},{title:'Duskfall'}]});
  discogsWorks=async()=>[{id:789,title:'Winter',role:'Main'}];
  scoreArtistCandidates(item);
  const before=item.confidence;
  const sample=async()=>{
    await compareArtistTracks(item.key,{auto:true});
    return {confidence:item.confidence,checked:item.candidates[0].trackEvidenceChecked,songs:item.candidates[0].songCount,offsets:offsets.slice()};
  };
  const first=await sample();fail=false;
  const retry=await sample();
  state.artistCheck.cache.neteaseSongs.clear();
  return {before,first,retry,coldRetry:await sample()};
}));
assert.equal(results.partialSongPage.first.confidence,'medium');
assert.equal(results.partialSongPage.retry.confidence,'high');
assert.equal(results.partialSongPage.coldRetry.confidence,'high');

log('mbOrder',await runtime()(async()=>{
  const name='Andrew Bell';
  state.labContext.releaseId=null;
  Object.assign(state.discogs,{musicbrainz:true,strictNames:true,status:'ready',selectedId:'999'});
  const selected=window.single('999','deezer');
  const page=(id,matched)=>{
    const r=window.single('mb:'+id,'musicbrainz');
    r.artists[0].mbid=id;
    if(!matched){r.tracklist[0].title='Unrelated Song';r.tracklist[0].duration='8:20';}
    return r;
  };
  const bad=page('wrong',false),good=page('right',true);
  const db={'17':['Moonwalker','Floorboards'],'28':['Snowfall','Summerwalk']};
  mbArtistLinks=async mbid=>({mbid,name,verifiedAliases:[],aliases:[],discogs:[mbid==='wrong'?'17':'28'],bandcamp:[]});
  discogsWorks=async id=>db[id].map(title=>({title,role:'Main'}));
  neteaseAlbums=async id=>db[id].map(name=>({name,main:true}));
  neteaseCandidates=async()=>[17,28].map(id=>({id,name}));
  const sample=async list=>{
    state.artistCheck.items=[];state.discogs.releases.clear();
    for(const r of [selected,...list])state.discogs.releases.set(r.id,r);
    state.discogs.candidates=[selected,good,bad].map(r=>({...discogsSummaryFromRelease(r),...scoreDiscogsRelease(r,state.labContext),loaded:true}));
    const item=collectArtistItems()[0];
    await resolveArtistItem(item,()=>false);
    if(item.status==='error')throw new Error(item.note);
    return {confidence:item.confidence,chosen:item.chosenId,mb:item.mb?.mbid,via:item.identityVia,
      strong:state.discogs.candidates.map(x=>[x.id,x.strong]),merged:computeMergeGroup().members.map(x=>x.id)};
  };
  return {wrongFirst:await sample([bad,good]),rightFirst:await sample([good,bad])};
}));
assert.equal(results.mbOrder.wrongFirst.chosen,28);
assert.equal(results.mbOrder.rightFirst.chosen,28);
