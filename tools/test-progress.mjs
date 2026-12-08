// NetEase's track progress bars (3.1.2): a finished row ends at 100 %, and a
// row whose own number lags behind the chunk replies is brought up to date.
// URLs and replies have the shape seen live on 2026-12-08.
import assert from 'node:assert/strict';

function memoryStorage() {
    const data = new Map();
    return {
        getItem: key => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: key => { data.delete(key); },
        key: index => [...data.keys()][index] ?? null,
        get length() { return data.size; },
        data
    };
}

function task(name, size, percent, status) {
    const events = [];
    return { file: { name, size }, percent, status, ee: { emit: (type, value) => events.push([type, value]) }, events };
}

const TOKEN = (name, size) => `https://music.163.com/api/nos/token/whalealloc?filename=${encodeURIComponent(name)}&fileSize=${size}&type=audio&bucket=ymusic&bizKey=d0a01fd2&md5=0123456789abcdef0123456789abcdef`;
const DIRECT = (key, offset, complete, context = 'ctx') => `https://nosup-hz1.127.net/ymusic/${key}?offset=${offset}&complete=${complete}&version=1.0${offset ? `&context=${context}` : ''}`;
const PROXY = (key, offset, complete) => `https://music.163.com/web/proxy/nosupload?offset=${offset}&complete=${complete}&version=1.0&context=ctx&objectkey=ymusic/${key}`;
const reply = offset => JSON.stringify({ requestId: 'r', offset, context: 'ctx', callbackRetMsg: '' });

export async function runProgress(api, context) {
    const savedStorage = context.localStorage;
    const storage = memoryStorage();
    context.localStorage = new Proxy(storage, { ownKeys: () => [...storage.data.keys()], getOwnPropertyDescriptor: (target, key) => (storage.data.has(key) ? { enumerable: true, configurable: true, value: storage.data.get(key) } : undefined) });
    try {
        // The object key comes from the path, or from the proxy route's parameter.
        assert.equal(api.nosObjectKey(DIRECT('obj/a1b2/c3.flac', 0, false)), 'obj/a1b2/c3.flac');
        assert.equal(api.nosObjectKey(PROXY('obj/a1b2/c3.flac', 262144, false)), 'obj/a1b2/c3.flac');

        // A file whose chunk replies say how far it is.
        const size = 1048576;
        api.noteUploadToken(TOKEN('01 Song.flac', size), JSON.stringify({ code: 200, data: { objectKey: 'obj/k1', token: 't', bucket: 'ymusic' } }));
        api.noteUploadChunk(DIRECT('obj/k1', 0, false), 262144, 200, reply(262144));
        api.noteUploadChunk(PROXY('obj/k1', 262144, false), 262144, 200, reply(524288));

        // NetEase kept up: nothing to do.
        const inStep = task('01 Song.flac', size, 61, 'uploading');
        assert.equal(api.syncTrackProgress([inStep]), 0);
        assert.equal(inStep.events.length, 0, 'a bar in step is left alone');

        // NetEase's number stuck at 22 while chunks land: brought up to date through its own event.
        const stuck = task('01 Song.flac', size, 22, 'uploading');
        api.syncTrackProgress([stuck]);
        assert.equal(stuck.percent, 61, '22 + 78 × 0.5');
        assert.deepEqual(stuck.events, [['uploading', 61]]);

        // Finished under 100 %: set to 100 (the case seen on 2026-12-08: "上传成功" at 22 %).
        api.noteUploadChunk(DIRECT('obj/k1', 524288, true), 524288, 200, reply(0));
        const done = task('01 Song.flac', size, 22, 'success');
        assert.equal(api.syncTrackProgress([done]), 1, 'counted as a fix');
        assert.equal(done.percent, 100);
        assert.deepEqual(done.events, [['uploading', 100]]);
        // The reply behind what was sent is kept for the log.
        const entry = api.uploadObjectForTask(done);
        assert.deepEqual(JSON.parse(JSON.stringify(entry.replies)), [{ sent: size, reply: 0 }]);
        assert.equal(entry.done, size, 'what was sent counts when the reply says less');

        // A finished row already at 100 %, an error row, and a row with no chunks seen.
        assert.equal(api.syncTrackProgress([task('01 Song.flac', size, 100, 'success')]), 0);
        const failed = task('01 Song.flac', size, 30, 'error');
        api.syncTrackProgress([failed]);
        assert.equal(failed.percent, 30, 'an error row is left alone');
        const unknown = task('Other.flac', 999, 22, 'uploading');
        api.syncTrackProgress([unknown]);
        assert.equal(unknown.percent, 22, 'no chunks seen for it: left alone');
        const unknownDone = task('Other.flac', 999, 22, 'success');
        api.syncTrackProgress([unknownDone]);
        assert.equal(unknownDone.percent, 100, 'finished is finished, chunks seen or not');

        // A resumed upload asks for no token: its size comes from NetEase's own record.
        storage.setItem('nos_file_hash_v2_0123456789abcdef0123456789abcdef_2000000_ymusic', JSON.stringify({ bucket: 'ymusic', objectKey: 'obj/resumed', token: 't', context: 'c', beg: 1000000 }));
        api.noteUploadChunk(DIRECT('obj/resumed', 1000000, false), 500000, 200, reply(1500000));
        const resumed = task('Resumed.flac', 2000000, 22, 'uploading');
        api.syncTrackProgress([resumed]);
        assert.equal(resumed.percent, 80, '22 + 78 × 0.75');

        // A failed chunk (non-2xx) changes nothing.
        api.noteUploadToken(TOKEN('02 Song.flac', size), JSON.stringify({ data: { objectKey: 'obj/k2' } }));
        api.noteUploadChunk(DIRECT('obj/k2', 0, false), 262144, 0, '');
        const notYet = task('02 Song.flac', size, 22, 'uploading');
        api.syncTrackProgress([notYet]);
        assert.equal(notYet.percent, 22);
    } finally {
        context.localStorage = savedStorage;
    }
    console.log('track progress tests passed');
}
