import assert from 'node:assert/strict';

const enc = new TextEncoder();
const syncSafe = n => [(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F];
const be32 = n => [(n >>> 24) & 0xFF, (n >>> 16) & 0xFF, (n >>> 8) & 0xFF, n & 0xFF];
const utf16le = text => { const b = Buffer.from(text, 'utf16le'); return [0xFF, 0xFE, ...b]; };
const JPEG = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
const PNG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 9];

function id3Tag(version, frames, flags = 0) {
    let body = frames.flat();
    // Tag-level unsynchronisation is applied after the frames are assembled.
    if (flags & 0x80) body = body.flatMap(byte => byte === 0xFF ? [0xFF, 0x00] : [byte]);
    return new Uint8Array([0x49, 0x44, 0x33, version, 0, flags, ...syncSafe(body.length), ...body]).buffer;
}
function frame23(id, data) { return [...enc.encode(id), ...be32(data.length), 0, 0, ...data]; }
function frame24(id, data, formatFlags = 0) { return [...enc.encode(id), ...syncSafe(data.length), 0, formatFlags, ...data]; }
function frame22(id, data) { return [...enc.encode(id), (data.length >> 16) & 0xFF, (data.length >> 8) & 0xFF, data.length & 0xFF, ...data]; }
const textUtf8 = value => [3, ...enc.encode(value)];
const apic = (type, image, mime = 'image/jpeg') => [0, ...enc.encode(mime), 0, type, 0, ...image];

