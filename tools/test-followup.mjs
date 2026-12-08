import assert from 'node:assert/strict';

export async function runFollowup(api, context, stubs) {
    function makeTracks(list) {
      api.cache.clear();
      const component={memoizedProps:{dataSource:[],onChange(next){component.memoizedProps.dataSource=next}}};
      for (const [index, item] of list.entries()) {
        const file={name:item.title+'.flac',size:100+index,lastModified:1};
        api.rememberTags(file,{title:item.title,trackNo:index+1,duration:item.duration,artists:[item.artist||'Artist '+item.title],parser:'flac'});
        component.memoizedProps.dataSource.push({songName:item.title,artistRepVos:[],uploadTask:{file,status:'success'}});
      }
      stubs.components([component]); return component;
    }
    function release(id, tracks, source='discogs') {
      api.state.discogs.status='ready'; api.state.discogs.selectedId=id;
      api.state.discogs.releases.set(id,{id,source,title:'Test Album',artists:[{name:'Various'}],tracklist:tracks.map((t,i)=>({title:t.title,position:String(i+1),duration:t.duration?String(Math.floor(t.duration/60))+':'+String(t.duration%60).padStart(2,'0'):'',artists:[{name:t.artist||'Artist '+t.title,id:100+i,mbid:t.mbid}]}))});
    }
    function selectAll() { for(const it of api.state.artistCheck.items.entries()){const [i,x]=it;x.chosenId=1000+i;x.chosenName=x.name;x.confidence='high';x.status='done';} }
    api.state.labContext=null;
    // A: correct meaningful tag, wrong edition, same track count.
    const a=makeTracks([{title:'Opening',duration:200},{title:'Unrelated Bonus',duration:190},{title:'Finale',duration:250}]);
    const remote=[{title:'Opening',duration:200},{title:'Missing Song',duration:180},{title:'Finale',duration:250}];
    release('weak-edition',remote);
    const map=api.alignReleaseTracks(remote.map((t,i)=>({...t,position:String(i+1)})),api.discogsAlbumContext([a]).tracks);
    api.state.artistCheck.items=[];api.collectArtistItems();selectAll();api.applyArtistsToTracks([a]);api.adoptReleaseTitles('all',[a]);
    assert.equal(a.memoizedProps.dataSource[1].songName,'Unrelated Bonus');
    assert.equal(map.pairs[1],-1);
    assert.equal(a.memoizedProps.dataSource[1].artistRepVos.length,0);
    // B: no selected external release, manual drag after collecting tags.
    api.state.discogs.status='idle';api.state.discogs.selectedId='';api.state.artistCheck.items=[];
    const b=makeTracks([{title:'Alpha',artist:'Singer A'},{title:'Beta',artist:'Singer B'}]);
    api.collectArtistItems();selectAll();const before=api.artistBasisKey();
    b.memoizedProps.dataSource.reverse();const after=api.artistBasisKey();
    api.applyArtistsToTracks([b]);
    assert.equal(before,after);assert.equal(b.memoizedProps.dataSource[0].artistRepVos[0].artistName,'Singer B');
    assert.equal(b.memoizedProps.dataSource[1].artistRepVos[0].artistName,'Singer A');
    const replacement = {name:'Gamma.flac',size:300,lastModified:1};
    api.rememberTags(replacement,{title:'Gamma',trackNo:2,artists:['Singer C'],parser:'flac'});
    b.memoizedProps.dataSource[0] = {songName:'Gamma',artistRepVos:[],uploadTask:{file:replacement,status:'success'}};
    assert.notEqual(api.artistBasisKey(),before);
    api.applyArtistsToTracks([b]);
    assert.equal(b.memoizedProps.dataSource[0].artistRepVos.length,0,'a changed file receives no stale artist');
    assert.equal(b.memoizedProps.dataSource[1].artistRepVos[0].artistName,'Singer A');
    // C: same name, different explicit MBID across switched releases.
    api.state.artistCheck.items=[];
    makeTracks([{title:'Track',artist:'Same Name'}]);
    release('mb:first',[{title:'Track',artist:'Same Name',mbid:'11111111-1111-1111-1111-111111111111'}],'musicbrainz');
    api.collectArtistItems();selectAll();const beforeMB=api.state.artistCheck.items[0].mbid;
    release('mb:second',[{title:'Track',artist:'Same Name',mbid:'22222222-2222-2222-2222-222222222222'}],'musicbrainz');
    api.collectArtistItems();
    assert.notEqual(api.state.artistCheck.items[0].mbid,beforeMB);
    assert.equal(api.state.artistCheck.items[0].chosenId,null);
    selectAll();
    release('mb:second-alt',[{title:'Track',artist:'Same Name',mbid:'22222222-2222-2222-2222-222222222222'}],'musicbrainz');
    api.collectArtistItems();
    assert.equal(api.state.artistCheck.items[0].chosenId,1000,'same explicit MBID keeps confirmed pick');
    // D: same name and size but distinct upload tasks, token object identity not consulted.
    const bytes=1048576, fileName='01.flac';
    const tokenUrl='https://music.163.com/api/nos/token/whalealloc?filename=01.flac&fileSize='+bytes;
    api.noteUploadToken(tokenUrl,JSON.stringify({data:{objectKey:'obj/one'}}));
    api.noteUploadToken(tokenUrl,JSON.stringify({data:{objectKey:'obj/two'}}));
    const t1={file:{name:fileName,size:bytes,webkitRelativePath:'CD1/01.flac'},status:'uploading',percent:22};
    const t2={file:{name:fileName,size:bytes,webkitRelativePath:'CD2/01.flac'},status:'uploading',percent:22};
    api.noteUploadChunk('https://nosup-hz1.127.net/ymusic/obj/one?offset=0&complete=false',bytes/2,200,JSON.stringify({offset:bytes/2}));
    api.noteUploadChunk('https://nosup-hz1.127.net/ymusic/obj/two?offset=0&complete=false',bytes/4,200,JSON.stringify({offset:bytes/4}));
    api.syncTrackProgress([t1,t2]);
    assert.equal(t1.percent,22); assert.equal(t2.percent,22);
    t1.status='success'; api.syncTrackProgress([t1,t2]); assert.equal(t1.percent,100); assert.equal(t2.percent,22);
    assert.equal(api.uploadObjectForTask(t1),null); assert.equal(api.uploadObjectForTask(t2),null);
    // E: distinct MBIDs in one album, a name-only library record.
    api.state.artistCheck.items=[];
    makeTracks([{title:'Track 1',artist:'Same Name'},{title:'Track 2',artist:'Same Name'}]);
    api.state.artistPool=api.sanitizeArtistPool({artists:[{artistName:'Same Name',artistId:123}]});
    release('mb:both',[{title:'Track 1',artist:'Same Name',mbid:'11111111-1111-1111-1111-111111111111'},{title:'Track 2',artist:'Same Name',mbid:'22222222-2222-2222-2222-222222222222'}],'musicbrainz');
    api.collectArtistItems();

    assert.equal(api.state.artistCheck.items.length,2);
    assert(api.state.artistCheck.items.every(i=>i.chosenId===null&&api.artistNeedsWork(i)&&i.library?.tier==='hint'));
    // F: manual release switch does not refresh the label page.
    api.state.circleArtists = undefined;
    api.state.labContext = {album:'Compilation',artist:'Various Artists',tracks:[]};
    release('label:a',[]); api.state.discogs.releases.get('label:a').labels=[{name:'Circle A'}];
    release('label:b',[]); api.state.discogs.releases.get('label:b').labels=[{name:'Circle B'}];
    let calls=0; stubs.circle(async name=>{calls++;return [{id:name==='Circle A'?111:222,name}]});
    api.state.discogs.selectedId='label:a';
    await api.resolveCircleArtists();
    await api.selectDiscogsCandidate('label:b');
    assert.equal(api.circleNames()[0],'Circle B');
    assert.equal(api.state.circleArtists.list[0].name,'Circle B');
    assert.equal(calls,2);
    // G: transient lookup failure stays empty through manual recheck.
    api.state.circleArtists = undefined; calls=0;
    stubs.circle(async name=>{if(++calls===1)throw new Error('HTTP 503');return [{id:222,name}]});
    await api.resolveCircleArtists();
    await api.resolveCircleArtists({recheck:true});
    assert.equal(calls,2); assert.equal(api.state.circleArtists.list[0].id,222);
    api.state.circleArtists = undefined;
    const completes = {};
    stubs.circle(name => new Promise(resolve => { (completes[name] ||= []).push(resolve); }));
    api.state.discogs.selectedId='label:a';
    const olderA=api.resolveCircleArtists();
    api.state.discogs.selectedId='label:b';
    const olderB=api.resolveCircleArtists();
    api.state.discogs.selectedId='label:a';
    const newerA=api.resolveCircleArtists();
    completes['Circle A'][1]([{id:333,name:'Circle A'}]);
    await newerA;
    completes['Circle A'][0]([{id:111,name:'Circle A'}]);
    completes['Circle B'][0]([{id:222,name:'Circle B'}]);
    await Promise.all([olderA,olderB]);
    assert.equal(api.state.circleArtists.list[0].id,333,'late A and B cannot overwrite the current A');
    // H: explicit stale button ID falls back to a different label.
    api.state.circleArtists={key:'Circle B',list:[{name:'Circle B',id:222,label:'Circle B'}],pending:null};
    let written=null;
    stubs.form({getFieldsValue:()=>({artistIds:[]}),setFieldsValue:v=>written=v});
    let toast=[];stubs.toast((...args)=>toast.push(args));
    api.useCircleArtist('111');
    assert.equal(written,null);
    // I: same album, artist and count, different file metadata -> stale duplicate check key.
    const r1={ctx:{album:'Greatest Hits',artist:'Various Artists'},tracks:[{title:'A',duration:100},{title:'B',duration:200}]};
    const r2={ctx:{album:'Greatest Hits',artist:'Various Artists'},tracks:[{title:'C',duration:300},{title:'D',duration:400}]};
    assert.notEqual(api.existingKey(r1),api.existingKey(r2));
    assert.equal(api.existingKey(r1),api.existingKey(structuredClone(r1)));
    // J: repeated generic title falsely implies a match to more distinct local tracks.
    const mine=['Untitled','Blue Theme','Red Theme','Green Theme','Yellow Theme','Finale'].map(title=>({title}));
    const theirs=['Untitled','Untitled','Untitled','Untitled','Other Theme','Encore'].map(name=>({name}));
    const m=api.compareExistingTracks(mine,theirs);
    const kind=api.existingKind({size:6,titleScore:2,name:'Same album',match:m},{ctx:{album:'Same album'},tracks:mine});
    assert.equal(m.titles,1);assert.equal(kind,'namesake');
    assert.equal(api.compareExistingTracks([{title:'Untitled'},{title:'Untitled'}],[{name:'Untitled'},{name:'Untitled'},{name:'Untitled'}]).titles,2);
    assert.equal(api.compareExistingTracks([{title:'A',duration:80}],[{name:'译名',duration:81}]).best,1);
    // K: manual check with auto reminders disabled claims a banner is visible.
    const storage=new Map();context.localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,String(v))};
    api.state.defaults=api.sanitizeDefaults({updateCheck:false});
    context.fetch=async()=>({ok:true,status:200,json:async()=>({tag_name:'v99.0.0',html_url:'https://github.com/UnavailableEternity/ncm-upload-assistant/releases/tag/v99.0.0'})});
    toast=[];await api.checkForUpdateNow({disabled:false,isConnected:true});
    assert.match(api.updateNoticeMarkup(),/Upload-Assistant\.user\.js/); assert.match(toast[0][0],/面板顶部可以更新/);
    assert.equal(api.state.defaults.updateCheck,false); api.dismissUpdate(); assert.equal(api.updateNoticeMarkup(),'');
    await api.checkForUpdateNow();
    assert.match(api.updateNoticeMarkup(),/99\.0\.0/,'manual check can show a previously dismissed version');
    context.fetch=async()=>({ok:true,status:200,json:async()=>({tag_name:'v0.0.1'})});
    await api.checkForUpdateNow();
    assert.equal(api.updateNoticeMarkup(),'');
    context.fetch=async()=>({ok:false,status:503});
    await api.checkForUpdateNow();
    assert.match(toast.at(-1)[0],/没能连上/);
    // Negative controls: exact unique vs ambiguous same-name pages; labels are suggestions.
    api.state.labContext={album:'Compilation',artist:'Various Artists',label:'Not On Label',tracks:[]};
    api.state.discogs.selectedId='label:b';api.state.circleArtists=undefined;
    stubs.circle(async name=>[{id:222,name},{id:333,name}]);
    const ambiguous=await api.resolveCircleArtists();
    assert.equal(ambiguous.length,0);
    assert.equal(api.circleNames()[0],'Circle B');
    api.state.circleArtists=undefined;
    stubs.circle(async name=>[{id:222,name},{id:333,name:'Similar '+name}]);
    const unique=await api.resolveCircleArtists();
    assert.equal(unique.length,1);assert.equal(unique[0].id,222);

    // A unique exact result is not a band credit. The positive counterpart
    // requires the label to be the explicitly credited album artist.
    const va = [{ value: JSON.stringify({ artistId:104700, artistName:'Various Artists' }), label:'Various Artists' }];
    context.location.search = '?artistId=104700';
    api.state.placeholderHandled = false;
    const room = { id:'bc:room40-test', title:'Soprano', artists:[{name:'Mike Cooper And Friends'}], labels:[{name:'Room40'}], tracklist:[] };
    api.state.discogs.releases.set(room.id,room);
    api.state.discogs.selectedId = api.state.discogs.userPicked = room.id;
    api.state.labContext = {album:'Soprano',artist:'Various Artists',label:'Room40',tracks:[]};
    stubs.circle(async name => [{id:53313473,name}]);
    assert.equal((await api.resolveCircleArtists()).length,1);
    assert.equal(api.creditedCircleArtist(va), null);
    stubs.form({getFieldsValue:()=>({artistIds:va}),setFieldsValue:v=>written=v});
    api.useCircleArtist('53313473');
    assert.equal(written,null,'Room40 may help search but cannot replace the album credit');
    room.artists = [{name:'Room40'}];
    assert.equal(api.creditedCircleArtist(va)?.id,53313473);
    api.state.labContext.label = 'Different Label';
    await api.resolveCircleArtists();
    assert.equal(api.creditedCircleArtist(va),null,'conflicting label metadata is discovery only');
    api.state.labContext.label = 'Room40';
    await api.resolveCircleArtists();
    api.useCircleArtist('222');
    assert.equal(written,null);
    // 3.1.3+: the credit alone is not enough either; the NetEase page must hold
    // two releases of the label's own catalog. This test release has no catalog.
    api.useCircleArtist('53313473');
    assert.equal(written,null,'a credited label still needs catalog proof for its NetEase page');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(api.state.circleProof.status,'no');
    // The namesake page (a rapper's EP) holds none of the label's releases.
    stubs.catalog(async () => [{title:'Black Flamingo',artist:'Mike Cooper'},{title:'Raft',artist:'Lawrence English'},{title:'Soprano',artist:'Mike Cooper And Friends'}]);
    stubs.albums(async () => [{name:'Project X.L.',artists:['Room40'],main:true}]);
    api.state.circleProof.key = '';
    api.verifiedCircleArtist(va);
    await new Promise(resolve => setTimeout(resolve, 0));
    api.useCircleArtist('53313473');
    assert.equal(written,null,'a same-name page without the label catalog is not the label');
    // A real label page: two different catalog releases filed there.
    stubs.albums(async () => [{name:'Black Flamingo',artists:['Mike Cooper'],main:false},{name:'Raft',artists:['Room40','Lawrence English'],main:true},{name:'Soprano',artists:['Room40'],main:true}]);
    api.state.circleProof.key = '';
    api.verifiedCircleArtist(va);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual([...api.state.circleProof.matches],['Black Flamingo','Raft'],'this album itself is no proof');
    api.useCircleArtist('53313473');
    assert.equal(JSON.parse(written.artistIds[0].value).artistId,53313473);

    const score = (name,candidates,mb) => {
      const item={name,aliases:new Set(),candidates,mb};
      api.scoreArtistCandidates(item);
      return item;
    };
    assert.equal(score('Aaron Hawkins',[{id:32174304,name:'Aaron Hawkins',albumCount:2,trackEvidenceChecked:true}]).confidence,'low');
    assert.equal(score('Aaron Hawkins',[{id:32174304,name:'Aaron Hawkins',albumCount:2}]).confidence,'medium','missing evidence is not a contradiction');
    const galiana = score('Josep Galiana',[{id:13359367,name:'Josep Lluís Galiana'}]);
    assert.equal(galiana.confidence,'medium'); assert(!galiana.chosenId);
    assert.equal(score('Josep Galiana',[{id:1,name:'Josep Lluís Galiana'},{id:2,name:'Josep Maria Galiana'}]).confidence,'low');
    assert.equal(score('Josep Galiana',[{id:1,name:'Josep And Galiana'}]).confidence,'low');
    assert.equal(score('Josep Galiana',[{id:13359367,name:'Josep Lluís Galiana',trackOverlap:['One','Two']}]).confidence,'medium','heuristic cannot bind');
    const verified = score('Josep Galiana',[{id:13359367,name:'Josep Lluís Galiana',trackOverlap:['One','Two']}],{name:'Josep Lluís Galiana'});
    assert.equal(verified.confidence,'high'); assert.equal(verified.chosenId,13359367);
    console.log('follow-up A–L, Room40 and artist confidence regression tests passed');
}
