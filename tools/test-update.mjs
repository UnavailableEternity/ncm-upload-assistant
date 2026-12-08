// Tests for the update reminder (3.1.2). Run from test-release.mjs.
import assert from 'node:assert/strict';

const KEY = 'upload-assistant.update.v1';

function memoryStorage() {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); },
        data
    };
}

function githubReply(tag, { status = 200, url = `https://github.com/UnavailableEternity/ncm-upload-assistant/releases/tag/v${tag}` } = {}) {
    const calls = [];
    const fetchImpl = async (requestUrl, options) => {
        calls.push({ url: requestUrl, options });
        return { status, ok: status >= 200 && status < 300, json: async () => ({ tag_name: `v${tag}`, html_url: url }) };
    };
    return { calls, fetchImpl };
}

export async function runUpdate(api, context) {
    const savedStorage = context.localStorage;
    const savedDefaults = api.state.defaults;
    context.localStorage = memoryStorage();
    api.state.defaults = api.sanitizeDefaults({});
    try {
        // Version comparison.
        assert.equal(api.compareVersions('3.1.2', '3.1.1'), 1);
        assert.equal(api.compareVersions('v3.1.1', '3.1.1'), 0);
        assert.equal(api.compareVersions('3.2', '3.1.9'), 1);
        assert.equal(api.compareVersions('3.10.0', '3.9.9'), 1, 'numeric, not text, comparison');
        assert.equal(api.compareVersions('3.1.1', '3.1.2'), -1);
        assert.equal(api.sanitizeDefaults({}).updateCheck, true, 'the reminder is on by default');
        assert.equal(api.sanitizeDefaults({ updateCheck: false }).updateCheck, false);

        // Release parsing keeps only a version number and a GitHub release page.
        assert.deepEqual({ ...api.releaseFromGithub({ tag_name: 'v9.0.0', html_url: 'https://github.com/a/b/releases/tag/v9.0.0' }) }, { version: '9.0.0', url: 'https://github.com/a/b/releases/tag/v9.0.0' });
        assert.equal(api.releaseFromGithub({ tag_name: 'nightly' }), null);
        assert.match(api.releaseFromGithub({ tag_name: '9.0.0', html_url: 'https://evil.example/x' }).url, /^https:\/\/github\.com\//, 'a release page off GitHub is not linked');

        // A newer release is fetched once, without cookies, and shown.
        const newer = githubReply('99.0.0');
        let saved = await api.checkForUpdate({ fetchImpl: newer.fetchImpl, now: 1_000_000 });
        assert.equal(newer.calls.length, 1);
        assert.equal(newer.calls[0].url, 'https://api.github.com/repos/UnavailableEternity/ncm-upload-assistant/releases/latest');
        assert.equal(newer.calls[0].options.credentials, 'omit');
        assert.equal(saved.latest, '99.0.0');
        assert(api.pendingUpdate(), 'a newer version is pending');
        const markup = api.updateNoticeMarkup();
        assert.match(markup, /有新版本 <b>99\.0\.0<\/b>/);
        assert.match(markup, /releases\/latest\/download\/Upload-Assistant\.user\.js/);
        assert.match(markup, /data-action="update-dismiss"/);

        // Within 12 hours no second request, in this tab or another one.
        await api.checkForUpdate({ fetchImpl: newer.fetchImpl, now: 1_000_000 + 11 * 3600 * 1000 });
        assert.equal(newer.calls.length, 1, 'no request within the interval');
        await api.checkForUpdate({ fetchImpl: newer.fetchImpl, now: 1_000_000 + 13 * 3600 * 1000 });
        assert.equal(newer.calls.length, 2, 'asks again after 12 hours');

        // Dismissed for that version only.
        api.dismissUpdate();
        assert.equal(api.pendingUpdate(), null, 'dismissed');
        assert.equal(api.updateNoticeMarkup(), '');
        const next = githubReply('99.0.1');
        await api.checkForUpdate({ fetchImpl: next.fetchImpl, force: true, now: 2_000_000_000 });
        assert(api.pendingUpdate(), 'a later version shows again');

        // Not newer than the running version: nothing shown.
        context.localStorage = memoryStorage();
        await api.checkForUpdate({ fetchImpl: githubReply('0.0.1').fetchImpl, now: 1 });
        assert.equal(api.pendingUpdate(), null, 'an older release is not offered');

        // A failed check is retried after an hour, not every load.
        context.localStorage = memoryStorage();
        const failing = githubReply('99.0.0', { status: 503 });
        await api.checkForUpdate({ fetchImpl: failing.fetchImpl, now: 5_000_000 });
        await api.checkForUpdate({ fetchImpl: failing.fetchImpl, now: 5_000_000 + 30 * 60 * 1000 });
        assert.equal(failing.calls.length, 1, 'no retry within the hour');
        await api.checkForUpdate({ fetchImpl: failing.fetchImpl, now: 5_000_000 + 61 * 60 * 1000 });
        assert.equal(failing.calls.length, 2, 'retried after an hour');
        await assert.rejects(api.checkForUpdate({ fetchImpl: failing.fetchImpl, force: true, now: 6_000_000 }), /HTTP 503/, 'a manual check reports the failure');

        // No release yet (404): wait the full interval.
        context.localStorage = memoryStorage();
        const missing = githubReply('1.0.0', { status: 404 });
        await api.checkForUpdate({ fetchImpl: missing.fetchImpl, now: 7_000_000 });
        await api.checkForUpdate({ fetchImpl: missing.fetchImpl, now: 7_000_000 + 2 * 3600 * 1000 });
        assert.equal(missing.calls.length, 1, '404 is not retried hourly');

        // Switched off: no request and no notice.
        context.localStorage = memoryStorage();
        context.localStorage.setItem(KEY, JSON.stringify({ latest: '99.0.0', checkedAt: 0 }));
        api.state.defaults = api.sanitizeDefaults({ updateCheck: false });
        const off = githubReply('99.0.0');
        assert.equal(await api.checkForUpdate({ fetchImpl: off.fetchImpl, now: 9e12 }), null);
        assert.equal(off.calls.length, 0, 'no request when switched off');
        assert.equal(api.pendingUpdate(), null, 'no notice when switched off');
    } finally {
        context.localStorage = savedStorage;
        api.state.defaults = savedDefaults;
    }
    console.log('update reminder tests passed');
}