export async function run(api, makeFile) {
    // ID3v2.3: UTF-16 with BOM, TYER + TDAT, back cover before front cover.
    let tags = api.parseID3v2(id3Tag(3, [
        frame23('TIT2', [1, ...utf16le('眼球'), 0, 0]),
        frame23('TPE1', [1, ...utf16le('死んだ眼球')]),
        frame23('TYER', [0, ...enc.encode('1998')]),
        frame23('TDAT', [0, ...enc.encode('1205')]),
        frame23('APIC', apic(4, PNG, 'image/png')),
        frame23('APIC', apic(3, JPEG))
    ]));
    assert.equal(tags.title, '眼球');
    assert.deepEqual([...tags.artists], ['死んだ眼球']);
    assert.equal(tags.year, 1998);
    assert.equal(tags.releaseDate, '1998-05-12');
    assert.equal(tags.picture.type, 'image/jpeg', 'Front cover (type 3) must win over the back cover');
    assert.equal(tags._pictureRank, undefined);

    // ID3v2.3 tag-level unsynchronisation (0xFF 0x00 inserted by the encoder).
    tags = api.parseID3v2(id3Tag(3, [frame23('TIT2', textUtf8('Unsync')), frame23('APIC', apic(3, JPEG))], 0x80));
    assert.equal(tags.title, 'Unsync');
    assert.equal(tags.picture.size, JPEG.length, 'Unsynchronisation bytes must be removed from the picture');
    assert.equal(tags.picture.type, 'image/jpeg');

    // ID3v2.4: multi-value artists, full TDRC date, data-length indicator.
    tags = api.parseID3v2(id3Tag(4, [
        frame24('TPE1', textUtf8('Artist A\0Artist B')),
        frame24('TDRC', textUtf8('2006-03-04')),
        frame24('TALB', [0, 0, 0, 7, ...textUtf8('Album')], 0x01)
    ]));
    assert.deepEqual([...tags.artists], ['Artist A', 'Artist B']);
    assert.equal(tags.year, 2006);
    assert.equal(tags.releaseDate, '2006-03-04');
    assert.equal(tags.album, 'Album');

    // ID3v2.2 three-character frames.
    tags = api.parseID3v2(id3Tag(2, [frame22('TT2', textUtf8('Old')), frame22('TYE', textUtf8('1979')), frame22('PIC', [0, ...enc.encode('PNG'), 3, 0, ...PNG])]));
    assert.equal(tags.title, 'Old');
    assert.equal(tags.year, 1979);
    assert.equal(tags.picture.type, 'image/png');

    // FLAC: ranged block walk, ARTISTS preferred over a combined ARTIST, front cover chosen.
    const comments = ['TITLE=Song', 'ARTIST=A feat. B', 'ARTISTS=A', 'ARTISTS=B', 'DATE=2001-09-11'].map(c => enc.encode(c));
    const vendor = enc.encode('test');
    const le32 = n => [n & 0xFF, (n >> 8) & 0xFF, (n >> 16) & 0xFF, (n >>> 24) & 0xFF];
    const vorbis = [...le32(vendor.length), ...vendor, ...le32(comments.length), ...comments.flatMap(c => [...le32(c.length), ...c])];
    const picture = (type, image, mime) => [...be32(type), ...be32(mime.length), ...enc.encode(mime), ...be32(0), ...new Array(16).fill(0), ...be32(image.length), ...image];
    const block = (type, data, last = false) => [(last ? 0x80 : 0) | type, (data.length >> 16) & 0xFF, (data.length >> 8) & 0xFF, data.length & 0xFF, ...data];
    const flac = new Uint8Array([...enc.encode('fLaC'), ...block(0, new Array(34).fill(0)), ...block(4, vorbis),
        ...block(6, picture(0, PNG, 'image/png')), ...block(6, picture(3, JPEG, 'image/jpeg'), true), 0, 0, 0]);
    tags = await api.parseFlacFile(makeFile('x.flac', flac));
    assert.equal(tags.title, 'Song');
    assert.deepEqual([...tags.artists], ['A', 'B']);
    assert.equal(tags.releaseDate, '2001-09-11');
    assert.equal(tags.picture.type, 'image/jpeg');

    // Merge: artists come from the first source that has any (no union).
    const merged = api.mergeParsedTags({ title: 'x', artists: ['A', 'B'] }, { title: 'y', artists: ['A feat. B'], year: 1990, releaseDate: '1990-02-03' });
    assert.deepEqual([...merged.artists], ['A', 'B']);
    assert.equal(merged.year, 1990);
    assert.equal(merged.releaseDate, '1990-02-03');

    assert.equal(api.normalizeReleaseDate('1998-02-30'), null);
    assert.equal(api.normalizeReleaseDate('1998'), null);
    assert.equal(api.normalizeReleaseDate('1998-2-3T00:00'), '1998-02-03');
    assert.equal(api.sniffImageType(new Uint8Array(PNG), 'image/jpeg'), 'image/png');
    assert.equal(api.sniffImageType(new Uint8Array([1, 2, 3, 4]), 'image/jpg'), 'image/jpeg');

    // A title written while uploading is restored once if NetEase's upload
    // callback rebuilds the row with the original file name ...
    const file = makeFile('restore.flac', new Uint8Array(21), 21);
    api.rememberTags(file, { title: 'Tagged', artists: [] });
    const uploading = { uploadTask: { file, status: 'uploading' }, songName: 'restore' };
    let assignments = api.assignTagsToTracks([{ memoizedProps: { dataSource: [uploading], onChange() {} } }]);
    let rows = null;
    assert.equal(api.updateOneDataSource({ memoizedProps: { dataSource: [uploading], onChange(r) { rows = r; } } }, assignments), true);
    assert.equal(rows[0].songName, 'Tagged');
    const reverted = { ...uploading, uploadTask: { ...uploading.uploadTask, status: 'success' }, songName: 'restore' };
    rows = null;
    assert.equal(api.updateOneDataSource({ memoizedProps: { dataSource: [reverted], onChange(r) { rows = r; } } }, new Map([[reverted, assignments.get(uploading)]])), true);
    assert.equal(rows[0].songName, 'Tagged', 'Upload-complete overwrite must be undone once');
    // ... but never again, and never over a user edit.
    rows = null;
    assert.equal(api.updateOneDataSource({ memoizedProps: { dataSource: [reverted], onChange(r) { rows = r; } } }, new Map([[reverted, assignments.get(uploading)]])), false);

    const file2 = makeFile('edit.flac', new Uint8Array(22), 22);
    api.rememberTags(file2, { title: 'Tagged 2', artists: [] });
    const uploading2 = { uploadTask: { file: file2, status: 'uploading' }, songName: 'edit' };
    assignments = api.assignTagsToTracks([{ memoizedProps: { dataSource: [uploading2], onChange() {} } }]);
    api.updateOneDataSource({ memoizedProps: { dataSource: [uploading2], onChange() {} } }, assignments);
    const edited = { ...uploading2, uploadTask: { ...uploading2.uploadTask, status: 'success' }, songName: 'My own title' };
    rows = null;
    assert.equal(api.updateOneDataSource({ memoizedProps: { dataSource: [edited], onChange(r) { rows = r; } } }, new Map([[edited, assignments.get(uploading2)]])), false);
    assert.equal(rows, null, 'A user edit made during upload must be kept');

    // Clipboard links are not read when the setting is off.
    api.state.defaults.autoAppendClipboardSources = false;
    assert.equal(await api.fillSourceIfNeededFromClipboard(), false);
    api.state.defaults.autoAppendClipboardSources = true;
}

