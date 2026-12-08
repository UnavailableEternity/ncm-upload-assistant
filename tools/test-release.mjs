import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..');
let application = fs.readFileSync(path.join(root, 'src', 'Upload-Assistant.application.js'), 'utf8');
application = application.replace(
    '    installArtistNetworkBridge();\n    bootWhenReady();',
    '    window.__uaaTest = { fileNameTitleParts, applyFileNameTitles, albumNameSuggestion, stripAlbumDiscSuffix, trackOrderIndices, autoTrackOrder, albumArtistFitsTrack, listKey, sameTrackArtists, chosenArtist, toggleNewArtist, splitFeatCredit, titleFeaturedNames, trackCreditNames, matchedTrackArtists, poolMatchForItem, settleLibraryChoice, poolArtistFor, sanitizeArtistPool, addArtistRefs, itemIdentityRefs, artistNeedsWork, splitBandcampCredit, discogsGenreSuggestions, parseBandcampDiscography, lookupCacheKey, trimReleaseForCache, matchChecksMarkup, parseBandcampAlbum, parseBandcampRef, decodeHtmlEntities, bandcampDate, cleanAlbumTitle, isVariousContext, buildDiscogsQueries, isWeakDiscogsResult, scoreArtistCandidates, nameMatchKind, titleKeys, parseDiscogsRef, scoreDiscogsRelease, discogsTypeSuggestion, discogsReleaseDate, cleanDiscogsName, discogsFieldValues, parseID3v2, parseFlacFile, mergeParsedTags, normalizeReleaseDate, sniffImageType, parseTags, rememberTags, assignTagsToTracks, updateOneDataSource, applyConfiguredDefaults, applyReleaseDateFromTags, fillAlbumNameIfNeeded, fillSourceIfNeededFromClipboard, uploadCoverIfPossible, shouldTrimInput, activeTags, cache, state, sanitizeDefaults, majorityTagValue, albumScopedTagValue, albumLevelYears, fileNameFronts, existingKey, titleMatchKeys, trimOversizedRelease, candidateFilterKey, isNosChunkUrl, DISCOGS_BLOCKLIST, distinctiveTrackKey, noteActivity, activityMarkup, discogsTrackInfoKeys, trackTitleHit, songMatchKey, matchLosslessFiles, losslessFileInfo, audioQualityLabel, losslessSpecLabel, artistFeedbackText, artistFeedbackUrl, feedbackRepoReady }; Object.assign(window.__uaaTest, { artistBasisKey, circleNames, resolveCircleArtists, creditedCircleArtist, useCircleArtist, selectDiscogsCandidate, existingKind, compareExistingTracks, checkForUpdateNow, existingKey, submitLosslessRow, alignReleaseTracks: typeof alignReleaseTracks === \'function\' ? alignReleaseTracks : undefined, trackSectionParts: typeof trackSectionParts === \'function\' ? trackSectionParts : undefined, adoptReleaseTitles: typeof adoptReleaseTitles === \'function\' ? adoptReleaseTitles : undefined, applyArtistsToTracks: typeof applyArtistsToTracks === \'function\' ? applyArtistsToTracks : undefined, discogsAlbumContext: typeof discogsAlbumContext === \'function\' ? discogsAlbumContext : undefined, rememberTags: typeof rememberTags === \'function\' ? rememberTags : undefined, scoreArtistCandidates: typeof scoreArtistCandidates === \'function\' ? scoreArtistCandidates : undefined, collectArtistItems: typeof collectArtistItems === \'function\' ? collectArtistItems : undefined, addTrackEvidence: typeof addTrackEvidence === \'function\' ? addTrackEvidence : undefined, waitLosslessUpload: typeof waitLosslessUpload === \'function\' ? waitLosslessUpload : undefined, losslessResubmitBlocked: typeof losslessResubmitBlocked === \'function\' ? losslessResubmitBlocked : undefined, addLosslessFiles: typeof addLosslessFiles === \'function\' ? addLosslessFiles : undefined, readArtistSongPages: typeof readArtistSongPages === \'function\' ? readArtistSongPages : undefined, cached: typeof cached === \'function\' ? cached : undefined, liveArtistKeys: typeof liveArtistKeys === \'function\' ? liveArtistKeys : undefined, parseApeV2: typeof parseApeV2 === \'function\' ? parseApeV2 : undefined, lossless: typeof lossless === \'object\' ? () => lossless : undefined, compareVersions: typeof compareVersions === \'function\' ? compareVersions : undefined, checkForUpdate: typeof checkForUpdate === \'function\' ? checkForUpdate : undefined, pendingUpdate: typeof pendingUpdate === \'function\' ? pendingUpdate : undefined, releaseFromGithub: typeof releaseFromGithub === \'function\' ? releaseFromGithub : undefined, readUpdateState: typeof readUpdateState === \'function\' ? readUpdateState : undefined, dismissUpdate: typeof dismissUpdate === \'function\' ? dismissUpdate : undefined, updateNoticeMarkup: typeof updateNoticeMarkup === \'function\' ? updateNoticeMarkup : undefined, edgeBlockInfo: typeof edgeBlockInfo === \'function\' ? edgeBlockInfo : undefined, bridgeJson: typeof bridgeJson === \'function\' ? bridgeJson : undefined, deezerRequest: typeof deezerRequest === \'function\' ? deezerRequest : undefined, readSourceBlock: typeof readSourceBlock === \'function\' ? readSourceBlock : undefined, noteUploadToken: typeof noteUploadToken === \'function\' ? noteUploadToken : undefined, noteUploadChunk: typeof noteUploadChunk === \'function\' ? noteUploadChunk : undefined, syncTrackProgress: typeof syncTrackProgress === \'function\' ? syncTrackProgress : undefined, nosObjectKey: typeof nosObjectKey === \'function\' ? nosObjectKey : undefined, uploadObjectForTask: typeof uploadObjectForTask === \'function\' ? uploadObjectForTask : undefined , verifiedCircleArtist: typeof verifiedCircleArtist === \'function\' ? verifiedCircleArtist : undefined, circleCatalogMatches: typeof circleCatalogMatches === \'function\' ? circleCatalogMatches : undefined, labelCatalog: typeof labelCatalog === \'function\' ? labelCatalog : undefined, bandcampLabelRoot: typeof bandcampLabelRoot === \'function\' ? bandcampLabelRoot : undefined, autoCompareTargets: typeof autoCompareTargets === \'function\' ? autoCompareTargets : undefined, referenceTitleCount: typeof referenceTitleCount === \'function\' ? referenceTitleCount : undefined, currentAlbumTrackKeys: typeof currentAlbumTrackKeys === \'function\' ? currentAlbumTrackKeys : undefined, uniqueFullFormCandidate: typeof uniqueFullFormCandidate === \'function\' ? uniqueFullFormCandidate : undefined, fullNameWorks: typeof fullNameWorks === \'function\' ? fullNameWorks : undefined, artistItemMarkup: typeof artistItemMarkup === \'function\' ? artistItemMarkup : undefined, compareArtistTracks: typeof compareArtistTracks === \'function\' ? compareArtistTracks : undefined, resolveArtistItem: typeof resolveArtistItem === \'function\' ? resolveArtistItem : undefined, discogsArtistIdByName: typeof discogsArtistIdByName === \'function\' ? discogsArtistIdByName : undefined, discogsWorks: typeof discogsWorks === \'function\' ? discogsWorks : undefined, discogsWorksPage: typeof discogsWorksPage === \'function\' ? discogsWorksPage : undefined, bandcampArtistWorks: typeof bandcampArtistWorks === \'function\' ? bandcampArtistWorks : undefined, bandcampSearch: typeof bandcampSearch === \'function\' ? bandcampSearch : undefined, bandcampWorksAt: typeof bandcampWorksAt === \'function\' ? bandcampWorksAt : undefined, neteaseAlbums: typeof neteaseAlbums === \'function\' ? neteaseAlbums : undefined, albumTieOnNetease: typeof albumTieOnNetease === \'function\' ? albumTieOnNetease : undefined }); Object.assign(window.__uaaTest,{existingReference,existingMarkup,checkNeteaseExisting,artistTracksLabel,trackPairScore,applyArtistsToAlbum,albumTrackTie,manualArtistSearch,collectPreSubmitChecks}); window.__uaaStubs = { netease: value => { neteaseGet = value; }, components: value => { getJaComponents = () => value; }, circle: value => { neteaseCandidates = value; renderDiscogsPanel = () => {}; renderPreSubmitCheck = () => {}; }, form: value => { findAlbumFormInstance = () => value; }, toast: value => { showToast = value; }, catalog: value => { labelCatalog = value; }, albums: value => { neteaseAlbums = value; }, songs: value => { neteaseSongs = value; }, discogsName: value => { discogsArtistIdByName = value; }, discogsList: value => { discogsWorks = value; }, bandcamp: (search, works) => { bandcampSearch = search; bandcampWorksAt = works; }, mbRecordings: value => { mbArtistRecordings = value; }, release: value => { loadDiscogsRelease = value; }, apple: value => { appleRequest = value; }, discogsPage: value => { discogsWorksPage = value; }, discogsApi: value => { discogsRequest = value; } };'
);

