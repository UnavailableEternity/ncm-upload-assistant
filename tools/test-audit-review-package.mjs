import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const artifact=readFileSync(new URL('../outputs/review/Upload-Assistant-Astra-Review.user.js',import.meta.url),'utf8');
const no=()=>{};
const tidy = text => String(text).replace(/\s+/g,' ');

function bootArtifact() {
    const logs=[], calls=[], listeners = new Map(), styles = new Map(), errors = [];
    const json = resp => ({ok:true,status:200,json:async()=>resp});
    const old = {
        code:200,album:{name:'Silence Is Sexy',songs:[
            {id:1433669989,name:'Sabrina',no:1,sqMusic:{bitrate:865000},hrMusic:null,hMusic:{bitrate:320000}},
            {id:1433669990,name:'In Circles',no:3,sqMusic:null,hrMusic:null,hMusic:{bitrate:320000}}
        ]}
    };
    const modern={code:200,songs:[{id:1433669990,sq:{br:947000},hr:null,h:{br:320000},privilege:{maxBrLevel:'lossless',flLevel:'exhigh'}}]};
    const rectangles={bar:{top:0,bottom:105},player:{top:670,bottom:720}};
    const docNodes=new Map();
    class E{
        constructor(tag){this.tagName=String(tag).toUpperCase();this.style={};this.bySelector=new Map();this.children=[];this.dataset={};}
        addEventListener(name,fn){this[name+'Fn']=fn;}
        querySelector(sel){if(!this.bySelector.has(sel))this.bySelector.set(sel,new E('mock'));return this.bySelector.get(sel);}
        querySelectorAll(){return [];}
        setAttribute(k,v){this[k]=v;}
        append(el){this.children.push(el);if(el?.id)docNodes.set(el.id,el);}
        remove(){if(this.id)docNodes.delete(this.id);}
    }
    const wiki=new E('a');
    wiki.textContent='补充或修改专辑资料';
    wiki.insertAdjacentElement=(_,el)=>docNodes.set(el.id,el);
    const shell={innerHeight:720,addEventListener:no,removeEventListener:no,document:{querySelector:s=>{
        const rect=s==='.g-topbar'?rectangles.bar:s==='.m-playbar'?rectangles.player:null;
        return rect ? {getBoundingClientRect:()=>rect}:null;
    }}};
    const documentElement=new E('html');
    documentElement.style={setProperty:(k,v)=>styles.set(k,v),getPropertyValue:k=>styles.get(k)||''};
    let flushFrame=null;
    const document={
        documentElement,body:new E('body'),head:new E('head'),addEventListener:no,
        querySelector:()=>null,querySelectorAll:s=>s==='a'?[wiki]:[],
        getElementById:id=>docNodes.get(id)||null,createElement:tag=>new E(tag)
    };
    const realm=vm.createContext({
        top:shell, innerHeight:720,
        frameElement:{clientTop:0,getBoundingClientRect:()=>({top:0,bottom:720})},
        addEventListener:(name,fn)=>{listeners.set(name,fn);},
        removeEventListener:(name,fn)=>{if(listeners.get(name)===fn)listeners.delete(name);},
        requestAnimationFrame:fn=>{flushFrame=fn;return 1;},cancelAnimationFrame:()=>{flushFrame=null;},
        console:{log:s=>logs.push(s),warn:no,debug:no,error:(...parts)=>errors.push(parts)},
        document,location:{pathname:'/album',search:'?id=86799914'},
        localStorage:{getItem:()=>null,setItem:no,removeItem:no},navigator:{},
        Element:E,HTMLElement:E,HTMLInputElement:E,HTMLTextAreaElement:E,
        URL,URLSearchParams,TextEncoder,TextDecoder,Blob,AbortController,setTimeout,clearTimeout,
        setInterval:()=>{throw Error('Wiki insertion should not need polling');},clearInterval:no
    });
    realm.window=realm;
    realm.self=realm;
    realm.fetch=async u=>{
        calls.push(u);
        if (u==='/api/album/86799914') return json(old);
        if (u==='/api/v1/album/86799914') return json(modern);
        throw Error('Unexpected synthetic request: '+u);
    };
    let app;
    realm.eval=src=>{if(src.includes('const UA_VERSION'))app=src;return vm.runInContext(src,realm);};
    vm.runInNewContext(artifact,{unsafeWindow:realm,console:realm.console,GM_xmlhttpRequest:()=>{throw Error('unexpected network');}});
    return {docNodes,realm,logs,errors,calls,listeners,styles,rectangles,flush:()=>{const fn=flushFrame;flushFrame=null;fn?.();},application:()=>app};
}

test('installed-format artifact bootstraps the real album entry/modal in a mocked page',async()=>{
    const h=bootArtifact(), entry=h.docNodes.get('upload-assistant-lossless-entry');
    assert(entry);
    assert.equal(typeof h.realm.jsmediatags?.read,'function');
    assert.equal(typeof h.realm.__uaCrossFetch,'function');
    assert(h.logs.some(l=>l.includes('3.1.5 · 本地试用')));
    await entry.clickFn();
    assert.match(entry.textContent,/都已有无损$/);
    const modal=h.docNodes.get('upload-assistant-lossless');
    assert(modal);
    const summary=modal.querySelector('[data-role="summary"]').textContent;
    assert.equal(summary,'2 首，都已有无损');
    const rows=modal.querySelector('[data-role="rows"]').innerHTML;
    assert.match(tidy(rows),/Sabrina.*现在 无损.*In Circles.*现在 无损/);
    assert.doesNotMatch(rows,/ checked(?:[ >])/);
    assert(modal.querySelector('[data-act="upload"]').disabled);
    assert(modal.querySelector('[data-act="submit"]').disabled);
    assert.deepEqual(h.calls,['/api/album/86799914','/api/v1/album/86799914']);
    assert.equal(h.styles.get('--ul-top'),'105px');
    h.rectangles.bar={top:-360,bottom:-255};
    assert.equal(typeof h.listeners.get('scroll'),'function');
    h.listeners.get('scroll')();h.flush();
    assert.equal(h.styles.get('--ul-top'),'0px','module updates inset on scroll without interaction');
    assert.equal(h.styles.get('--ul-bottom'),'50px');
    assert.deepEqual(h.errors,[]);
});

test('local install identity is separate and manual, scheduled, cached updates cannot enable official upgrade',async()=>{
    assert.match(artifact,/^\/\/ @name\s+Upload Assistant - Astra Review \(local\)$/m);
    assert.match(artifact,/^\/\/ @namespace\s+https:\/\/github\.com\/[^ ]+\/astra-review-local$/m);
    assert.match(artifact,/^\/\/ @downloadURL\s+none$/m);
    assert.match(artifact,/^\/\/ @updateURL\s+none$/m);
    const h=bootArtifact();
    const application=h.application();
    assert.match(application,/const UA_REVIEW_BUILD = true;/);
    const boot='    installArtistNetworkBridge();\n    bootWhenReady();';
    assert(application.includes(boot));
    h.realm.__uploadAssistantInstance=null;
    vm.runInContext(application.replace(boot,'    window.reviewTest={checkForUpdate,pendingUpdate,scheduleUpdateCheck};'),h.realm);
    let called=false;
    assert.equal(await h.realm.reviewTest.checkForUpdate({force:true,fetchImpl:()=>{called=true;}}),null);
    assert.equal(h.realm.reviewTest.pendingUpdate({latest:'999.0.0'}),null);
    h.realm.reviewTest.scheduleUpdateCheck();
    assert(!called);
});
