// Run with node --test. Optional UA_AUDIT_BASELINE and UA_AUDIT_R1 are the
// original application source files, to print a pinned four-way comparison.
// No live fetch, tokens, browser state, or real tail responses are used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../src/Upload-Assistant.application.js', import.meta.url), 'utf8');
const boot = '    installArtistNetworkBridge();\n    bootWhenReady();';
const checksum = s => createHash('sha256').update(s).digest('hex');
const plain = v => JSON.parse(JSON.stringify(v));
const cases = {
    thanatos: { name:'Thanatos', album:'Strawberry Attack!', target:60383278, alternate:78567, discogs:'606866',
        ids:['448537','606866','116430','1076663','899501','899502','899503','899504','899505','899506'],
        workCount:94, alternateSource:'Bandcamp', fallbackCount:17, fallbackOverlap:17, distinctWorksMatched:6 },
    rin: { name:'Rin', album:'éphémère', target:160442, alternate:889977, discogs:'740277',
        ids:['900001','740277','900003','900004','900005','900006'],
        workCount:69, alternateSource:'VocaDB', fallbackCount:44, fallbackOverlap:17, distinctWorksMatched:5 }
};

function load(unmodified, fn, input) {
    const no = ()=>{}, W = {addEventListener:no};
    W.top = W;
    const ctx = {
        window:W, document:{addEventListener:no,querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null},
        location:{pathname:'/offline-test',search:''}, TextEncoder, TextDecoder, Blob, URL, URLSearchParams,
        console:{debug:no,log:no,warn:no,error:console.error}, localStorage:{getItem:()=>null,setItem:no},
        navigator:{}, setTimeout:no, clearTimeout:no, fetch:()=>{throw Error('unexpected live fetch');}
    };
    assert(unmodified.includes(boot));
    vm.runInNewContext(unmodified.replace(boot,'    window.fixture = (f, args) => eval("("+f+")")(args);'),ctx);
    return W.fixture(String(fn),input);
}

