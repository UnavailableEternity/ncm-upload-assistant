import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const app = readFileSync(new URL('../src/Upload-Assistant.application.js',import.meta.url),'utf8');
const boot = '    installArtistNetworkBridge();\n    bootWhenReady();';
assert(app.includes(boot));
const ignore = () => {};
const W = { addEventListener: ignore };
W.top = W;
const ctx = {
    window: W,
    document: {querySelector: () => null, addEventListener: ignore},
    location: {pathname:'/offline-test',search:''},
    console: {log:ignore, warn:ignore, debug:ignore, error:console.error},
    TextEncoder, TextDecoder, Blob, URL, URLSearchParams, setTimeout, clearTimeout,
};
vm.runInNewContext(app.replace(boot,'    window.offline = f => eval("(" + f + ")()");'),ctx);
const check = fn => JSON.parse(JSON.stringify(W.offline(String(fn))));
const R = (title,index,duration=180) => ({title,position:String(index+1),duration});
const L = (title,index,duration=180) => ({title,trackNo:index+1,duration,key:'p'+index,discNo:1});
const run = (remote,local) => check('() => {const m=alignReleaseTracks('+JSON.stringify(remote)+','+JSON.stringify(local)+');return {pairs:m.pairs,weak:[...m.weak],conflicts:[...m.conflicts],extra:m.extra}}');

test('real applyArtistsToTracks writes the singer associated with the title, not the slot', () => {
    const result=check(()=>{
        const names=['Alice','Bob'];
        const release={
            id:'111',title:'Rainfall',artists:[{name:'Club'}],
            tracklist:['Dawn','Dusk'].map((title,i)=>({position:String(i+1),title,artists:[{name:names[i]}],duration:'3:00'}))
        };
        const tracks=['Dusk','Dawn'].map((title,i)=>({key:'local'+i,title,duration:180,trackNo:i+1,discNo:1}));
        state.labContext={album:'Rainfall',artist:'Club',tracks};
        const rows=tracks.map(t=>({title:t.title,artistRepVos:[]}));
        assignTagsToTracks=()=>new Map(rows.map((row,i)=>[row,tracks[i]]));
        renderArtistCheck=()=>{};
        showToast=()=>{};
        Object.assign(state.discogs,{status:'ready',selectedId:'111'});
        state.discogs.releases.set('111',release);
        for(const item of collectArtistItems())if(names.includes(item.name)) {
            item.chosenId=names.indexOf(item.name)+1;
            item.chosenName=item.name;
        }
        let written;
        applyArtistsToTracks([{memoizedProps:{dataSource:rows,onChange:update=>{written=update}}}]);
        return written.map(row=>[row.title,row.artistRepVos[0].artistName]);
    });
    assert.deepEqual(result,[['Dusk','Bob'],['Dawn','Alice']]);
});

test('unique reordered titles are anchored; duplicate titles in the conflicted block remain unresolved',()=>{
    const r=['Before','Dawn','Echo','Echo','Dusk','After'].map((x,i)=>R(x,i));
    const l=['Before','Dusk','Echo','Echo','Dawn','After'].map((x,i)=>L(x,i));
    const m=run(r,l);
    assert.deepEqual(m.pairs,[0,4,-1,-1,1,5]);
    assert.deepEqual(m.conflicts,[2,3]);
    assert.deepEqual(m.extra,[2,3]);
});

test('weak position fallback does not recreate a pairing with conflicting evidence',()=>{
    const r=['Dawn','Dusk'].map((x,i)=>R(x,i));
    const l=['Dusk','Dawn'].map((x,i)=>L(x,i,i===1?250:180));
    assert.deepEqual(run(r,l).pairs,[-1,0],'not the same take if duration is way off');
    const hinted=['Dusk','Dawn'].map((x,i)=>({...L(x,i),fromFileName:true}));
    assert.deepEqual(run(r,hinted).pairs,[-1,-1],'filename clues can warn without binding IDs');
    const noEvidence=['Track01','Track02'].map((x,i)=>({...L(x,i,null),trackNo:null}));
    assert.deepEqual(run(r,noEvidence).weak,[0,1],'generic placeholders still allow a weak preview');
});

test('a missing track and a local bonus still produce gaps, not a shift',()=>{
    const names=['Dawn','Theme','Dusk','Closing'];
    const r=names.map((x,i)=>R(x,i,180+i*16));
    const l=[L('Dawn',0,180), L('Dusk',2,212), L('Closing',3,228), L('Bonus',4,441)];
    assert.deepEqual(run(r,l).pairs,[0,-1,1,2]);
    assert.deepEqual(run(r,l).extra,[3]);
});

test('one file is not assigned twice across 100 deterministic mixed cases',()=>{
    let s=73423;
    const rng=n=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s%n;};
    const names=['Dawn','Dusk','Home','Music','Outro','Title','Unknown'];
    for(let i=0;i<100;i++){
        const r=Array.from({length:3+rng(10)},(_,j)=>R(names[rng(names.length)],j,170+rng(20)));
        const l=Array.from({length:3+rng(10)},(_,j)=>L(names[rng(names.length)],j,170+rng(20)));
        const m=run(r,l);
        const assigned=m.pairs.filter(x=>x>=0);
        assert.equal(new Set(assigned).size,assigned.length);
        assert(assigned.every(x=>x<l.length));
    }
});