class TestFileReader {
    readAsArrayBuffer(blob) {
        blob.arrayBuffer().then(result => {
            this.result = result;
            this.onload?.();
        }, () => this.onerror?.());
    }
}

const documentNodes = new Map();
const documentStub = {
    addEventListener() {},
    querySelector(selector) { return documentNodes.get(selector) || null; },
    querySelectorAll() { return []; },
    getElementById(id) { return documentNodes.get(`#${id}`) || null; }
};
const windowStub = { addEventListener() {}, top: null };
windowStub.window = windowStub;
windowStub.top = windowStub;
const EmptyElement = class {
    dispatchEvent() {}
};
let clipboardText = '';
const context = {
    window: windowStub,
    document: documentStub,
    location: { pathname: '/not-the-upload-page', search: '' },
    console,
    Blob,
    FileReader: TestFileReader,
    TextDecoder,
    TextEncoder,
    URLSearchParams,
    URL,
    Event: class {},
    navigator: { clipboard: { async readText() { return clipboardText; } } },
    WeakMap,
    WeakSet,
    Map,
    Set,
    DataView,
    Uint8Array,
    ArrayBuffer,
    Element: EmptyElement,
    HTMLElement: EmptyElement,
    HTMLInputElement: EmptyElement,
    HTMLTextAreaElement: EmptyElement,
    MutationObserver: class {},
    setTimeout() { return 0; },
    clearTimeout() {},
    setInterval() { return 0; },
    clearInterval() {}
};
vm.runInNewContext(application, context);
const api = windowStub.__uaaTest;
assert(api, 'Test API was not exposed');

