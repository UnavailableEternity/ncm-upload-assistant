// A source that refuses this network (Akamai / Cloudflare 403 page) is not
// a rate limit (3.1.2). Run from test-release.mjs.
import assert from 'node:assert/strict';

function memoryStorage() {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); },
        data
    };
}

// What Deezer's CDN sends to a refused network (shape of the real page).
const AKAMAI_PAGE = '<HTML><HEAD>\n<TITLE>Access Denied</TITLE>\n</HEAD><BODY>\n<H1>Access Denied</H1>\n \nYou don\'t have permission to access "http&#58;&#47;&#47;api&#46;deezer&#46;com&#47;search&#47;album&#63;" on this server.<P>\nReference&#32;&#35;18&#46;85d73017&#46;1796623140&#46;16584856\n<P>https&#58;&#47;&#47;errors&#46;edgesuite&#46;net&#47;18&#46;85d73017&#46;1796623140&#46;16584856</P>\n</BODY>\n</HTML>\n';

export async function runBlock(api, context, windowStub) {
    const savedStorage = context.localStorage;
    const savedBridge = windowStub.__uaCrossFetch;
    const savedManual = api.state.discogs.lookupManual;
    context.localStorage = memoryStorage();
    const calls = [];
    let reply = { status: 403, type: 'text/html', text: AKAMAI_PAGE };
    windowStub.__uaCrossFetch = (request, done) => { calls.push(request.url); done(null, JSON.stringify({ url: request.url, base64: '', ...reply })); };
    try {
        // Recognising the page.
        assert.equal(api.edgeBlockInfo({ status: 403, type: 'text/html', text: AKAMAI_PAGE }).cdn, 'Akamai');
        assert.equal(api.edgeBlockInfo({ status: 403, type: 'text/html', text: '<html><title>Attention Required! | Cloudflare</title>Sorry, you have been blocked</html>' }).cdn, 'Cloudflare');
        assert.equal(api.edgeBlockInfo({ status: 403, type: 'application/json', text: '{"error":{"code":4}}' }), null, 'a JSON 403 is the API, not a block');
        assert.equal(api.edgeBlockInfo({ status: 429, type: 'text/html', text: AKAMAI_PAGE }), null, '429 stays a rate limit');
        assert.equal(api.edgeBlockInfo({ status: 200, type: 'text/html', text: '<html></html>' }), null);

        // A lookup started on its own: refused, remembered, and said plainly.
        api.state.discogs.lookupManual = false;
        await assert.rejects(api.deezerRequest('/search/album?q=x'), error => {
            assert.match(error.message, /拒绝了当前网络的访问/);
            assert.doesNotMatch(error.message, /限流，请稍后再试/, 'not called a rate limit');
            return true;
        });
        assert.equal(calls.length, 1);
        assert(api.readSourceBlock('deezer'), 'the refusal is remembered');
        assert.equal(api.readSourceBlock('deezer').cdn, 'Akamai');
        assert.equal(api.readSourceBlock('deezer').reference, '18.85d73017.1796623140.16584856', 'the reference number is kept for reports');

        // While remembered, automatic lookups send nothing.
        await assert.rejects(api.deezerRequest('/search/album?q=y'), /30 分钟内不会自动再查/);
        assert.equal(calls.length, 1, 'no request while the network is known to be refused');

        // One you start tries again; a success clears the block.
        api.state.discogs.lookupManual = true;
        context.localStorage.removeItem('upload-assistant.rate.deezer'); // the VM's setTimeout never fires
        reply = { status: 200, type: 'application/json', text: '{"data":[]}' };
        const data = await api.deezerRequest('/search/album?q=z');
        assert.deepEqual(JSON.parse(JSON.stringify(data)), { data: [] });
        assert.equal(calls.length, 2);
        assert.equal(api.readSourceBlock('deezer'), null, 'cleared after a success');

        // Expires after 30 minutes.
        context.localStorage.setItem('upload-assistant.blocked.deezer', JSON.stringify({ until: Date.now() - 1, cdn: 'Akamai' }));
        assert.equal(api.readSourceBlock('deezer'), null, 'an old block has expired');

        // A JSON 403 is still handled as before (rate limit with a short cooldown).
        api.state.discogs.lookupManual = false;
        context.localStorage.removeItem('upload-assistant.rate.deezer');
        reply = { status: 403, type: 'application/json', text: '{}' };
        await assert.rejects(api.bridgeJson('https://api.deezer.com/x', 'deezer', { perMinute: 40, spacing: 0 }, 'Deezer'), /暂时限流/);
        assert.equal(api.readSourceBlock('deezer'), null);
    } finally {
        context.localStorage = savedStorage;
        windowStub.__uaCrossFetch = savedBridge;
        api.state.discogs.lookupManual = savedManual;
    }
    console.log('blocked-network tests passed');
}
