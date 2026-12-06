    // Cross-origin channel for sites that don't allow the page to read them
    // directly (no CORS): Bandcamp (GET/POST), and GET only to the planned
    // sources VGMdb (vgmdb.info), VocaDB / TouhouDB / UtaiteDB and Deezer.
    // (Album of the Year answers scripts with a bot check, so it is not here.)
    // Without cookies; results cross into the page realm as JSON strings.
    (function installCrossFetchBridge() {
        if (typeof GM_xmlhttpRequest !== 'function') return;
        const postAllowed = /^https:\/\/(?:[a-z0-9-]+\.)*(?:bandcamp\.com|bcbits\.com)\//i;
        const allowed = [
            postAllowed,
            /^https:\/\/vgmdb\.info\//i,
            /^https:\/\/(?:[a-z0-9-]+\.)*vgm\.io\//i,
            /^https:\/\/(?:[a-z0-9-]+\.)*(?:vocadb\.net|touhoudb\.com|utaitedb\.net)\//i,
            /^https:\/\/api\.deezer\.com\//i,
            /^https:\/\/(?:[a-z0-9-]+\.)*dzcdn\.net\//i
        ];
        const toBase64 = buffer => {
            const bytes = new Uint8Array(buffer);
            let binary = '';
            for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
            return btoa(binary);
        };
        const bridge = function (request, done) {
            if (typeof done !== 'function') return;
            const url = String(request && request.url || '');
            const post = request.method === 'POST';
            if (!allowed.some(rule => rule.test(url)) || (post && !postAllowed.test(url))) { done('blocked', null); return; }
            const binary = Boolean(request.binary);
            const contentType = request.contentType === 'text' ? 'text/plain;charset=UTF-8' : 'application/json';
            const details = {
                method: post ? 'POST' : 'GET',
                url,
                anonymous: request.anonymous !== false,
                timeout: 20000,
                onload(response) {
                    const type = (String(response.responseHeaders || '').match(/content-type:\s*([^\r\n;]+)/i) || [])[1] || '';
                    done(null, JSON.stringify({
                        status: response.status,
                        url: response.finalUrl || url,
                        type,
                        text: binary ? '' : String(response.responseText || ''),
                        base64: binary && response.response ? toBase64(response.response) : ''
                    }));
                },
                onerror(response) {
                    const info = response ? [response.status, response.statusText, response.error].filter(Boolean).join(' ') : '';
                    done(info ? `network: ${info}` : 'network', null);
                },
                ontimeout() { done('timeout', null); }
            };
            if (post) { details.headers = { 'Content-Type': contentType }; details.data = String(request.body || ''); }
            if (binary) details.responseType = 'arraybuffer';
            GM_xmlhttpRequest(details);
        };
        bridge.version = 3;
        if (typeof exportFunction === 'function') exportFunction(bridge, unsafeWindow, { defineAs: '__uaCrossFetch' });
        else unsafeWindow.__uaCrossFetch = bridge;
    })();
