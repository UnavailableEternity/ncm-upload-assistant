import assert from 'node:assert/strict';
// The five findings of the 3.1.3 review (R1–R5), asserting the repaired
// behaviour. Run from test-release.mjs; mocked network and form, no requests.
export async function runReview(api,context,stubs) {
  const state=api.state;
  state.labContext={album:'New Jazz Compilation',artist:'Various Artists',label:'Jazz Label',tracks:[{title:'New Piece',artists:['Same Name'],duration:127,trackNo:1,key:'file-a'}]};
  state.discogs.status='idle';state.discogs.selectedId=null;
  state.discogs.token='test';Object.assign(state.discogs,{bandcamp:false,musicbrainz:false,apple:false,deezer:false,vocadb:false,strictNames:true});
  state.artistPool=api.sanitizeArtistPool({artists:[]});
  for (const map of Object.values(state.artistCheck.cache)) map.clear();
  stubs.circle(async name=>name==='Same Name'?[{id:1001,name:'Same Name'}]:[]);
  stubs.albums(async id=>id===1001?[{name:'Gospel Album One',main:true,artists:['Same Name'],year:2001},{name:'Gospel Album Two',main:true,artists:['Same Name'],year:2002}]:[]);
  stubs.songs(async()=>[]);
  stubs.discogsName(api.discogsArtistIdByName);
  stubs.discogsList(api.discogsWorks);
  stubs.discogsPage(api.discogsWorksPage);
  stubs.discogsApi(async path=>path.startsWith('/database/search')?{results:[{id:555,title:'Same Name'}]}:{pagination:{pages:1},releases:[{id:1,type:'release',title:'Gospel Album One',year:2001,role:'Main',label:'Gospel Label',artist:'Same Name'},{id:2,type:'release',title:'Gospel Album Two',year:2002,role:'Main',label:'Gospel Label',artist:'Same Name'}]});
  state.discogs.autoCompareTracks=false;
  const item={key:'n:same name',name:'Same Name',roles:new Set(['track']),tracks:[0],aliases:new Set(),status:'pending',confidence:'',chosenId:null};
  state.artistCheck.items=[item];
  await api.resolveArtistItem(item,()=>false);
  const before={id:item.discogsId,unconfirmed:item.worksUnconfirmed,confidence:item.confidence,chosen:item.chosenId};
  await api.manualArtistSearch(item.key,'Same Name');
  const after={id:item.discogsId,unconfirmed:item.worksUnconfirmed,confidence:item.confidence,chosen:item.chosenId};
  assert.equal(before.confidence,'medium');assert.equal(before.unconfirmed,'name');
  // A recheck ("换个名字搜索") finds the page again and keeps the strict rule.
  assert.equal(after.unconfirmed,'name');assert.equal(after.confidence,'medium');assert.equal(after.chosen,null);

  // R2: same exact catalogue album consumed through two editions/title variants.
  const catalog=[{title:'Dark Water',artist:'John Doe'},{title:'Dark Water (Deluxe Edition)',artist:'John Doe'}];
  const albums=[{name:'Dark Water',artists:['John Doe'],main:true}];
  const proof=api.circleCatalogMatches(catalog,albums);
  // Two editions of one release, one NetEase album: one release proven, not two.
  assert.deepEqual([...proof],['Dark Water']);
  assert.deepEqual([...api.circleCatalogMatches([{title:'Dark Water',artist:'John Doe'},{title:'Raft',artist:'John Doe'}],[{name:'Dark Water',artists:['John Doe'],main:true},{name:'Dark Water',artists:['John Doe'],main:true}])],['Dark Water'],'one release filed twice is still one');
  state.labContext={album:'New Release',artist:'Various Artists',label:'Jazz Label',tracks:[]};
  const labelRelease={id:'label-proof',title:'New Release',artists:[{name:'Jazz Label'}],labels:[{name:'Jazz Label',id:456}],tracklist:[]};
  state.discogs.releases.set(labelRelease.id,labelRelease);state.discogs.status='ready';state.discogs.selectedId=state.discogs.userPicked=labelRelease.id;
  state.placeholderHandled=false;state.circleArtists=undefined;state.circleProof=undefined;
  stubs.circle(async name=>[{id:1234,name}]);await api.resolveCircleArtists();
  stubs.catalog(async()=>catalog);stubs.albums(async()=>albums);
  const va=[{value:JSON.stringify({artistId:104700,artistName:'Various Artists'}),label:'Various Artists'}];
  context.location.search='?artistId=104700';
  api.verifiedCircleArtist(va);await new Promise(resolve=>setTimeout(resolve,0));
  const verified=api.verifiedCircleArtist(va);
  assert.equal(verified,null,'one release is no proof');
  let written=null;stubs.form({getFieldsValue:()=>({artistIds:va}),setFieldsValue:v=>written=v});api.useCircleArtist('1234');
  assert.equal(written,null,'nothing replaced');

  // R3: finished duplicate check disappears after manual version pick, no new result or recheck control.
  state.artistCheck.items=[];state.neteaseExisting=undefined;state.circleArtists=undefined;
  state.discogs.status='ready';state.discogs.selectedId=null;state.discogs.userPicked=null;
  state.labContext={album:'An Album',artist:'Various Artists',label:'',tracks:[{title:'Long Track Title',duration:200,artists:['Singer A'],key:'file-a'}]};
  const release={id:'test-variant',title:'An Album',artists:[{name:'Various'}],tracklist:[{position:'1',title:'Long Track Title',duration:'3:20'}],labels:[]};
  state.discogs.releases.set(release.id,release);state.discogs.candidates=[];
  stubs.release(async id=>state.discogs.releases.get(id));
  let requests=0;
  stubs.netease(async path=>{requests++;if(path.includes('/api/search/'))return {result:{albums:[{id:110,name:'An Album',size:1}],songs:[]}}; if(path.includes('/api/album/'))return {songs:[{name:'Long Track Title',duration:200000}]};return {};});
  await api.checkNeteaseExisting({force:true});
  const old={key:state.neteaseExisting.key,markup:api.existingMarkup(),requests,status:state.neteaseExisting.status};
  await api.selectDiscogsCandidate(release.id);
  const changed={key:api.existingKey(api.existingReference()),markup:api.existingMarkup(),requests,status:state.neteaseExisting.status};
  assert(old.markup.includes('existing-recheck'));
  // Another version, same album and tracks: the result stays, with a recheck button; no request by itself.
  assert.notEqual(changed.key,old.key);
  assert(changed.markup.includes('existing-recheck'),'recheck control kept');
  assert(changed.markup.includes('An Album'),'result still shown');
  assert.match(changed.markup,/换过资料版本或专辑艺人，结果仍然适用/);
  assert.equal(old.requests,changed.requests);
  stubs.components([]);stubs.form({getFieldsValue:()=>({albumName:'An Album',artistIds:[]})});
  assert(api.collectPreSubmitChecks().some(i=>i.label==='网易云上可能已有这张'),'still about this album');
  state.labContext={album:'Different Album',artist:'Various Artists',label:'',tracks:[{title:'Other Track',duration:300,key:'file-b'}]};
  stubs.components([]);stubs.form({getFieldsValue:()=>({albumName:'Different Album',artistIds:[]})});
  const warning=api.collectPreSubmitChecks().find(i=>i.label==='网易云上可能已有这张');
  // The album and tracks changed: the old album is not quoted, the check is called out of date.
  assert.equal(warning,undefined);
  const stale=api.collectPreSubmitChecks().find(i=>i.label==='网易云查重');
  assert.match(stale?.detail||'',/之前的结果不再适用/);
  assert.match(api.existingMarkup(),/专辑名或曲目改过了/);
  assert(api.existingMarkup().includes('existing-recheck'));

  // R4: tag order changed after collection; credit writing is safe but track number subtitle still uses saved ordinal.
  state.discogs.status='idle';state.discogs.selectedId=null;state.artistCheck.items=[];state.labContext={album:'Tags album',artist:'Various Artists',tracks:[{key:'a',title:'Alpha',artists:['Singer A']},{key:'b',title:'Beta',artists:['Singer B']}]};
  api.collectArtistItems();
  const a=state.artistCheck.items.find(i=>i.name==='Singer A');
  const keyBefore=api.artistBasisKey(), labelBefore=api.artistTracksLabel(a);
  state.labContext.tracks.reverse();
  assert.equal(labelBefore,'第 1 首');
  assert.equal(keyBefore,api.artistBasisKey());
  // The row moved; the label follows the file, like the credit written to it.
  assert.equal(api.artistTracksLabel(a),'第 2 首');

  // R5: reference appearances alone count as a complete track comparison if release details fail.
  state.labContext={album:'New Jazz Compilation',artist:'Various Artists',tracks:[{key:'a',title:'New Piece',artists:['Same Name']}]};
  const appearance={key:'n:appearance',name:'Same Name',roles:new Set(['track']),tracks:[0],aliases:new Set(),status:'done',confidence:'medium',discogsId:'555',candidates:[{id:1001,name:'Same Name',albumCount:3}]};
  state.artistCheck.items=[appearance];
  stubs.discogsList(async()=>[{id:'99',title:'Other Compilation',role:'Appearance',track:'Rare Old Song'}]);
  stubs.release(async()=>null);
  stubs.songs(async()=>['Gospel Song One','Gospel Song Two']);
  await api.compareArtistTracks(appearance.key,{auto:true});
  // Only an appearance title was there to compare (the release failed to load): no finding, no drop to 低.
  assert.equal(appearance.trackCompared,true);
  assert.notEqual(appearance.candidates[0].trackEvidenceChecked,true);
  assert.equal(appearance.confidence,'medium');

  console.log('3.1.3 review findings R1–R5 tests passed');
}
