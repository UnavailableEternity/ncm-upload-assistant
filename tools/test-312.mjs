// Regression tests for the fixes in 3.1.2 (the 2026-12-08 audit, BUG-01 … BUG-14).
// Each block names the bug it guards. They run inside test-release.mjs, which
// passes the script's test API and the VM context.
import assert from 'node:assert/strict';

const plain = value => JSON.parse(JSON.stringify(value));
// Values from the script's VM have their own Array prototype: compare as JSON.
const eq = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);

function need(api, names) {
    for (const name of names) assert.equal(typeof api[name], 'function', `test API is missing ${name}`);
}

// A track table the script can read and write, like NetEase's React table.
function table(rows) {
    const component = { memoizedProps: { dataSource: rows, onChange(next) { component.memoizedProps.dataSource = next; } } };
    return component;
}

function fileFor(name, path, size) {
    return { name, webkitRelativePath: path, size, lastModified: 1 };
}

function release(api, id, tracks, artists = []) {
    api.state.discogs.releases.set(id, { id, title: 'Test Album', artists, tracklist: tracks.map(track => ({ type_: 'track', artists: [], ...track })) });
    api.state.discogs.selectedId = id;
    api.state.discogs.status = 'ready';
}

export async function run312(api, context) {
    need(api, ['alignReleaseTracks', 'trackSectionParts', 'adoptReleaseTitles', 'applyArtistsToTracks', 'discogsAlbumContext', 'rememberTags',
        'assignTagsToTracks', 'scoreArtistCandidates', 'collectArtistItems', 'addTrackEvidence', 'waitLosslessUpload', 'losslessResubmitBlocked',
        'addLosslessFiles', 'readArtistSongPages', 'cached', 'liveArtistKeys', 'parseApeV2', 'lossless']);
    const savedLab = api.state.labContext;
    api.state.labContext = null;

    // ---------------------------------------------------------- BUG-01
    // Two discs, both "01.flac": each file keeps its own title and artists.
    {
        const one = fileFor('01.flac', 'Album/CD1/01.flac', 100);
        const two = fileFor('01.flac', 'Album/CD2/01.flac', 100);
        api.rememberTags(one, { title: 'Local 1', artists: ['First'], duration: 200, trackNo: 1, discNo: 1, parser: 'flac' });
        api.rememberTags(two, { title: 'Local 2', artists: ['Second'], duration: 240, trackNo: 1, discNo: 2, parser: 'flac' });
        const rows = [one, two].map((file, index) => ({ songName: `Local ${index + 1}`, artistRepVos: [], uploadTask: { file, status: 'success' } }));
        const component = table(rows);
        release(api, 'bug01', [{ position: '1-1', title: 'Remote 1', duration: '3:20', artists: [{ name: 'First', id: 1 }] }, { position: '2-1', title: 'Remote 2', duration: '4:00', artists: [{ name: 'Second', id: 2 }] }]);
        api.adoptReleaseTitles('all', [component]);
        eq(component.memoizedProps.dataSource.map(row => row.songName), ['Remote 1', 'Remote 2'], 'BUG-01: same file name, different files');
        api.state.artistCheck.basis = 'discogs';
        api.state.artistCheck.items = [
            { key: 'd:1', name: 'First', roles: new Set(['track']), tracks: [0], chosenId: 101, chosenName: 'First', aliases: new Set() },
            { key: 'd:2', name: 'Second', roles: new Set(['track']), tracks: [1], chosenId: 102, chosenName: 'Second', aliases: new Set() }
        ];
        api.applyArtistsToTracks([component]);
        eq(component.memoizedProps.dataSource.map(row => row.artistRepVos.map(artist => artist.artistId)), [[101], [102]], 'BUG-01: artists per file');
    }

    // ---------------------------------------------------------- BUG-13
    // Rows dragged into the release's order (B, A): no crossed titles or artists.
    {
        const a = fileFor('A.flac', 'X/A.flac', 10);
        const b = fileFor('B.flac', 'X/B.flac', 20);
        api.rememberTags(a, { title: 'Song A', artists: ['Artist A'], trackNo: 1, parser: 'flac' });
        api.rememberTags(b, { title: 'Song B', artists: ['Artist B'], trackNo: 2, parser: 'flac' });
        const component = table([{ songName: 'Song B', artistRepVos: [], uploadTask: { file: b, status: 'success' } }, { songName: 'Song A', artistRepVos: [], uploadTask: { file: a, status: 'success' } }]);
        eq(api.discogsAlbumContext([component]).tracks.map(track => track.title), ['Song B', 'Song A'], 'BUG-13: the page order is kept');
        release(api, 'bug13', [{ position: '1', title: 'Song B', artists: [{ name: 'Artist B', id: 22 }] }, { position: '2', title: 'Song A', artists: [{ name: 'Artist A', id: 11 }] }]);
        api.state.artistCheck.basis = 'discogs';
        api.state.artistCheck.items = [
            { key: 'd:22', name: 'Artist B', roles: new Set(['track']), tracks: [0], chosenId: 202, chosenName: 'Artist B', aliases: new Set() },
            { key: 'd:11', name: 'Artist A', roles: new Set(['track']), tracks: [1], chosenId: 201, chosenName: 'Artist A', aliases: new Set() }
        ];
        api.applyArtistsToTracks([component]);
        const byFile = Object.fromEntries(component.memoizedProps.dataSource.map(row => [row.uploadTask.file.name, row.artistRepVos.map(artist => artist.artistId)]));
        eq(byFile, { 'A.flac': [201], 'B.flac': [202] }, 'BUG-13: artists follow the files');
        // Tag order on the page against a release in the other order: titles still decide.
        const map = api.alignReleaseTracks([{ position: '1', title: 'Song B' }, { position: '2', title: 'Song A' }], [{ title: 'Song A', trackNo: 1 }, { title: 'Song B', trackNo: 2 }]);
        eq(plain(map.pairs), [1, 0], 'BUG-13: swapped tracks pair by title');
    }

    // ---------------------------------------------------------- BUG-14
    {
        const remote = [{ position: '1', title: 'A', duration: 200 }, { position: '2', title: 'B', duration: 210 }, { position: '3', title: 'C', duration: 220 }, { position: '4', title: 'D', duration: 230 }];
        // Case A: B is missing.
        const caseA = [{ title: 'A', trackNo: 1, duration: 200 }, { title: 'C', trackNo: 3, duration: 220 }, { title: 'D', trackNo: 4, duration: 230 }];
        eq(plain(api.alignReleaseTracks(remote, caseA).pairs), [0, -1, 1, 2], 'BUG-14: a gap, not a shift');
        const parts = api.trackSectionParts({ tracklist: remote.map(track => ({ ...track, type_: 'track', duration: `${Math.floor(track.duration / 60)}:${String(track.duration % 60).padStart(2, '0')}` })) }, { tracks: caseA });
        assert(parts.trackSummary.includes('4 首中 3 首吻合') && parts.trackSummary.includes('本地少 1 首') && !parts.trackSummary.includes('有差异'), `BUG-14 summary: ${parts.trackSummary}`);
        // "采用" on B changes nothing (C stays C).
        const files = ['A', 'C', 'D'].map(title => fileFor(`${title}.flac`, `Y/${title}.flac`, title.charCodeAt(0)));
        files.forEach((file, index) => api.rememberTags(file, { title: caseA[index].title, trackNo: caseA[index].trackNo, duration: caseA[index].duration, artists: [`Artist ${caseA[index].title}`], parser: 'flac' }));
        const component = table(files.map((file, index) => ({ songName: caseA[index].title, artistRepVos: [], uploadTask: { file, status: 'success' } })));
        release(api, 'bug14a', remote.map(track => ({ ...track, duration: `${Math.floor(track.duration / 60)}:${String(track.duration % 60).padStart(2, '0')}` })));
        api.adoptReleaseTitles('1', [component]);
        eq(component.memoizedProps.dataSource.map(row => row.songName), ['A', 'C', 'D'], 'BUG-14: adopting a missing track writes nothing');
        // Case B: same count, one missing and one extra.
        const caseB = [{ title: 'A', trackNo: 1, duration: 200 }, { title: 'C', trackNo: 3, duration: 220 }, { title: 'D', trackNo: 4, duration: 230 }, { title: 'X', duration: 300 }];
        const mapB = api.alignReleaseTracks(remote, caseB);
        eq(plain(mapB.pairs), [0, -1, 1, 2]);
        eq(plain(mapB.extra), [3], 'BUG-14: X is extra');
        const filesB = caseB.map(track => fileFor(`${track.title}.flac`, `Z/${track.title}.flac`, track.title.charCodeAt(0) + 1000));
        filesB.forEach((file, index) => api.rememberTags(file, { title: caseB[index].title, trackNo: caseB[index].trackNo || null, duration: caseB[index].duration, artists: [], parser: 'flac' }));
        const componentB = table(filesB.map((file, index) => ({ songName: caseB[index].title, artistRepVos: [], uploadTask: { file, status: 'success' } })));
        release(api, 'bug14b', remote.map((track, index) => ({ ...track, duration: `${Math.floor(track.duration / 60)}:${String(track.duration % 60).padStart(2, '0')}`, artists: [{ name: `Artist ${track.title}`, id: 300 + index }] })));
        api.state.artistCheck.basis = 'discogs';
        api.state.artistCheck.items = remote.map((track, index) => ({ key: `d:${300 + index}`, name: `Artist ${track.title}`, roles: new Set(['track']), tracks: [index], chosenId: 400 + index, chosenName: `Artist ${track.title}`, aliases: new Set() }));
        api.applyArtistsToTracks([componentB]);
        eq(componentB.memoizedProps.dataSource.map(row => row.artistRepVos.map(artist => artist.artistId)), [[400], [402], [403], []], 'BUG-14: A/C/D get their own artists, X is left alone');
        // Nothing to compare and the same count: the old position pairing, marked weak.
        const weak = api.alignReleaseTracks([{ position: '1', title: 'Opening' }, { position: '2', title: 'Theme' }], [{ title: 'Track01' }, { title: 'Track02' }]);
        eq(plain(weak.pairs), [0, 1]);
        assert.equal(weak.weak.size, 2);
        // A clash (track numbers say otherwise) stops the position pairing.
        eq(plain(api.alignReleaseTracks([{ position: '1', title: 'Opening' }, { position: '2', title: 'Theme' }], [{ title: 'Track01', trackNo: 1 }, { title: 'Track03', trackNo: 3 }]).pairs), [-1, -1]);
        // Durations far apart do not pair unequal titles.
        eq(plain(api.alignReleaseTracks([{ position: '1', title: 'Long One', duration: 400 }], [{ title: 'Other', trackNo: 1, duration: 200 }]).pairs), [-1]);
    }

    // ---------------------------------------------------------- BUG-03 / BUG-02 / BUG-04
    {
        const make = (name, candidates) => ({ key: `n:${name.toLowerCase()}`, name, aliases: new Set(), candidates });
        const works = n => Array.from({ length: n }, (_, i) => `Album ${i}`);
        // BUG-03: an exact-name page ranked third still makes it a duplicate.
        const haru = make('Haru', [{ id: 1, name: 'Haru', albumOverlap: works(6) }, { id: 2, name: 'Haru & Friends', albumOverlap: works(5) }, { id: 3, name: 'Haru', albumOverlap: works(2) }]);
        api.scoreArtistCandidates(haru);
        assert.equal(haru.duplicatePages, true, 'BUG-03: duplicate page in third place');
        assert.equal(haru.confidence, 'medium');
        assert(!haru.chosenId, 'BUG-03: no automatic pick');
        // The third page with a single work does not count.
        const single = make('Haru', [{ id: 1, name: 'Haru', albumOverlap: works(6) }, { id: 2, name: 'Haru & Friends', albumOverlap: works(5) }, { id: 3, name: 'Haru', albumOverlap: works(1) }]);
        api.scoreArtistCandidates(single);
        assert.equal(single.confidence, 'high');
        // A partial name alone is no duplicate.
        const partial = make('Haru', [{ id: 1, name: 'Haru', albumOverlap: works(6) }, { id: 2, name: 'Haru & Friends', albumOverlap: works(5) }]);
        api.scoreArtistCandidates(partial);
        assert.equal(partial.duplicatePages, false);
        // BUG-02: the automatic pick goes when more evidence makes it medium.
        const tsuki = make('Tsukishiro', [{ id: 10001, name: 'Tsukishiro', albumOverlap: works(2) }, { id: 10002, name: 'Tsukishiro', albumOverlap: [] }]);
        api.scoreArtistCandidates(tsuki);
        assert.equal(tsuki.chosenId, 10001);
        tsuki.candidates.find(candidate => candidate.id === 10002).albumOverlap = works(3);
        api.scoreArtistCandidates(tsuki);
        assert.equal(tsuki.confidence, 'medium');
        assert.equal(tsuki.chosenId, null, 'BUG-02: the stale automatic pick is withdrawn');
        // Your own pick stays.
        tsuki.chosenId = 10001;
        tsuki.autoChosen = false;
        api.scoreArtistCandidates(tsuki);
        assert.equal(tsuki.chosenId, 10001, 'BUG-02: a manual pick is kept');
        // BUG-04: "X" and "X.flac" are one work.
        const candidate = { id: 7, name: 'Tsukishiro' };
        const ref = key => (key === api.songMatchKey('Twilight Fragments') ? key : '');
        api.addTrackEvidence(candidate, ['Twilight Fragments', 'Twilight Fragments.flac'], ref);
        eq(plain(candidate.trackOverlap), ['Twilight Fragments'], 'BUG-04: counted once');
        api.addTrackEvidence(candidate, ['Twilight Fragments.flac'], ref);
        assert.equal(candidate.trackOverlap.length, 1, 'BUG-04: not again on a second pass');
        const evidence = make('Tsukishiro', [{ id: 7, name: 'Tsukishiro', trackOverlap: candidate.trackOverlap }]);
        api.scoreArtistCandidates(evidence);
        assert.notEqual(evidence.confidence, 'high', 'BUG-04: one work is not enough for high');
        // Two different works still count twice.
        const two = { id: 8, name: 'X' };
        api.addTrackEvidence(two, ['Song One', 'Song Two'], key => key);
        assert.equal(two.trackOverlap.length, 2);
    }

    // ---------------------------------------------------------- BUG-05 / BUG-06
    {
        const savedItems = api.state.artistCheck.items;
        api.state.artistCheck.items = [];
        api.state.labContext = { album: 'Test Album', artist: '', tracks: [{ title: 'One' }, { title: 'Two' }] };
        // BUG-05: two people named "Same Name" (two MusicBrainz ids).
        api.state.discogs.releases.set('mb:x', { id: 'mb:x', source: 'musicbrainz', title: 'Test Album', artists: [{ name: 'Various Artists' }], tracklist: [
            { type_: 'track', position: '1', title: 'One', artists: [{ name: 'Same Name', mbid: '11111111-1111-1111-1111-111111111111' }] },
            { type_: 'track', position: '2', title: 'Two', artists: [{ name: 'Same Name', mbid: '22222222-2222-2222-2222-222222222222' }] }] });
        api.state.discogs.selectedId = 'mb:x';
        let items = api.collectArtistItems();
        eq(items.map(item => [item.mbid, plain(item.tracks)]), [['11111111-1111-1111-1111-111111111111', [0]], ['22222222-2222-2222-2222-222222222222', [1]]], 'BUG-05: kept apart');
        // One explicit source identity used twice still merges.
        api.state.artistCheck.items = [];
        api.state.discogs.releases.get('mb:x').tracklist[1].artists[0].mbid = '11111111-1111-1111-1111-111111111111';
        items = api.collectArtistItems();
        eq(items.map(item => [item.key, plain(item.tracks)]), [['m:11111111-1111-1111-1111-111111111111', [0, 1]]]);
        // BUG-06: "Song (feat. Guest)" with Guest credited: no third item.
        api.state.artistCheck.items = [];
        api.state.labContext = { album: 'Test Album', artist: '', tracks: [{ title: 'Song (feat. Guest)' }] };
        api.state.discogs.releases.set('feat', { id: 'feat', title: 'Test Album', artists: [{ name: 'Main', id: 10 }], tracklist: [
            { type_: 'track', position: '1', title: 'Song (feat. Guest)', artists: [{ name: 'Main', id: 10 }, { name: 'Guest', id: 20 }] }] });
        api.state.discogs.selectedId = 'feat';
        items = api.collectArtistItems();
        eq(items.map(item => item.key), ['d:10', 'd:20'], 'BUG-06: the title guest is the credited Guest');
        // A guest only in the title is still added.
        api.state.artistCheck.items = [];
        api.state.discogs.releases.get('feat').tracklist[0].title = 'Song (feat. Other)';
        items = api.collectArtistItems();
        eq(items.map(item => item.key), ['d:10', 'd:20', 'n:other']);
        api.state.artistCheck.items = savedItems;
        api.state.labContext = null;
    }

    // ---------------------------------------------------------- BUG-07
    {
        let clock = 0;
        const run = (texts, deadline) => {
            let step = 0;
            return api.waitLosslessUpload({
                read: () => texts[Math.min(step++, texts.length - 1)], newError: () => '', alive: () => true, before: '提交正确音频', deadline,
                now: () => clock, wait: async ms => { clock += ms; }
            });
        };
        clock = 0;
        await assert.rejects(run(['22%'], 120000), /上传超时/, 'BUG-07: a percentage that never moves times out');
        assert(clock <= 121000, `timed out at ${clock}`);
        clock = 0;
        await run(['10%', '50%', '重新上传'], 120000);
        clock = 0;
        await assert.rejects(run(['10%', '提交正确音频'], 120000), /没有成功/);
        clock = 0;
        await assert.rejects(api.waitLosslessUpload({ read: () => '22%', newError: () => '上传失败', alive: () => true, before: '', deadline: 9e9, now: () => 0, wait: async () => {} }), /上传失败/);
        // NetEase can show 22 % for a whole healthy upload: chunks that keep
        // landing move the deadline; once they stop, it times out idle later.
        clock = 0;
        let step = 0;
        const slow = api.waitLosslessUpload({
            read: () => (step++ < 1000 ? '22%' : '重新上传'), newError: () => '', alive: () => true, before: '提交正确音频', deadline: 120000,
            activity: () => clock - (clock % 20000), now: () => clock, wait: async ms => { clock += ms; }
        });
        await slow;
        assert(clock > 120000, 'a slow upload with chunks still landing outlives the deadline');
        clock = 0;
        await assert.rejects(api.waitLosslessUpload({
            read: () => '22%', newError: () => '', alive: () => true, before: '提交正确音频', deadline: 120000,
            activity: () => Math.min(clock, 200000), now: () => clock, wait: async ms => { clock += ms; }
        }), /上传超时/, 'chunks that stop landing still time out');
        assert(clock > 290000 && clock <= 291000, `idle timeout at ${clock}`);
    }

    // ---------------------------------------------------------- BUG-08
    {
        const row = updates => ({ updates });
        assert.equal(api.losslessResubmitBlocked(row([{ code: 405, mine: true }])), false, 'BUG-08: our refused attempt may be retried');
        assert.equal(api.losslessResubmitBlocked(row([{ code: 200, mine: true }])), true);
        assert.equal(api.losslessResubmitBlocked(row([{ code: 405, mine: false }])), true, 'a submission from "查看" blocks');
        assert.equal(api.losslessResubmitBlocked(row([{ code: null, mine: true }])), true, 'an unknown result blocks');
        assert.equal(api.losslessResubmitBlocked({ updates: [], updatePending: 1 }), true, 'one in flight blocks');
        assert.equal(api.losslessResubmitBlocked({ updates: [{ code: 405, mine: true }], attemptUnknown: true }), true);
        assert.equal(api.losslessResubmitBlocked(row([])), false);
    }

    // ---------------------------------------------------------- BUG-09
    {
        const lossless = api.lossless();
        const saved = { ...lossless };
        const element = () => ({ children: [], dataset: {}, textContent: '', innerHTML: '' });
        Object.assign(lossless, { root: { querySelector: element, querySelectorAll: () => [] }, rows: [], files: [], reading: false, session: 41 });
        const OriginalReader = context.FileReader;
        const held = [];
        context.FileReader = class {
            readAsArrayBuffer(blob) { held.push(() => blob.arrayBuffer().then(result => { this.result = result; this.onload?.(); })); }
        };
        const file = Object.assign(new Blob([new Uint8Array(64)]), { name: 'From album A.flac' });
        const reading = api.addLosslessFiles([file]);
        // The dialog is closed and opened again while the file is read.
        Object.assign(lossless, { files: [], reading: false, session: 42 });
        while (held.length) { await held.shift()(); await new Promise(resolve => setImmediate(resolve)); }
        await reading;
        context.FileReader = OriginalReader;
        assert.equal(lossless.files.length, 0, 'BUG-09: the old read stays out of the new dialog');
        assert.equal(lossless.reading, false);
        Object.assign(lossless, saved);
    }

    // ---------------------------------------------------------- BUG-10
    {
        let calls = 0;
        const pages = [{ songs: [{ name: 'first' }], more: true }];
        const songs = await api.readArtistSongPages(async offset => { calls++; if (offset) throw new Error('timeout'); return pages[0]; });
        eq(plain(songs), ['first']);
        assert.equal(songs.partial, true, 'BUG-10: marked partial');
        const map = new Map();
        await api.cached(map, 42, async () => songs);
        assert.equal(map.has(42), false, 'BUG-10: a partial list is not cached');
        const whole = await api.readArtistSongPages(async () => ({ songs: [{ name: 'a' }], more: false }));
        await api.cached(map, 43, async () => whole);
        assert.equal(map.has(43), true, 'a complete list is cached');
        assert.equal(calls, 2);
    }

    // ---------------------------------------------------------- BUG-11
    {
        let labels = ['Artist'];
        const select = { querySelectorAll: () => labels.map(text => ({ textContent: text, innerText: text })) };
        const input = { closest: () => select };
        api.state.selectedArtistKeys.set(input, new Map([['id:42', 'artist']]));
        assert.equal(api.liveArtistKeys(input).has('id:42'), true, 'still selected');
        labels = [];
        assert.equal(api.liveArtistKeys(input).has('id:42'), false, 'BUG-11: removed in the field, forgotten here');
    }

    // ---------------------------------------------------------- BUG-12
    {
        const enc = new TextEncoder();
        const item = (key, bytes) => {
            const head = new Uint8Array(8);
            new DataView(head.buffer).setUint32(0, bytes.length, true);
            return [...head, ...enc.encode(key), 0, ...bytes];
        };
        const items = [...item('Artist', [...enc.encode('Alice'), 0, ...enc.encode('Bob')]), ...item('Title', [...enc.encode('Song'), 0])];
        const footer = new Uint8Array(32);
        footer.set(enc.encode('APETAGEX'), 0);
        const view = new DataView(footer.buffer);
        view.setUint32(8, 2000, true);
        view.setUint32(12, items.length + 32, true);
        view.setUint32(16, 2, true);
        const file = Object.assign(new Blob([new Uint8Array(16), new Uint8Array(items), footer]), { name: 'x.ape' });
        const tags = await api.parseApeV2(file);
        eq(plain(tags.artists), ['Alice', 'Bob'], 'BUG-12: NUL-separated artists');
        assert.equal(tags.title, 'Song');
    }

    api.state.labContext = savedLab;
    console.log('3.1.2 regression tests passed');
}
