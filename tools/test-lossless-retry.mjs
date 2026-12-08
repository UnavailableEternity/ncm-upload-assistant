import assert from 'node:assert/strict';

export async function runLosslessRetry(api, context) {
    const lossless = api.lossless();
    const savedRoot = lossless.root;
    const savedTimer = context.setTimeout;
    const prior = { code: 405, message: '操作频繁', mine: true };
    lossless.root = { querySelector: () => ({}), querySelectorAll: () => [] };
    const make = onClick => {
        let toast = '';
        const row = { session: lossless.session, status: 'ready', song: { id: 1 }, updates: [prior], updatePending: 0 };
        const button = { textContent: '提交审核', click: () => onClick(row, value => { toast = value; }) };
        const box = {
            querySelector: () => ({ textContent: '音质太低' }),
            querySelectorAll: selector => selector === 'button' ? [{ textContent: '重新上传' }] : [{ checked: true, closest: () => ({ textContent: '音频错误' }) }]
        };
        row.frame = {
            contentWindow: { location: { pathname: '/wiki/song' } },
            contentDocument: {
                getElementById: () => box,
                querySelectorAll: selector => selector === 'button' ? [button] : selector.startsWith('.ant-message-error') && toast ? [{ textContent: toast }] : []
            },
            remove() {}
        };
        return row;
    };
    try {
        // Regression: evaluate the real submitLosslessRow entry point with an
        // existing refusal and a delayed, successful reply to the next click.
        const ticks = [];
        context.setTimeout = (fn, ms) => { assert.equal(ms, 250); ticks.push(fn); };
        let clicks = 0;
        const row = make(() => { clicks++; });
        const result = api.submitLosslessRow(row);
        assert.equal(clicks, 1);
        assert.equal(ticks.length, 1, 'the old 操作频繁 reply must not end the new poll');
        row.updates.push({ code: 200, mine: true });
        ticks.shift()();
        await result;
        assert.equal(row.status, 'done');
        assert.equal(row.error, '');

        const toastOnly = make((row, showToast) => showToast('操作频繁'));
        await api.submitLosslessRow(toastOnly);
        assert.equal(toastOnly.status, 'error');
        assert.equal(toastOnly.retryable, false, 'an old refusal cannot authorize another retry');
        assert.equal(toastOnly.attemptUnknown, true);

        const freshRefusal = make(row => row.updates.push({ code: 405, message: '操作频繁', mine: true }));
        await api.submitLosslessRow(freshRefusal);
        assert.equal(freshRefusal.status, 'error');
        assert.equal(freshRefusal.retryable, true);

        const pending = make((row, showToast) => { row.updatePending = 1; showToast('操作频繁'); });
        const pendingResult = api.submitLosslessRow(pending);
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(ticks.length, 1, 'the toast comes before the fresh response');
        pending.updates.push({ code: 200, mine: true });
        pending.updatePending = 0;
        ticks.shift()();
        await pendingResult;
        assert.equal(pending.status, 'done', 'late success beats the earlier toast');
    } finally {
        context.setTimeout = savedTimer;
        lossless.root = savedRoot;
    }
    console.log('lossless submission retry flow tests passed');
}
