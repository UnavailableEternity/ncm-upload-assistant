import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../src/Upload-Assistant.application.js', import.meta.url), 'utf8');
const parts = app.slice(app.indexOf('    const losslessAlbumRequests'), app.indexOf('    function ensureLosslessStyles'))
    + app.slice(app.indexOf('    function losslessInsets'), app.indexOf('    async function openLosslessDialog'))
    + app.slice(app.indexOf('    function songHasLossless'), app.indexOf('    function khzLabel'));
const exposed = '({fetchAlbumSongs,bootAlbumPage,losslessSummary,losslessInsets,watchLosslessInsets,updateLosslessInsets,applyModernAudioQuality})';
const old = {
    code:200, album:{name:'Silence Is Sexy', songs:[
        {id:1433669989,name:'Sabrina',no:1,sqMusic:{bitrate:865000},hrMusic:null},
        {id:1433669990,name:'In Circles',no:3,sqMusic:null,hrMusic:null,hMusic:{bitrate:320000}}
    ]}
};
const modern = {id:1433669990,sq:{br:947000},hr:null,h:{br:320000}};
const lossy = {...modern,sq:null,privilege:{maxBrLevel:'exhigh'}};
function harness(routes = {}) {
    const calls = [];
    const events = new Map();
    const css = new Map();
    const lossless = {root:{}};
    const portal = {getBoundingClientRect:()=>({top:-360}),clientTop:0};
    let queued, count=0;
    const target = {addEventListener:(n,f)=>events.set(n,f),removeEventListener:(n,f)=>{assert.equal(events.get(n),f);events.delete(n)}};
    const top = {addEventListener(){},removeEventListener(){},document:{querySelector:q=>q==='.g-topbar'?{getBoundingClientRect:()=>({top:-360,bottom:-255})}:null}, innerHeight:720};
    const window = {...target, top, innerHeight:1600, frameElement:portal, requestAnimationFrame:f=>{queued=f;return ++count;},cancelAnimationFrame:()=>{queued=null}};
    const document = {documentElement:{style:{getPropertyValue:name=>css.get(name),setProperty:(name,val)=>css.set(name,val)}}};
    const api = vm.runInNewContext(parts+exposed, {
        lossless,window,document,AbortController,setTimeout,clearTimeout,log:()=>{},normalizeText:String,
        fetch:async path=>{
            const stem=path.split('?')[0];
            calls.push(path);
            const result=stem==='/api/album/86799914'?old:routes[stem];
            if (result instanceof Error) throw result;
            return {ok:!!result,status:result?200:404,json:async()=>result};
        }
    });
    return {api,calls,events,css,runFrame:()=>{queued?.();queued=null;}};
}
const compact = items => Array.from(items, x=>[x.id,x.quality,x.lossless,x.lossless===false]);
{
    const {api,calls} = harness({'/api/v1/album/86799914':{code:200,songs:[modern,{id:1433669989,sq:null}] }});
    const p = api.fetchAlbumSongs(86799914);
    assert.equal(p,api.fetchAlbumSongs(86799914),'badge/modal share one fetch');
    const result=await p;
    assert.deepEqual(compact(result.songs),[[1433669989,'无损',true,false],[1433669990,'无损',true,false]]);
    assert.equal(api.losslessSummary(result.songs),'都已有无损');
    assert.deepEqual(calls,['/api/album/86799914','/api/v1/album/86799914']);
}
{
    const {api,calls} = harness({'/api/v3/song/detail':{code:200,songs:[{id:3,sq:{br:800000}},modern]}});
    assert.equal((await api.fetchAlbumSongs(86799914)).songs[1].lossless,true);
    const query=new URLSearchParams(calls[2].split('?')[1]);
    assert.deepEqual(JSON.parse(query.get('c')).map(x=>String(x.id)),['1433669990']);
}
for (const routes of [
    {},
    {'/api/v1/album/86799914':{code:500,songs:[modern]},'/api/v3/song/detail':new Error('timeout')},
    {'/api/v1/album/86799914':{code:200,songs:[{id:2,sq:{br:947000}},{...modern,sq:undefined,privilege:{flLevel:'exhigh',plLevel:'lossless'}}]}},
    {'/api/v1/album/86799914':{code:200,songs:[{...lossy,privilege:{maxBrLevel:'none',dlLevel:'none'}}]}}
]) {
    const {api}=harness(routes);
    const {songs}=await api.fetchAlbumSongs(86799914);
    assert.deepEqual(compact(songs),[[1433669989,'无损',true,false],[1433669990,'320k',null,false]]);
    assert.equal(api.losslessSummary(songs),'1 首音质待核对');
}
{
    const {api,calls}=harness({'/api/v1/album/86799914':{code:200,album:{songs:[lossy]}}});
    assert.equal((await api.fetchAlbumSongs(86799914)).songs[1].lossless,false);
    assert.equal(calls.length,2);
}
{
    const {api,events,css,runFrame} = harness();
    const inset=(height,frame,header,player)=>({...api.losslessInsets(height,frame,{top:0,bottom:720},header,player)});
    const player={top:670,bottom:720};
    assert.deepEqual(inset(720,{top:0,bottom:720},{top:0,bottom:105},player),{top:105,bottom:50});
    assert.deepEqual(inset(720,{top:0,bottom:720},{top:-360,bottom:-255},player),{top:0,bottom:50});
    assert.deepEqual(inset(1600,{top:-360,bottom:1240},{top:-360,bottom:-255},player),{top:360,bottom:570});
    assert.deepEqual(inset(615,{top:105,bottom:720},{top:0,bottom:105},player),{top:0,bottom:50});
    assert.deepEqual(inset(640,{top:0,bottom:640},{top:0,bottom:105},player),{top:105,bottom:0});
    const stop=api.watchLosslessInsets();
    events.get('scroll')();events.get('resize')(); runFrame();
    assert.equal(css.get('--ul-top'),'360px');
    assert.equal(css.get('--ul-bottom'),'520px');
    stop();
    assert.equal(events.size,0);
}
assert.match(app,/checked: song\.lossless === false && !submitted/);
assert.match(app,/lossless\.stopInsets = watchLosslessInsets\(\)/);
assert.match(app,/lossless\.stopInsets\?\.\(\)/);
console.log('Lossless: 7 metadata scenarios + 5 frame geometry cases + events/UI wiring passed');