const albumValues = { albumName: '', albumType: null, language: [], songTags: [], artistIds: [], publishTime: null };
let albumPatchCount = 0;
const albumForm = {
    getFieldsValue() { return albumValues; },
    setFieldsValue(patch) { albumPatchCount++; Object.assign(albumValues, patch); }
};
const albumRoot = new EmptyElement();
albumRoot.__reactFiber$test = { memoizedProps: { form: albumForm }, child: null, sibling: null, return: null };
documentNodes.set('#songs', albumRoot);

api.state.defaults = {
    albumType: '专辑', language: '纯音乐', genreIds: [1011],
    autoFillTrackArtists: true, autoLocateReleaseDate: true, trimLeadingWhitespace: true
};
assert.equal(api.applyConfiguredDefaults(false), true);
assert.equal(albumValues.albumType, '专辑');
assert.equal(Array.from(albumValues.language).join(','), '纯音乐');
assert.equal(albumValues.songTags[0].id, 1011);
const initialDefaultPatchCount = albumPatchCount;
Object.assign(albumValues, { albumType: null, language: [], songTags: [] });
assert.equal(api.applyConfiguredDefaults(false), true);
assert.equal(albumPatchCount, initialDefaultPatchCount, 'Cleared defaults must not be restored after initialization');

// Defaults for a fresh install: no genre, no language, covers capped at 1400 px.
{
    const fresh = api.sanitizeDefaults({});
    assert.equal(fresh.language, '');
    assert.deepEqual(Array.from(fresh.genreIds), []);
    assert.equal(fresh.coverMaxSide, 1400);
    const saved = api.sanitizeDefaults({ language: '纯音乐', genreIds: [1011], coverMaxSide: 0 });
    assert.equal(saved.language, '纯音乐');
    assert.deepEqual(Array.from(saved.genreIds), [1011]);
    assert.equal(saved.coverMaxSide, 0);
    const savedDefaults = api.state.defaults;
    const values = { albumName: '', albumType: null, language: [], songTags: [], artistIds: [], publishTime: null };
    Object.assign(albumValues, values);
    api.state.defaults = { ...fresh, albumType: '专辑' };
    api.applyConfiguredDefaults(true);
    assert.equal(Array.from(albumValues.language || []).length, 0, 'An empty language default must not be filled');
    assert.equal(Array.from(albumValues.songTags || []).length, 0, 'An empty genre default must not be filled');
    api.state.defaults = savedDefaults;
}

// Album-level tag values: the album name needs half of the files; the rest
// comes from the files that carry it.
assert.equal(api.majorityTagValue(['X - Single', '', ''], 3), '');
assert.equal(api.majorityTagValue(['Bliss', 'Bliss', ''], 3), 'Bliss');
assert.equal(api.albumScopedTagValue([{ album: 'Bliss', label: 'V2' }, { album: 'Bliss' }, { album: 'Bliss' }], item => item.label, 'Bliss', 3), 'V2');
assert.equal(api.albumScopedTagValue([{ album: '', year: '2025' }, {}, {}], item => item.year, '', 3), '');
assert.equal(api.albumLevelYears([{ year: 2025 }, {}, {}, {}]).length, 0);
assert.equal(api.albumLevelYears([{ album: 'A', year: 2020 }, { album: 'A' }, { album: 'A' }]).join(), '2020');
{
    const tracks = ['A1 - one', 'B2 - two', 'C3 - three', 'D4 - four'].map(title => ({ title, fromFileName: true }));
    assert.equal(api.fileNameFronts(tracks).distinct, 4);
    assert.equal(api.isVariousContext({ artist: '', tracks }), true);
    const classical = ['Symphony - I', 'Symphony - II', 'Symphony - III'].map(title => ({ title, fromFileName: true }));
    assert.equal(api.isVariousContext({ artist: '', tracks: classical }), false);
    assert.deepEqual(Array.from(api.titleMatchKeys({ title: 'KRAL - the news', fromFileName: true })).length, 2);
    assert.notEqual(api.existingKey({ ctx: { album: '', artist: '' }, tracks: [{ duration: 120 }, { duration: 130 }, { duration: 140 }] }), '');
    assert.equal(api.existingKey({ ctx: { album: '', artist: '' }, tracks: [{ duration: 120 }] }), '');
}

