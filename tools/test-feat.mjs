import assert from 'node:assert/strict';
const deepEqual = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const poolEntry = (artistId, artistName) => ({
    artistId, artistName, normalizedName: artistName.toLowerCase(), aliases: [], normalizedAliases: [], updatedAt: 1
});

export async function runFeat(api) {
    deepEqual(api.splitFeatCredit('A feat. B'), ['A', 'B']);
    deepEqual(api.splitFeatCredit('Artist One (feat. Artist Two)'), ['Artist One', 'Artist Two']);
    deepEqual(api.splitFeatCredit('A ft. B'), ['A', 'B']);
    deepEqual(api.splitFeatCredit('A Featuring B & C'), ['A', 'B & C'], 'Only feat. splits; "&" stays');
    // Everything else stays whole.
    deepEqual(api.splitFeatCredit('Simon & Garfunkel'), ['Simon & Garfunkel']);
    deepEqual(api.splitFeatCredit('初音ミク、鏡音リン'), ['初音ミク、鏡音リン']);
    deepEqual(api.splitFeatCredit('AC/DC'), ['AC/DC']);
    deepEqual(api.splitFeatCredit('Featherstone'), ['Featherstone']);
    deepEqual(api.splitFeatCredit('Soft Machine'), ['Soft Machine']);
    deepEqual(api.splitFeatCredit(''), []);

    deepEqual(api.titleFeaturedNames('Song (feat. Guest)'), ['Guest']);
    deepEqual(api.titleFeaturedNames('Song [ft. A & B]'), ['A & B']);
    deepEqual(api.titleFeaturedNames('Song （feat. 某人）'), ['某人']);
    deepEqual(api.titleFeaturedNames('Song feat. Guest'), ['Guest']);
    deepEqual(api.titleFeaturedNames('Defeat Song'), []);
    deepEqual(api.titleFeaturedNames('Feather (Live)'), []);
    deepEqual(api.trackCreditNames({ artists: ['Main'], title: 'X (feat. Guest)' }), ['Main', 'Guest']);
    // Cases from a real doujin / netlabel library.
    deepEqual(api.splitFeatCredit('cexiria feat.fwaria'), ['cexiria', 'fwaria'], 'No space after "feat."');
    deepEqual(api.splitFeatCredit('Juka_Box feat. 高城みよ arr. イベライ/Emelia'), ['Juka_Box', '高城みよ'], 'The arranger is not a guest');
    deepEqual(api.splitFeatCredit('Thanatos feat. I'), ['Thanatos', 'I']);
    deepEqual(api.titleFeaturedNames('いちばんぼし  (feat.莉々衣♪lily) (Uroko remix)'), ['莉々衣♪lily']);
    deepEqual(api.titleFeaturedNames('The Last Days(feat 凪乃なの)(lo-fi edit)'), ['凪乃なの'], 'No dot after "feat"');
    deepEqual(api.titleFeaturedNames('12.幻想の霧 ft.Shitai'), ['Shitai']);
    deepEqual(api.titleFeaturedNames('Alicemetix feat. ナツメイツキ - Never Forget Vacation 9 - 05 Invisible Color!!'), ['ナツメイツキ'], 'A trailing guest stops at " - "');
    deepEqual(api.trackCreditNames({ artists: ['Sakuraburst', 'Reeder', '.Retnuh'], title: 'Harpsinger (feat. Reeder & .Retnuh)' }), ['Sakuraburst', 'Reeder', '.Retnuh'], 'Guests already in the tags are not added again');
    deepEqual(api.trackCreditNames({ artists: ['cexiria, 初音ミク'], title: 'Far away...(feat.初音ミク)' }), ['cexiria, 初音ミク']);
    deepEqual(api.trackCreditNames({ artists: [], title: 'Alicemetix feat. ナツメイツキ - Invisible Color!!' }), [], 'Without artist tags a title guest is not credited alone');
    deepEqual(api.trackCreditNames({ artists: ['Asayami feat. Ethereal_Winter & UX'], title: 'X' }), ['Asayami', 'Ethereal_Winter & UX'], '"&" after feat. stays whole');
    deepEqual(api.trackCreditNames({ artists: ['Main feat. Guest'], title: 'X (feat. Guest)' }), ['Main', 'Guest'], 'A guest named twice counts once');

    // Auto-fill: every name, guests included, must be in the artist library.
    const savedPool = api.state.artistPool.artists;
    api.state.artistPool.artists = [poolEntry(1, 'Main'), poolEntry(2, 'Guest')];
    api.state.defaults = { ...api.state.defaults, autoFillTrackArtists: true };
    api.state.canonicalArtistNames.set(1, 'Main');
    api.state.canonicalArtistNames.set(2, 'Guest');
    deepEqual(api.matchedTrackArtists({ artists: ['Main'], title: 'Song (feat. Guest)' }).map(a => a.artistId), [1, 2]);
    deepEqual(api.matchedTrackArtists({ artists: ['Main feat. Guest'], title: 'Song' }).map(a => a.artistId), [1, 2]);
    deepEqual(api.matchedTrackArtists({ artists: ['Main'], title: 'Song (feat. Nobody)' }), [], 'An unknown guest leaves the track alone');
    deepEqual(api.matchedTrackArtists({ artists: ['Main'], title: 'Song' }).map(a => a.artistId), [1]);
    api.state.artistPool.artists = savedPool;
    console.log('feat tests passed');
}