export async function runInheritedArtist(api, makeFile) {
    // Tracks inherit the album artist in NetEase's labelInValue format; a
    // different tag artist from the local library must replace it.
    const albumArtistItem = { value: JSON.stringify({ artistId: 56869, artistName: 'Fats Domino' }), label: 'Fats Domino' };
    api.albumValues.artistIds = [albumArtistItem];
    api.state.artistPool.artists.push({ artistId: 34994, artistName: 'Hardwell', normalizedName: 'hardwell', aliases: [], normalizedAliases: [] });
    api.state.canonicalArtistNames.set(34994, 'Hardwell');
    const file = makeFile('inherit.mp3', new Uint8Array(31), 31);
    api.rememberTags(file, { title: null, artists: ['Hardwell'] });
    const row = { uploadTask: { file, status: 'success' }, songName: 'inherit', artistRepVos: [{ artistId: 56869, artistName: 'Fats Domino' }] };
    const assignments = api.assignTagsToTracks([{ memoizedProps: { dataSource: [row], onChange() {} } }]);
    let rows = null;
    assert.equal(api.updateOneDataSource({ memoizedProps: { dataSource: [row], onChange(r) { rows = r; } } }, assignments), true);
    assert.equal(rows[0].artistRepVos[0].artistId, 34994, 'Inherited album artist must be replaced by the matched tag artist');
}

