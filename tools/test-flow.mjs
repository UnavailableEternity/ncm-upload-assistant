import assert from 'node:assert/strict';
const deepEqual = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

export async function runFlow(api) {
    // File-name titles
    const t = name => { const p = api.fileNameTitleParts(name); return [p.title, p.trackNo, p.discNo]; };
    deepEqual(t('05_Untitled Thing.wav'), ['Untitled Thing', 5, null]);
    deepEqual(t('1.水見.wav'), ['水見', 1, null]);
    deepEqual(t('12.幻想の霧 ft.Shitai.wav'), ['幻想の霧 ft.Shitai', 12, null]);
    deepEqual(t('01 - Ohnuma Blues.flac'), ['Ohnuma Blues', 1, null]);
    deepEqual(t('1-01 Song.flac'), ['Song', 1, 1]);
    deepEqual(t('14-Layered.flac'), ['Layered', 14, null]);
    deepEqual(t('01_improvisation part one.flac'), ['improvisation part one', 1, null]);
    deepEqual(t('3_20_5.flac'), ['', null, null], 'Numbers only: kept');
    deepEqual(t('10Yce - Title.mp3'), ['', null, null], 'No separator after the digits: kept');
    deepEqual(t('2022 Song.mp3'), ['', null, null], 'A year is not a track number');
    const files = [{ name: '01 - A.wav' }, { name: '02 - B.wav' }];
    const results = [{ title: null, artists: [] }, { title: '', artists: [] }];
    api.applyFileNameTitles(files, results);
    deepEqual(results.map(r => [r.title, r.trackNo, r.titleFromFileName]), [['A', 1, true], ['B', 2, true]]);
    const fallback = [{ title: '1.水見', parser: 'filename' }, { title: '2.雨', parser: 'filename' }];
    api.applyFileNameTitles([{ name: '1.水見.wav' }, { name: '2.雨.wav' }], fallback);
    deepEqual(fallback.map(r => r.title), ['水見', '雨'], 'Untagged files (parser fell back to the file name) too');
    const single = [{ title: null }];
    api.applyFileNameTitles([{ name: '2 Become 1.wav' }], single);
    assert.equal(single[0].title, '2 Become 1', 'A lone file keeps its whole name');
    const tagged = [{ title: 'Kept' }];
    api.applyFileNameTitles([{ name: '01 - X.wav' }], tagged);
    assert.equal(tagged[0].title, 'Kept');

    // Album names
    assert.equal(api.albumNameSuggestion('[TST-001] Live Test Album (Disc 1)'), 'Live Test Album');
    assert.equal(api.albumNameSuggestion("[OTMN021] withdraw into one's bed EP"), "withdraw into one's bed EP");
    assert.equal(api.albumNameSuggestion('fades [24bit]'), 'fades');
    assert.equal(api.albumNameSuggestion('Album CD2'), 'Album');
    assert.equal(api.albumNameSuggestion('Wish You Were Here'), '');
    assert.equal(api.albumNameSuggestion('[2006] akutagawa'), '', 'A bare year bracket is not a catalogue number');
    assert.equal(api.albumNameSuggestion('Live (Deluxe Edition)'), '', 'Edition notes stay');
    assert.equal(api.stripAlbumDiscSuffix('X (Disc 2)'), 'X');
    assert.equal(api.stripAlbumDiscSuffix('X - CD 1'), 'X');

    // Track order
    const rows = [{ id: 'c' }, { id: 'a' }, { id: 'b' }];
    const entry = (trackNo, discNo = 1) => ({ tags: { trackNo, discNo } });
    let map = new Map([[rows[0], entry(3)], [rows[1], entry(1)], [rows[2], entry(2)]]);
    deepEqual(api.trackOrderIndices(rows, map), [1, 2, 0]);
    deepEqual(api.autoTrackOrder(rows, map), [1, 2, 0]);
    assert.equal(api.autoTrackOrder(rows, map), null, 'Only once per batch');
    map = new Map([[rows[0], entry(1)], [rows[1], entry(1)], [rows[2], entry(2)]]);
    assert.equal(api.trackOrderIndices(rows, map), null, 'Repeated track numbers: undecided');
    map = new Map([[rows[0], entry(2, 2)], [rows[1], entry(1, 1)], [rows[2], entry(2, 1)]]);
    deepEqual(api.trackOrderIndices(rows, map), [1, 2, 0], 'Disc first, then track');
    // Rows placed earlier keep their relative order: a dragged table is left alone.
    const old1 = { tags: { trackNo: 2 }, orderHandled: true }, old2 = { tags: { trackNo: 1 }, orderHandled: true };
    map = new Map([[rows[0], old1], [rows[1], old2], [rows[2], { tags: { trackNo: 3 } }]]);
    assert.equal(api.autoTrackOrder(rows, map), null);

    // Album artist fits a track
    const album = [{ artistName: 'Mike Cooper', artistId: 129952 }];
    const ctx = { artist: 'Mike Cooper', various: false };
    assert.equal(api.albumArtistFitsTrack(null, album, ctx), true);
    assert.equal(api.albumArtistFitsTrack({ artists: [], title: 'x' }, album, ctx), true);
    assert.equal(api.albumArtistFitsTrack({ artists: ['mike cooper'], title: 'x' }, album, ctx), true);
    assert.equal(api.albumArtistFitsTrack({ artists: ['Mike Cooper Trio'], albumArtist: 'Mike Cooper Trio', title: 'x' }, album, ctx), true, "The files' own album artist");
    assert.equal(api.albumArtistFitsTrack({ artists: ['Someone Else'], albumArtist: 'Mike Cooper Trio', title: 'x' }, album, ctx), false);
    assert.equal(api.albumArtistFitsTrack({ artists: ['Mike Cooper'], title: 'x (feat. Guest)' }, album, ctx), false, 'A guest needs the artist check');
    assert.equal(api.albumArtistFitsTrack({ artists: ['A'], title: 'x' }, [{ artistName: '群星', artistId: 1 }], { artist: 'A', various: true }), false, 'Compilations: exact names only');
    assert.equal(api.listKey(['纯音乐']), api.listKey(['纯音乐']));
    assert.equal(api.listKey([{ id: 1011, name: '爵士' }]), api.listKey([{ id: 1011, label: '爵士' }]));
    console.log('flow tests passed');
}