// Releases that stall the page: cut down and marked; blocklisted IDs.
{
    const huge = api.trimOversizedRelease({ title: 'Unicode', tracklist: [{ position: '1', title: 'x'.repeat(200000) }] });
    assert.equal(huge.uaOversize, true);
    assert(huge.tracklist[0].title.length < 200);
    const box = api.trimOversizedRelease({ title: 'Box', tracklist: Array.from({ length: 6666 }, (_, i) => ({ position: String(i + 1), title: `T${i}` })) });
    assert.equal(box.tracklist.length, 400);
    assert.equal(box.uaTrackCount, 6666);
    const normal = api.trimOversizedRelease({ title: 'Normal', tracklist: [{ position: '1', title: 'Song' }] });
    assert.equal(normal.uaOversize, undefined);
    assert(api.DISCOGS_BLOCKLIST.has('23116274') && api.DISCOGS_BLOCKLIST.has('29235688'));
    assert.equal(api.candidateFilterKey({ source: 'vocadb', sourceLabel: 'TouhouDB' }), 'touhoudb');
    assert.equal(api.candidateFilterKey({ source: 'deezer' }), 'deezer');
    assert.equal(api.candidateFilterKey({}), 'discogs');
    assert.equal(api.isNosChunkUrl('https://up.example.net/yyimgs/abc.jpg?offset=0&complete=false&version=1.0'), true);
    assert.equal(api.isNosChunkUrl('https://music.163.com/api/search/get?s=x'), false);
    // Track comparison ignores titles too common to tell artists apart.
    assert.equal(api.distinctiveTrackKey('Intro'), '');
    assert.equal(api.distinctiveTrackKey('Interlude (Reprise)'), '');
    assert.equal(api.distinctiveTrackKey('Track 3'), '');
    assert.equal(api.distinctiveTrackKey('Home'), '');
    assert.equal(api.distinctiveTrackKey('Mirage of You'), 'mirageofyou');
    assert.equal(api.distinctiveTrackKey('ワスレナグサ'), 'ワスレナグサ');
    assert.equal(api.distinctiveTrackKey('序曲'), '');
    // Mismatch details on candidate cards.
    const diffMarks = api.matchChecksMarkup(['专辑名一致'], { tracks: [13, 12], gap: 9, year: ['2013', '2014'] });
    assert(diffMarks.includes('≠曲目数 13/12') && diffMarks.includes('≠时长 差9秒') && diffMarks.includes('≠年份 2013') && diffMarks.includes('✓专辑名'));
    assert(!api.matchChecksMarkup(['曲目数一致'], {}).includes('≠'));
    const scored = api.scoreDiscogsRelease({ year: 2013, tracklist: [{ position: '1', title: 'A', duration: '3:00' }, { position: '2', title: 'B', duration: '3:00' }] },
        { album: '', artist: '', year: '2014', tracks: [{ title: 'A', duration: 180 }] });
    assert.equal(JSON.stringify(scored.diffs.tracks), '[2,1]');
    assert.equal(JSON.stringify(scored.diffs.year), '["2013","2014"]');
    // Activity log: repeats with a key merge into one line.
    api.state.activity = [];
    api.noteActivity(count => `重试了 ${count} 次`, 'retry');
    api.noteActivity(count => `重试了 ${count} 次`, 'retry');
    api.noteActivity('填了默认值：类型');
    assert.equal(api.state.activity.length, 2);
    assert.equal(api.state.activity[0].text, '重试了 2 次');
    assert(api.activityMarkup().includes('脚本自动做过的事（2）'));
    api.state.activity = [];
    // Discogs appearance track names (cut ones match by their beginning).
    const names = api.discogsTrackInfoKeys([{ track: 'Delete Me' }, { track: 'The Sky Was A Purple V...' }, { track: 'Intro' }, { track: '' }]);
    assert.equal(names.length, 2);
    assert(api.trackTitleHit(api.songMatchKey('Delete Me'), names));
    assert(api.trackTitleHit(api.songMatchKey('The Sky Was A Purple Velvet (feat. X)'), names));
    assert(!api.trackTitleHit(api.songMatchKey('Delete'), names));
    assert.equal(api.songMatchKey('可愛くてごめん.flac'), api.songMatchKey('可愛くてごめん'));
    // "Title ~1st Album~" also matches the bare title; "~Vol.2~" does not.
    assert(api.titleKeys("Photosynthesis ~Hexacube's 1st Album~").includes('photosynthesis'));
    assert(!api.titleKeys('Touhou Arrange ~Vol.2~').includes('touhouarrange'));
}