export async function runDiscogs(api, makeFile) {
    assert.deepEqual({ ...api.parseDiscogsRef('https://www.discogs.com/release/1352476-Angela-Winbush-Inner-City-Blues') }, { type: 'release', id: '1352476' });
    assert.deepEqual({ ...api.parseDiscogsRef('https://www.discogs.com/ja/master/42-Some-Album') }, { type: 'master', id: '42' });
    assert.deepEqual({ ...api.parseDiscogsRef('[r123456]') }, { type: 'release', id: '123456' });
    assert.equal(api.parseDiscogsRef('Fats Domino This Is'), null);
    assert.equal(api.cleanDiscogsName('Imperial (3)'), 'Imperial');

    const release = {
        id: 1, title: 'This Is Fats Domino!', year: 1956, released: '1956-12-00',
        labels: [{ name: 'Imperial (3)', catno: 'LP 9028' }, { name: 'Not On Label' }],
        formats: [{ name: 'Vinyl', descriptions: ['LP', 'Album'] }],
        tracklist: [
            { position: 'A1', title: 'Blueberry Hill', duration: '2:20', type_: 'track' },
            { position: '', title: 'Side B', type_: 'heading' },
            { position: 'B1', title: 'Honey Chile', duration: '2:01', type_: 'track' }
        ]
    };
    const ctx = { album: 'This Is Fats Domino!', year: '1956', catno: '', tracks: [{ title: 'Blueberry Hill', duration: 141 }, { title: 'Honey Chile', duration: 120 }] };
    let score = api.scoreDiscogsRelease(release, ctx);
    assert.equal(score.strong, true, 'Matching count + durations + titles must be a strong match');
    assert.ok(score.reasons.includes('时长吻合') && score.reasons.includes('曲目数一致'));
    score = api.scoreDiscogsRelease(release, { ...ctx, tracks: [{ title: 'Blueberry Hill', duration: 141 }, { title: 'Honey Chile', duration: 200 }] });
    assert.equal(score.strong, false, 'A large duration mismatch must not be strong');
    score = api.scoreDiscogsRelease(release, { ...ctx, tracks: [{ title: 'x', duration: 141 }] });
    assert.equal(score.strong, false);

    const values = api.discogsFieldValues(release);
    assert.equal(values.company, 'Imperial');
    assert.equal(values.date, null, 'Partial Discogs dates (day 00) must not be used as an exact date');
    assert.equal(values.type, '专辑');
    assert.equal(api.discogsReleaseDate({ released: '1994-05-17' }), '1994-05-17');
    assert.equal(api.discogsTypeSuggestion({ formats: [{ descriptions: ['EP'] }] }), 'EP');
    assert.equal(api.discogsTypeSuggestion({ formats: [{ descriptions: ['7"', 'Single'] }] }), 'Single');
    assert.equal(api.discogsTypeSuggestion({ artists: [{ name: 'Various' }], formats: [{ descriptions: ['Compilation'] }] }), '合集');

    // FLAC Vorbis comments carrying label, album artist, catalog, track number and Discogs id.
    const enc = new TextEncoder();
    const le32 = n => [n & 0xFF, (n >> 8) & 0xFF, (n >> 16) & 0xFF, (n >>> 24) & 0xFF];
    const comments = ['TITLE=T', 'ALBUMARTIST=Fats Domino', 'LABEL=Imperial', 'CATALOGNUMBER=LP 9028', 'DISCOGS_RELEASE_ID=4551839', 'TRACKNUMBER=3/12'].map(c => enc.encode(c));
    const vendor = enc.encode('v');
    const vorbis = [...le32(vendor.length), ...vendor, ...le32(comments.length), ...comments.flatMap(c => [...le32(c.length), ...c])];
    const block = (type, data, last) => [(last ? 0x80 : 0) | type, (data.length >> 16) & 0xFF, (data.length >> 8) & 0xFF, data.length & 0xFF, ...data];
    const tags = await api.parseFlacFile(makeFile('t.flac', new Uint8Array([...enc.encode('fLaC'), ...block(4, vorbis, true)])));
    assert.equal(tags.albumArtist, 'Fats Domino');
    assert.equal(tags.label, 'Imperial');
    assert.equal(tags.catno, 'LP 9028');
    assert.equal(tags.discogsReleaseId, '4551839');
    assert.equal(tags.trackNo, 3);
}

