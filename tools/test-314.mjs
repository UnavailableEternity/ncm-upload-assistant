// Artist check after the three real cases (Aaron Hawkins, Josep Galiana,
// Room40). Run from test-release.mjs. Data shapes follow what the live check
// returned on 2026-12-08; nothing here makes a request.
import assert from 'node:assert/strict';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function item(name, extra = {}) {
    return { key: `n:${name.toLowerCase()}`, name, aliases: new Set(), roles: new Set(['track']), tracks: new Set([5]), status: 'pending', confidence: '', candidates: null, chosenId: null, chosenName: '', library: null, ...extra };
}

export async function run314(api, context, stubs, windowStub) {
    const saved = {
        labContext: api.state.labContext, token: api.state.discogs.token,
        sources: { bandcamp: api.state.discogs.bandcamp, musicbrainz: api.state.discogs.musicbrainz, apple: api.state.discogs.apple, deezer: api.state.discogs.deezer, vocadb: api.state.discogs.vocadb },
        status: api.state.discogs.status, selectedId: api.state.discogs.selectedId, items: api.state.artistCheck.items, strictNames: api.state.discogs.strictNames
    };
    api.state.labContext = { album: 'Soprano - An Homage to Lol Coxhill', artist: 'Mike Cooper & Friends', year: '2024', catno: '', label: 'Room40', releaseId: null,
        tracks: [{ title: 'Eternal Breath', trackNo: 5, discNo: 1, artists: ['Josep Galiana'] }, { title: 'Requiem For One', trackNo: 8, discNo: 1, artists: ['Aaron Hawkins'] }] };
    api.state.discogs.status = 'idle';
    api.state.discogs.selectedId = null;
    api.state.discogs.token = 'test-token';
    Object.assign(api.state.discogs, { bandcamp: false, musicbrainz: false, apple: false, deezer: false, vocadb: false });
    // Most of this file is about the optional strict setting (off by default; see the end of part 3).
    api.state.discogs.strictNames = true;
    // Nothing here may reach a real request (the VM's timers never fire).
    stubs.discogsName(async () => null);
    stubs.discogsPage(async () => ({ pages: 1, works: [] }));
    stubs.release(async () => null);
    try {
        // 1. "No song in common" needs titles beyond this album: Josep's only
        // MusicBrainz recording is this album's "Eternal Breath".
        assert.equal(api.referenceTitleCount([api.distinctiveTrackKey('Eternal Breath')]), 0, 'this album proves nothing about a NetEase page');
        assert.equal(api.referenceTitleCount([api.distinctiveTrackKey('Eternal Breath'), api.distinctiveTrackKey('Strombotics')]), 1);
        stubs.songs(async () => Object.assign(Array.from({ length: 250 }, (_, index) => ({ name: `Song number ${index}` })), {}));
        stubs.mbRecordings(async () => ['Eternal Breath']);
        stubs.discogsList(async () => []);
        const josepThin = item('Josep Galiana', { status: 'done', mb: { mbid: '423262e3', name: 'Josep Galiana', discogs: [], bandcamp: [] }, candidates: [{ id: 13359367, name: 'Josep Lluís Galiana', albumCount: 25 }] });
        api.state.artistCheck.items = [josepThin];
        api.scoreArtistCandidates(josepThin);
        assert.equal(josepThin.confidence, 'medium', 'a missing middle name makes a candidate worth a look');
        await api.compareArtistTracks(josepThin.key, { auto: true });
        assert.equal(josepThin.candidates[0].trackEvidenceChecked, undefined, 'compared only with this album: not a check');
        assert.equal(josepThin.confidence, 'medium', 'and no demotion');
        // Aaron: the right person's other tracks exist, the NetEase page has none of them.
        stubs.mbRecordings(async () => ['Requiem For One', 'Black Flamingo Suite', 'Raft Of Sound']);
        stubs.songs(async () => Array.from({ length: 13 }, (_, index) => ({ name: `Gospel song ${index}` })));
        const aaron = item('Aaron Hawkins', { status: 'done', discogsId: '10469122', mb: { mbid: '58dec46f', name: 'Aaron Hawkins', discogs: ['10469122'], bandcamp: [] }, candidates: [{ id: 32174304, name: 'Aaron Hawkins', albumCount: 2 }] });
        api.state.artistCheck.items = [aaron];
        api.scoreArtistCandidates(aaron);
        assert.equal(aaron.confidence, 'medium');
        await api.compareArtistTracks(aaron.key, { auto: true });
        assert.equal(aaron.candidates[0].trackEvidenceChecked, true);
        assert.equal(aaron.confidence, 'low', 'compared with real works, nothing in common: low');

        // 2. Automatic comparison also takes a "低" whose top candidate is the full form of a short credit.
        const pool = [
            { name: 'a', status: 'done', confidence: 'medium', discogsId: '1', candidates: [{ nameMatch: 'exact' }] },
            { name: 'b', status: 'done', confidence: 'low', mb: { mbid: 'x' }, candidates: [{ nameMatch: 'short' }] },
            { name: 'c', status: 'done', confidence: 'low', discogsId: '2', candidates: [{ nameMatch: 'exact' }] },
            { name: 'd', status: 'done', confidence: 'low', candidates: [{ nameMatch: 'short' }] },
            { name: 'e', status: 'done', confidence: 'medium', discogsId: '3', newName: 'e', candidates: [{ nameMatch: 'exact' }] }
        ];
        assert.deepEqual(api.autoCompareTargets(pool).map(entry => entry.name), ['a', 'b'], 'medium, or low with a short credit; a source identity; not added as new');

        // 3. Josep end to end, through the real Discogs lookup (fake API replies):
        // nothing under "Josep Galiana", one NetEase page "Josep Lluís Galiana",
        // and his works under the full name are on that page.
        stubs.discogsName(api.discogsArtistIdByName);
        stubs.discogsList(api.discogsWorks);
        stubs.discogsPage(api.discogsWorksPage);
        const discogsDb = { search: { 'josep lluís galiana': [{ id: 3504487, title: 'Josep Lluís Galiana' }] }, releases: {} };
        const josepRelease = (title, index, label = 'Liquen Records') => ({ id: 900 + index, type: 'release', title, year: 2010 + index, role: 'Main', artist: 'Josep Lluís Galiana', label });
        discogsDb.releases['3504487'] = ['Tenor Saxophone Solos', 'Critical Sounds', 'Strombòtics', 'Ready!', 'Bregues de Moixos'].map((title, index) => josepRelease(title, index));
        stubs.discogsApi(async path => {
            if (path.startsWith('/database/search')) return { results: discogsDb.search[new URLSearchParams(path.split('?')[1]).get('q').toLowerCase()] || [] };
            const match = path.match(/^\/artists\/(\d+)\/releases/);
            return match ? { pagination: { pages: 1 }, releases: discogsDb.releases[match[1]] || [] } : null;
        });
        const clearCaches = () => { for (const map of Object.values(api.state.artistCheck.cache)) map.clear(); };
        stubs.albums(async id => (id === 13359367 ? ['Spheres', 'Critical Sounds', 'Strombòtics', 'Tenor Saxophone Solos', 'Homenatge a Manolo Millares i Pablo Palazuelo'].map(name => ({ name, year: 2015, main: true, artists: ['Josep Lluís Galiana'], company: 'Liquen Records' })) : []));
        stubs.circle(async name => (/galiana/i.test(name) ? [{ id: 13359367, name: 'Josep Lluís Galiana' }] : []));
        clearCaches();
        const josep = item('Josep Galiana');
        api.state.artistCheck.items = [josep];
        await api.resolveArtistItem(josep, () => false);
        assert.equal(josep.status, 'done', josep.note);
        assert.equal(josep.fullNameVia, 'Josep Lluís Galiana');
        assert.equal(josep.worksSource, 'Discogs');
        assert.equal(josep.candidates[0].nameMatch, 'alias', 'the full form counts once its works were read');
        assert.equal(josep.candidates[0].albumOverlap.length, 3);
        // His works hold neither this album nor its label: the page is his, but
        // nothing ties him to the "Josep Galiana" credited here.
        assert.equal(josep.worksUnconfirmed, 'name');
        assert.equal(josep.confidence, 'medium');
        assert.equal(josep.chosenId, null);
        assert.match(josep.note, /按全名查到的 Discogs“Josep Lluís Galiana”和网易云 13359367 对得上（3 张），但他的作品里没有这张专辑/);
        // One of his releases on this album's label: that ties him to it.
        discogsDb.releases['3504487'].push(josepRelease('Some Room40 Record', 9, 'Room40'));
        clearCaches();
        const josepTied = item('Josep Galiana');
        api.state.artistCheck.items = [josepTied];
        await api.resolveArtistItem(josepTied, () => false);
        assert.equal(josepTied.worksUnconfirmed, false);
        assert.equal(josepTied.confidence, 'high');
        assert.equal(josepTied.chosenId, 13359367);
        discogsDb.releases['3504487'].pop();
        // Default (setting off): a name found on Discogs counts as before, so
        // the full name's works on the only matching page make "高".
        api.state.discogs.strictNames = false;
        clearCaches();
        const josepDefault = item('Josep Galiana');
        api.state.artistCheck.items = [josepDefault];
        await api.resolveArtistItem(josepDefault, () => false);
        assert.equal(josepDefault.fullNameVia, 'Josep Lluís Galiana');
        assert.equal(josepDefault.worksUnconfirmed, false);
        assert.equal(josepDefault.confidence, 'high');
        assert.equal(josepDefault.chosenId, 13359367);
        api.state.discogs.strictNames = true;
        // The same rule for an exact name: the only Discogs "Aaron Hawkins" is
        // the gospel singer (the saxophonist has no Discogs page in this
        // story); his works match his own NetEase page, but nothing ties him to this album.
        discogsDb.search['aaron hawkins'] = [{ id: 555, title: 'Aaron Hawkins' }];
        discogsDb.releases['555'] = ['Aaron Hawkins the Elder presents Jesus THE CHRIST', 'Act Like a Success (Jump Song)'].map((title, index) => ({ id: 800 + index, type: 'release', title, year: 2011 + index, role: 'Main', artist: 'Aaron Hawkins', label: 'Jesus Recycles' }));
        stubs.circle(async () => [{ id: 32174304, name: 'Aaron Hawkins' }]);
        stubs.albums(async id => (id === 32174304 ? [
            { name: 'Aaron Hawkins the Elder presents Jesus THE CHRIST', year: 2011, main: true, artists: ['Aaron Hawkins'] },
            { name: 'Act Like a Success (Jump Song) [feat. Aaron Hawkins]', year: 2016, main: false, artists: ['LaKeisha Michelle', 'Aaron Hawkins'] }
        ] : []));
        clearCaches();
        const gospel = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [gospel];
        await api.resolveArtistItem(gospel, () => false);
        assert.equal(gospel.candidates[0].albumOverlap.length, 2, 'his works do match his page');
        assert.equal(gospel.worksUnconfirmed, 'name');
        assert.equal(gospel.confidence, 'medium', 'a name alone never makes "高"');
        assert.equal(gospel.chosenId, null);
        // Setting off (default): as in 3.1.2 — the trade-off the setting exists for.
        api.state.discogs.strictNames = false;
        clearCaches();
        const gospelDefault = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [gospelDefault];
        await api.resolveArtistItem(gospelDefault, () => false);
        assert.equal(gospelDefault.confidence, 'high');
        api.state.discogs.strictNames = true;
        // His NetEase page already carries this album's own track by him: that
        // ties the page to this album (Milkychan on "Gensokyo Party Vol. 1").
        stubs.songs(async id => (id === 32174304 ? ['Act Like a Success (Jump Song)', 'Requiem For One'] : []));
        clearCaches();
        const byTrack = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [byTrack];
        await api.resolveArtistItem(byTrack, () => false);
        assert.equal(byTrack.worksUnconfirmed, 0);
        assert.equal(byTrack.tieId, 32174304);
        assert.equal(byTrack.confidence, 'high');
        assert.equal(byTrack.chosenId, 32174304);
        assert.match(byTrack.note, /网易云 32174304 上已经有这张专辑里的《Requiem For One》，所以认定是同一位/);
        // The tie vouches for that page only.
        byTrack.tieId = 999;
        api.scoreArtistCandidates(byTrack);
        assert.equal(byTrack.confidence, 'medium');
        // A generic title proves nothing.
        api.state.labContext.tracks.push({ title: 'Intro', trackNo: 9, discNo: 1, artists: ['Aaron Hawkins'] });
        stubs.songs(async id => (id === 32174304 ? ['Intro'] : []));
        clearCaches();
        const generic = item('Aaron Hawkins', { tracks: new Set([8, 9]) });
        api.state.artistCheck.items = [generic];
        await api.resolveArtistItem(generic, () => false);
        assert.equal(generic.worksUnconfirmed, 'name');
        assert.equal(generic.confidence, 'medium', '"Intro" on the page is no tie');
        api.state.labContext.tracks.pop();
        // One matching work, and this album's track on the page counts as a
        // matching track too: two pieces of evidence (Yumi Sakata on "YGGDRASIL").
        stubs.albums(async id => (id === 32174304 ? [{ name: 'Aaron Hawkins the Elder presents Jesus THE CHRIST', year: 2011, main: true, artists: ['Aaron Hawkins'] }] : []));
        stubs.songs(async id => (id === 32174304 ? ['Requiem For One'] : []));
        clearCaches();
        const oneWork = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [oneWork];
        await api.resolveArtistItem(oneWork, () => false);
        assert.equal(oneWork.candidates[0].albumOverlap.length, 1);
        assert.deepEqual([...oneWork.candidates[0].trackOverlap], ['Requiem For One']);
        assert.equal(oneWork.confidence, 'high');
        stubs.songs(async () => []);
        // Appearance titles alone are no full check (Masanori Oishi on "The
        // Rough Guide to Avant-Garde Japan": the drop to 低 kept the track
        // comparison from finding his four songs).
        discogsDb.search['masanori oishi'] = [{ id: 5095277, title: 'Masanori Oishi' }];
        discogsDb.releases['5095277'] = [{ id: 860, type: 'release', title: 'Some Compilation', year: 2015, role: 'TrackAppearance', artist: 'Various', label: 'Elsewhere', trackinfo: 'Syracuse Blues' }];
        stubs.circle(async () => [{ id: 30969406, name: 'Masanori Oishi' }]);
        stubs.albums(async id => (id === 30969406 ? [{ name: 'Light', year: 2019, main: false, artists: ['Toshio Hosokawa', 'Masanori Oishi'] }, { name: 'Smoke', year: 2021, main: true, artists: ['Masanori Oishi'] }] : []));
        stubs.songs(async id => (id === 30969406 ? ['III Firefly', 'II Memory'] : []));
        clearCaches();
        const oishi = item('Masanori Oishi', { tracks: new Set([5]) });
        api.state.artistCheck.items = [oishi];
        await api.resolveArtistItem(oishi, () => false);
        assert.equal(oishi.candidates[0].trackEvidenceChecked, undefined);
        assert.equal(oishi.confidence, 'medium', 'still worth the full comparison');
        assert.deepEqual(api.autoCompareTargets([oishi]).map(entry => entry.name), ['Masanori Oishi']);
        delete discogsDb.search['masanori oishi'];
        stubs.songs(async () => []);
        delete discogsDb.search['aaron hawkins'];
        stubs.circle(async name => (/galiana/i.test(name) ? [{ id: 13359367, name: 'Josep Lluís Galiana' }] : []));
        stubs.albums(async id => (id === 13359367 ? ['Spheres', 'Critical Sounds', 'Strombòtics', 'Tenor Saxophone Solos'].map(name => ({ name, year: 2015, main: true, artists: ['Josep Lluís Galiana'] })) : []));

        // Guard: two pages fit the short credit — no full-name lookup, no automatic pick.
        stubs.circle(async () => [{ id: 13359367, name: 'Josep Lluís Galiana' }, { id: 999, name: 'Josep Maria Galiana' }]);
        clearCaches();
        const two = item('Josep Galiana');
        api.state.artistCheck.items = [two];
        await api.resolveArtistItem(two, () => false);
        assert.equal(two.fullNameVia, '');
        assert.notEqual(two.confidence, 'high');
        assert.equal(two.chosenId, null);
        // Guard: the short name has works of its own (another identity) that are not on the page.
        stubs.circle(async () => [{ id: 13359367, name: 'Josep Lluís Galiana' }]);
        discogsDb.search['josep galiana'] = [{ id: 777, title: 'Josep Galiana' }];
        discogsDb.releases['777'] = [{ id: 70, type: 'release', title: 'Some Other Record', year: 2001, role: 'Main', artist: 'Josep Galiana', label: 'Elsewhere' }];
        clearCaches();
        const other = item('Josep Galiana');
        api.state.artistCheck.items = [other];
        await api.resolveArtistItem(other, () => false);
        assert.equal(other.fullNameVia, '', 'works under the short name come first');
        assert.notEqual(other.confidence, 'high');
        delete discogsDb.search['josep galiana'];

        // 4. A mixed streaming page (Apple Music lists the gospel singer and the
        // saxophonist on one page): it holds this album, but its other works
        // must not bind the namesake's NetEase page automatically.
        api.state.discogs.apple = true;
        stubs.discogsName(async () => null);
        clearCaches();
        stubs.circle(async () => [{ id: 32174304, name: 'Aaron Hawkins' }]);
        stubs.albums(async id => (id === 32174304 ? [
            { name: 'Aaron Hawkins the Elder presents Jesus THE CHRIST', year: 2011, main: true, artists: ['Aaron Hawkins'] },
            { name: 'Act Like a Success (Jump Song) [feat. Aaron Hawkins]', year: 2016, main: false, artists: ['LaKeisha Michelle', 'Aaron Hawkins'] }
        ] : []));
        stubs.apple(async url => (/search/.test(url)
            ? { results: [{ artistId: 427143034, artistName: 'Aaron Hawkins' }] }
            : { results: [
                { wrapperType: 'collection', collectionId: 1, collectionName: 'Soprano - An Homage to Lol Coxhill', releaseDate: '2024-02-02' },
                { wrapperType: 'collection', collectionId: 2, collectionName: 'Aaron Hawkins the Elder presents Jesus THE CHRIST', releaseDate: '2011-03-01' },
                { wrapperType: 'collection', collectionId: 3, collectionName: 'Act Like a Success (Jump Song) [feat. Aaron Hawkins]', releaseDate: '2016-05-01' }
            ] }));
        const mixed = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [mixed];
        await api.resolveArtistItem(mixed, () => false);
        assert.equal(mixed.worksSource, 'Apple Music');
        assert.equal(mixed.candidates[0].albumOverlap.length, 2, 'the page does match the namesake');
        assert.equal(mixed.worksUnconfirmed, 'page');
        assert.equal(mixed.confidence, 'medium', 'a streaming page vouches for this album only');
        assert.equal(mixed.chosenId, null, 'never bound automatically');
        assert.match(mixed.note, /流媒体常把同名的人放在同一页/);
        api.state.discogs.strictNames = false;
        clearCaches();
        const mixedDefault = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [mixedDefault];
        await api.resolveArtistItem(mixedDefault, () => false);
        assert.equal(mixedDefault.worksUnconfirmed, false, 'setting off: the page counts as in 3.1.2');
        api.state.discogs.strictNames = true;
        api.state.discogs.apple = false;

        // 4b. The only same-name Bandcamp page, found by name: it must hold this album.
        const savedBridge = windowStub.__uaCrossFetch;
        windowStub.__uaCrossFetch = () => {};
        api.state.discogs.bandcamp = true;
        stubs.discogsName(async () => null);
        let bandWorks = ['Aaron Hawkins the Elder presents Jesus THE CHRIST', 'Act Like a Success (Jump Song)'];
        stubs.bandcamp(async () => [{ name: 'Aaron Hawkins', root: 'https://aaronhawkins.bandcamp.com', isLabel: false }], async () => bandWorks.map(title => ({ title, year: 2011 })));
        clearCaches();
        const band = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [band];
        await api.resolveArtistItem(band, () => false);
        assert.equal(band.worksSource, 'Bandcamp');
        assert.equal(band.worksUnconfirmed, 1);
        assert.equal(band.confidence, 'medium', 'one same-name Bandcamp page without this album');
        assert.match(band.note, /只找到一个同名艺人页，作品里没有这张专辑/);
        api.state.discogs.strictNames = false;
        clearCaches();
        const bandDefault = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [bandDefault];
        await api.resolveArtistItem(bandDefault, () => false);
        assert.equal(bandDefault.worksUnconfirmed, false);
        assert.equal(bandDefault.confidence, 'high', 'setting off: the only same-name page counts');
        api.state.discogs.strictNames = true;
        // The same page, and his NetEase page has this album's track (scarps on "Gensokyo Party Vol. 1").
        stubs.songs(async id => (id === 32174304 ? ['Requiem For One'] : []));
        clearCaches();
        const bandTrack = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [bandTrack];
        await api.resolveArtistItem(bandTrack, () => false);
        assert.equal(bandTrack.worksUnconfirmed, 0);
        assert.equal(bandTrack.confidence, 'high');
        assert.match(bandTrack.note, /网易云 32174304 上已经有这张专辑里的《Requiem For One》，所以认定是同一位/);
        stubs.songs(async () => []);
        bandWorks = [...bandWorks, 'Soprano - An Homage to Lol Coxhill'];
        clearCaches();
        const bandWith = item('Aaron Hawkins', { tracks: new Set([8]) });
        api.state.artistCheck.items = [bandWith];
        await api.resolveArtistItem(bandWith, () => false);
        assert.equal(bandWith.worksUnconfirmed, false);
        assert.equal(bandWith.confidence, 'high', 'its discography holds this album');
        api.state.discogs.bandcamp = false;
        windowStub.__uaCrossFetch = savedBridge;

        // 5. What the panel says.
        api.state.artistCheck.expanded = new Set([aaron.key, josep.key, josepThin.key]);
        aaron.worksSource = 'Discogs'; aaron.workCount = 2; aaron.identityVia = 'MusicBrainz'; aaron.trackCompared = true;
        aaron.candidates[0].songCount = 13;
        const aaronHtml = api.artistItemMarkup(aaron);
        assert.match(aaronHtml, /页面上找不到这位艺人的作品：Discogs 的 2 张作品、页面上的 13 首歌都对不上/);
        assert.doesNotMatch(aaronHtml, /专辑无重合|曲目无重合/, 'one conclusion instead of two "无重合" lines');
        assert.match(aaronHtml, /Discogs 页面按本专辑在 MusicBrainz 的署名找到/);
        assert.doesNotMatch(aaronHtml, /确认是同一位/);
        assert.match(aaronHtml, /网易云上没有这位艺人？/, 'low keeps its wording');
        aaron.confidence = 'medium';
        const mediumHtml = api.artistItemMarkup(aaron);
        assert.match(mediumHtml, /都不是？<u>直接添加“Aaron Hawkins”<\/u>/);
        assert.match(mediumHtml, /class="ua-ac-links">自己核对：/);
        assert.doesNotMatch(mediumHtml, /资料来源里证据不够/, 'no warning box for "中"');
        aaron.confidence = 'high';
        const highHtml = api.artistItemMarkup(aaron);
        assert.doesNotMatch(highHtml, /直接添加|自己核对/, 'nothing extra for "高"');
        josepThin.workCount = 0; josepThin.worksSource = '';
        const thinHtml = api.artistItemMarkup(josepThin);
        assert.match(thinHtml, /网易云 25 张专辑（没有可比的作品）/, 'nothing to compare is not "no overlap"');
        const josepHtml = api.artistItemMarkup(josep);
        assert.match(josepHtml, /署名是简写，按网易云候选的全名“Josep Lluís Galiana”查到/);
        assert.match(josepHtml, /署名省略了中间名（按全名查到作品）/);
    } finally {
        api.state.labContext = saved.labContext;
        api.state.discogs.token = saved.token;
        Object.assign(api.state.discogs, saved.sources);
        api.state.discogs.status = saved.status;
        api.state.discogs.selectedId = saved.selectedId;
        api.state.artistCheck.items = saved.items;
        api.state.discogs.strictNames = saved.strictNames;
    }
    console.log('3.1.3 artist cases (Aaron Hawkins, Josep Galiana, name-only identities, mixed streaming page) tests passed');
}