async function exercise({f, opts}) {
    const tally = { search:[], works:[], bc:0, voca:0 };
    const local = {album:f.album,artist:f.name,tracks:[]};
    const original = Array.from({length:f.workCount-1},(_,i)=>'Synthetic matching Discogs catalogue '+(i+1));
    const fallback = Array.from({length:f.fallbackCount},(_,i)=>'Synthetic separate catalogue '+(i+1));
    const ids = f.ids;
    const hitIds = [f.discogs, ...(opts.doubleAt ? [ids[opts.doubleAt-1]] : [])];
    let fail = opts.fail || '';
    Object.assign(state.discogs,{token:'fixture-not-a-credential',strictNames:true,bandcamp:!opts.disableFallback,
        apple:false,deezer:false,vocadb:false,musicbrainz:false});
    renderArtistCheck=()=>{};
    persistArtistPool=()=>{};
    state.artistPool.artists=[];
    discogsRequest=async path=>{
        const u = new URL(path,'https://stub.invalid');
        const page=Number(u.searchParams.get('page')||1);
        if(u.pathname==='/database/search'){
            tally.search.push(page);
            if(page!==1)throw Error('fixture only covers the sampled first search page');
            return {pagination:{page:1,per_page:10,pages:8},results:ids.map((id,i)=>({
                id,title:i ? (i%2 ? f.name : f.name.toUpperCase())+' ('+(i+1)+')' : f.name
            }))};
        }
        const id=u.pathname.match(/\/artists\/(\d+)\/releases$/)?.[1];
        if(!id)throw Error('unexpected Discogs path '+path);
        tally.works.push([id,page]);
        if(fail===id+':'+page)throw Error('synthetic HTTP 503');
        const tracks=hitIds.includes(id)?[f.album,...original]:['Nonmatching catalogue '+id];
        return {pagination:{page,pages:(opts.fail===id+':2'?2:1)},releases:(page===1?tracks:['More unique unrelated tracks'])
            .map((title,i)=>({title,id:60000+i,type:'release',role:'Main'}))};
    };
    neteaseCandidates=async()=>[f.alternate,f.target].map(id=>({id,name:f.name,alias:[],albumSize:id===f.alternate?200:100}));
    neteaseAlbums=async id=>{
        const names = id===f.target ? original.slice(0,f.distinctWorksMatched) : [];
        if ((id===f.target && f.alternateSource==='VocaDB') || (id===f.alternate && f.alternateSource==='Bandcamp')) {
            names.push(...fallback.slice(0,f.fallbackOverlap));
        }
        return names.map((name,i)=>({id:i+1,name,main:true,artists:[f.name]}));
    };
    neteaseSongs=async()=>[];
    crossFetchAvailable=()=>true;
    bandcampArtistWorks=async item=>{
        tally.bc++;
        if(opts.disableFallback||f.alternateSource!=='Bandcamp')return [];
        // The unseen web details are not known; model the weak namesake
        // fallback, which may rank the wrong page without an actual binding.
        item.bandcampRoot='https://fixture.invalid';
        item.worksUnconfirmed=1;
        return fallback.map(title=>({title}));
    };
    moreArtistWorks=async()=>{
        tally.voca++;
        return !opts.disableFallback&&f.alternateSource==='VocaDB' ? {source:'VocaDB',works:fallback.map(title=>({title})),unconfirmed:true} : null;
    };
    const once=async()=>{
        const out = await window.__uploadAssistantLab.artistCheck(local,{autoCompare:true});
        const raw=state.artistCheck.items[0], found=out.items[0];
        if(found.status==='error')throw Error(found.note);
        const [top]=found.candidates;
        return {top:top?.id||null, confidence:found.confidence, chosen:found.chosenId,
            autoChosen:Boolean(raw.autoChosen), discogs:found.discogsId, failed:Boolean(raw.discogsFailed),
            source:found.worksSource, workCount:found.workCount, overlap:top?.overlap.length||0};
    };
    const first=await once();
    const retry=opts.retry?(fail='',await once()):null;
    return {first,retry,tally};
}

const run = async (unmodified,f,opts={}) => plain(await load(unmodified,exercise,{f,opts}));
const positive = (x,f)=>{
    assert.equal(x.top,f.target);
    assert.equal(x.confidence,'high');
    assert.equal(x.chosen,f.target);
    assert.equal(x.autoChosen,true);
    assert.equal(x.discogs,f.discogs);
    assert.equal(x.failed,false);
    assert.equal(x.source,'Discogs');
    assert.equal(x.workCount,f.workCount);
};

test('the successful legacy first-four window restores both leading IDs without testing additional pages',async()=>{
    for(const f of Object.values(cases)){
        const r=await run(code,f);
        positive(r.first,f);
        assert.deepEqual(r.tally.search,[1]);
        assert.deepEqual(r.tally.works,f.ids.slice(0,4).map(id=>[id,1]));
        assert.equal(r.tally.bc+r.tally.voca,0);
    }
});

test('an actual failed namesake work request cannot establish identity; the same browser may retry it',async()=>{
    const f={...cases.rin,ids:cases.rin.ids.slice(0,4)};
    const rival=f.ids[2];
    const result=await run(code,f,{fail:rival+':1',retry:true,disableFallback:true});
    assert.equal(result.first.failed,true);
    assert.notEqual(result.first.confidence,'high');
    assert.equal(result.first.discogs,null);
    assert.equal(result.first.chosen,null);
    assert.deepEqual(result.tally.works.filter(([id])=>id===rival),[[rival,1],[rival,1]]);
    positive(result.retry,f);
    assert.deepEqual(result.tally.search,[1]);
});

test('a failed promised second work page still makes the name conclusion unsafe',async()=>{
    const f={...cases.rin,ids:cases.rin.ids.slice(0,4)};
    const result=await run(code,f,{fail:f.ids[2]+':2',disableFallback:true});
    assert.equal(result.first.failed,true);
    assert.equal(result.first.discogs,null);
    assert.equal(result.first.chosen,null);
});