export async function runBandcamp(api) {
    const fs = await import('node:fs');
    // Saved Bandcamp pages are not part of the public repository; skip when they are absent.
    if (!fs.existsSync(new URL('./fixtures/', import.meta.url))) { console.log('Bandcamp fixture tests skipped (no tools/fixtures/)'); return; }
    const read = name => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
    const soprano = api.parseBandcampAlbum(read('bc-soprano.html'), 'https://room40.bandcamp.com/album/soprano-an-homage-to-lol-coxhill');
    assert.equal(soprano.title, 'Soprano - An Homage to Lol Coxhill');
    assert.equal(soprano.artists[0].name, 'Mike Cooper And Friends');
    assert.equal(soprano.labels[0].name, 'Room40', 'The selling label account becomes the label');
    assert.equal(soprano.released, '2024-02-02');
    assert.equal(soprano.tracklist.length, 11);
    assert.equal(soprano.tracklist[0].title, 'Warp And Weft', '"Artist - Title" track names are split');
    assert.equal(soprano.tracklist[0].artists[0].name, 'Mike Cooper And John Butcher');
    assert.equal(soprano.tracklist[0].duration, '6:19');
    assert.ok(soprano.bandcamp.image.endsWith('_10.jpg'));
    assert.ok(soprano.bandcamp.tags.includes('free jazz'));
    const eph = api.parseBandcampAlbum(read('bc-ephemere.html'), 'https://zohryu.bandcamp.com/album/ph-m-re');
    assert.equal(eph.labels.length, 0, 'An artist selling their own album has no label');
    assert.equal(eph.tracklist[0].title, 'icarus');
    assert.equal(eph.tracklist[0].artists.length, 0);
    assert.equal(eph.tracklist[1].title, '赤い月夜', 'A track artist prefix is removed from the title');
    assert.equal(eph.tracklist[1].artists[0].name, 'cokiyu');
    assert.equal(eph.id.startsWith('bc:'), true);
    const local = { artist: 'Mike Cooper & Friends', album: 'Soprano - An Homage to Lol Coxhill', year: 2024, tracks: soprano.tracklist.map(track => ({ title: track.title, duration: api.parseDurationForTest ? null : null, artists: [] })) };
    const score = api.scoreDiscogsRelease(soprano, local);
    assert.ok(score.reasons.includes('曲目数一致') && score.reasons.includes('曲名吻合') && score.reasons.includes('专辑名一致'));
    assert.deepEqual({ ...api.parseBandcampRef('see https://Room40.bandcamp.com/album/soprano-an-homage-to-lol-coxhill?from=x') }, { type: 'bandcamp', id: 'https://room40.bandcamp.com/album/soprano-an-homage-to-lol-coxhill', url: 'https://room40.bandcamp.com/album/soprano-an-homage-to-lol-coxhill' });
    assert.equal(api.decodeHtmlEntities('a &amp; b &#39;c&#x27; &quot;'), 'a & b \'c\' "');
    const genres = api.discogsGenreSuggestions(soprano);
    assert.equal(genres[0]?.id, 1011, 'free jazz / improvisation tags suggest 爵士 first');
    assert.deepEqual([...api.discogsGenreSuggestions({ genres: ['Electronic'], styles: ['Ambient', 'IDM'] })].map(genre => genre.id), [1015]);
    assert.equal(api.discogsGenreSuggestions({}).length, 0);
    const works = api.parseBandcampDiscography(read('bc-music-kodama.html'));
    assert.ok(works.length >= 10 && works.some(work => work.title === 'YGGDRASIL'), 'Discography lists album titles');
    const ctxA = { album: 'X', artist: 'Y', tracks: [{ duration: 181 }, { duration: 240 }] };
    assert.notEqual(api.lookupCacheKey(ctxA), api.lookupCacheKey({ ...ctxA, tracks: [{ duration: 183 }, { duration: 241 }] }), 'Exact durations must distinguish editions');
    assert.notEqual(api.lookupCacheKey(ctxA), api.lookupCacheKey({ ...ctxA, tracks: [{ duration: 181 }] }));
    const trimmed = api.trimReleaseForCache({ ...soprano, notes: 'x'.repeat(5000), extraartists: [{ name: 'A' }] });
    assert.equal(trimmed.notes, undefined);
    assert.equal(trimmed.tracklist.length, 11);
    assert.ok(api.matchChecksMarkup(['曲目数一致', '时长吻合']).includes('data-ok="true"'));
    assert.deepEqual([...api.splitBandcampCredit('Mike Cooper And John Butcher')], ['Mike Cooper', 'John Butcher']);
    assert.deepEqual([...api.splitBandcampCredit('Mike Cooper And Friends')], ['Mike Cooper And Friends'], 'A one-word part keeps a group name whole');
    assert.deepEqual([...api.splitBandcampCredit('cokiyu')], ['cokiyu']);
    assert.deepEqual([...api.splitBandcampCredit('八木美知依 & 坂田明')], ['八木美知依', '坂田明']);
}