const dateInput = new EmptyElement();
dateInput.__reactFiber$test = {
    memoizedProps: {
        generateConfig: {
            getNow: () => new Date(2000, 0, 1),
            setYear: (date, year) => new Date(year, date.getMonth(), date.getDate()),
            setMonth: (date, month) => new Date(date.getFullYear(), month, date.getDate()),
            setDate: (date, day) => new Date(date.getFullYear(), date.getMonth(), day)
        }
    },
    return: null
};
documentNodes.set('#publishTime', dateInput);

const textInput = new EmptyElement();
textInput.tagName = 'INPUT';
textInput.type = 'text';
assert.equal(api.shouldTrimInput(textInput), true);
api.state.defaults.trimLeadingWhitespace = false;
assert.equal(api.shouldTrimInput(textInput), false, 'Leading-space cleanup switch must disable trimming');
api.state.defaults.trimLeadingWhitespace = true;

function makeFile(name, bytes, lastModified = 1) {
    const blob = new Blob([bytes]);
    Object.defineProperties(blob, {
        name: { value: name },
        lastModified: { value: lastModified },
        webkitRelativePath: { value: '' }
    });
    return blob;
}

const first = makeFile('01.flac', new Uint8Array(10), 10);
const second = makeFile('01.flac', new Uint8Array(11), 11);
api.rememberTags(first, { title: 'Disc 1 Track 1', artists: [] });
api.rememberTags(second, { title: 'Disc 2 Track 1', artists: [] });
const firstRow = { uploadTask: { file: first }, songName: '01.flac' };
const secondRow = { uploadTask: { file: second }, songName: '01.flac' };
let assignments = api.assignTagsToTracks([
    { memoizedProps: { dataSource: [firstRow], onChange() {} } },
    { memoizedProps: { dataSource: [secondRow], onChange() {} } }
]);
assert.equal(assignments.get(firstRow).tags.title, 'Disc 1 Track 1');
assert.equal(assignments.get(secondRow).tags.title, 'Disc 2 Track 1');

let changedRows = null;
const titleComponent = { memoizedProps: { dataSource: [firstRow], onChange(rows) { changedRows = rows; } } };
assert.equal(api.updateOneDataSource(titleComponent, new Map([[firstRow, assignments.get(firstRow)]])), true);
assert.equal(changedRows[0].songName, 'Disc 1 Track 1');
const manuallyEditedRow = { ...changedRows[0], songName: 'Manual title' };
changedRows = null;
assert.equal(api.updateOneDataSource(
    { memoizedProps: { dataSource: [manuallyEditedRow], onChange(rows) { changedRows = rows; } } },
    new Map([[manuallyEditedRow, assignments.get(firstRow)]])
), false);
assert.equal(changedRows, null, 'A manual title edit must not be overwritten');

assignments = api.assignTagsToTracks([
    { memoizedProps: { dataSource: [firstRow], onChange() {} } }
]);
assert.equal(assignments.get(firstRow).tags.title, 'Disc 1 Track 1');
assert.equal(api.cache.size, 1, 'Deleted track must be removed from the tag cache');

const artistFile = makeFile('artist.flac', new Uint8Array(12), 12);
api.rememberTags(artistFile, { title: null, artists: ['Local Alias'] });
api.state.defaults = { ...api.state.defaults, autoFillTrackArtists: true };
api.state.artistPool.artists = [{
    artistId: 123,
    artistName: 'Official Artist',
    normalizedName: 'official artist',
    aliases: ['Local Alias'],
    normalizedAliases: ['local alias']
}];
api.state.canonicalArtistNames.set(123, 'Official Artist');
const artistRow = { uploadTask: { file: artistFile }, songName: 'artist.flac', artistRepVos: [] };
const artistAssignments = api.assignTagsToTracks([{ memoizedProps: { dataSource: [artistRow], onChange() {} } }]);
let artistChangedRows = null;
assert.equal(api.updateOneDataSource(
    { memoizedProps: { dataSource: [artistRow], onChange(rows) { artistChangedRows = rows; } } },
    artistAssignments
), true);
assert.equal(artistChangedRows[0].artistRepVos[0].artistId, 123);
const manuallyClearedArtistRow = { ...artistChangedRows[0], artistRepVos: [] };
artistChangedRows = null;
assert.equal(api.updateOneDataSource(
    { memoizedProps: { dataSource: [manuallyClearedArtistRow], onChange(rows) { artistChangedRows = rows; } } },
    new Map([[manuallyClearedArtistRow, artistAssignments.get(artistRow)]])
), false);
assert.equal(artistChangedRows, null, 'A manual Artist edit must not be overwritten');

