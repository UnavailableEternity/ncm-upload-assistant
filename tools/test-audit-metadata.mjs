// Upload Assistant 3.1.4 — read-only behavioral probes. Positive assertions reproduce both expected and defective behavior on the pinned release.
// Usage: node audit.mjs PATH_TO_V314 [PATH_TO_ARTIST_CASES_JSON] [RESULTS_JSON]. No external requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import path from 'node:path';
const checkout=(process.argv[2]||'.');
const app=fs.readFileSync(path.join(checkout,'src/Upload-Assistant.application.js'),'utf8');
const hash=createHash('sha256').update(app).digest('hex');
const boot='    installArtistNetworkBridge();\n    bootWhenReady();';
const results={sha256:hash};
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
log('undo',await runtime()(async()=>{
  state.discogs.musicbrainz=true;
  const writes=[];
  const apply=applyDiscogsToForm;
  applyDiscogsToForm=(r,opts)=>{const fields=apply(r,opts);if(fields.length)writes.push(fields);return fields;};
  discogsRequest=async()=>window.single('111');
  musicbrainzCandidates=async(ctx,{onCandidate})=>{
    // Discogs tag already pinned and written. The user edits before MB finishes.
    if(company.value!=='Label 111')throw new Error('pin not filled');
    company.value='User edited';src.value+='\nhttps://example.invalid/user';
    const r=window.single('mb:222','musicbrainz');state.discogs.releases.set(r.id,r);
    const c={...discogsSummaryFromRelease(r),...scoreDiscogsRelease(r,ctx),loaded:true};
    onCandidate(c);return {candidates:[c]};
  };
  await runDiscogsLookup({trigger:'files'});
  const before={company:company.value,src:src.value};
  window.undo();
  return {writes,before,after:{company:company.value,src:src.value},toast:window.lastToast};
}));
assert.equal(results.undo.before.company,'User edited');
assert.equal(results.undo.writes[1][0],'资料来源');
assert.equal(results.undo.after.company,'User edited');
assert.equal(results.undo.after.src,'https://example.invalid/user');
log('cacheEdition',await runtime()(async()=>{
  const calls=[];
  loadDiscogsRelease=async id=>{
    if(!state.discogs.releases.has(id)) {
      calls.push(id);
      const r=window.single(id);if(id==='222')r.tracklist[0].duration='3:04';
      state.discogs.releases.set(id,r);
    }
    return state.discogs.releases.get(id);
  };
  const sample=async(trigger='files')=>{
    company.value=src.value='';
    state.discogs.releases.clear();
    await runDiscogsLookup({trigger});
    return {key:lookupCacheKey(state.labContext),tag:state.labContext.releaseId,selected:state.discogs.selectedId,company:company.value,status:state.discogs.message,cached:!!state.discogs.cachedAt};
  };
  const a=await sample();
  state.labContext.releaseId='222';
  const bIdOnly=await sample();
  const bCached=await sample();
  state.labContext.tracks[0].title='Retitled';
  const bTitle=await sample();
  state.discogs.bandcamp=true;
  bandcampCandidates=async()=>({candidates:[]});
  const bSourceSwitch=await sample();
  state.labContext.tracks[0].duration=184;
  const b=await sample();const c=await sample('refresh');
  return {a,b,c,calls,bIdOnly,bCached,bTitle,bSourceSwitch};
}));
assert.equal(results.cacheEdition.b.selected,'222');
assert.equal(results.cacheEdition.bIdOnly.selected,'222');
assert.equal(results.cacheEdition.bCached.cached,true);
assert.equal(results.cacheEdition.bTitle.cached,false);
assert.equal(results.cacheEdition.bSourceSwitch.cached,false);
assert.equal(results.cacheEdition.c.selected,'222');
log('cachedFailure',await runtime()(async()=>{
  Object.assign(state.discogs,{token:'',musicbrainz:true});
  state.labContext.releaseId=null;
  let calls=0;
  musicbrainzCandidates=async ctx=>{
    if(++calls===1)throw new Error('503 mock');
    const r=window.single('mb:222','musicbrainz');
    state.discogs.releases.set(r.id,r);
    return {candidates:[{...discogsSummaryFromRelease(r),...scoreDiscogsRelease(r,ctx),loaded:true}]};
  };
  const original=musicbrainzCandidates;
  musicbrainzCandidates = async (...args) => calls === 2 ? (calls++, {...await original(...args), partialError:'details 503'}) : original(...args);
  const sample=async(trigger='files')=>{
    await runDiscogsLookup({trigger});
    return {calls,cached:!!state.discogs.cachedAt,status:state.discogs.status,source:state.discogs.sourceStatus.musicbrainz,error:state.discogs.sourceErrors.musicbrainz||null,selected:state.discogs.selectedId};
  };
  return {a:await sample(), b:await sample(), c:await sample('refresh'), d:await sample(), e:await sample()};
}));
assert.equal(results.cachedFailure.b.source,'done');
assert.equal(results.cachedFailure.b.calls,2);
assert.equal(results.cachedFailure.c.source,'error');
assert.equal(results.cachedFailure.c.selected,'mb:222');
assert.equal(results.cachedFailure.d.cached,false);
assert.equal(results.cachedFailure.e.cached,true);
log('falseMerge',await runtime()(()=>{
  const a=window.single('mb:111','musicbrainz'), b=window.single('222','discogs',true);
  state.discogs.status='ready';state.discogs.selectedId=a.id;
  state.discogs.candidates=[a,b].map(r=>{
    state.discogs.releases.set(r.id,r);
    return {...discogsSummaryFromRelease(r),loaded:true,...scoreDiscogsRelease(r,state.labContext)};
  });
  const group=computeMergeGroup();
  autoFillFromRelease(a);
  return {candidates:state.discogs.candidates.map(x=>({artist:x.artist,title:x.title,reasons:x.reasons,strong:x.strong,score:x.score})),group:group.sources,primary:a.id,company:company.value,src:src.value};
}));
assert.equal(results.falseMerge.company,'Label mb:111');
log('uiDuration',await runtime()(()=>{
  state.labContext.tracks[0].duration=null;
  const a=window.single('mb:111','musicbrainz'), b=window.single('222','discogs');
  state.discogs.status='ready';state.discogs.selectedId=a.id;
  state.discogs.candidates=[a,b].map(r=>{
    state.discogs.releases.set(r.id,r);
    return {...discogsSummaryFromRelease(r),loaded:true,...scoreDiscogsRelease(r,state.labContext)};
  });
  const html=mergedCardMarkup(computeMergeGroup());
  return {localDuration:state.labContext.tracks[0].duration,reasons:state.discogs.candidates.map(x=>x.reasons),badge:html.match(/ua-merge-badge[^>]*>([^<]+)/i)?.[1]};
}));
assert(results.uiDuration.badge.includes('时长缺失'));
assert(!results.uiDuration.badge.includes('时长吻合'));
console.log('5/5 metadata audit regressions passed');