export async function runSearchRules(api) {
    let t = api.cleanAlbumTitle('Cloudburst (M.A.D., 1983)');
    assert.equal(t.cleaned, 'Cloudburst');
    t = api.cleanAlbumTitle('fades [24bit]');
    assert.equal(t.cleaned, 'fades');
    t = api.cleanAlbumTitle("[OTMN021] withdraw into one's bed EP");
    assert.equal(t.catno, 'OTMN021');
    assert.equal(t.cleaned, "withdraw into one's bed EP");
    t = api.cleanAlbumTitle('PIEPNAM 3 [The End]');
    assert.equal(t.bare, 'PIEPNAM 3');
    assert.equal(t.cleaned, 'PIEPNAM 3 [The End]', 'Meaningful brackets stay in the cleaned title');
    t = api.cleanAlbumTitle('直樹！僕は…');
    assert.equal(t.original, '直樹!僕は...', 'Full-width punctuation is folded for search');
    t = api.cleanAlbumTitle('Abbey Road (Remastered 2009)');
    assert.equal(t.cleaned, 'Abbey Road');
    t = api.cleanAlbumTitle('21世紀の京浜兄弟者 Disc 09: Tape & Live (3)');
    assert.equal(t.cleaned, '21世紀の京浜兄弟者'); assert.equal(t.disc, 9);
    t = api.cleanAlbumTitle('Nuggets [CD2]');
    assert.equal(t.cleaned, 'Nuggets'); assert.equal(t.disc, 2);
    t = api.cleanAlbumTitle('Nuggets (Original Artyfacts From The First Psychedelic Era 1965-1968)');
    assert.equal(t.cleaned, 'Nuggets (Original Artyfacts From The First Psychedelic Era 1965-1968)', 'Long brackets with a year are part of the title');
    t = api.cleanAlbumTitle('Abcd 2');
    assert.equal(t.cleaned, 'Abcd 2', 'cd inside a word is not a disc marker');
    t = api.cleanAlbumTitle('Htrny Vol\u200b.\u200b1');
    assert.equal(t.original, 'Htrny Vol.1', 'Zero-width characters are stripped');
    {
        const mk = (formats, titles) => ({ title: 'Album', year: 1994, artists: [{ name: 'Various' }], labels: [], formats,
            tracklist: titles.map((title, index) => ({ position: String(index + 1), title, duration: '3:00', type_: 'track', artists: [{ name: 'A' + index }] })) });
        const local = { artist: 'Various Artists', album: 'Album', year: 1994, tracks: ['a', 'b', 'c', 'd', 'e'].map((title, index) => ({ title, duration: 180, artists: ['A' + index] })) };
        const official = api.scoreDiscogsRelease(mk([{ name: 'CD', descriptions: ['Compilation'] }], ['a', 'b', 'c', 'd', 'e']), local);
        const boot = api.scoreDiscogsRelease(mk([{ name: 'CD', descriptions: ['Compilation', 'Unofficial Release'] }], ['a', 'b', 'c', 'd', 'e']), local);
        assert.equal(official.strong, true); assert.equal(boot.strong, false, 'Bootlegs are never strong');
        assert.ok(official.score - boot.score >= 25);
        const bonus = { ...local, tracks: [...local.tracks, { title: 'bonus', duration: 200, artists: ['X'] }] };
        const partial = api.scoreDiscogsRelease(mk([{ name: 'CD' }], ['a', 'b', 'c', 'd', 'e']), bonus);
        assert.ok(partial.reasons.some(reason => reason.includes('本地多 1 首')), 'Bonus-track uploads still match titles');
    }

    const va = { artist: 'Various Artists', album: 'X', tracks: [] };
    assert.equal(api.isVariousContext(va), true);
    const diverse = { artist: 'Curator', album: 'X', tracks: ['a', 'b', 'c', 'd'].map(name => ({ artists: [name] })) };
    assert.equal(api.isVariousContext(diverse), true);
    const solo = { artist: 'Solo', album: 'X', tracks: ['Solo', 'Solo', 'Solo feat. B', 'Solo'].map(name => ({ artists: [name] })) };
    assert.equal(api.isVariousContext(solo), false);

    let plans = api.buildDiscogsQueries({ ...va, album: 'The Rough Guide (Deluxe Edition)' }, '');
    assert.deepEqual({ ...plans[0] }, { artist: 'Various', release_title: 'The Rough Guide' });
    plans = api.buildDiscogsQueries(diverse, '');
    assert.equal(plans[0].q, 'Curator X', 'A curator/label album artist is tried as keywords first for compilations');
    plans = api.buildDiscogsQueries({ artist: 'umio', album: "[OTMN021] withdraw into one's bed EP", tracks: [] }, '');
    assert.deepEqual({ ...plans[0] }, { catno: 'OTMN021' });
    plans = api.buildDiscogsQueries({ artist: 'Mydreamfever & Huremic', album: 'Album', tracks: [] }, '');
    assert.ok(plans.some(plan => plan.artist === 'Mydreamfever'), 'First artist of a collaboration is tried');

    assert.equal(api.isWeakDiscogsResult({ exact: false, candidates: [{ score: 23, titleOk: true, artistOk: false }] }), true);
    assert.equal(api.isWeakDiscogsResult({ exact: false, candidates: [{ score: 23, titleOk: true, artistOk: true }] }), false, 'Partial upload of a real release is not weak');
    assert.equal(api.isWeakDiscogsResult({ exact: false, candidates: [{ score: 60 }] }), false);

    assert.deepEqual([...api.titleKeys('Ika Ten = イカ天 (Remastered 2010)')].includes('イカ天'), true);

    // Artist confidence: high needs a name match plus >= 2 overlapping works.
    const item = { name: 'Haco', aliases: new Set(), candidates: [
        { id: 1, name: 'Haco', alias: [], albumOverlap: ['A', 'B'] },
        { id: 2, name: 'HACO', alias: [], albumOverlap: [] },
        { id: 3, name: 'Other', alias: ['Haco'], albumOverlap: ['A'] }
    ] };
    api.scoreArtistCandidates(item);
    assert.equal(item.confidence, 'high');
    assert.equal(item.chosenId, 1);
    const unsure = { name: 'Haco', aliases: new Set(), candidates: [{ id: 1, name: 'Haco', alias: [], albumOverlap: [] }, { id: 2, name: 'haco', alias: [], albumOverlap: [] }] };
    api.scoreArtistCandidates(unsure);
    assert.equal(unsure.confidence, 'low', 'Two same-name candidates without evidence are low confidence');
    assert.equal(unsure.chosenId ?? null, null, 'Low confidence never auto-selects');
    assert.equal(api.nameMatchKind({ name: '池田亮司', trans: '', alias: ['Ryoji Ikeda'] }, { name: 'Ryoji Ikeda', aliases: new Set() }), 'alias');
    const dup = { name: 'Haco', aliases: new Set(), candidates: [{ id: 31699201, name: 'Haco', alias: [], albumOverlap: ['a', 'b', 'c', 'd', 'e', 'f'] }, { id: 16426, name: 'Haco', alias: [], albumOverlap: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }] };
    api.scoreArtistCandidates(dup);
    assert.equal(dup.candidates[0].id, 16426, 'More overlapping works rank first');
    assert.equal(dup.duplicatePages, true);
    assert.equal(dup.confidence, 'medium', 'Duplicate pages are never auto-bound');
    const combo = { name: 'Shun Sakai', aliases: new Set(), candidates: [{ id: 9, name: 'Shun Sakai & The Long Goodbye', alias: [], albumOverlap: ['A', 'B', 'C'] }] };
    api.scoreArtistCandidates(combo);
    assert.equal(combo.confidence, 'medium', 'A collaboration page is never auto-bound for one of its members');
    assert.equal(combo.chosenId ?? null, null);
    const aliasOnly = { name: 'Shibusashirazu Orchestra', aliases: new Set(['Shibusashirazu']), candidates: [{ id: 21474, name: '渋さ知らズ', alias: ['Shibusashirazu'], albumOverlap: [] }, { id: 5, name: 'Orchestra X', alias: [], albumOverlap: [] }] };
    api.scoreArtistCandidates(aliasOnly);
    assert.equal(aliasOnly.confidence, 'medium', 'A unique alias match is medium even without overlapping works');
}