const metadataFile = makeFile('metadata.flac', new Uint8Array(13), 13);
api.rememberTags(metadataFile, { title: null, album: 'Tagged Album', artists: [], year: 1998 });
const albumNameInput = new EmptyElement();
albumNameInput.tagName = 'INPUT';
albumNameInput.type = 'text';
albumNameInput.value = '';
documentNodes.set('#albumName', albumNameInput);
assert.equal(api.fillAlbumNameIfNeeded(), true);
assert.equal(albumNameInput.value, 'Tagged Album');
albumNameInput.value = '';
assert.equal(api.fillAlbumNameIfNeeded(), false);
assert.equal(albumNameInput.value, '', 'A manually cleared album name must remain cleared');

albumValues.publishTime = null;
assert.equal(api.applyReleaseDateFromTags(false), true);
assert.equal(albumValues.publishTime.getFullYear(), 1998);
albumValues.publishTime = null;
assert.equal(api.applyReleaseDateFromTags(false), true);
assert.equal(albumValues.publishTime, null, 'A manually cleared release date must remain cleared');

const sourceInput = new EmptyElement();
sourceInput.tagName = 'TEXTAREA';
sourceInput.value = 'Manual source\n\nKeep formatting';
documentNodes.set('#source', sourceInput);
clipboardText = 'https://bandcamp.com/example';
assert.equal(await api.fillSourceIfNeededFromClipboard(), true);
assert.equal(sourceInput.value, 'Manual source\n\nKeep formatting\nhttps://bandcamp.com/example');
sourceInput.value = 'Manual source\n\nKeep formatting';
assert.equal(await api.fillSourceIfNeededFromClipboard(), false);
assert.equal(sourceInput.value, 'Manual source\n\nKeep formatting', 'A deleted clipboard source must not be restored');
clipboardText = 'https://www.discogs.com/release/1\nhttps://www.discogs.com/release/2';
assert.equal(await api.fillSourceIfNeededFromClipboard(), true);
assert.equal(sourceInput.value, 'Manual source\n\nKeep formatting\nhttps://www.discogs.com/release/1\nhttps://www.discogs.com/release/2');

const emptySourceInput = new EmptyElement();
emptySourceInput.tagName = 'TEXTAREA';
emptySourceInput.value = '';
documentNodes.set('#source', emptySourceInput);
clipboardText = 'https://bandcamp.com/example';
assert.equal(await api.fillSourceIfNeededFromClipboard(), true);
assert.equal(emptySourceInput.value, 'https://bandcamp.com/example');
emptySourceInput.value = '';
assert.equal(await api.fillSourceIfNeededFromClipboard(), false);
assert.equal(emptySourceInput.value, '', 'A deleted clipboard source must not be restored');

const coverInput = new EmptyElement();
coverInput.files = [{}];
documentNodes.set('[class*="imgContainer___"] input[type="file"][accept*=".jpg"]', coverInput);
assert.equal(await api.uploadCoverIfPossible(), false);
coverInput.files = [];
assert.equal(await api.uploadCoverIfPossible(), false, 'A manually selected or removed cover must not be replaced');

