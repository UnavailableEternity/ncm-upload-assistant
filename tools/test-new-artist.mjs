import assert from 'node:assert/strict';
const deepEqual = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

export async function runNewArtist(api) {
    const found = { artistId: 129952, artistName: 'Mike Cooper' };
    const added = { artistName: 'Qzxvbn Nowhere', artistId: null };
    assert.equal(api.sameTrackArtists([found, added], [{ ...added }, { ...found }]), true, 'Order does not matter; new artists compare by name');
    assert.equal(api.sameTrackArtists([found, added], [found, { artistName: 'Other', artistId: null }]), false);
    assert.equal(api.sameTrackArtists([found], [{ artistId: 129952, artistName: 'Mike Cooper' }]), true);

    // Direct add on an artist-check item.
    api.state.artistCheck.items = [{ key: 'n:x', name: 'Qzxvbn Nowhere', aliases: new Set(), roles: new Set(['track']), tracks: [0], chosenId: 5, chosenName: 'Wrong', candidates: [] }];
    api.toggleNewArtist('n:x', '');
    const item = api.state.artistCheck.items[0];
    deepEqual(api.chosenArtist(item), { artistName: 'Qzxvbn Nowhere', artistId: null });
    assert.equal(item.chosenId, null, 'Direct add replaces a chosen candidate');
    api.toggleNewArtist('n:x', '');
    assert.equal(api.chosenArtist(item), null, 'Clicking again undoes it');
    api.toggleNewArtist('n:x', '  Typed Name ');
    deepEqual(api.chosenArtist(item), { artistName: 'Typed Name', artistId: null }, 'The search box text wins');
    api.state.artistCheck.items = [];
    console.log('new-artist tests passed');
}