test('two matches inside the first four remain manual; a fifth match is outside the retained release scope',async()=>{
    const f=cases.thanatos;
    const conflict=await run(code,f,{doubleAt:4,disableFallback:true});
    assert.equal(conflict.first.failed,false);
    assert.equal(conflict.first.discogs,null);
    assert.equal(conflict.first.chosen,null);
    // This is an explicit limit of the rollback, not new evidence of global uniqueness.
    const unseen=await run(code,f,{doubleAt:5,disableFallback:true});
    positive(unseen.first,f);
    assert.deepEqual(unseen.tally.works,f.ids.slice(0,4).map(id=>[id,1]));
});

if (process.env.UA_AUDIT_BASELINE || process.env.UA_AUDIT_R1) {
    const original = readFileSync(process.env.UA_AUDIT_BASELINE,'utf8');
    const r1 = readFileSync(process.env.UA_AUDIT_R1,'utf8');
    assert.equal(checksum(original),'6c30fcc8203c6d9aa1d882c68b80b1bc1e067bedaeffbf96755f21671431631b');
    assert.equal(checksum(r1),'d2e1b5e2018515b6c8972e4a8d91877335cbe915e8ac587e56434802a12c84d9');
    const trialVariant=r1.replace('            const capped = ids.length > 4;\n','')
        .replace('!failed && !capped && fits.length === 1','!failed && fits.length === 1')
        .replace('partial: failed || capped','partial: failed');
    const actualCandidateExpected = trialVariant.replace("const UA_VERSION = '3.1.4';","const UA_VERSION = '3.1.5';")
        .replace('            // A failed request proves nothing: keep it out of the cache.\n            return { id: !failed',
                 '            // Keep the existing bounded sample. Names outside these four\n            // were not read, which is not a failed work-list request.\n            return { id: !failed')
        .replace('            else if (picked.partial) item.discogsFailed = true;', '            else if (picked.failed) item.discogsFailed = true;');
    assert(code===actualCandidateExpected,'candidate source must be identical to R1 except for the confirmed cutoff, equivalent failure flag and version');
    test('single-variable attribution: 3.1.4 / original 13 fixes / R1 minus cutoff / release candidate',async()=>{
        for(const f of Object.values(cases)){
            const results={};
            for(const [name,variant] of [['v3.1.4',original],['R1',r1],['R1 no cutoff',trialVariant],['v3.1.5 candidate',code]]){
                results[name]=(await run(variant,f)).first;
            }
            positive(results['v3.1.4'],f);
            assert.equal(results.R1.confidence,'medium');
            assert.equal(results.R1.chosen,null);
            assert.equal(results.R1.source,f.alternateSource);
            assert.equal(results.R1.top,f.alternateSource==='Bandcamp'?f.alternate:f.target);
            assert.equal(results.R1.failed,true,'R1 incorrectly labelled the unqueried tail as failure');
            assert.deepEqual(results['R1 no cutoff'],results['v3.1.4']);
            assert.deepEqual(results['v3.1.5 candidate'],results['R1 no cutoff']);
            console.log('Attribution '+f.name+' '+JSON.stringify(results));
        }
        const f={...cases.rin,ids:cases.rin.ids.slice(0,4)};
        const opts={fail:f.ids[2]+':1',disableFallback:true};
        const legacy=(await run(original,f,opts)).first;
        const r1Failed=(await run(r1,f,opts)).first;
        const candidateFailed=(await run(code,f,opts)).first;
        assert.equal(legacy.chosen,f.target,'old baseline incorrectly selects despite an actual failed read');
        assert.equal(r1Failed.chosen,null);
        assert.deepEqual(candidateFailed,r1Failed,'candidate retains the true failure fix');
        console.log('Attribution actual-failure '+JSON.stringify({legacy,r1:r1Failed,candidate:candidateFailed}));
    });
}