function chunk(id, payload) {
    const header = Buffer.alloc(8);
    header.write(id, 0, 4, 'ascii');
    header.writeUInt32LE(payload.length, 4);
    return Buffer.concat([header, payload, payload.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function infoItem(id, value) {
    return chunk(id, Buffer.from(`${value}\0`, 'utf8'));
}

const fmt = chunk('fmt ', Buffer.alloc(16));
const audioData = chunk('data', Buffer.alloc(9 * 1024 * 1024));
const info = chunk('LIST', Buffer.concat([
    Buffer.from('INFO', 'ascii'),
    infoItem('INAM', 'Trailing metadata title'),
    infoItem('ICRD', '1998')
]));
const riffPayload = Buffer.concat([Buffer.from('WAVE', 'ascii'), fmt, audioData, info]);
const riffHeader = Buffer.alloc(8);
riffHeader.write('RIFF', 0, 4, 'ascii');
riffHeader.writeUInt32LE(riffPayload.length, 4);
const wav = makeFile('trailing-info.wav', Buffer.concat([riffHeader, riffPayload]), 12);
const wavTags = await api.parseTags(wav);
assert.equal(wavTags.title, 'Trailing metadata title');
assert.equal(wavTags.year, 1998);
assert.match(wavTags.parser, /wav-info/);

await import('./test-1.8.0-cases.mjs').then(async module => { await module.run(api, makeFile); api.albumValues = albumValues; await module.runInheritedArtist(api, makeFile); await module.runDiscogs(api, makeFile); await module.runSearchRules(api); await module.runBandcamp(api); });
await import('./test-feat.mjs').then(module => module.runFeat(api));
await import('./test-new-artist.mjs').then(module => module.runNewArtist(api));
await import('./test-flow.mjs').then(module => module.runFlow(api));

// Lossless replacement: pairing files with an album's songs.
{
    const songs = [
        { id: 1, name: 'Horse Racing (traditional)', no: 1, disc: 1, duration: 955141 },
        { id: 2, name: 'Song of the Wind', no: 2, disc: 1, duration: 200000 },
        { id: 3, name: 'Intro', no: 3, disc: 1, duration: 60000 }
    ];
    const files = [
        { key: 'a', title: 'Song Of The Wind', trackNo: null, discNo: null, duration: 200.4 },
        { key: 'b', title: 'Horse Racing (Traditional)', trackNo: 1, discNo: 1, duration: 955.1 },
        { key: 'c', title: 'Something Else', trackNo: 3, discNo: null, duration: 300 }
    ];
    const result = api.matchLosslessFiles(songs, files);
    assert.equal(result.get(1).key, 'b');
    assert.equal(result.get(2).key, 'a');
    assert(!result.has(3), 'a file 4 minutes too long is not the intro');
    // Two discs: the track number alone needs the disc number to count.
    const discs = [
        { id: 11, name: 'Opening', no: 1, disc: 1, duration: 180000 },
        { id: 21, name: 'Finale', no: 1, disc: 2, duration: 240000 }
    ];
    const discFiles = [
        { key: 'x', title: 'Finale', trackNo: 1, discNo: 2, duration: 240 },
        { key: 'y', title: '', trackNo: 1, discNo: 1, duration: 180.5 }
    ];
    const discResult = api.matchLosslessFiles(discs, discFiles);
    assert.equal(discResult.get(21).key, 'x');
    assert.equal(discResult.get(11).key, 'y');
    // One file never goes to two songs.
    const twice = api.matchLosslessFiles([{ id: 1, name: 'A Song', no: 1, disc: 1, duration: 0 }, { id: 2, name: 'A Song', no: 2, disc: 1, duration: 0 }],
        [{ key: 'only', title: 'A Song', trackNo: null, discNo: null, duration: null }]);
    assert.equal([...twice.values()].filter(pair => pair.key === 'only').length, 1);
    assert.equal(api.audioQualityLabel({ sqMusic: { bitrate: 999000 }, hMusic: { bitrate: 320000 } }), '无损');
    assert.equal(api.audioQualityLabel({ hrMusic: {} }), 'Hi-Res');
    assert.equal(api.audioQualityLabel({ sqMusic: null, hMusic: { bitrate: 320000 } }), '320k');
}

// Lossless replacement: format details from FLAC and WAV headers.
{
    const flac = new Uint8Array(42);
    flac.set([0x66, 0x4C, 0x61, 0x43, 0x80, 0, 0, 34]);
    const packed = (96000n << 44n) | (1n << 41n) | (23n << 36n) | 960000n;
    for (let i = 0; i < 8; i++) flac[18 + i] = Number((packed >> BigInt(56 - 8 * i)) & 0xFFn);
    const flacInfo = await api.losslessFileInfo(Object.assign(new Blob([flac]), { name: 'x.flac' }));
    assert.equal(flacInfo.rate, 96000);
    assert.equal(flacInfo.bits, 24);
    assert.equal(flacInfo.duration, 10);
    assert.equal(api.losslessSpecLabel(flacInfo), 'FLAC 24/96');

    const wav = new Uint8Array(44 + 176400);
    const view = new DataView(wav.buffer);
    wav.set([0x52, 0x49, 0x46, 0x46], 0); view.setUint32(4, wav.length - 8, true); wav.set([0x57, 0x41, 0x56, 0x45], 8);
    wav.set([0x66, 0x6D, 0x74, 0x20], 12); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, 44100, true); view.setUint32(28, 176400, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true);
    wav.set([0x64, 0x61, 0x74, 0x61], 36); view.setUint32(40, 176400, true);
    const wavInfo = await api.losslessFileInfo(Object.assign(new Blob([wav]), { name: 'x.wav' }));
    assert.equal(api.losslessSpecLabel(wavInfo), 'WAV 16/44.1');
    assert.equal(wavInfo.duration, 1);
    assert.equal(wavInfo.lossless, true);
    view.setUint16(20, 0x55, true);
    assert.equal((await api.losslessFileInfo(Object.assign(new Blob([wav]), { name: 'mp3-in.wav' }))).lossless, false);
}
console.log('lossless replacement tests passed');

// Artist-match feedback: public facts only, readable before sending.
{
    const item = { key: 'yuno', name: 'yuno', aliases: new Set(['ゆの']), confidence: 'medium', worksSource: 'MusicBrainz', status: 'done',
        candidates: [{ id: 12345, name: 'yuno', nameMatch: 'exact', albumOverlap: ['眠り姫'], trackOverlap: [] }] };
    const text = api.artistFeedbackText(item);
    assert(text.includes('yuno') && text.includes('ゆの') && text.includes('artist?id=12345') && text.includes('专辑重合 1'));
    assert(text.includes('可信度：中'));
    assert.equal(api.feedbackRepoReady(), !application.includes("FEEDBACK_REPO = '__GITHUB_REPO__'"), 'the GitHub button shows only once a repo is set');
    assert(api.artistFeedbackUrl(item).includes('issues/new?title='));
    console.log('feedback tests passed');
}
// Artist library and namesakes: ids decide, names only preselect, the check can refute.
{
    const saved = api.state.artistPool.artists;
    const entry = (artistId, artistName, extra = {}) => ({ artistId, artistName, normalizedName: artistName.toLowerCase(), aliases: [], normalizedAliases: [], ...extra });
    const item = (name, extra = {}) => ({ key: `n:${name.toLowerCase()}`, name, aliases: new Set(), ...extra });
    api.state.artistPool.artists = [entry(1, 'Haru', { refs: { discogs: ['111'], mb: [] } }), entry(2, 'Kuroa'), entry(3, 'Risen', { namesake: true }), entry(4, 'Twin'), entry(5, 'Twin')];
    assert.equal(api.poolMatchForItem(item('Haru', { discogsId: 111 })).tier, 'id');
    assert.equal(api.poolMatchForItem(item('Haru', { discogsId: 222 })).reason, 'refs', 'a different Discogs id is a namesake');
    assert.equal(api.poolMatchForItem(item('Haru')).tier, 'name');
    assert.equal(api.poolMatchForItem(item('Kuroa')).tier, 'name');
    assert.equal(api.poolMatchForItem(item('Risen')).reason, 'namesake');
    assert.equal(api.poolMatchForItem(item('Twin')).reason, 'several');
    assert.equal(api.poolMatchForItem(item('Nobody')), null);
    assert.equal(api.poolArtistFor('Risen'), null, 'a shared name is not filled by name');
    assert.equal(api.poolArtistFor('Kuroa').artistId, 2);
    api.state.defaults = { ...api.state.defaults, autoFillTrackArtists: true };
    api.state.canonicalArtistNames.set(3, 'Risen');
    assert.equal(api.matchedTrackArtists({ artists: ['Risen'], title: 'Song' }).length, 0);

    const pick = (candidates) => ({ ...item('Kuroa'), chosenId: 2, chosenName: 'Kuroa', confidence: 'medium', library: { tier: 'name', id: 2, name: 'Kuroa' }, candidates });
    const page = (id, albums, tracks = 0) => ({ id, name: 'Kuroa', albumOverlap: Array.from({ length: albums }, (_, i) => `A${i}`), trackOverlap: Array.from({ length: tracks }, (_, i) => `T${i}`) });
    let it = pick([page(2, 2), page(9, 0)]);
    assert.equal(api.settleLibraryChoice(it), 'confirmed'); assert.equal(it.chosenId, 2); assert.equal(it.confidence, 'high');
    it = pick([page(9, 3), page(2, 0)]);
    assert.equal(api.settleLibraryChoice(it), 'conflict'); assert.equal(it.chosenId, null);
    assert(it.note.includes('ID 2') && it.note.includes('ID 9'));
    assert.equal(api.artistNeedsWork(it), true, 'a refuted pick needs you');
    it = pick([page(2, 0), page(9, 0)]);
    assert.equal(api.settleLibraryChoice(it), 'kept'); assert.equal(it.chosenId, 2);
    assert.equal(api.artistNeedsWork(it), false);

    const refs = api.itemIdentityRefs({ key: 'd:111', discogsId: 111, mbid: '0f0e0d0c-0b0a-0908-0706-050403020100', candidates: [] });
    assert.equal(JSON.stringify(refs), JSON.stringify({ discogs: ['111'], mb: ['0f0e0d0c-0b0a-0908-0706-050403020100'] }));
    assert.equal(api.itemIdentityRefs({ key: 'n:x', discogsId: 5, worksSource: 'Discogs', chosenId: 7, candidates: [{ id: 7, albumOverlap: [] }] }).discogs.length, 0, 'an unproven name search is not stored');
    const target = entry(6, 'Six');
    assert.equal(api.addArtistRefs(target, refs), true);
    assert.equal(api.addArtistRefs(target, refs), false);
    const round = api.sanitizeArtistPool({ artists: [{ ...target, namesake: true }] }).artists[0];
    assert.equal(JSON.stringify(round.refs.discogs), '["111"]'); assert.equal(round.namesake, true, 'storage keeps ids and the namesake mark');
    api.state.artistPool.artists = saved;
    console.log('artist library tests passed');
}
await import('./test-312.mjs').then(module => module.run312(api, context));
await import('./test-update.mjs').then(module => module.runUpdate(api, context));
await import('./test-block.mjs').then(module => module.runBlock(api, context, windowStub));
await import('./test-lossless-retry.mjs').then(module => module.runLosslessRetry(api, context));
await import('./test-progress.mjs').then(module => module.runProgress(api, context));
await import('./test-followup.mjs').then(module => module.runFollowup(api, context, windowStub.__uaaStubs));
await import('./test-314.mjs').then(module => module.run314(api, context, windowStub.__uaaStubs, windowStub));
console.log('Upload Assistant cache, WAV and 1.8.0 tests passed');

await import('./test-review.mjs').then(module => module.runReview(api, context, windowStub.__uaaStubs));
