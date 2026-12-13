(function () {
    'use strict';

    // The script runs in both the hash-route shell (NetEase's top bar) and its
    // iframe (the page itself). Only the iframe owns the upload form; the shell
    // just gets the "＋ 上传专辑" entry in the top bar.
    const UA_SHELL = window.top === window && Boolean(document.querySelector('#g_iframe'));

    const UA_VERSION = '3.1.5';
    const UA_REVIEW_BUILD = false; // Only the local review builder flips this.
    const UA_DISPLAY_VERSION = UA_REVIEW_BUILD ? UA_VERSION + ' · 本地试用' : UA_VERSION;

    // Release and Dev Loader builds may both be enabled by accident. The first
    // instance in a realm owns the page; later ones only report the conflict.
    if (window.__uploadAssistantInstance) {
        console.warn(`[Upload Assistant] ${UA_VERSION} skipped: ${window.__uploadAssistantInstance} is already running in this frame`);
        return;
    }
    window.__uploadAssistantInstance = UA_VERSION;

    // Timing probes: window.__uploadAssistantPerf() shows what the script
    // costs on this page (boot milestones, and per-task time on timers).
    const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    const perf = { boot: { scriptStart: Math.round(perfNow()) }, tasks: {} };
    function perfTime(label, fn) {
        const started = perfNow();
        try { return fn(); } finally {
            const spent = perfNow() - started;
            const entry = perf.tasks[label] || (perf.tasks[label] = { n: 0, total: 0, max: 0 });
            entry.n++;
            entry.total += spent;
            if (spent > entry.max) entry.max = spent;
        }
    }
    function perfMark(name) { if (perf.boot[name] === undefined) perf.boot[name] = Math.round(perfNow()); }
    window.__uploadAssistantPerf = () => ({
        boot: { ...perf.boot },
        tasks: Object.fromEntries(Object.entries(perf.tasks).map(([label, entry]) => [label, { n: entry.n, avgMs: +(entry.total / entry.n).toFixed(2), maxMs: +entry.max.toFixed(1), totalMs: Math.round(entry.total) }]))
    });

    console.log(`%c✅ Upload Assistant ${UA_DISPLAY_VERSION} active`, 'color:blue;font-size:14px');

    // =========================================================
    // 网易云页面适配层：所有依赖网易云内部实现的选择器和模块编号集中在这里
    // =========================================================
    const SITE = {
        uploadPath: '/wiki/add-album',
        songsRoot: '#songs',
        discNodes: '#songs [class*="disc___"]',
        tableWrappers: '#songs .ant-table-wrapper',
        albumNameInputs: ['#albumName', 'input[name="albumName"]', 'input[id*="album" i]'],
        sourceInputs: ['#source', 'textarea#source', 'textarea[placeholder*="多个内容"]'],
        coverInputs: [
            '[class*="imgContainer___"] input[type="file"][accept*=".jpg"]',
            '[class*="imgContainer___"] input[type="file"][accept*=".png"]',
            'input[type="file"][accept*=".jpg,.png"]',
            'input[type="file"][accept*="image"]'
        ],
        addSongButton: '[class*="table-add___"]',
        artistInputs: '#artistIds, #artistRepVos',
        publishTime: 'publishTime',
        language: 'language',
        songTags: 'songTags',
        artistSearchModuleId: '+vOl',
        artistSearchUrl: '/api/rep/ugc/artist/search'
    };

    function queryFirst(selectors) {
        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (element) return element;
        }
        return null;
    }

    function safeRun(module, fn, ...args) {
        try {
            const result = fn(...args);
            if (result && typeof result.catch === 'function') {
                return result.catch(error => { log(module, 'Step failed', error); return false; });
            }
            return result;
        } catch (error) {
            log(module, 'Step failed', error);
            return false;
        }
    }

    // actions: [{ label, run }] buttons (e.g. 撤销) inside the toast.
    function showToast(message, kind = 'info', durationMs = 3200, actions = []) {
        if (!document.body) return;
        let host = document.getElementById('upload-assistant-toasts');
        if (!host) {
            host = document.createElement('div');
            host.id = 'upload-assistant-toasts';
            Object.assign(host.style, {
                position: 'fixed', left: '50%', top: '72px', transform: 'translateX(-50%)', zIndex: '1300',
                display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'center', pointerEvents: 'none'
            });
            document.body.append(host);
        }
        const toast = document.createElement('div');
        toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
        Object.assign(toast.style, {
            display: 'flex', alignItems: 'center', gap: '8px',
            padding: '8px 14px', borderRadius: '8px', color: '#fff', maxWidth: '440px',
            font: '13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
            background: kind === 'error' ? '#c62828' : kind === 'success' ? '#1f8f4e' : '#2b2f36',
            boxShadow: '0 8px 22px rgba(15,23,42,.24)', opacity: '0', transform: 'translateY(-6px)',
            transition: 'opacity .18s ease, transform .18s ease'
        });
        requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'none'; });
        toast.textContent = message;
        if (actions.length) {
            toast.style.pointerEvents = 'auto';
            for (const action of actions) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = action.label;
                Object.assign(button.style, { flex: 'none', marginLeft: '6px', padding: '1px 9px', border: '1px solid rgba(255,255,255,.65)', borderRadius: '6px', background: 'transparent', color: '#fff', font: 'inherit', cursor: 'pointer' });
                button.addEventListener('click', () => { try { action.run(); } finally { toast.remove(); } });
                toast.append(button);
            }
        }
        host.append(toast);
        setTimeout(() => toast.remove(), durationMs);
        return toast;
    }

    // =========================================================
    // 基础状态
    // =========================================================
    const state = {
        lastFileSelectAt: 0,
        coverHandledInputs: new WeakSet(),
        coverHandledForms: new WeakSet(),
        refreshTimer: 0,
        patchPollingTimer: 0,
        patchPollingUntil: 0,
        mutationObserver: null,
        fileBatchKeys: new WeakMap(),
        artistPool: { version: 2, groups: [], artists: [] },
        latestArtistResults: [],
        activeArtistInput: null,
        pendingArtistFill: null,
        selectedArtistKeys: new WeakMap(),
        artistFilter: '',
        artistQuickOpen: false,
        artistQuickQuery: '',
        artistQuickTrigger: null,
        activeGroupId: 'default',
        artistPanelOpen: window.innerWidth >= 1180,
        artistOrbPosition: null,
        initialized: false,
        artistRefreshTimer: 0,
        defaults: null,
        defaultsTimer: 0,
        languageOptions: [],
        genreOptions: [],
        catalogRefreshTimer: 0,
        canonicalArtistNames: new Map(),
        canonicalLookupQueue: [],
        canonicalLookupActive: null,
        canonicalLookupFailedAt: new Map(),
        canonicalLookupRetryTimer: 0,
        webpackRequire: null,
        detectedReleaseYear: null,
        releaseDateTimer: 0,
        defaultFieldsHandled: new WeakMap(),
        releaseDateHandled: new WeakSet(),
        albumNameHandled: new WeakSet(),
        sourceClipboardSeen: new WeakMap(),
        tagCacheSequence: 0,
        fileTagKeys: new WeakMap(),
        uploadTaskTagKeys: new WeakMap(),
        componentCache: { at: 0, value: null },
        artistSearchFunction: null,
        artistSearchSource: '',
        webpackRequireTried: false,
        healthReport: null,
        artistPanelPosition: null,
        panelTab: 'artists',
        popoverScope: 'group',
        popoverIndex: 0,
        popoverEntries: [],
        aliasEditingKey: null,
        confirmArm: null,
        confirmTimer: 0,
        autoPublishTime: '',
        discogs: {
            token: '', autoSearch: true, autoFill: true, status: 'idle', message: '', candidates: [], selectedId: null,
            releases: new Map(), queue: Promise.resolve(), lastRequestAt: 0, runId: 0, matchSource: '', confident: false,
            timer: 0, lastContextKey: '', bandcamp: true, musicbrainz: true, apple: true, deezer: true, vocadb: true, autoCompareTracks: true, strictNames: false, sourceFilter: 'all', view: 'merged'
        },
        bandcamp: { queue: Promise.resolve(), lastRequestAt: 0, searchVariant: null, idByUrl: new Map(), urlById: new Map() },
        artistCheck: {
            items: [], basis: '', basisKey: '', running: false, progress: null, runId: 0, expanded: new Set(), trackCount: 0, localCount: 0,
            neteaseQueue: Promise.resolve(), lastNeteaseAt: 0,
            cache: { neteaseSearch: new Map(), neteaseAlbums: new Map(), neteaseArtist: new Map(), discogsWorks: new Map(), discogsArtistByName: new Map(), discogsArtistSearch: new Map(), bandcampWorks: new Map(), neteaseSongs: new Map(), mbArtist: new Map(), mbWorks: new Map(), mbRecordings: new Map() },
            onlyPending: false
        },
        researchOpen: false,
        researchTab: 'version',
        researchPosition: null,
        researchOrbPosition: null,
        applyPick: { id: '', picks: {} },
        mergePick: { choice: {}, links: {}, open: '' },
        autoFilled: {},
        versionApplied: '',
        checkCursor: 0,
        checksCache: null,
        checksAt: 0,
        shellSnapshot: null,
        tabId: Math.random().toString(36).slice(2, 10),
        submitted: false,
        titleNews: false,
        clipboardOffer: null,
        palette: { mode: 'commands', index: 0, items: [] }
    };

    const cache = new Map();
    const DEFAULTS_KEY = 'upload-assistant.defaults.v1';
    const ALBUM_TYPE_OPTIONS = ['专辑', 'EP', 'Single', '精选集', '合集', 'DEMO'];
    const FALLBACK_LANGUAGE_OPTIONS = ['纯音乐', '国语', '粤语', '闽南语', '英语', '日语', '韩语', '德语', '法语', '西班牙语', '葡萄牙语', '意大利语', '印地语', '俄语', '泰语', '维吾尔语', '藏语', '阿拉伯语', '其他', '未知'];
    const FALLBACK_GENRE_OPTIONS = [
        { id: 1041, name: '金属' },
        { id: 1022, name: '古典' },
        { id: 1003, name: '民谣' },
        { id: 1008, name: '摇滚' },
        { id: 1011, name: '爵士' },
        { id: 1000, name: '流行' },
        { id: 1015, name: '电子' },
        { id: 1043, name: '雷鬼' }
    ];

    // Largest cover side sent to NetEase (0: the original size).
    const COVER_MAX_SIDES = [1000, 1400, 2000, 0];
    const COVER_REENCODE_BYTES = 1.5 * 1024 * 1024;

    function sanitizeDefaults(raw) {
        const albumType = ALBUM_TYPE_OPTIONS.includes(raw?.albumType) ? raw.albumType : '专辑';
        // No language by default (empty: not filled); a saved one is kept.
        const language = typeof raw?.language === 'string' ? normalizeText(raw.language) : '';
        // No genre by default: genres are left for you to pick unless set here.
        const genreIds = [...new Set((Array.isArray(raw?.genreIds) ? raw.genreIds : [])
            .map(Number).filter(id => Number.isFinite(id) && id > 0))].slice(0, 3);
        const autoFillTrackArtists = raw?.autoFillTrackArtists !== false;
        const autoLocateReleaseDate = raw?.autoLocateReleaseDate !== false;
        const trimLeadingWhitespace = raw?.trimLeadingWhitespace !== false;
        const autoAppendClipboardSources = raw?.autoAppendClipboardSources !== false;
        const syncAlbumFields = raw?.syncAlbumFields !== false;
        const autoTrackOrder = raw?.autoTrackOrder !== false;
        const coverUpscale = raw?.coverUpscale !== false;
        const coverPad = ['blur', 'edge', 'none'].includes(raw?.coverPad) ? raw.coverPad : 'blur';
        const coverMaxSide = COVER_MAX_SIDES.includes(Number(raw?.coverMaxSide)) ? Number(raw.coverMaxSide) : 1400;
        const cropJpeg = raw?.cropJpeg !== false;
        const uploadTimeout = raw?.uploadTimeout !== false;
        const updateCheck = raw?.updateCheck !== false;
        return { albumType, language, genreIds, autoFillTrackArtists, autoLocateReleaseDate, trimLeadingWhitespace, autoAppendClipboardSources, syncAlbumFields, autoTrackOrder, coverUpscale, coverPad, coverMaxSide, cropJpeg, uploadTimeout, updateCheck };
    }

    function loadDefaults() {
        try { state.defaults = sanitizeDefaults(JSON.parse(localStorage.getItem(DEFAULTS_KEY) || '{}')); }
        catch { state.defaults = sanitizeDefaults({}); }
    }

    function persistDefaults() {
        state.defaults = sanitizeDefaults(state.defaults);
        try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify(state.defaults)); }
        catch (error) { log('Defaults', 'Settings save failed', error); }
        renderDefaultSettings();
    }

    function configuredGenres() {
        const ids = new Set(state.defaults?.genreIds || []);
        return availableGenreOptions().filter(option => ids.has(option.id)).map(toGenreControlValue);
    }

    function availableLanguageOptions() {
        return state.languageOptions.length ? state.languageOptions : FALLBACK_LANGUAGE_OPTIONS;
    }

    function availableGenreOptions() {
        return state.genreOptions.length ? state.genreOptions : FALLBACK_GENRE_OPTIONS;
    }

    function toGenreControlValue(genre) {
        const id = Number(genre?.id ?? genre?.value);
        const name = normalizeText(genre?.name ?? genre?.label);
        return { ...genre, id, name, value: id, label: name };
    }

    function hasBrokenGenres(genres) {
        return Array.isArray(genres) && genres.length > 0 && genres.some(genre =>
            !Number.isFinite(Number(genre?.id ?? genre?.value)) || !normalizeText(genre?.name ?? genre?.label)
        );
    }

    function log(module, ...args) {
        console.log(`[NCM-ID3][${module}]`, ...args);
    }

    function getDoc() { return document; }

    function normalizeText(s) {
        return String(s ?? '').replace(/^[\s\u3000]+/g, '').replace(/\s+/g, ' ').trim();
    }

    function stripExt(name) {
        return String(name ?? '').replace(/\.[^/.]+$/, '');
    }

    function firstNonEmpty(...vals) {
        for (const v of vals) if (v !== null && v !== undefined && String(v).trim() !== '') return v;
        return '';
    }

    function normalizeReleaseYear(value) {
        const match = String(value ?? '').match(/(?:^|\D)((?:18|19|20)\d{2})(?:\D|$)/);
        if (!match) return null;
        const year = Number(match[1]);
        return year >= 1800 && year <= new Date().getFullYear() + 1 ? year : null;
    }

    function setNativeValue(el, value) {
        if (!el) return;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, value);
        else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function isVisible(el) {
        if (!el || !(el instanceof Element)) return false;
        const r = el.getBoundingClientRect();
        return (!!(r.width || r.height || el.getClientRects().length)) && getComputedStyle(el).visibility !== 'hidden';
    }

    function textOf(el) {
        return normalizeText(el?.textContent || '');
    }

    function debounceRefresh(delay = 120) {
        clearTimeout(state.refreshTimer);
        state.refreshTimer = setTimeout(() => {
            // Each step is isolated so one NetEase markup change cannot stop
            // the rest. The clipboard is only read on explicit user intent.
            safeRun('Album', fillAlbumNameIfNeeded);
            safeRun('Cover', uploadCoverIfPossible);
            safeRun('React', tryPatchAllDiscs);
            scheduleConfiguredDefaults();
            scheduleReleaseDateFromTags();
            scheduleNativeOptionCatalogRefresh();
        }, delay);
    }

    // =========================================================
    // 文件标签解析 (与v33完全相同)
    // =========================================================
    function readBlob(blob) {
        return new Promise(resolve => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => resolve(null);
            r.readAsArrayBuffer(blob);
        });
    }

    function normalizeReleaseDate(value) {
        const match = String(value ?? '').match(/(?:^|\D)((?:18|19|20)\d{2})[-./](\d{1,2})[-./](\d{1,2})(?:\D|$)/);
        if (!match) return null;
        const year = normalizeReleaseYear(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        if (!year || month < 1 || month > 12 || day < 1) return null;
        const probe = new Date(Date.UTC(year, month - 1, day));
        if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }

    function sniffImageType(bytes, declared = '') {
        if (bytes?.length >= 4) {
            if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png';
            if (bytes[0] === 0xFF && bytes[1] === 0xD8) return 'image/jpeg';
            if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
            if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
        }
        const type = String(declared || '').trim().toLowerCase();
        if (/png/.test(type)) return 'image/png';
        if (/gif/.test(type)) return 'image/gif';
        if (/webp/.test(type)) return 'image/webp';
        return 'image/jpeg';
    }

    // Front cover first, then "other", then any remaining picture type.
    function pictureRank(type) {
        return type === 3 ? 0 : type === 0 ? 1 : 2;
    }

    function keepBestPicture(result, picture) {
        if (!picture?.blob) return;
        const rank = pictureRank(picture.type);
        if (result._pictureRank === undefined || rank < result._pictureRank) {
            result.picture = picture.blob;
            result._pictureRank = rank;
        }
    }

    function finishParsedTags(result) {
        if (!result) return null;
        delete result._pictureRank;
        return result;
    }

    function firstTextValue(text) {
        return String(text ?? '').split('\0').map(part => part.replace(/﻿/g, '').trim()).find(Boolean) || null;
    }

    function decodeID3Text(bytes) {
        if (!bytes?.length) return null;
        const encoding = bytes[0];
        let body = bytes.subarray(1);
        try {
            if (encoding === 0) return new TextDecoder('latin1').decode(body).replace(/\0+$/, '');
            if (encoding === 3) return new TextDecoder('utf-8').decode(body).replace(/\0+$/, '');
            if (encoding !== 1 && encoding !== 2) return null;
            let littleEndian = encoding === 1;
            if (body[0] === 0xFF && body[1] === 0xFE) { littleEndian = true; body = body.subarray(2); }
            else if (body[0] === 0xFE && body[1] === 0xFF) { littleEndian = false; body = body.subarray(2); }
            body = body.subarray(0, body.length - (body.length & 1));
            return new TextDecoder(littleEndian ? 'utf-16le' : 'utf-16be').decode(body).replace(/﻿/g, '').replace(/\0+$/, '');
        } catch (error) { return null; }
    }

    function removeUnsynchronisation(bytes) {
        const out = new Uint8Array(bytes.length);
        let length = 0;
        for (let i = 0; i < bytes.length; i++) {
            out[length++] = bytes[i];
            if (bytes[i] === 0xFF && bytes[i + 1] === 0x00) i++;
        }
        return out.subarray(0, length);
    }

    function parseID3Picture(data, legacyFormat) {
        if (!data || data.length < 4) return null;
        const encoding = data[0];
        let pos = 1;
        let mime = '';
        if (legacyFormat) {
            mime = new TextDecoder('latin1').decode(data.subarray(1, 4));
            pos = 4;
        } else {
            const end = data.indexOf(0, pos);
            if (end < 0) return null;
            mime = new TextDecoder('latin1').decode(data.subarray(pos, end));
            pos = end + 1;
        }
        const type = data[pos++];
        if (encoding === 1 || encoding === 2) {
            while (pos + 1 < data.length && (data[pos] !== 0 || data[pos + 1] !== 0)) pos += 2;
            pos += 2;
        } else {
            while (pos < data.length && data[pos] !== 0) pos++;
            pos++;
        }
        const image = data.subarray(Math.min(pos, data.length));
        if (!image.length) return null;
        return { type, blob: new Blob([image], { type: sniffImageType(image, mime) }) };
    }

    function splitArtistValues(value) {
        const values = Array.isArray(value) ? value : [value];
        return [...new Set(values.flatMap(item => String(item || '').split(/\0|\s*;\s*/g))
            .map(item => normalizeText(item.replace(/﻿/g, ''))).filter(Boolean))];
    }

    // "A feat. B" / "A (feat. B)" names two artists; the main credit "A" is
    // otherwise kept whole ("&", "," and "/" also occur inside group names).
    // Doujin tags often drop the space ("feat.fwaria") or the dot ("feat X").
    const FEAT_WORD = String.raw`(?:featuring\s+|feat\.\s*|feat\s+|ft\.\s*)`;
    const FEAT_CREDIT = new RegExp(String.raw`^(.+?)\s*[(\[（]?\s*\b${FEAT_WORD}(.+?)\s*[)\]）]?$`, 'i');
    const FEAT_IN_BRACKETS = new RegExp(String.raw`[(\[（]\s*${FEAT_WORD}([^)\]）]+)[)\]）]`, 'i');
    const FEAT_TRAILING = new RegExp(String.raw`(?:^|\s)\b${FEAT_WORD}(.+?)(?=\s+[-–—]\s|\s*[(\[（]|$)`, 'i');
    // Only used to tell whether a title's guests are already in the tags.
    const CREDIT_LIST_SEP = /\s*(?:&|＆|,|，|、|\/|／|;|；)\s*|\s+(?:and|x|×)\s+/i;

    // "高城みよ arr. Emelia": the arranger is not a featured artist.
    function cleanFeatName(name) {
        return normalizeText(String(name || '').replace(/\s+(?:arr\.|prod\.|produced by|remix(?:ed)? by|mixed by)\s.*$/i, ''));
    }

    function splitFeatCredit(value) {
        const text = normalizeText(value);
        if (!text) return [];
        const match = text.match(FEAT_CREDIT);
        return match ? [normalizeText(match[1]), cleanFeatName(match[2])].filter(Boolean) : [text];
    }

    // "Song (feat. B)" / "Song feat. B" credits B on that track.
    function titleFeaturedNames(title) {
        const text = normalizeText(title);
        const match = text.match(FEAT_IN_BRACKETS) || text.match(FEAT_TRAILING);
        const name = match ? cleanFeatName(match[1]) : '';
        return name ? [name] : [];
    }

    // Artist names for one track: tag values with "feat." split, plus guests
    // named in the title unless the tags already list them
    // ("Harpsinger (feat. Reeder & .Retnuh)" tagged Sakuraburst; Reeder; .Retnuh).
    function trackCreditNames(track) {
        const names = new Map();
        const tagNames = splitArtistValues(track?.artists).flatMap(splitFeatCredit);
        for (const name of tagNames) {
            const key = normalizeArtistName(name);
            if (key && !names.has(key)) names.set(key, name);
        }
        // A title guest alone is not a track credit: without the main artist
        // the track would end up credited to the guest only.
        if (!tagNames.length) return [];
        const covered = new Set(tagNames.flatMap(name => [name, ...name.split(CREDIT_LIST_SEP)]).map(normalizeArtistName).filter(Boolean));
        for (const guest of titleFeaturedNames(track?.title)) {
            const key = normalizeArtistName(guest);
            const pieces = guest.split(CREDIT_LIST_SEP).map(normalizeArtistName).filter(Boolean);
            if (!key || covered.has(key) || (pieces.length && pieces.every(piece => covered.has(piece)))) continue;
            if (!names.has(key)) names.set(key, guest);
        }
        return [...names.values()];
    }

    function appendArtistValues(target, value) {
        const known = new Set(target.map(normalizeArtistName));
        for (const name of splitArtistValues(value)) {
            const key = normalizeArtistName(name);
            if (key && !known.has(key)) {
                target.push(name);
                known.add(key);
            }
        }
    }

    function splitTxxx(text) {
        const parts = String(text ?? '').split('\0');
        return [parts[0] || '', parts.slice(1).find(part => part.trim()) || ''];
    }

    // Shared by Vorbis comments, APEv2 and ID3 TXXX frames.
    function applyExtraTag(result, rawKey, rawValue) {
        const key = String(rawKey || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
        const value = normalizeText(rawValue);
        if (!value) return false;
        if (['ALBUMARTIST', 'ALBUM_ARTIST'].includes(key)) { result.albumArtist ||= value; return true; }
        if (['LABEL', 'ORGANIZATION', 'PUBLISHER'].includes(key)) { result.label ||= value; return true; }
        if (['CATALOGNUMBER', 'CATALOG_NUMBER', 'CATALOG', 'LABELNO', 'DISCOGS_CATALOG'].includes(key)) { result.catno ||= value; return true; }
        if (['DISCOGS_RELEASE_ID', 'DISCOGS_RELEASE'].includes(key)) {
            const id = value.match(/\d{3,}/)?.[0];
            if (id) result.discogsReleaseId ||= id;
            return true;
        }
        return false;
    }

    function applyDateText(result, text) {
        if (result.year) return;
        result.year = normalizeReleaseYear(text);
        if (result.year) result.releaseDate = normalizeReleaseDate(text);
    }

    // ID3v2.2, v2.3 and v2.4, including tag/frame unsynchronisation, extended
    // headers, v2.4 data-length indicators and multi-value text frames.
    function parseID3v2(buffer) {
        if (!buffer || buffer.byteLength < 10) return null;
        const bytes = new Uint8Array(buffer);
        if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;
        const version = bytes[3];
        if (version < 2 || version > 4) return null;
        const flags = bytes[5];
        const syncSafe = (source, pos) => ((source[pos] & 0x7F) << 21) | ((source[pos + 1] & 0x7F) << 14) |
            ((source[pos + 2] & 0x7F) << 7) | (source[pos + 3] & 0x7F);
        const be32 = (source, pos) => ((source[pos] << 24) | (source[pos + 1] << 16) | (source[pos + 2] << 8) | source[pos + 3]) >>> 0;
        let tag = bytes.subarray(10, Math.min(10 + syncSafe(bytes, 6), bytes.length));
        if ((flags & 0x80) && version < 4) tag = removeUnsynchronisation(tag);

        let offset = 0;
        if ((flags & 0x40) && version >= 3 && tag.length >= 4) {
            offset = version === 4 ? syncSafe(tag, 0) : be32(tag, 0) + 4;
        }

        const legacy = version === 2;
        const idLength = legacy ? 3 : 4;
        const headerLength = legacy ? 6 : 10;
        const legacyIds = { TT2: 'TIT2', TAL: 'TALB', TP1: 'TPE1', TP2: 'TPE2', TYE: 'TYER', TDA: 'TDAT', PIC: 'APIC', TRK: 'TRCK', TPA: 'TPOS', TPB: 'TPUB', TXX: 'TXXX' };
        const result = { title: null, album: null, artists: [], year: null, releaseDate: null, picture: null, parser: 'id3v2' };
        let dayMonth = null;
        let frames = 0;
        while (offset + headerLength <= tag.length && frames++ < 5000) {
            if (tag[offset] === 0) break;
            const rawId = String.fromCharCode(...tag.subarray(offset, offset + idLength));
            if (!/^[A-Z0-9]+$/.test(rawId)) break;
            const frameSize = legacy ? ((tag[offset + 3] << 16) | (tag[offset + 4] << 8) | tag[offset + 5])
                : version === 4 ? syncSafe(tag, offset + 4) : be32(tag, offset + 4);
            const formatFlags = legacy ? 0 : tag[offset + 9];
            const dataStart = offset + headerLength;
            const dataEnd = dataStart + frameSize;
            if (frameSize <= 0 || dataEnd > tag.length) break;
            offset = dataEnd;

            let data = tag.subarray(dataStart, dataEnd);
            if (version === 3) {
                if (formatFlags & 0xC0) continue;
                if (formatFlags & 0x20) data = data.subarray(1);
            } else if (version === 4) {
                if (formatFlags & 0x0C) continue;
                if (formatFlags & 0x40) data = data.subarray(1);
                if (formatFlags & 0x01) data = data.subarray(4);
                if (formatFlags & 0x02) data = removeUnsynchronisation(data);
            }

            const id = legacy ? (legacyIds[rawId] || rawId) : rawId;
            if (id === 'APIC') keepBestPicture(result, parseID3Picture(data, legacy));
            else if (id === 'TIT2' && !result.title) result.title = firstTextValue(decodeID3Text(data));
            else if (id === 'TALB' && !result.album) result.album = firstTextValue(decodeID3Text(data));
            else if (id === 'TPE1') appendArtistValues(result.artists, decodeID3Text(data));
            else if (id === 'TDRC' || id === 'TDRL' || id === 'TYER' || id === 'TDOR' || id === 'TORY') applyDateText(result, firstTextValue(decodeID3Text(data)));
            else if (id === 'TDAT') dayMonth = firstTextValue(decodeID3Text(data));
            else if (id === 'TPE2' && !result.albumArtist) result.albumArtist = firstTextValue(decodeID3Text(data));
            else if (id === 'TPUB' && !result.label) result.label = firstTextValue(decodeID3Text(data));
            else if (id === 'TRCK' && !result.trackNo) result.trackNo = parseInt(firstTextValue(decodeID3Text(data)), 10) || null;
            else if (id === 'TPOS' && !result.discNo) result.discNo = parseInt(firstTextValue(decodeID3Text(data)), 10) || null;
            else if (id === 'TXXX') applyExtraTag(result, ...splitTxxx(decodeID3Text(data)));
        }
        // ID3v2.3 stores DDMM separately from the year.
        if (result.year && !result.releaseDate && /^\d{4}$/.test(dayMonth || '')) {
            result.releaseDate = normalizeReleaseDate(`${result.year}-${dayMonth.slice(2)}-${dayMonth.slice(0, 2)}`);
        }
        return finishParsedTags(result);
    }

    async function parseMp3Id3v2(file) {
        const header = await readBlob(file.slice(0, 10));
        if (!header || header.byteLength < 10) return null;
        const bytes = new Uint8Array(header);
        if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;
        const size = ((bytes[6] & 0x7F) << 21) | ((bytes[7] & 0x7F) << 14) | ((bytes[8] & 0x7F) << 7) | (bytes[9] & 0x7F);
        const total = Math.min(file.size, 10 + size + ((bytes[5] & 0x10) ? 10 : 0), 64 * 1024 * 1024);
        return parseID3v2(await readBlob(file.slice(0, total)));
    }

    function applyVorbisCommentBlock(result, bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const decoder = new TextDecoder('utf-8');
        let pos = 0;
        const readU32 = () => {
            if (pos + 4 > bytes.length) throw new Error('Invalid Vorbis comment');
            const value = view.getUint32(pos, true);
            pos += 4;
            return value;
        };
        const artist = [];
        const artists = [];
        try {
            const vendorLength = readU32();
            pos += vendorLength;
            const count = Math.min(readU32(), 10000);
            for (let i = 0; i < count; i++) {
                const length = readU32();
                if (pos + length > bytes.length) break;
                const field = decoder.decode(bytes.subarray(pos, pos + length));
                pos += length;
                const equal = field.indexOf('=');
                if (equal < 1) continue;
                const key = field.slice(0, equal).toUpperCase();
                const value = field.slice(equal + 1).trim();
                if (key === 'TITLE' && !result.title) result.title = value;
                else if (key === 'ALBUM' && !result.album) result.album = value;
                else if (key === 'ARTIST') appendArtistValues(artist, value);
                else if (key === 'ARTISTS') appendArtistValues(artists, value);
                else if (key === 'TRACKNUMBER') { if (!result.trackNo) result.trackNo = parseInt(value, 10) || null; }
                else if (key === 'DISCNUMBER') { if (!result.discNo) result.discNo = parseInt(value, 10) || null; }
                else if (applyExtraTag(result, key, value)) { /* album artist, label, catalog number, Discogs id */ }
                else if (['DATE', 'YEAR', 'ORIGINALDATE', 'RELEASEDATE'].includes(key)) applyDateText(result, value);
            }
        } catch (error) { /* keep fields read so far */ }
        // ARTISTS is the clean multi-value form written by taggers such as
        // Picard; ARTIST may be a combined display string like "A feat. B".
        appendArtistValues(result.artists, artists.length ? artists : artist);
    }

    function parseFlacPictureBlock(buffer) {
        try {
            const bytes = new Uint8Array(buffer);
            const view = new DataView(buffer);
            let pos = 0;
            const type = view.getUint32(pos); pos += 4;
            const mimeLength = view.getUint32(pos); pos += 4;
            const mime = new TextDecoder('latin1').decode(bytes.subarray(pos, pos + mimeLength)); pos += mimeLength;
            const descriptionLength = view.getUint32(pos); pos += 4 + descriptionLength;
            pos += 16;
            const length = view.getUint32(pos); pos += 4;
            if (pos + length > bytes.length || !length) return null;
            const image = bytes.subarray(pos, pos + length);
            return { type, blob: new Blob([image], { type: sniffImageType(image, mime) }) };
        } catch (error) { return null; }
    }

    // Walks FLAC metadata blocks with ranged reads, so large embedded covers
    // or long seek tables are no longer limited by a fixed 16 MB head read.
    async function parseFlacFile(file) {
        const head = await readBlob(file.slice(0, 4));
        if (!head || head.byteLength < 4 || new DataView(head).getUint32(0) !== 0x664C6143) return null;
        const result = { title: null, album: null, artists: [], year: null, releaseDate: null, picture: null, parser: 'flac' };
        const MAX_BLOCK = 32 * 1024 * 1024;
        let offset = 4;
        for (let blocks = 0; offset + 4 <= file.size && blocks < 1000; blocks++) {
            const headerBuffer = await readBlob(file.slice(offset, offset + 4));
            if (!headerBuffer || headerBuffer.byteLength < 4) break;
            const header = new Uint8Array(headerBuffer);
            const last = header[0] >> 7;
            const type = header[0] & 0x7F;
            const size = (header[1] << 16) | (header[2] << 8) | header[3];
            const start = offset + 4;
            const end = start + size;
            if (end > file.size) break;
            if ((type === 4 || type === 6) && size <= MAX_BLOCK) {
                const block = await readBlob(file.slice(start, end));
                if (block && type === 4) applyVorbisCommentBlock(result, new Uint8Array(block));
                else if (block) keepBestPicture(result, parseFlacPictureBlock(block));
            }
            offset = end;
            if (last) break;
        }
        return finishParsedTags(result);
    }

    function pictureFromJsMediaTag(picture) {
        if (!picture?.data?.length) return null;
        const bytes = new Uint8Array(picture.data);
        return new Blob([bytes], { type: sniffImageType(bytes, picture.format) });
    }

    // jsmediatags can throw inside its own FileReader callback on truncated or
    // malformed files; that exception escapes and the read never settles. A
    // timeout keeps one bad file from stalling every file selected after it.
    function parseWithJsMediaTags(file, timeoutMs = 10000) {
        if (typeof jsmediatags === 'undefined') return Promise.resolve(null);
        return new Promise(resolve => {
            let settled = false;
            const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
            const timer = setTimeout(() => {
                log('Parser', `jsmediatags did not finish for ${file.name}; using built-in parser results only`);
                finish(null);
            }, timeoutMs);
            try { readWithJsMediaTags(file, finish); }
            catch (error) { finish(null); }
        });
    }

    function readWithJsMediaTags(file, resolve) {
        jsmediatags.read(file, {
            onSuccess: result => resolve({
                title: normalizeText(result.tags?.title),
                album: normalizeText(result.tags?.album),
                artists: splitArtistValues(result.tags?.artist),
                year: normalizeReleaseYear(result.tags?.year),
                releaseDate: normalizeReleaseDate(result.tags?.year),
                picture: pictureFromJsMediaTag(result.tags?.picture),
                albumArtist: normalizeText(result.tags?.TPE2?.data || result.tags?.aART?.data) || null,
                label: normalizeText(result.tags?.TPUB?.data) || null,
                trackNo: parseInt(result.tags?.track, 10) || null,
                parser: 'jsmediatags'
            }),
            onError: () => resolve(null)
        });
    }

    function parseWavInfoList(buffer) {
        if (!buffer || buffer.byteLength < 4) return null;
        const view = new DataView(buffer);
        const bytes = new Uint8Array(buffer);
        const ascii = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
        if (ascii(0, 4) !== 'INFO') return null;
        const result = { title: null, album: null, artists: [], year: null, releaseDate: null, picture: null, parser: 'wav-info' };
        const decoder = new TextDecoder('utf-8');
        let item = 4;
        while (item + 8 <= view.byteLength) {
            const key = ascii(item, 4);
            const length = view.getUint32(item + 4, true);
            if (item + 8 + length > view.byteLength) break;
            const value = decoder.decode(bytes.subarray(item + 8, item + 8 + length)).replace(/\0+$/, '').trim();
            if (key === 'INAM') result.title = value;
            else if (key === 'IPRD') result.album = value;
            else if (key === 'IART') appendArtistValues(result.artists, value);
            else if (key === 'ICRD') applyDateText(result, value);
            else if ((key === 'ITRK' || key === 'IPRT') && !result.trackNo) result.trackNo = parseInt(value, 10) || null;
            item += 8 + length + (length & 1);
        }
        return result;
    }

    async function parseWav(file) {
        const header = await readBlob(file.slice(0, 12));
        if (!header || header.byteLength < 12) return null;
        const headerBytes = new Uint8Array(header);
        const headerView = new DataView(header);
        const ascii = bytes => String.fromCharCode(...bytes);
        if (ascii(headerBytes.subarray(0, 4)) !== 'RIFF' || ascii(headerBytes.subarray(8, 12)) !== 'WAVE') return null;

        const riffEnd = Math.min(file.size, headerView.getUint32(4, true) + 8);
        const MAX_METADATA_CHUNK = 16 * 1024 * 1024;
        let infoTags = null;
        let id3Tags = null;
        let offset = 12;
        let chunkCount = 0;
        while (offset + 8 <= riffEnd && chunkCount++ < 10000) {
            const chunkHeader = await readBlob(file.slice(offset, offset + 8));
            if (!chunkHeader || chunkHeader.byteLength < 8) break;
            const bytes = new Uint8Array(chunkHeader);
            const view = new DataView(chunkHeader);
            const id = ascii(bytes.subarray(0, 4));
            const size = view.getUint32(4, true);
            const dataStart = offset + 8;
            const dataEnd = dataStart + size;
            if (dataEnd > riffEnd || dataEnd < dataStart) break;

            if (size <= MAX_METADATA_CHUNK && (id === 'LIST' || id.toLowerCase() === 'id3 ')) {
                const payload = await readBlob(file.slice(dataStart, dataEnd));
                if (id === 'LIST') infoTags = mergeParsedTags(infoTags, parseWavInfoList(payload));
                else {
                    const id3 = parseID3v2(payload);
                    id3Tags = mergeParsedTags(id3Tags, id3 && { ...id3, parser: 'wav-id3' });
                }
            }
            offset = dataEnd + (size & 1);
        }
        // An ID3 chunk carries an explicit text encoding; RIFF INFO is often in
        // a legacy code page that arrives as "????", so ID3 takes priority.
        return mergeParsedTags(id3Tags, infoTags);
    }

    async function parseApeV2(file) {
        const footerBuffer = await readBlob(file.slice(Math.max(0, file.size - 32)));
        if (!footerBuffer || footerBuffer.byteLength < 32) return null;
        const footer = new Uint8Array(footerBuffer);
        if (new TextDecoder('ascii').decode(footer.subarray(0, 8)) !== 'APETAGEX') return null;
        const footerView = new DataView(footerBuffer);
        const tagSize = footerView.getUint32(12, true);
        const itemCount = Math.min(footerView.getUint32(16, true), 10000);
        if (tagSize < 32 || tagSize > file.size || tagSize > 16 * 1024 * 1024) return null;
        const buffer = await readBlob(file.slice(file.size - tagSize));
        if (!buffer) return null;
        const view = new DataView(buffer);
        const bytes = new Uint8Array(buffer);
        const decoder = new TextDecoder('utf-8');
        const result = { title: null, album: null, artists: [], year: null, releaseDate: null, picture: null, parser: 'apev2' };
        let pos = decoder.decode(bytes.subarray(0, 8)) === 'APETAGEX' ? 32 : 0;
        for (let i = 0; i < itemCount && pos + 8 <= bytes.length - 32; i++) {
            const valueSize = view.getUint32(pos, true);
            const flags = view.getUint32(pos + 4, true);
            pos += 8;
            let keyEnd = pos;
            while (keyEnd < bytes.length && bytes[keyEnd] !== 0) keyEnd++;
            if (keyEnd >= bytes.length || keyEnd + 1 + valueSize > bytes.length) break;
            const key = decoder.decode(bytes.subarray(pos, keyEnd));
            pos = keyEnd + 1;
            const value = bytes.subarray(pos, pos + valueSize);
            pos += valueSize;
            if ((flags & 6) === 0) {
                const raw = decoder.decode(value);
                const text = raw.replace(/\0/g, '').trim();
                if (/^Title$/i.test(key)) result.title = text;
                else if (/^Album$/i.test(key)) result.album = text;
                // Several artists are NUL-separated: the splitter needs the NULs.
                else if (/^Artist(s)?$/i.test(key)) appendArtistValues(result.artists, raw.replace(/^\0+|\0+$/g, ''));
                else if (/^(Year|Date|Original Date|Release Date)$/i.test(key)) applyDateText(result, text);
                else if (/^Track$/i.test(key)) { if (!result.trackNo) result.trackNo = parseInt(text, 10) || null; }
                else if (/^Disc$/i.test(key)) { if (!result.discNo) result.discNo = parseInt(text, 10) || null; }
                else applyExtraTag(result, key, text);
            } else if (/^Cover Art \((Front|Other|Back)\)$/i.test(key)) {
                const zero = value.indexOf(0);
                const image = zero >= 0 ? value.subarray(zero + 1) : value;
                const kind = key.match(/\((\w+)\)/)[1].toLowerCase();
                if (image.length) keepBestPicture(result, { type: kind === 'front' ? 3 : kind === 'other' ? 0 : 4, blob: new Blob([image], { type: sniffImageType(image) }) });
            }
        }
        return finishParsedTags(result);
    }

    function hasParsedTags(tags) {
        return Boolean(tags && (tags.title || tags.album || tags.artists?.length || tags.year || tags.picture));
    }

    // Text decoded with the wrong code page turns into runs of "?" or U+FFFD.
    function looksGarbled(value) {
        const text = Array.isArray(value) ? value.join(' ') : String(value ?? '');
        return /\?{2,}|�/.test(text);
    }

    function firstClean(values) {
        const present = values.filter(value => value !== null && value !== undefined && String(value).trim() !== '');
        return present.find(value => !looksGarbled(value)) || present[0] || null;
    }

    function mergeParsedTags(...sources) {
        const usable = sources.filter(hasParsedTags);
        if (!usable.length) return null;
        // Artists come from the highest-priority source that has any, instead
        // of a union that could mix "A feat. B" with the separate values.
        const artists = [];
        appendArtistValues(artists, firstClean(usable.map(tags => tags.artists?.length ? tags.artists : null)) || []);
        const yearSource = usable.find(tags => normalizeReleaseYear(tags.year));
        return {
            title: firstClean(usable.map(tags => tags.title)),
            album: firstClean(usable.map(tags => tags.album)),
            artists,
            year: yearSource ? normalizeReleaseYear(yearSource.year) : null,
            releaseDate: yearSource?.releaseDate || null,
            albumArtist: firstClean(usable.map(tags => tags.albumArtist)),
            label: firstClean(usable.map(tags => tags.label)),
            catno: firstClean(usable.map(tags => tags.catno)),
            discogsReleaseId: usable.map(tags => tags.discogsReleaseId).find(Boolean) || null,
            trackNo: usable.map(tags => tags.trackNo).find(Boolean) || null,
            discNo: usable.map(tags => tags.discNo).find(Boolean) || null,
            picture: usable.map(tags => tags.picture).find(Boolean) || null,
            parser: [...new Set(usable.map(tags => tags.parser).filter(Boolean))].join('+') || 'built-in'
        };
    }

    function parseID3v1(buffer) {
        if (!buffer || buffer.byteLength < 128) return null;
        const view = new DataView(buffer);
        if (view.getUint8(0) !== 0x54 || view.getUint8(1) !== 0x41 || view.getUint8(2) !== 0x47) return null;
        const decoder = new TextDecoder('latin1');
        return {
            title: decoder.decode(new Uint8Array(buffer, 3, 30)).replace(/\0/g, '').trim(),
            album: decoder.decode(new Uint8Array(buffer, 63, 30)).replace(/\0/g, '').trim(),
            artists: splitArtistValues(decoder.decode(new Uint8Array(buffer, 33, 30)).replace(/\0/g, '').trim()),
            year: normalizeReleaseYear(decoder.decode(new Uint8Array(buffer, 93, 4))),
            releaseDate: null,
            picture: null,
            parser: 'id3v1'
        };
    }

    async function parseTags(file) {
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        let formatTags = null;
        try {
            if (ext === 'flac') formatTags = await parseFlacFile(file);
            else if (ext === 'mp3') formatTags = await parseMp3Id3v2(file);
            else if (ext === 'wav') formatTags = await parseWav(file);
            else if (ext === 'ape') formatTags = await parseApeV2(file);
        } catch (error) {
            log('Parser', `Built-in ${ext.toUpperCase()} parser failed for ${file.name}`, error);
        }

        // jsmediatags reads the file again, so it only runs when the built-in
        // parser left a field empty (and always for M4A, which has no built-in parser).
        const complete = Boolean(formatTags?.title && formatTags.album && formatTags.artists?.length &&
            formatTags.year && formatTags.picture);
        const libraryTags = complete ? null : await parseWithJsMediaTags(file);

        let tailTags = null;
        let merged = mergeParsedTags(formatTags, libraryTags);
        if (ext === 'mp3' && !merged?.year) {
            tailTags = parseID3v1(await readBlob(file.slice(Math.max(0, file.size - 128), file.size)));
            merged = mergeParsedTags(formatTags, libraryTags, tailTags);
        }
        if (merged) return merged;

        return {
            title: stripExt(file.name),
            album: null,
            artists: [],
            year: null,
            picture: null,
            parser: 'filename',
            warning: `${ext.toUpperCase()} 里没有读到支持的标签，改用文件名`
        };
    }

    function isAudio(f) { return /\.(mp3|m4a|flac|wav|ape)$/i.test(f.name); }

    // "05_Untitled Thing", "1.水見", "01 - Title", "1-01 Title", "14-Layered".
    // "3_20_5" and "10Yce - …" have no separator before a non-digit: kept.
    const FILE_TRACK_PREFIX = /^(?:(\d{1,2})[-.])?(\d{1,3})(?:\s*[._)、]\s*|\s+-\s+|\s*-\s*|\s+)(?=\D)(.+)$/;

    function fileNameTitleParts(fileName) {
        const base = normalizeText(stripExt(fileName));
        const match = base.match(FILE_TRACK_PREFIX);
        const title = match ? normalizeText(match[3]) : '';
        return { base, title, trackNo: title ? Number(match[2]) : null, discNo: title && match[1] ? Number(match[1]) : null };
    }

    // Files without a title tag would otherwise keep NetEase's default, the
    // file name with its extension. The leading number is dropped only when
    // every such file in the batch has one, so a lone "2 Become 1.wav" stays.
    function applyFileNameTitles(files, results) {
        const missing = files.map((file, index) => ({ file, tags: results[index] })).filter(item => item.tags && (!normalizeText(item.tags.title) || item.tags.parser === 'filename'));
        if (!missing.length) return 0;
        const parts = missing.map(item => fileNameTitleParts(item.file.name));
        const numbered = missing.length >= 2 && parts.every(part => part.title);
        missing.forEach((item, index) => {
            const part = parts[index];
            item.tags.title = numbered ? part.title : part.base;
            item.tags.titleFromFileName = true;
            if (numbered && !item.tags.trackNo) item.tags.trackNo = part.trackNo;
            if (numbered && part.discNo && !item.tags.discNo) item.tags.discNo = part.discNo;
        });
        return missing.length;
    }

    function normalizeFileName(name) {
        return normalizeText(name).toLocaleLowerCase();
    }

    function fileFingerprint(file) {
        return [normalizeFileName(file?.webkitRelativePath || file?.name), file?.size || 0, file?.lastModified || 0].join('::');
    }

    function rememberTags(file, tags) {
        if (!file || !tags) return null;
        let key = state.fileTagKeys.get(file);
        if (!key) {
            key = `${fileFingerprint(file)}::${++state.tagCacheSequence}`;
            state.fileTagKeys.set(file, key);
        }
        cache.set(key, {
            key,
            fileName: file.name,
            normalizedName: normalizeFileName(file.name),
            normalizedBaseName: normalizeFileName(stripExt(file.name)),
            tags,
            selectedAt: Date.now(),
            seenInTrackList: false
        });
        return key;
    }

    function rawTrackFileName(item) {
        return firstNonEmpty(item?.songMusicVo?.fileName, item?.audio?.fileName, item?.fileName, item?.uploadTask?.file?.name, item?.songName);
    }

    function assignTagsToTracks(components = getJaComponents()) {
        const assignments = new Map();
        const activeKeys = new Set();
        const usedSources = new WeakSet();
        let hasTrackSnapshot = false;
        const fallbackEntries = [...cache.values()].sort((a, b) => a.selectedAt - b.selectedAt);

        for (const component of components) {
            const dataSource = component?.memoizedProps?.dataSource;
            if (!Array.isArray(dataSource) || usedSources.has(dataSource)) continue;
            hasTrackSnapshot = true;
            usedSources.add(dataSource);
            for (const item of dataSource) {
                const task = item?.uploadTask;
                let key = task && state.uploadTaskTagKeys.get(task);
                if (!key && task?.file) key = state.fileTagKeys.get(task.file);
                if (!key) {
                    const name = normalizeFileName(rawTrackFileName(item));
                    const baseName = normalizeFileName(stripExt(name));
                    key = fallbackEntries.find(entry => !activeKeys.has(entry.key) &&
                        (entry.normalizedName === name || entry.normalizedBaseName === baseName))?.key;
                }
                const entry = key && cache.get(key);
                if (!entry) continue;
                if (task && !state.uploadTaskTagKeys.has(task)) state.uploadTaskTagKeys.set(task, key);
                entry.seenInTrackList = true;
                activeKeys.add(key);
                assignments.set(item, entry);
            }
        }

        if (hasTrackSnapshot) {
            const now = Date.now();
            for (const [key, entry] of cache) {
                if (activeKeys.has(key)) continue;
                if (entry.seenInTrackList || now - entry.selectedAt > 60000) cache.delete(key);
            }
        }
        return assignments;
    }

    function activeTags() {
        assignTagsToTracks();
        return [...cache.values()].map(entry => entry.tags);
    }

    // =========================================================
    // React 组件扫描 (完全复用 v33 的可靠代码)
    // =========================================================
    function findReactFiber(el) {
        if (!el) return null;
        const key = Object.keys(el).find(k => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'));
        return key ? liveFiber(el[key]) : null;
    }

    // A DOM node keeps the fiber it was created with, which after updates may
    // be the stale twin (its props and handlers are old). The twin whose root
    // is the committed root is the live one.
    function liveFiber(fiber) {
        if (!fiber?.alternate) return fiber || null;
        let top = fiber;
        for (let depth = 0; top.return && depth < 20000; depth++) top = top.return;
        const root = top.tag === 3 ? top.stateNode : null;
        return root?.current && root.current !== top ? fiber.alternate : fiber;
    }

    // React keeps two fiber trees (the committed one and its alternate). A DOM
    // node can point into either, and the alternate holds stale props: from
    // there the same track table was found twice (16 rows for 8, "duplicates",
    // "1 首还在上传"). Always walk the committed tree from the root.
    function getTopFiber(fiber) {
        while (fiber?.return) fiber = fiber.return;
        if (fiber?.tag === 3 && fiber.stateNode?.current) return fiber.stateNode.current;
        return fiber || null;
    }

    function flattenNativeLanguageTree(tree) {
        const values = [];
        const visit = nodes => {
            for (const node of Array.isArray(nodes) ? nodes : []) {
                if (Array.isArray(node?.children) && node.children.length) visit(node.children);
                else {
                    const value = normalizeText(node?.value ?? node?.label);
                    if (value) values.push(value);
                }
            }
        };
        visit(tree);
        return [...new Set(values)];
    }

    function genreOptionsFromArray(value) {
        if (!Array.isArray(value)) return [];
        const options = value.map(item => {
            const props = item?.props || item;
            const id = Number(props?.id ?? props?.value);
            const name = normalizeText(props?.name ?? props?.label);
            return Number.isFinite(id) && id > 0 && name ? { id, name } : null;
        }).filter(Boolean);
        return [...new Map(options.map(option => [option.id, option])).values()];
    }

    function discoverNativeLanguageOptions() {
        let fiber = findReactFiber(document.getElementById('language'));
        for (let depth = 0; fiber && depth < 20; depth++, fiber = fiber.return) {
            const options = flattenNativeLanguageTree(fiber.memoizedProps?.treeData);
            if (options.length) return options;
        }
        return [];
    }

    function discoverNativeGenreOptions() {
        let fiber = findReactFiber(document.getElementById('songTags'));
        const found = new Map();
        for (let depth = 0; fiber && depth < 24; depth++, fiber = fiber.return) {
            const fromChildren = genreOptionsFromArray(fiber.memoizedProps?.children);
            for (const option of fromChildren) found.set(option.id, option);
            let hook = fiber.memoizedState;
            for (let index = 0; hook && index < 30; index++, hook = hook.next) {
                const fromHook = genreOptionsFromArray(hook.memoizedState);
                for (const option of fromHook) found.set(option.id, option);
            }
        }
        return [...found.values()];
    }

    function updateGenreCatalog(options, source) {
        const normalized = genreOptionsFromArray(options);
        if (!normalized.length) return false;
        const before = JSON.stringify(state.genreOptions);
        state.genreOptions = normalized;
        if (JSON.stringify(state.genreOptions) === before) return false;
        log('Defaults', `Loaded ${state.genreOptions.length} genres from ${source}`);
        renderDefaultSettings();
        return true;
    }

    function refreshNativeOptionCatalogs() {
        const languages = discoverNativeLanguageOptions();
        if (languages.length && JSON.stringify(languages) !== JSON.stringify(state.languageOptions)) {
            state.languageOptions = languages;
            log('Defaults', `Loaded ${languages.length} native languages`);
            renderDefaultSettings();
        }
        updateGenreCatalog(discoverNativeGenreOptions(), 'React options');
    }

    function scheduleNativeOptionCatalogRefresh(delay = 100) {
        clearTimeout(state.catalogRefreshTimer);
        state.catalogRefreshTimer = setTimeout(refreshNativeOptionCatalogs, delay);
    }

    function collectDataSourceComponentsFromFiber(rootFiber) {
        const out = [];
        const seen = new WeakSet();
        const stack = [rootFiber];
        while (stack.length) {
            const fiber = stack.pop();
            if (!fiber || seen.has(fiber)) continue;
            seen.add(fiber);
            const props = fiber.memoizedProps || {};
            if (Array.isArray(props.dataSource) && typeof props.onChange === 'function') {
                out.push(fiber);
            }
            if (fiber.child) stack.push(fiber.child);
            if (fiber.sibling) stack.push(fiber.sibling);
        }
        return out;
    }

    function getAllDiscNodes() {
        return [...getDoc().querySelectorAll(SITE.discNodes)];
    }

    function findDiscRoots() {
        return [
            getDoc().querySelector(SITE.songsRoot),
            ...getAllDiscNodes(),
            ...getDoc().querySelectorAll(SITE.tableWrappers)
        ].filter(Boolean);
    }

    function invalidateComponentCache() {
        state.componentCache.at = 0;
        state.componentCache.value = null;
    }

    // Several features ask for the track tables in the same tick (album name,
    // cover, release year, settings panel). A short-lived cache turns those
    // repeated full Fiber walks into one; DOM mutations invalidate it.
    function getJaComponents() {
        const now = Date.now();
        if (state.componentCache.value && now - state.componentCache.at < 60) return state.componentCache.value;
        const result = perfTime('findTables', collectJaComponents);
        state.componentCache.value = result;
        state.componentCache.at = now;
        return result;
    }

    function collectJaComponents() {
        const result = [];
        const seen = new WeakSet();
        for (const root of findDiscRoots()) {
            const fiber = getTopFiber(findReactFiber(root));
            if (!fiber) continue;
            for (const comp of collectDataSourceComponentsFromFiber(fiber)) {
                if (seen.has(comp) || (comp.alternate && seen.has(comp.alternate))) continue;
                seen.add(comp);
                result.push(comp);
            }
        }
        return result;
    }

    function isAlbumFormInstance(candidate) {
        if (!candidate || typeof candidate.getFieldsValue !== 'function' || typeof candidate.setFieldsValue !== 'function') return false;
        try {
            const values = candidate.getFieldsValue();
            return values && typeof values === 'object' && ['albumName', 'albumType', 'language', 'songTags', 'artistIds']
                .some(key => Object.prototype.hasOwnProperty.call(values, key));
        } catch { return false; }
    }

    function findAlbumFormInstance() {
        const roots = [document.querySelector('#songs'), document.querySelector('#albumType'), document.querySelector('form')].filter(Boolean);
        const seenFibers = new WeakSet();
        const seenCandidates = new WeakSet();
        const inspectCandidate = candidate => {
            if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function') || seenCandidates.has(candidate)) return null;
            seenCandidates.add(candidate);
            if (isAlbumFormInstance(candidate)) return candidate;
            if (candidate.current && isAlbumFormInstance(candidate.current)) return candidate.current;
            return null;
        };
        for (const root of roots) {
            const top = getTopFiber(findReactFiber(root));
            if (!top) continue;
            const stack = [top];
            while (stack.length) {
                const fiber = stack.pop();
                if (!fiber || seenFibers.has(fiber)) continue;
                seenFibers.add(fiber);
                const props = fiber.memoizedProps || {};
                for (const candidate of [props.form, props.formRef, fiber.stateNode]) {
                    const form = inspectCandidate(candidate);
                    if (form) return form;
                }
                let hook = fiber.memoizedState;
                for (let i = 0; hook && i < 60; i++, hook = hook.next) {
                    const form = inspectCandidate(hook.memoizedState);
                    if (form) return form;
                }
                if (fiber.child) stack.push(fiber.child);
                if (fiber.sibling) stack.push(fiber.sibling);
            }
        }
        return null;
    }

    function isTrackFormInstance(candidate) {
        if (!candidate || typeof candidate.getFieldsValue !== 'function' || typeof candidate.setFieldsValue !== 'function') return false;
        try {
            const values = candidate.getFieldsValue();
            return values && typeof values === 'object' &&
                Object.prototype.hasOwnProperty.call(values, 'artistRepVos') &&
                ['songName', 'audio', 'language'].some(key => Object.prototype.hasOwnProperty.call(values, key));
        } catch { return false; }
    }

    function findTrackFormInstance(input) {
        const top = getTopFiber(findReactFiber(input));
        if (!top) return null;
        const seenFibers = new WeakSet();
        const seenCandidates = new WeakSet();
        const inspectCandidate = candidate => {
            if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function') || seenCandidates.has(candidate)) return null;
            seenCandidates.add(candidate);
            if (isTrackFormInstance(candidate)) return candidate;
            if (candidate.current && isTrackFormInstance(candidate.current)) return candidate.current;
            return null;
        };
        const stack = [top];
        while (stack.length) {
            const fiber = stack.pop();
            if (!fiber || seenFibers.has(fiber)) continue;
            seenFibers.add(fiber);
            const props = fiber.memoizedProps || {};
            for (const candidate of [props.form, props.formRef, fiber.stateNode]) {
                const form = inspectCandidate(candidate);
                if (form) return form;
            }
            let hook = fiber.memoizedState;
            for (let i = 0; hook && i < 60; i++, hook = hook.next) {
                const form = inspectCandidate(hook.memoizedState);
                if (form) return form;
            }
            if (fiber.child) stack.push(fiber.child);
            if (fiber.sibling) stack.push(fiber.sibling);
        }
        return null;
    }

    function artistFromSelectValue(item) {
        if (!item || typeof item !== 'object') return null;
        let value = item.value ?? item;
        if (typeof value === 'string') {
            try { value = JSON.parse(value); }
            catch { return null; }
        }
        const artistName = normalizeText(value?.artistName);
        const artistId = value?.artistId === null ? null : Number(value?.artistId);
        if (!artistName || (artistId !== null && (!Number.isFinite(artistId) || artistId <= 0))) return null;
        return { artistId, artistName };
    }

    function normalizeTrackArtistSelectState(input) {
        if (!input || input.id !== 'artistRepVos' || !isVisible(input)) return false;
        const form = findTrackFormInstance(input);
        if (!form) return false;
        let values;
        try { values = form.getFieldsValue(); }
        catch { return false; }
        if (!Array.isArray(values?.artistRepVos) || values.artistRepVos.length === 0) return false;
        let changed = false;
        const normalized = values.artistRepVos.map(item => {
            const artist = artistFromSelectValue(item);
            if (!artist) return item;
            const value = JSON.stringify({ artistId: artist.artistId, artistName: artist.artistName });
            const label = artist.artistName;
            if (item.value === value && item.label === label) return item;
            changed = true;
            return { ...item, label, value };
        });
        if (!changed) return true;
        try {
            form.setFieldsValue({ artistRepVos: normalized });
            log('Artist', 'Normalized track Artist selector values for native toggle behavior');
            return true;
        } catch (error) {
            log('Artist', 'Track Artist selector normalization failed', error);
            return false;
        }
    }

    function applyConfiguredDefaults(force = false) {
        if (!state.defaults) loadDefaults();
        const form = findAlbumFormInstance();
        if (!form) return false;
        let handled = state.defaultFieldsHandled.get(form);
        if (!handled) {
            handled = new Set();
            state.defaultFieldsHandled.set(form, handled);
        }
        let current;
        try { current = form.getFieldsValue(); }
        catch { return false; }
        const patch = {};
        if (state.defaults.albumType && (force || (!handled.has('albumType') && !current.albumType))) patch.albumType = state.defaults.albumType;
        if (state.defaults.language && (force || (!handled.has('language') && (!Array.isArray(current.language) || current.language.length === 0)))) {
            patch.language = [state.defaults.language];
        }
        const genres = configuredGenres();
        if (genres.length && (force || (!handled.has('songTags') && (!Array.isArray(current.songTags) || current.songTags.length === 0)))) patch.songTags = genres;
        handled.add('albumType');
        handled.add('language');
        handled.add('songTags');
        if (!Object.keys(patch).length) return true;
        form.setFieldsValue(patch);
        if (patch.songTags) syncGenreControl(patch.songTags);
        noteActivity(`填了默认值：${[patch.albumType ? '类型' : '', patch.language ? '语种' : '', patch.songTags ? '曲风' : ''].filter(Boolean).join('、')}`);
        log('Defaults', 'Applied through Ant Form state', patch);
        return true;
    }

    function findDateGenerateConfig() {
        const input = document.getElementById('publishTime');
        let fiber = findReactFiber(input);
        for (let depth = 0; fiber && depth < 30; depth++, fiber = fiber.return) {
            const props = fiber.memoizedProps || {};
            if (props.generateConfig && typeof props.generateConfig.getNow === 'function') return props.generateConfig;
            const childProps = fiber.child?.memoizedProps || {};
            if (childProps.generateConfig && typeof childProps.generateConfig.getNow === 'function') return childProps.generateConfig;
        }
        return null;
    }

    function makeReleaseDate(year, month = 0, day = 1) {
        const generateConfig = findDateGenerateConfig();
        if (generateConfig) {
            try {
                let value = generateConfig.getNow();
                value = generateConfig.setYear(value, year);
                value = generateConfig.setMonth(value, month);
                value = generateConfig.setDate(value, day);
                if (typeof generateConfig.setHour === 'function') value = generateConfig.setHour(value, 0);
                if (typeof generateConfig.setMinute === 'function') value = generateConfig.setMinute(value, 0);
                if (typeof generateConfig.setSecond === 'function') value = generateConfig.setSecond(value, 0);
                if (typeof generateConfig.setMillisecond === 'function') value = generateConfig.setMillisecond(value, 0);
                return value;
            } catch (error) { log('Date', 'DatePicker generateConfig failed', error); }
        }
        const webpackRequire = getPageWebpackRequire();
        const modules = webpackRequire?.c ? Object.values(webpackRequire.c) : [];
        for (const module of modules) {
            const exported = module?.exports?.default || module?.exports;
            if (typeof exported === 'function' && typeof exported.isMoment === 'function') {
                try { return exported([year, month, day]).startOf('day'); } catch (error) { /* continue */ }
            }
        }
        return null;
    }

    // Years and embedded covers follow the album-level rule: from the files of
    // the majority album name; without one, half of the files must carry it.
    function albumLevelPool(tagsList, has) {
        const all = tagsList.filter(Boolean);
        const album = majorityTagValue(all.map(tags => tags.album), tagsList.length);
        if (album) return all.filter(tags => normalizeText(tags.album || '') === album);
        const carrying = all.filter(has);
        return carrying.length * 2 >= tagsList.length ? carrying : [];
    }

    function albumLevelYears(tagsList) {
        const pool = albumLevelPool(tagsList, tags => normalizeReleaseYear(tags.year));
        return [...new Set(pool.map(tags => normalizeReleaseYear(tags.year)).filter(Boolean))];
    }

    function albumLevelPicture(tagsList) {
        return albumLevelPool(tagsList, tags => tags.picture).map(tags => tags.picture).find(Boolean) || null;
    }

    function detectedReleaseYears() {
        return albumLevelYears(activeTags());
    }

    function applyReleaseDateFromTags(force = false) {
        if (!state.defaults) loadDefaults();
        if (!state.defaults.autoLocateReleaseDate) return false;
        const years = detectedReleaseYears();
        state.detectedReleaseYear = years.length === 1 ? years[0] : null;
        if (years.length !== 1) {
            if (years.length > 1) log('Date', `Skipped because files contain multiple release years: ${years.join(', ')}`);
            renderDefaultSettings();
            return false;
        }
        const form = findAlbumFormInstance();
        if (!form) return false;
        if (!force && state.releaseDateHandled.has(form)) return true;
        let current;
        try { current = form.getFieldsValue(); } catch { return false; }
        if (current?.publishTime && !force) {
            state.releaseDateHandled.add(form);
            return true;
        }
        // A full date in the tags (TDRC / TYER+TDAT / DATE) is used as is when
        // every file agrees; otherwise the year lands on 1 January.
        const dates = [...new Set(albumLevelPool(activeTags(), tags => normalizeReleaseYear(tags.year)).filter(tags => normalizeReleaseYear(tags.year)).map(tags => tags.releaseDate || ''))];
        const fullDate = dates.length === 1 && dates[0] && dates[0].startsWith(`${years[0]}-`) ? dates[0] : null;
        const [year, month, day] = fullDate ? fullDate.split('-').map(Number) : [years[0], 1, 1];
        const value = makeReleaseDate(year, month - 1, day);
        if (!value) return false;
        try {
            form.setFieldsValue({ publishTime: value });
            state.autoPublishTime = fullDate || `${years[0]}-01-01`;
            state.autoPublishFull = Boolean(fullDate);
            state.releaseDateHandled.add(form);
            noteActivity(`按标签把发行时间定为 ${state.autoPublishTime}${fullDate ? '' : '（只有年份）'}`);
            log('Date', `Release date located at ${state.autoPublishTime}`);
            renderDefaultSettings();
            return true;
        } catch (error) {
            log('Date', 'Release date form update failed', error);
            return false;
        }
    }

    function formatDateValue(value) {
        if (!value) return '';
        try {
            if (typeof value.format === 'function') return value.format('YYYY-MM-DD');
            const date = value instanceof Date ? value : new Date(value);
            if (!Number.isNaN(date.getTime())) {
                return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            }
        } catch (error) { /* fall through */ }
        return String(value);
    }

    function scheduleReleaseDateFromTags(delay = 150) {
        clearTimeout(state.releaseDateTimer);
        state.releaseDateTimer = setTimeout(() => applyReleaseDateFromTags(false), delay);
    }

    function syncGenreControl(genres) {
        const input = document.getElementById('songTags');
        let fiber = findReactFiber(input);
        while (fiber) {
            const props = fiber.memoizedProps || {};
            const placeholder = normalizeText(props.placeholder);
            const isGenreControl = props.maxCount === 3 || placeholder.includes('曲风');
            if (isGenreControl && typeof props.onChange === 'function') {
                try {
                    // This wrapper uses Ant Select's labelInValue contract, then
                    // converts value/label back to id/name for the album form.
                    props.onChange(genres.map(toGenreControlValue));
                    log('Defaults', 'Synchronized genre controlled component');
                    return true;
                } catch (error) {
                    log('Defaults', 'Genre render synchronization failed', error);
                    return false;
                }
            }
            fiber = fiber.return;
        }
        return false;
    }

    function scheduleConfiguredDefaults(delay = 120) {
        clearTimeout(state.defaultsTimer);
        state.defaultsTimer = setTimeout(() => applyConfiguredDefaults(false), delay);
    }

    function canonicalArtistName(artistId) {
        return normalizeText(state.canonicalArtistNames.get(Number(artistId)));
    }

    function getPageWebpackRequire() {
        if (state.webpackRequire) return state.webpackRequire;
        // NetEase's Umi runtime ignores executeModules in jsonp pushes, so this
        // usually yields nothing. Try once instead of pushing a new dummy module
        // into the page's module table on every lookup.
        if (state.webpackRequireTried) return null;
        state.webpackRequireTried = true;
        const jsonp = window.webpackJsonp;
        if (!jsonp || typeof jsonp.push !== 'function') return null;
        const moduleId = `upload-assistant-webpack-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const chunkId = Math.floor(Date.now() % 1000000000 + Math.random() * 100000);
        try {
            jsonp.push([[chunkId], {
                [moduleId](module, exports, webpackRequire) {
                    state.webpackRequire = webpackRequire;
                }
            }, [[moduleId]]]);
        } catch (error) {
            log('Artist', 'Could not access the page Artist API module', error);
        }
        return state.webpackRequire;
    }

    async function requestCanonicalArtistDirect(artistId) {
        const search = findArtistSearchFunction();
        if (!search) throw new Error('Artist search API module is unavailable');
        const payload = await search({ keyword: String(artistId), limit: 40 });
        receiveArtistPayload(SITE.artistSearchUrl, payload);
        return Boolean(canonicalArtistName(artistId));
    }

    // The verified module id is tried first. If a NetEase rebuild renames it,
    // fall back to the module whose source references the Artist search URL.
    function findArtistSearchFunction() {
        if (state.artistSearchFunction) return state.artistSearchFunction;
        const webpackRequire = getPageWebpackRequire();
        if (!webpackRequire) return null;
        try {
            const known = webpackRequire(SITE.artistSearchModuleId);
            if (typeof known?.d === 'function') {
                state.artistSearchSource = SITE.artistSearchModuleId;
                return (state.artistSearchFunction = known.d);
            }
        } catch (error) { /* module id changed */ }
        const factories = webpackRequire.m || {};
        for (const id of Object.keys(factories)) {
            let source = '';
            try { source = Function.prototype.toString.call(factories[id]); } catch (error) { continue; }
            if (!source.includes('artist/search')) continue;
            let exported;
            try { exported = webpackRequire(id); } catch (error) { continue; }
            for (const key of Object.keys(exported || {})) {
                const candidate = exported[key];
                if (typeof candidate !== 'function') continue;
                let body = '';
                try { body = Function.prototype.toString.call(candidate); } catch (error) { continue; }
                if (body.includes('artist/search')) {
                    state.artistSearchSource = `${id}.${key}`;
                    log('Artist', `Artist search API located by scan: ${state.artistSearchSource}`);
                    return (state.artistSearchFunction = candidate);
                }
            }
        }
        return null;
    }

    function collectReactArtistResults(input) {
        const found = new Map();
        const visited = new WeakSet();
        let inspected = 0;

        const inspect = (value, depth = 0) => {
            if (value === null || value === undefined || depth > 7 || inspected > 1200) return;
            if (typeof value === 'string') {
                const parsed = parseArtistOption(value);
                if (parsed && parsed.artistId !== null) found.set(parsed.artistId, parsed);
                return;
            }
            if (typeof value !== 'object' && typeof value !== 'function') return;
            if (visited.has(value)) return;
            visited.add(value);
            inspected++;

            if (!Array.isArray(value)) {
                const artistId = Number(value.artistId);
                const artistName = normalizeText(value.artistName);
                if (Number.isFinite(artistId) && artistId > 0 && artistName) {
                    const artist = makeArtistEntry(artistName, artistId);
                    if (artist) found.set(artistId, artist);
                }
                if (typeof value.value === 'string') inspect(value.value, depth + 1);
            }

            if (Array.isArray(value)) {
                for (const item of value) inspect(item, depth + 1);
                return;
            }

            for (const key of ['data', 'list', 'options', 'children', 'props', 'memoizedState',
                'baseState', 'queue', 'lastRenderedState', 'next']) {
                try { inspect(value[key], depth + 1); } catch (error) {}
            }
        };

        let fiber = findReactFiber(input);
        let depth = 0;
        while (fiber && depth++ < 35) {
            inspect(fiber.memoizedProps);
            inspect(fiber.pendingProps);
            inspect(fiber.memoizedState);
            inspect(fiber.updateQueue);
            if (fiber.alternate) {
                inspect(fiber.alternate.memoizedProps);
                inspect(fiber.alternate.memoizedState);
                inspect(fiber.alternate.updateQueue);
            }
            fiber = fiber.return;
        }
        return [...found.values()];
    }

    function waitForReactArtistResult(input, artistId, timeoutMs = 3000) {
        const expectedId = Number(artistId);
        const startedAt = Date.now();
        return new Promise(resolve => {
            const check = () => {
                const results = collectReactArtistResults(input);
                const match = results.find(artist => artist.artistId === expectedId);
                if (match) {
                    receiveArtistPayload('/api/rep/ugc/artist/search', { data: { list: results } });
                    resolve(true);
                    return;
                }
                if (Date.now() - startedAt >= timeoutMs || !document.contains(input)) {
                    resolve(false);
                    return;
                }
                setTimeout(check, 80);
            };
            check();
        });
    }

    async function requestCanonicalArtistViaReact(keyword) {
        const inputs = [...document.querySelectorAll(ARTIST_INPUT_SELECTOR)].filter(isVisible);
        const input = inputs.find(item => item.id === 'artistRepVos') || inputs.find(item => item.id === 'artistIds');
        if (!input) throw new Error('Artist input is unavailable');
        let fiber = findReactFiber(input);
        const searchHandlers = [];
        while (fiber) {
            const props = fiber.memoizedProps || {};
            if (typeof props.onSearch === 'function' && props.filterOption === false &&
                !searchHandlers.includes(props.onSearch)) {
                searchHandlers.push(props.onSearch);
            }
            fiber = fiber.return;
        }
        if (!searchHandlers.length) throw new Error('React Artist search handler is unavailable');

        // Start with the outer page Select handler. Some Ant Design layers do
        // not return the API promise, so read the resulting React hook state.
        for (const searchHandler of searchHandlers.reverse()) {
            try {
                const result = searchHandler(String(keyword));
                if (result && typeof result.then === 'function') await result;
                if (await waitForReactArtistResult(input, keyword)) return true;
            } catch (error) {
                log('Artist', 'One React Artist search handler failed', error);
            }
        }
        return false;
    }

    function finishCanonicalArtistLookup(found) {
        const active = state.canonicalLookupActive;
        if (!active) return;
        clearTimeout(active.timer);
        state.canonicalLookupActive = null;
        if (!found) {
            state.canonicalLookupFailedAt.set(active.artistId, Date.now());
            log('Artist', `Official name lookup failed for Artist ID ${active.artistId}`);
        } else {
            state.canonicalLookupFailedAt.delete(active.artistId);
            log('Artist', `Official name resolved: ${canonicalArtistName(active.artistId)} (${active.artistId})`);
        }
        processCanonicalArtistQueue();
        if (found) {
            resetPatchPolling(6000);
            tryPatchAllDiscs();
        }
    }

    function processCanonicalArtistQueue() {
        if (state.canonicalLookupActive) return;
        while (state.canonicalLookupQueue.length) {
            const artistId = state.canonicalLookupQueue.shift();
            if (canonicalArtistName(artistId)) continue;
            const active = { artistId, timer: 0 };
            active.timer = setTimeout(() => finishCanonicalArtistLookup(false), 8000);
            state.canonicalLookupActive = active;
            requestCanonicalArtistDirect(artistId).then(found => {
                if (state.canonicalLookupActive === active) finishCanonicalArtistLookup(found);
            }).catch(error => {
                // On the current NetEase build the internal module is not
                // reachable, so the React path is the normal route; only log
                // unexpected failures with a stack trace.
                if (/unavailable/.test(error?.message || '')) log('Artist', `Looking up Artist ID ${artistId} through the React search handler`);
                else log('Artist', `Direct Artist lookup failed for ${artistId}; trying React fallback`, error);
                return requestCanonicalArtistViaReact(artistId).then(found => {
                    if (state.canonicalLookupActive === active) finishCanonicalArtistLookup(found);
                }).catch(fallbackError => {
                    log('Artist', `React Artist lookup failed for ${artistId}`, fallbackError);
                    if (state.canonicalLookupActive === active) finishCanonicalArtistLookup(false);
                });
            });
            return;
        }
    }

    function queueCanonicalArtistLookup(artistId) {
        const id = Number(artistId);
        if (!Number.isFinite(id) || id <= 0 || canonicalArtistName(id)) return;
        if (Date.now() - (state.canonicalLookupFailedAt.get(id) || 0) < 300000) return;
        if (state.canonicalLookupActive?.artistId === id || state.canonicalLookupQueue.includes(id)) return;
        state.canonicalLookupQueue.push(id);
        processCanonicalArtistQueue();
    }

    function matchedTrackArtists(tags) {
        if (!state.defaults?.autoFillTrackArtists) return [];
        const names = trackCreditNames(tags);
        if (!names.length) return [];
        const matched = [];
        for (const name of names) {
            const normalized = normalizeArtistName(name);
            const candidates = poolEntriesNamed(normalized);
            const ids = [...new Set(candidates.map(entry => entry.artistId))];
            // A name marked as shared by several artists is never filled by name alone.
            if (ids.length !== 1 || candidates.some(entry => entry.namesake)) return [];
            const officialName = canonicalArtistName(ids[0]);
            if (!officialName) {
                queueCanonicalArtistLookup(ids[0]);
                return [];
            }
            matched.push({ artistName: officialName, artistId: ids[0] });
        }
        return [...new Map(matched.map(artist => [artist.artistId, artist])).values()];
    }

    // An artist added with NetEase's "无匹配结果，点击直接添加" has no id yet:
    // { artistName, artistId: null }. Those are told apart by name.
    function trackArtistKey(item) {
        const id = item?.artistId;
        return id === null || id === undefined || id === '' ? `new:${normalizeArtistName(item?.artistName)}` : `id:${Number(id)}:${normalizeArtistName(item?.artistName)}`;
    }

    function sameTrackArtists(current, expected) {
        if (!Array.isArray(current) || current.length !== expected.length) return false;
        const currentKeys = current.map(trackArtistKey).sort();
        const expectedKeys = expected.map(trackArtistKey).sort();
        return currentKeys.every((value, index) => value === expectedKeys[index]);
    }

    function sameArtistIds(current, expected) {
        if (!Array.isArray(current) || !Array.isArray(expected) || current.length !== expected.length) return false;
        // Album artists arrive as Ant Select labelInValue items whose value is a
        // JSON string: { value: '{"artistId":1,"artistName":"…"}', label }.
        const readId = item => {
            if (item && typeof item === 'object') {
                if (item.artistId !== undefined && item.artistId !== null) return Number(item.artistId);
                return readId(item.value);
            }
            if (typeof item === 'string' && item.trim().startsWith('{')) {
                try { return Number(JSON.parse(item).artistId); } catch { return NaN; }
            }
            return Number(item);
        };
        const currentIds = current.map(readId).filter(Number.isFinite).sort((a, b) => a - b);
        const expectedIds = expected.map(readId).filter(Number.isFinite).sort((a, b) => a - b);
        return currentIds.length === current.length && expectedIds.length === expected.length &&
            currentIds.every((id, index) => id === expectedIds[index]);
    }

    function albumArtistValues() {
        const form = findAlbumFormInstance();
        if (!form) return [];
        try {
            const values = form.getFieldsValue();
            return Array.isArray(values?.artistIds) ? values.artistIds : [];
        } catch { return []; }
    }

    function canAutoReplaceTrackArtists(current, expected, albumArtists) {
        if (!Array.isArray(current) || current.length === 0) return true;
        if (sameTrackArtists(current, expected)) return false;
        return albumArtists.length > 0 && sameArtistIds(current, albumArtists);
    }

    function updateOneDataSource(ja, tagAssignments) {
        if (!ja) return false;
        const dataSource = ja.memoizedProps.dataSource;
        const onChange = ja.memoizedProps.onChange;
        if (!Array.isArray(dataSource) || typeof onChange !== 'function') return false;

        const newData = dataSource.slice();
        const albumArtists = albumArtistValues();
        let changed = false;
        for (let i = 0; i < newData.length; i++) {
            const item = newData[i];
            const rawName = rawTrackFileName(item);
            const tagEntry = tagAssignments.get(item) || null;
            const tags = tagEntry?.tags || null;
            const uploadDone = item?.uploadTask?.status === 'success';
            // Tags often carry double spaces ("Title  (feat. X)").
            const tagTitle = normalizeText(tags?.title);
            if (tagEntry && !tagEntry.titleHandled) {
                tagEntry.titleHandled = true;
                if (tagTitle && tagTitle !== item.songName) {
                    tagEntry.titleSeed = item.songName;
                    tagEntry.titlePendingUpload = !uploadDone;
                    newData[i] = { ...item, songName: tagTitle };
                    changed = true;
                    log('React', `Modified once: "${rawName}" -> "${tagTitle}"`);
                }
            } else if (tagEntry?.titlePendingUpload && uploadDone) {
                // NetEase's upload-complete callback can rebuild the row from a
                // stale copy. Restore our value once, only if the row reverted
                // to the original seed; any other value is a user edit.
                tagEntry.titlePendingUpload = false;
                if (tagTitle && item.songName === tagEntry.titleSeed) {
                    newData[i] = { ...item, songName: tagTitle };
                    changed = true;
                    log('React', `Restored title after upload completed: "${rawName}" -> "${tagTitle}"`);
                }
            }
            const matchedArtists = matchedTrackArtists(tags);
            const currentItem = newData[i];
            if (tagEntry && !tagEntry.artistHandled && matchedArtists.length) {
                tagEntry.artistHandled = true;
                if (canAutoReplaceTrackArtists(currentItem.artistRepVos, matchedArtists, albumArtists)) {
                    tagEntry.artistPendingUpload = !uploadDone;
                    newData[i] = { ...currentItem, artistRepVos: matchedArtists };
                    changed = true;
                    log('React', `Bound artists once for "${rawName}": ${matchedArtists.map(artist => `${artist.artistName} (${artist.artistId})`).join(', ')}`);
                    noteActivity(count => `按标签给 ${count} 首曲目绑定了艺人`, 'track-artists');
                }
            } else if (tagEntry?.artistPendingUpload && uploadDone && matchedArtists.length) {
                tagEntry.artistPendingUpload = false;
                if (canAutoReplaceTrackArtists(currentItem.artistRepVos, matchedArtists, albumArtists)) {
                    newData[i] = { ...currentItem, artistRepVos: matchedArtists };
                    changed = true;
                    log('React', `Restored artists after upload completed for "${rawName}"`);
                }
            }
            const genreItem = newData[i];
            if (hasBrokenGenres(genreItem.songTags)) {
                newData[i] = { ...genreItem, songTags: configuredGenres() };
                changed = true;
                log('React', `Repaired broken genres for "${rawName}"`);
            }
        }
        // Rows follow the order the files were picked in, not the tag order.
        const order = autoTrackOrder(dataSource, tagAssignments);
        if (order) {
            const reordered = order.map(index => newData[index]);
            newData.splice(0, newData.length, ...reordered);
            changed = true;
            log('React', `Reordered ${reordered.length} track(s) by tag track number`);
            showToast(`已按标签曲序重新排列 ${reordered.length} 首曲目`, 'success');
            noteActivity(`按标签曲序重新排列了 ${reordered.length} 首曲目`);
        }
        if (changed) {
            onChange(newData);
        }
        return changed;
    }

    // Row indices in tag order (disc, then track number), or null when the
    // rows already follow it or the tags cannot decide (a missing or repeated
    // track number).
    function trackOrderIndices(dataSource, assignments) {
        const items = dataSource.map((row, index) => ({ index, tags: assignments.get(row)?.tags || null }));
        if (items.length < 2 || items.some(item => !item.tags?.trackNo)) return null;
        const key = item => (Number(item.tags.discNo) || 1) * 10000 + Number(item.tags.trackNo);
        if (new Set(items.map(key)).size !== items.length) return null;
        const sorted = [...items].sort((a, b) => key(a) - key(b));
        return sorted.every((item, position) => item.index === position) ? null : sorted.map(item => item.index);
    }

    // Once per upload batch, when every row has its tags. Rows that were
    // already placed (and may have been dragged since) must keep their
    // relative order, otherwise the table is left as it is.
    function autoTrackOrder(dataSource, assignments) {
        if (state.defaults && state.defaults.autoTrackOrder === false) return null;
        const entries = dataSource.map(row => assignments.get(row) || null);
        if (!entries.length || entries.some(entry => !entry) || entries.every(entry => entry.orderHandled)) return null;
        const placed = entries.map((entry, index) => (entry.orderHandled ? index : -1)).filter(index => index >= 0);
        entries.forEach(entry => { entry.orderHandled = true; });
        const indices = trackOrderIndices(dataSource, assignments);
        if (!indices) return null;
        const positions = placed.map(index => indices.indexOf(index));
        if (positions.some((value, i) => i > 0 && value < positions[i - 1])) return null;
        return indices;
    }

    function applyTrackOrder(componentIndex) {
        const component = getJaComponents()[Number(componentIndex)];
        const { dataSource, onChange } = component?.memoizedProps || {};
        if (!Array.isArray(dataSource) || typeof onChange !== 'function') return showToast('页面上没有找到这张光盘的曲目表', 'error');
        const indices = trackOrderIndices(dataSource, assignTagsToTracks());
        if (!indices) return showToast('曲目已经按标签曲序排列', 'info');
        onChange(indices.map(index => dataSource[index]));
        showToast(`已按标签曲序重新排列 ${indices.length} 首曲目`, 'success');
    }

    // NetEase copies the album artists, language, genres and album name into
    // each row at upload time, so changing them afterwards leaves the uploaded
    // tracks behind. Rows that still hold the old album value (or nothing)
    // follow the change; a value set on a single track is left alone.
    function readAlbumSnapshot() {
        const form = findAlbumFormInstance();
        if (!form) return null;
        let values;
        try { values = form.getFieldsValue() || {}; } catch { return null; }
        const artists = (Array.isArray(values.artistIds) ? values.artistIds : []).map(item => {
            try { return typeof item?.value === 'string' ? JSON.parse(item.value) : null; } catch { return null; }
        }).filter(artist => artist && artist.artistName);
        return {
            artists,
            artistsKey: artists.map(trackArtistKey).sort().join('|'),
            language: [].concat(values.language || []).filter(Boolean),
            songTags: Array.isArray(values.songTags) ? values.songTags.filter(Boolean) : [],
            albumName: normalizeText(document.getElementById('albumName')?.value ?? values.albumName)
        };
    }

    function listKey(list) {
        return [].concat(list || []).map(item => (item && typeof item === 'object' ? item.id ?? item.value ?? item.name : item)).map(String).sort().join('|');
    }

    function rowArtistsKey(row) {
        return (Array.isArray(row?.artistRepVos) ? row.artistRepVos : []).map(trackArtistKey).sort().join('|');
    }

    // Whether a track may take the album artists: no artist in its tags, every
    // tag artist is one of them, or the track is credited to exactly the
    // files' own album artist. Compilations only take exact matches.
    function albumArtistFitsTrack(tags, albumArtists, ctx) {
        const names = tags ? trackCreditNames(tags) : [];
        if (!names.length) return true;
        const albumNames = new Set(albumArtists.map(artist => normalizeArtistName(artist.artistName)));
        const albumIds = new Set(albumArtists.map(artist => artist.artistId).filter(id => id !== null && id !== undefined).map(Number));
        const known = name => albumNames.has(normalizeArtistName(name)) || albumIds.has(Number(poolArtistFor(name)?.artistId));
        if (names.every(known)) return true;
        if (ctx.various) return false;
        const fileAlbumArtist = normalizeArtistName(tags.albumArtist || ctx.artist || '');
        return Boolean(fileAlbumArtist) && names.length === 1 && normalizeArtistName(names[0]) === fileAlbumArtist;
    }

    function syncAlbumFieldsToRows() {
        if (state.defaults && state.defaults.syncAlbumFields === false) return false;
        const snap = readAlbumSnapshot();
        if (!snap) return false;
        const prev = state.albumSnapshot;
        state.albumSnapshot = snap;
        if (!prev) return false;
        const changes = {
            artists: snap.artists.length > 0 && prev.artistsKey !== snap.artistsKey,
            language: snap.language.length > 0 && listKey(prev.language) !== listKey(snap.language),
            songTags: snap.songTags.length > 0 && listKey(prev.songTags) !== listKey(snap.songTags),
            albumName: Boolean(snap.albumName) && prev.albumName !== snap.albumName
        };
        if (!Object.values(changes).some(Boolean)) return false;
        const components = getJaComponents();
        const assignments = assignTagsToTracks(components);
        let ctx = null;
        const context = () => {
            if (!ctx) { const album = discogsAlbumContext(); ctx = { artist: album.artist, various: isVariousContext(album) }; }
            return ctx;
        };
        const counts = { artists: 0, language: 0, songTags: 0 };
        for (const component of components) {
            const { dataSource, onChange } = component.memoizedProps || {};
            if (!Array.isArray(dataSource) || typeof onChange !== 'function') continue;
            let changed = false;
            const next = dataSource.map(row => {
                let out = row;
                if (changes.artists) {
                    const key = rowArtistsKey(row);
                    if ((!key || key === prev.artistsKey) && albumArtistFitsTrack(assignments.get(row)?.tags, snap.artists, context())) {
                        out = { ...out, artistRepVos: snap.artists.map(artist => ({ artistName: artist.artistName, artistId: artist.artistId ?? null })) };
                        counts.artists++;
                    }
                }
                if (changes.language) {
                    const key = listKey(row.language);
                    if (!key || key === listKey(prev.language)) { out = { ...out, language: [...snap.language] }; counts.language++; }
                }
                if (changes.songTags) {
                    const key = listKey(row.songTags);
                    if (!key || key === listKey(prev.songTags)) { out = { ...out, songTags: [...snap.songTags] }; counts.songTags++; }
                }
                if (changes.albumName) {
                    const name = normalizeText(row.albumName);
                    if (!name || name === prev.albumName) out = { ...out, albumName: snap.albumName };
                }
                if (out !== row) changed = true;
                return out;
            });
            if (changed) onChange(next);
        }
        const parts = [counts.artists && `艺人 ${counts.artists} 首`, counts.language && `语种 ${counts.language} 首`, counts.songTags && `曲风 ${counts.songTags} 首`].filter(Boolean);
        if (parts.length) {
            log('Sync', `Album fields copied to tracks: ${parts.join(', ')}`);
            showToast(`已把专辑的改动同步到曲目：${parts.join('，')}`, 'success', 4000);
            noteActivity(`把专辑的改动同步到曲目：${parts.join('，')}`);
        }
        return parts.length > 0;
    }

    function tryPatchAllDiscs() {
        if (cache.size === 0) return false;
        const comps = getJaComponents();
        const tagAssignments = assignTagsToTracks(comps);
        let changed = false;
        for (const comp of comps) {
            if (updateOneDataSource(comp, tagAssignments)) changed = true;
        }
        return changed;
    }

    // =========================================================
    // 自适应轮询：动态 disc 支持
    // =========================================================
    function startPatchPolling(durationMs = 15000) {
        const endTime = Date.now() + durationMs;
        if (state.patchPollingTimer) {
            state.patchPollingUntil = Math.max(state.patchPollingUntil, endTime);
            return;
        }
        state.patchPollingUntil = endTime;
        const poll = () => {
            if (Date.now() > state.patchPollingUntil) {
                clearInterval(state.patchPollingTimer);
                state.patchPollingTimer = 0;
                log('Polling', 'Patch polling ended');
                return;
            }
            const changed = tryPatchAllDiscs();
            if (changed) {
                // 成功修改，延长窗口（再给15秒）
                state.patchPollingUntil = Math.max(state.patchPollingUntil, Date.now() + 15000);
                log('Polling', 'Patch applied, extending window');
            }
        };
        state.patchPollingTimer = setInterval(poll, 400);
        poll(); // 立即执行
        log('Polling', `Started patch polling (${durationMs/1000}s)`);
    }

    function resetPatchPolling(durationMs = 15000) {
        if (state.patchPollingTimer) {
            clearInterval(state.patchPollingTimer);
            state.patchPollingTimer = 0;
        }
        startPatchPolling(durationMs);
    }

    // =========================================================
    // 文件选择处理
    // =========================================================
    async function handleFileSelect(input) {
        const files = [...(input.files || [])].filter(isAudio);
        if (files.length === 0) return;
        const batchKey = files.map(file => [file.name, file.size, file.lastModified].join('::')).join('||');
        if (state.fileBatchKeys.get(input) === batchKey) return;
        state.fileBatchKeys.set(input, batchKey);
        state.lastFileSelectAt = Date.now();

        // Parse a few files at a time; results are stored in selection order.
        const results = new Array(files.length);
        let next = 0;
        const worker = async () => {
            while (next < files.length) {
                const index = next++;
                try {
                    results[index] = await parseTags(files[index]);
                    // Durations let the Discogs lookup compare track lists.
                    if (results[index]) results[index].duration = await probeAudioDuration(files[index]);
                }
                catch (error) { log('Parser', `${files[index].name} failed`, error); results[index] = null; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker));
        applyFileNameTitles(files, results);
        files.forEach((f, index) => {
            const tags = results[index];
            if (!tags) return;
            rememberTags(f, tags);
            log('Parser', `${f.name} → title:${tags.title} album:${tags.album} artists:${(tags.artists || []).join('; ') || '-'} year:${tags.year || '-'}${tags.releaseDate ? ` date:${tags.releaseDate}` : ''} cover:${tags.picture ? tags.picture.type : 'no'} parser:${tags.parser || 'native'}`);
            if (tags.warning) console.warn(`[NCM-ID3][Parser] ${f.name}: ${tags.warning}`);
        });
        invalidateComponentCache();

        safeRun('Album', fillAlbumNameIfNeeded);
        safeRun('Date', applyReleaseDateFromTags, false);
        safeRun('Ref', fillSourceIfNeededFromClipboard);
        safeRun('Cover', uploadCoverIfPossible);
        renderDefaultSettings();
        scheduleDiscogsLookup('files', 800);

        // 启动自适应轮询，确保后续添加的 disc 也能被修补
        resetPatchPolling(20000);
        scheduleReleaseDateFromTags(300);
    }

    // 全局捕获，保证动态 input 生效（同时覆盖静态和动态创建的 file input）
    if (!UA_SHELL) document.addEventListener('change', (e) => {
        // The script loads in every NetEase frame; a file picked on another page
        // (e.g. the audio upload on a song edit page) is none of our business.
        if (!state.initialized) return;
        const inp = e.target;
        if (inp instanceof HTMLInputElement && inp.type === 'file' && inp.files?.length) {
            handleFileSelect(inp);
        }
    }, true);

    // =========================================================
    // 专辑名自动填充
    // =========================================================
    function getAlbumNameInput() {
        return queryFirst(SITE.albumNameInputs);
    }

    const ALBUM_DISC_SUFFIX = /\s*(?:[-–—]\s*)?(?:[[(（]\s*(?:disc|disk|cd)\s*0*\d{1,2}\s*[\])）]|\b(?:disc|disk|cd)\s*0*\d{1,2})\s*$/i;

    function stripAlbumDiscSuffix(name) {
        return normalizeText(String(name || '').replace(ALBUM_DISC_SUFFIX, ''));
    }

    // Leftovers from how a file was ripped or stored, not part of the title:
    // a catalogue number "[OTMN021]", a format note "[24bit]", "(Disc 1)".
    function albumNameSuggestion(name) {
        const original = normalizeText(name);
        const text = normalizeText(original
            .replace(/^\s*[[{【]\s*[A-Z]{2,8}[- ]?\d{2,6}[A-Z]?\s*[\]}】]\s*/i, '')
            .replace(/\s*[[{【]\s*[A-Z]{2,8}[- ]?\d{2,6}[A-Z]?\s*[\]}】]\s*$/i, '')
            .replace(/\s*[[({【][^\])}】]*(?:\d{2}\s?bit|\d{2,3}(?:\.\d)?\s?khz|\bflac\b|\bmp3\b|\bwav\b|\baac\b|\balac\b|\bweb\b|cd-?rip|hi-?res|lossless|\b320\b|kbps)[^\])}】]*[\])}】]/gi, ' ')
            .replace(ALBUM_DISC_SUFFIX, ''));
        return text && text !== original ? text : '';
    }

    function fillAlbumNameIfNeeded() {
        const input = getAlbumNameInput();
        if (!(input instanceof HTMLInputElement)) return false;
        if (state.albumNameHandled.has(input)) return false;
        const albums = [];
        const allTags = activeTags();
        for (const tags of allTags) if (tags?.album) albums.push(normalizeText(tags.album));
        // Only when at least half of the files carry an album name.
        if (albums.filter(Boolean).length * 2 < allTags.length) return false;
        let uniq = [...new Set(albums.filter(Boolean))];
        if (uniq.length > 1) {
            // Discs of one album tagged "X (Disc 1)" / "X (Disc 2)", or the same
            // name in different letter case: use the most common spelling.
            const forms = albums.filter(Boolean).map(stripAlbumDiscSuffix);
            if (new Set(forms.map(form => form.toLocaleLowerCase())).size !== 1) return false;
            const counts = new Map();
            for (const form of forms) counts.set(form, (counts.get(form) || 0) + 1);
            uniq = [[...counts].sort((a, b) => b[1] - a[1])[0][0]];
        }
        if (uniq.length !== 1) return false;
        state.albumNameHandled.add(input);
        if (normalizeText(input.value)) return false;
        setNativeValue(input, uniq[0]);
        log('Album', `Auto filled album name: "${uniq[0]}"`);
        return true;
    }

    // =========================================================
    // 参考链接
    // =========================================================
    function getSourceInput() {
        return queryFirst(SITE.sourceInputs);
    }

    function extractReferenceUrls(text) {
        const out = [];
        if (!text) return out;
        const urls = text.match(/https?:\/\/[^\s<>"]+/gi) || [];
        for (const raw of urls) {
            const url = raw.replace(/[),.;]+$/g, '');
            if (/discogs\.com/i.test(url) || /bandcamp\.com/i.test(url) || /(rateyourmusic\.com|rym\.com)/i.test(url) || /musicbrainz\.org\/(?:release|release-group)\//i.test(url) || /music\.apple\.com\/.+\/album\//i.test(url)
                || /deezer\.com\/(?:[a-z]{2}\/)?album\//i.test(url) || /(?:vocadb\.net|touhoudb\.com|utaitedb\.net)\/(?:Al|Album\/Details)\//i.test(url)) out.push(url);
        }
        return out;
    }

    function normalizeReferenceUrl(url) {
        return String(url || '').replace(/[),.;]+$/g, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
    }

    function seenSourceUrls(input) {
        let seen = state.sourceClipboardSeen.get(input);
        if (!seen) {
            seen = new Set(extractReferenceUrls(input.value).map(normalizeReferenceUrl));
            state.sourceClipboardSeen.set(input, seen);
        }
        return seen;
    }

    async function fillSourceIfNeededFromClipboard() {
        if (!state.defaults) loadDefaults();
        if (state.defaults.autoAppendClipboardSources === false) return false;
        const input = getSourceInput();
        if (!input) return false;
        const seen = seenSourceUrls(input);
        for (const url of extractReferenceUrls(input.value)) seen.add(normalizeReferenceUrl(url));
        // The Clipboard API rejects reads from an unfocused document; skip
        // instead of producing a stream of NotAllowedError rejections.
        if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
        let text = '';
        try { text = await navigator.clipboard.readText(); } catch (e) { return false; }
        if (!text) return false;
        const urls = [];
        const offers = [];
        const claimedElsewhere = claimedLinkKeys();
        const others = liveOtherTabs().length;
        for (const url of extractReferenceUrls(text)) {
            const key = normalizeReferenceUrl(url);
            if (!key || seen.has(key) || claimedElsewhere.has(key)) continue;
            seen.add(key);
            // A copied link goes in on its own only when its address names this
            // album, or when it names nothing and no other upload page is open.
            // Otherwise it is offered next to 资料来源 for one click.
            const fits = linkFitsAlbum(url);
            if (fits === true || (fits === null && !others)) urls.push(url); else offers.push(url);
        }
        if (offers.length) {
            state.clipboardOffer = { urls: offers, at: Date.now() };
            try { renderInlineHints(); } catch (error) { /* ignore */ }
        }
        if (urls.length) {
            appendSourceUrls(input, urls);
            noteActivity(`从剪贴板加入资料来源：${urls.length} 个链接`);
            return true;
        }
        return false;
    }

    function appendSourceUrls(input, urls) {
        const separator = input.value && !input.value.endsWith('\n') ? '\n' : '';
        setNativeValue(input, `${input.value}${separator}${urls.join('\n')}`);
        claimLinks(urls);
        log('Ref', `Appended ${urls.length} new reference link(s)`);
        if (urls.some(url => parseDiscogsRef(url) || parseBandcampRef(url))) scheduleDiscogsLookup('source', 300);
    }

    // Links already used by another open upload page are not offered again.
    const CLAIMS_KEY = 'upload-assistant.claimed-links.v1';

    function readClaims() {
        try { return JSON.parse(localStorage.getItem(CLAIMS_KEY) || '[]').filter(item => item && Date.now() - item.at < 6 * 3600 * 1000); }
        catch (error) { return []; }
    }

    function claimLinks(urls) {
        const keys = new Set(urls.map(normalizeReferenceUrl).filter(Boolean));
        if (!keys.size) return;
        const list = readClaims().filter(item => !keys.has(item.key));
        for (const key of keys) list.push({ key, tab: state.tabId, at: Date.now() });
        try { localStorage.setItem(CLAIMS_KEY, JSON.stringify(list.slice(-200))); } catch (error) { /* ignore */ }
    }

    function claimedLinkKeys() {
        const live = new Set(liveOtherTabs().map(tab => tab.id));
        return new Set(readClaims().filter(item => item.tab !== state.tabId && live.has(item.tab)).map(item => item.key));
    }

    function linkSlugText(url) {
        const value = String(url || '');
        const patterns = [
            /discogs\.com\/(?:[a-z]{2}\/)?(?:release|master)\/\d+-([^/?#]+)/i,
            /bandcamp\.com\/album\/([^/?#]+)/i,
            /music\.apple\.com\/[a-z]{2}\/album\/([^/?#]+)\/\d+/i,
            /rateyourmusic\.com\/release\/[^/]+\/[^/]+\/([^/?#]+)/i
        ];
        for (const pattern of patterns) {
            const match = value.match(pattern);
            if (match) { try { return decodeURIComponent(match[1]); } catch (error) { return match[1]; } }
        }
        return '';
    }

    // true: the address names this album; false: it names something else;
    // null: cannot tell (no slug, or nothing known about this album yet).
    function linkFitsAlbum(url) {
        const slug = normalizeForMatch(linkSlugText(url).replace(/[-_+]+/g, ' '));
        if (slug.length < 3) return null;
        let ctx = {};
        try { ctx = discogsAlbumContext(); } catch (error) { ctx = {}; }
        const names = [getAlbumNameInput()?.value, ctx.album].map(value => normalizeForMatch(value || '')).filter(value => value.length >= 3);
        if (!names.length) return null;
        return names.some(name => slug.includes(name) || name.includes(slug));
    }

    if (!UA_SHELL) document.addEventListener('paste', event => {
        const input = event.target;
        if (!(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) || input !== getSourceInput()) return;
        const seen = seenSourceUrls(input);
        const pasted = extractReferenceUrls(event.clipboardData?.getData('text') || '');
        for (const url of pasted) seen.add(normalizeReferenceUrl(url));
        if (pasted.length) claimLinks(pasted);
    }, true);

    // =========================================================
    // 前导空格清理
    // =========================================================
    function shouldTrimInput(el) {
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
        if (!state.defaults) loadDefaults();
        if (!state.defaults.trimLeadingWhitespace) return false;
        const type = (el.type || '').toLowerCase();
        return type !== 'file' && type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit';
    }

    function trimLeadingSpacesOnValue(el) {
        if (!shouldTrimInput(el)) return;
        const v = el.value, nv = v.replace(/^[\s\u3000]+/g, '');
        if (nv !== v) setNativeValue(el, nv);
    }

    if (!UA_SHELL) document.addEventListener('paste', (e) => {
        const el = e.target;
        if (!shouldTrimInput(el)) return;
        const txt = e.clipboardData?.getData('text');
        if (typeof txt !== 'string') return;
        const cleaned = txt.replace(/^[\s\u3000]+/g, '');
        if (cleaned === txt) return;
        e.preventDefault();
        if (typeof el.selectionStart === 'number' && typeof el.setRangeText === 'function') {
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? el.value.length;
            el.setRangeText(cleaned, start, end, 'end');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        } else setNativeValue(el, cleaned);
    }, true);

    if (!UA_SHELL) document.addEventListener('input', (e) => {
        if (shouldTrimInput(e.target) && /^[\s\u3000]+/.test(e.target.value)) trimLeadingSpacesOnValue(e.target);
    }, true);

    // =========================================================
    // 封面自动上传
    // =========================================================
    function getCoverInput() {
        return queryFirst(SITE.coverInputs);
    }

    function coverFileName(type) {
        if (type === 'image/png') return 'cover.png';
        if (type === 'image/webp') return 'cover.webp';
        if (type === 'image/gif') return 'cover.gif';
        return 'cover.jpg';
    }

    function getCoverBlobFromCache() {
        return albumLevelPicture(activeTags());
    }

    function getVisibleModal() {
        return [...document.querySelectorAll('.ant-modal')].find(isVisible) || null;
    }

    function clickConfirmOnce(modal) {
        const btn = modal.querySelector('.ant-modal-footer .ant-btn-primary, .ant-btn-primary');
        if (!btn || btn.disabled || btn.dataset.uaaConfirmed === '1') return false;
        btn.dataset.uaaConfirmed = '1';
        btn.click();
        log('Cover', 'Crop modal auto confirmed');
        return true;
    }

    // NetEase's crop box uploads the cropped picture again after 确定 and stays
    // open until that upload ends, without showing progress. More clicks only
    // start more uploads of the same picture, so they are held back while the
    // box says what it is waiting for. Cleared when the box closes or NetEase
    // shows an error (the box then accepts 确定 again).
    function installCropGuard() {
        if (state.cropGuardInstalled || typeof document === 'undefined') return;
        state.cropGuardInstalled = true;
        document.addEventListener('click', event => {
            const btn = event.target?.closest?.('.ant-modal-footer .ant-btn-primary');
            const modal = btn?.closest('.ant-modal');
            if (!modal || !modal.querySelector('.cropper-container')) return;
            if (modal.dataset.uaaCropBusy === '1') {
                event.preventDefault();
                event.stopImmediatePropagation();
                showToast('正在上传裁剪后的封面，请稍等，不用再点“确定”', 'info', 2500);
                return;
            }
            markCropBusy(modal);
        }, true);
    }

    function markCropBusy(modal) {
        modal.dataset.uaaCropBusy = '1';
        const started = Date.now();
        const note = document.createElement('span');
        note.className = 'ua-crop-busy';
        note.style.cssText = 'margin-right:12px;font-size:12px;color:#888;vertical-align:middle';
        modal.querySelector('.ant-modal-footer')?.prepend(note);
        let timer = null;
        const clear = () => { clearInterval(timer); delete modal.dataset.uaaCropBusy; note.remove(); };
        const tick = () => {
            if (!modal.isConnected || !isVisible(modal)) return clear();
            if ([...document.querySelectorAll('.ant-message-error, .ant-message-warning')].some(isVisible)) return clear();
            const seconds = Math.round((Date.now() - started) / 1000);
            if (seconds > 120) return clear();
            note.textContent = seconds < 15 ? `正在上传裁剪后的封面… ${seconds} 秒` : `网易云图片服务器较慢，已等 ${seconds} 秒，请别重复点“确定”`;
        };
        timer = setInterval(tick, 500);
        tick();
    }

    // The cover button shows NetEase's own percentage: 0-20 % reading the file,
    // 20-22 % getting an upload token, 22-100 % sending it in chunks.
    function watchCoverProgress(input) {
        const root = input?.parentElement;
        if (!root) return;
        let last = '';
        let since = Date.now();
        let seen = false;
        let warned = false;
        const started = Date.now();
        const timer = setInterval(() => {
            const text = normalizeText(root.querySelector('button')?.textContent || '');
            const match = text.match(/^(\d{1,3})%$/);
            if (!match) {
                if (seen || Date.now() - started > 20000) clearInterval(timer);
                return;
            }
            seen = true;
            if (text !== last) { last = text; since = Date.now(); return; }
            if (warned || Date.now() - since < 15000) return;
            warned = true;
            const percent = Number(match[1]);
            showToast(percent === 22
                ? `封面停在 22%：在等网易云图片服务器收第一块数据，一般会自己恢复${state.defaults?.uploadTimeout !== false ? '（卡住会自动重试）' : ''}。1 分钟还不动，可以再点一次这张封面。`
                : `封面上传停在 ${percent}% 超过 15 秒了，网易云服务器较慢，请稍等`, 'info', 10000);
        }, 1000);
        setTimeout(() => clearInterval(timer), 180000);
    }

    function cropModalVisible() {
        return [...document.querySelectorAll('.ant-modal')].some(modal => isVisible(modal) && modal.querySelector('.cropper-container'));
    }

    // The crop box's 确定 encodes the crop without naming a format, which is
    // PNG. While the box is open that encoding is JPEG instead (setting).
    function installCropJpeg() {
        if (state.cropJpegInstalled || typeof HTMLCanvasElement === 'undefined') return;
        state.cropJpegInstalled = true;
        const original = HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
            let jpeg = false;
            try { jpeg = type === undefined && typeof callback === 'function' && state.defaults?.cropJpeg !== false && cropModalVisible(); } catch (error) { jpeg = false; }
            if (!jpeg) return original.call(this, callback, type, quality);
            return original.call(this, blob => {
                state.lastCropBlob = blob ? { type: blob.type, size: blob.size, time: Date.now() } : null;
                callback(blob);
            }, 'image/jpeg', 0.92);
        };
    }

    // NetEase's upload library retries a failed chunk (up to 10 times, on the
    // next server), but its fetch helper sets no timeout and only listens for
    // load / error, so a chunk that hangs never fails and never retries. Chunk
    // requests get a timeout of max(15 s, size at 64 KB/s), reported as an error.
    function isNosChunkUrl(url) {
        return /[?&]offset=\d+/.test(url) && /[?&]version=1\.0(?:&|$)/.test(url);
    }

    function noteUploadTimeout() {
        const stats = state.uploadStats ||= { chunks: 0, timeouts: 0 };
        stats.timeouts++;
        noteActivity(count => `上传卡住，让网易云换服务器重试了 ${count} 次`, 'upload-retry');
        if (Date.now() - (state.uploadTimeoutToastAt || 0) < 30000) return;
        state.uploadTimeoutToastAt = Date.now();
        try { showToast('网易云上传有一块数据卡住了，已让它自己换服务器重试', 'info', 5000); } catch (error) { /* ignore */ }
    }

    // ---- NetEase's progress bars. Its upload library sets a row's number only
    // from the offset in each chunk's reply (22 % + 78 % × offset / size), and a
    // finished row keeps the last number it got: rows have been seen reading
    // "上传成功" with the bar at 22 %. Not reproduced on demand (normal uploads,
    // several at once, timed-out chunks, resumed uploads, 25 MB WAV, 24 MB FLAC
    // were all fine), so the bar is kept honest from what we can see: the token
    // reply names each object (file name and size are in its request) and each
    // chunk reply says how far the object is. A row that lags behind, or a
    // finished row under 100 %, gets the real number through its task's own
    // "uploading" event. Display only: the upload itself stays NetEase's.
    const uploadObjects = new Map();
    const NOS_TOKEN_API = /\/api\/(?:backend\/)?nos\/token\/(?:whale)?alloc(?:\?|$)/;

    function nosObjectKey(url) {
        try {
            const parsed = new URL(url, location.href);
            // bucket/objectKey: in the path, or as a parameter on the proxy route.
            const path = parsed.searchParams.get('objectkey') || decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
            const parts = path.split('/');
            return parts.length >= 2 ? parts.slice(1).join('/') : '';
        } catch (error) { return ''; }
    }

    // A resumed upload asks for no token: its size is in the key of the record
    // NetEase's library keeps in localStorage (nos_file_hash_v2_<md5>_<size>_<bucket>).
    function resumedUploadObject(objectKey) {
        try {
            for (const key of Object.keys(localStorage)) {
                const match = key.match(/^nos_file_hash_v2_[0-9a-f]+_(\d+)_/i);
                if (!match) continue;
                const record = JSON.parse(localStorage.getItem(key) || 'null');
                if (record?.objectKey === objectKey) return { name: '', size: Number(match[1]) };
            }
        } catch (error) { /* ignore */ }
        return null;
    }

    function noteUploadToken(url, text) {
        try {
            const params = new URL(url, location.href).searchParams;
            const raw = JSON.parse(text || 'null');
            const data = raw?.data || raw?.result || {};
            if (!data.objectKey) return;
            uploadObjects.set(String(data.objectKey), { name: params.get('filename') || '', size: Number(params.get('fileSize')) || 0, done: 0, chunks: 0, at: Date.now(), replies: [] });
        } catch (error) { /* ignore */ }
    }

    function noteUploadChunk(url, bodySize, status, text) {
        if (status < 200 || status >= 300) return;
        const objectKey = nosObjectKey(url);
        if (!objectKey) return;
        let entry = uploadObjects.get(objectKey);
        if (!entry) {
            const resumed = resumedUploadObject(objectKey);
            if (!resumed) return;
            entry = { ...resumed, done: 0, chunks: 0, at: Date.now(), replies: [] };
            uploadObjects.set(objectKey, entry);
        }
        let params;
        try { params = new URL(url, location.href).searchParams; } catch (error) { return; }
        const sent = (Number(params.get('offset')) || 0) + (Number(bodySize) || 0);
        let reply;
        try { reply = JSON.parse(text || 'null')?.offset; } catch (error) { reply = undefined; }
        // A reply behind what was sent is the case to learn from: kept (the last few) for the log.
        if (!(Number(reply) >= sent)) entry.replies = [...entry.replies, { sent, reply: reply === undefined ? 'missing' : reply }].slice(-5);
        entry.done = Math.max(entry.done, Number(reply) > 0 ? Number(reply) : sent);
        entry.chunks++;
        if (params.get('complete') === 'true') entry.complete = true;
        scheduleTrackProgressSync();
    }

    function scheduleTrackProgressSync() {
        if (state.trackProgressTimer) return;
        state.trackProgressTimer = setTimeout(() => {
            state.trackProgressTimer = 0;
            try { syncTrackProgress(); } catch (error) { log('Upload', 'Progress sync failed', error); }
        }, 400);
        // NetEase marks a row finished a moment after the last chunk's reply.
        setTimeout(() => { try { syncTrackProgress(); } catch (error) { /* ignore */ } }, 2000);
        setTimeout(() => { try { syncTrackProgress(); } catch (error) { /* ignore */ } }, 6000);
    }

    function uploadObjectForTask(task, tasks = [task]) {
        const file = task?.file;
        if (!file) return null;
        if (tasks.some(other => other !== task && other.file?.size === file.size && other.file?.name === file.name)) return null;
        const entries = [...uploadObjects.values()].filter(entry => entry.size === file.size);
        const named = entries.filter(entry => entry.name === file.name);
        const unnamed = entries.filter(entry => !entry.name);
        if (named.length === 1 && !unnamed.length) return named[0];
        if (!named.length && unnamed.length === 1 && !tasks.some(other => other !== task && other.file?.size === file.size)) return unnamed[0];
        return null;
    }

    function syncTrackProgress(tasks = null) {
        const list = tasks || [...new Set(getJaComponents().flatMap(component => (component?.memoizedProps?.dataSource || []).map(item => item?.uploadTask)).filter(task => task && typeof task === 'object'))];
        let fixed = 0;
        for (const task of list) {
            const shown = Number(task.percent) || 0;
            let target = 0;
            if (task.status === 'success') target = 100;
            else if (task.status === 'uploading') {
                const entry = uploadObjectForTask(task, list);
                if (entry?.size > 0 && entry.done > 0) target = Math.min(99, Math.floor(22 + 78 * Math.min(1, entry.done / entry.size)));
            }
            if (!(target > shown + 1 || (target === 100 && shown < 100))) continue;
            if (target === 100) {
                const entry = uploadObjectForTask(task, list);
                // NetEase's own last chunk reply always brings a normal upload to 100 %
                // before it is marked finished, so a finished row under 100 % is the case.
                log('Upload', `"${task.file?.name || ''}" finished but its bar did not reach 100% (showed ${shown}%); set to 100%`, entry ? { size: entry.size, chunks: entry.chunks, repliesBehind: entry.replies } : 'no chunks seen');
                noteActivity(count => `网易云有 ${count} 首传完了，进度条却停在半路，已改成 100%`, 'upload-progress');
                fixed++;
            }
            task.percent = target;
            try { task.ee?.emit?.('uploading', target); } catch (error) { /* display only */ }
        }
        return fixed;
    }

    function installUploadTimeout() {
        if (state.uploadTimeoutInstalled || typeof XMLHttpRequest === 'undefined') return;
        state.uploadTimeoutInstalled = true;
        const proto = XMLHttpRequest.prototype;
        const open = proto.open;
        const send = proto.send;
        proto.open = function (method, url, ...rest) {
            try {
                const post = String(method || '').toUpperCase() === 'POST';
                this.__uaUrl = String(url || '');
                this.__uaUpload = post && isNosChunkUrl(this.__uaUrl);
                this.__uaToken = post && NOS_TOKEN_API.test(this.__uaUrl);
            } catch (error) { this.__uaUpload = false; this.__uaToken = false; }
            return open.call(this, method, url, ...rest);
        };
        proto.send = function (body) {
            try {
                // Progress bookkeeping (see syncTrackProgress): reads replies only.
                if (this.__uaToken) this.addEventListener('load', () => noteUploadToken(this.__uaUrl, this.responseText));
                if (this.__uaUpload) {
                    const bytes = Number(body?.size || body?.byteLength || 0);
                    this.addEventListener('load', () => { try { noteUploadChunk(this.__uaUrl, bytes, this.status, this.responseText); } catch (error) { /* ignore */ } });
                }
            } catch (error) { /* never get in the way of NetEase's request */ }
            try {
                if (this.__uaUpload && state.defaults?.uploadTimeout !== false && !this.timeout) {
                    const stats = state.uploadStats ||= { chunks: 0, timeouts: 0 };
                    stats.chunks++;
                    const bytes = Number(body?.size || body?.byteLength || 0);
                    const test = state.uploadTimeoutTest;
                    this.timeout = test?.count > 0 ? (test.count--, test.ms) : Math.max(15000, Math.round(bytes / 64));
                    // NetEase's small fetch helper only listens for load and error,
                    // so a timeout is passed on as an error (its retry then runs).
                    this.addEventListener('timeout', () => {
                        noteUploadTimeout();
                        try { this.dispatchEvent(new ProgressEvent('error')); } catch (error) { /* ignore */ }
                    }, { once: true });
                }
            } catch (error) { /* never get in the way of NetEase's request */ }
            return send.call(this, body);
        };
    }

    function watchCropModal() {
        const started = Date.now();
        const tryConfirm = () => {
            const modal = getVisibleModal();
            if (!modal) return false;
            const cropper = modal.querySelector('.cropper-container');
            const cropImage = modal.querySelector('.cropper-canvas img, .cropper-view-box img');
            const btn = modal.querySelector('.ant-modal-footer .ant-btn-primary, .ant-btn-primary');
            if (!btn) return false;
            if (!cropper || !cropImage?.complete || !cropImage.naturalWidth) return false;
            return clickConfirmOnce(modal);
        };
        const obs = new MutationObserver(() => { if (tryConfirm()) obs.disconnect(); });
        obs.observe(document.body, { childList: true, subtree: true });
        let retries = 0;
        // The box opens only after NetEase has the original picture, which can
        // take a while on a slow upload (or after a retried chunk).
        const timer = setInterval(() => {
            if (tryConfirm() || Date.now() - started > 180000) { clearInterval(timer); obs.disconnect(); }
            if (++retries >= 600) { clearInterval(timer); obs.disconnect(); }
        }, 300);
    }

    async function imageSize(blob) {
        try {
            const bitmap = await createImageBitmap(blob);
            const size = { width: bitmap.width, height: bitmap.height };
            bitmap.close?.();
            return size;
        } catch { return null; }
    }

    // NetEase's cover control takes JPG/PNG only; WebP/GIF/BMP covers are
    // redrawn as JPEG instead of being skipped.
    async function convertImageToJpeg(blob) {
        try {
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0);
            bitmap.close?.();
            return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
        } catch { return null; }
    }

    function isSquareImage(size) {
        return Boolean(size) && Math.abs(size.width - size.height) / Math.max(size.width, size.height) <= 0.02;
    }

    // Covers below 500×500 are enlarged (NetEase's hard floor is 320×320) and
    // non-square ones are padded to a square (blurred copy or edge colour
    // behind them) so nothing is cropped away. Output is always JPEG.
    const COVER_TARGET = 500;
    const COVER_MAX = 4000;

    function coverEdgeColor(bitmap) {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0, 32, 32);
        const data = context.getImageData(0, 0, 32, 32).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
            if (x > 1 && x < 30 && y > 1 && y < 30) continue;
            const i = (y * 32 + x) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
        return `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`;
    }

    async function normalizeCoverImage(blob, { upscale = state.defaults?.coverUpscale !== false, pad = state.defaults?.coverPad || 'blur', maxSide = Number(state.defaults?.coverMaxSide ?? 1400) } = {}) {
        const bitmap = await createImageBitmap(blob);
        const width = bitmap.width;
        const height = bitmap.height;
        const square = isSquareImage({ width, height });
        const changed = [];
        let canvasWidth = width;
        let canvasHeight = height;
        let draw;
        if (square || pad === 'none') {
            // Enlarge so the short side reaches 500 (you crop a non-square one);
            // shrink to the size limit so NetEase's upload and crop stay quick.
            let scale = upscale && Math.min(width, height) < COVER_TARGET ? COVER_TARGET / Math.min(width, height) : 1;
            if (maxSide && Math.max(width, height) * scale > maxSide) {
                scale = maxSide / Math.max(width, height);
                changed.push(`缩小到 ${Math.round(width * scale)}×${Math.round(height * scale)}（上传更快）`);
            } else if (scale > 1) changed.push(`放大到 ${Math.round(width * scale)}×${Math.round(height * scale)}`);
            canvasWidth = Math.round(width * scale);
            canvasHeight = Math.round(height * scale);
            draw = context => context.drawImage(bitmap, 0, 0, canvasWidth, canvasHeight);
        } else {
            const side = Math.min(maxSide || COVER_MAX, COVER_MAX, Math.max(width, height, upscale ? COVER_TARGET : 0));
            const fit = side / Math.max(width, height);
            const drawWidth = Math.round(width * fit);
            const drawHeight = Math.round(height * fit);
            canvasWidth = side;
            canvasHeight = side;
            changed.push(`补成 ${side}×${side}（${pad === 'edge' ? '边缘颜色' : '模糊背景'}）`);
            draw = context => {
                if (pad === 'edge') {
                    context.fillStyle = coverEdgeColor(bitmap);
                    context.fillRect(0, 0, side, side);
                } else {
                    const cover = Math.max(side / width, side / height);
                    context.filter = `blur(${Math.round(side / 22)}px)`;
                    context.drawImage(bitmap, (side - width * cover) / 2, (side - height * cover) / 2, width * cover, height * cover);
                    context.filter = 'none';
                    context.fillStyle = 'rgba(0,0,0,.18)';
                    context.fillRect(0, 0, side, side);
                }
                context.drawImage(bitmap, Math.round((side - drawWidth) / 2), Math.round((side - drawHeight) / 2), drawWidth, drawHeight);
            };
        }
        // A big file (often a PNG) is re-encoded even at the same size,
        // unless you chose the original size.
        if (!changed.length && ['image/jpeg', 'image/png'].includes(blob.type) && (blob.size <= COVER_REENCODE_BYTES || !maxSide)) {
            bitmap.close?.();
            return { blob, width, height, changed };
        }
        if (!changed.length) changed.push(`重新压缩为 JPEG（原文件 ${(blob.size / 1048576).toFixed(1)} MB）`);
        const canvas = document.createElement('canvas');
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        const context = canvas.getContext('2d');
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvasWidth, canvasHeight);
        draw(context);
        bitmap.close?.();
        const out = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
        if (!out) throw new Error('封面处理失败');
        return { blob: out, width: canvasWidth, height: canvasHeight, changed };
    }

    function uploadCoverBlob(blob, size, source) {
        const coverInput = getCoverInput();
        if (!coverInput) throw new Error('页面上没有找到专辑图片上传框');
        const type = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const file = new File([blob], coverFileName(type), { type });
        const dt = new DataTransfer();
        dt.items.add(file);
        coverInput.files = dt.files;
        coverInput.dispatchEvent(new Event('change', { bubbles: true }));
        installCropGuard();
        watchCoverProgress(coverInput);
        state.coverInfo = size ? { ...size, source } : null;
        // A square cover needs no choice in the crop box: confirm it for you.
        if (!size || isSquareImage(size)) watchCropModal();
    }

    // ---- Cover pool: every cover we know of, with its size.
    const coverSizes = new Map();
    const coverObjectUrls = new WeakMap();

    function coverThumbUrl(entry) {
        if (entry.url) return entry.url;
        if (!coverObjectUrls.has(entry.blob)) coverObjectUrls.set(entry.blob, URL.createObjectURL(entry.blob));
        return coverObjectUrls.get(entry.blob);
    }

    function coverSizeOf(entry) {
        if (entry.width && entry.height) return { width: entry.width, height: entry.height };
        const key = entry.url || entry.blob;
        if (coverSizes.has(key)) return coverSizes.get(key);
        coverSizes.set(key, null);
        const done = size => { coverSizes.set(key, size); try { renderDiscogsPanel(); renderInlineHints(); } catch (error) { /* ignore */ } };
        if (entry.blob) imageSize(entry.blob).then(done);
        else {
            const image = new Image();
            image.referrerPolicy = 'no-referrer';
            image.onload = () => done({ width: image.naturalWidth, height: image.naturalHeight });
            image.onerror = () => done(null);
            image.src = entry.url;
        }
        return null;
    }

    function coverCandidates() {
        const list = [];
        const seen = new Set();
        const push = entry => { const key = entry.url || entry.key; if (!seen.has(key)) { seen.add(key); list.push(entry); } };
        const embedded = getCoverBlobFromCache();
        if (embedded) push({ key: 'embedded', source: '音频内嵌', blob: embedded });
        if (state.folderCover) push({ key: 'folder', source: '文件夹', blob: state.folderCover });
        const d = state.discogs;
        const selected = d.candidates.find(candidate => candidate.id === d.selectedId);
        const sameAlbum = new Set((computeMergeGroup()?.members || []).map(member => member.id));
        for (const candidate of [selected, ...d.candidates].filter(Boolean)) {
            if (list.length >= 8) break;
            const release = d.releases.get(candidate.id);
            if (!release) continue;
            if (candidate !== selected && !sameAlbum.has(candidate.id) && !(candidate.strong || (candidate.score || 0) >= 45)) continue;
            if (release.source === 'bandcamp') {
                if (release.bandcamp?.image) push({ key: `bc:${candidate.id}`, source: 'Bandcamp', url: release.bandcamp.image });
            } else if ((release.source || 'discogs') === 'discogs') {
                const image = (release.images || []).find(item => item.type === 'primary') || (release.images || [])[0];
                if (image?.uri) push({ key: `dc:${candidate.id}`, source: 'Discogs', url: image.uri, width: image.width, height: image.height });
            }
            for (const extra of release.covers || []) push(extra);
        }
        return list;
    }

    function bestCoverCandidate() {
        let best = null;
        let bestScore = -1;
        for (const entry of coverCandidates()) {
            const size = coverSizeOf(entry);
            if (!size) continue;
            const score = Math.min(size.width, size.height) * (isSquareImage(size) ? 1 : 0.8);
            if (score > bestScore) { best = { entry, size }; bestScore = score; }
        }
        return best;
    }

    async function fetchCoverBlob(entry) {
        if (entry.blob) return entry.blob;
        if (/(?:^|\.)(?:bcbits|bandcamp)\.com\//i.test(entry.url.replace(/^https?:\/\//, ''))) {
            const response = await bandcampRequest(entry.url, { binary: true });
            if (!response.base64) throw new Error('封面下载失败');
            return new Blob([Uint8Array.from(atob(response.base64), char => char.charCodeAt(0))], { type: /^image\//i.test(response.type) ? response.type : 'image/jpeg' });
        }
        // Deezer and VocaDB images go through the cross-origin channel too; the
        // real type is kept so a WebP cover is converted, not uploaded as is.
        if (/^https:\/\/(?:[a-z0-9-]+\.)*(?:dzcdn\.net|vocadb\.net|touhoudb\.com|utaitedb\.net)\//i.test(entry.url)) {
            const response = await crossFetch(entry.url, { binary: true });
            if (!response.base64 || response.status >= 400) throw new Error('封面下载失败');
            return new Blob([Uint8Array.from(atob(response.base64), char => char.charCodeAt(0))], { type: /^image\//i.test(response.type) ? response.type : 'image/jpeg' });
        }
        let response;
        try { response = await fetch(entry.url, { credentials: 'omit', referrerPolicy: 'no-referrer' }); }
        catch (error) { throw new Error(`${entry.source} 的图片不允许脚本直接下载，可以打开链接另存后手动上传`); }
        if (!response.ok) throw new Error(`封面下载失败（HTTP ${response.status}）`);
        return response.blob();
    }

    async function useCoverCandidate(key) {
        const entry = key === 'best' ? bestCoverCandidate()?.entry : coverCandidates().find(item => item.key === key || item.url === key);
        if (!entry) return showToast('没有可用的封面', 'info');
        try {
            const blob = await fetchCoverBlob(entry);
            const result = await normalizeCoverImage(blob);
            uploadCoverBlob(result.blob, { width: result.width, height: result.height }, entry.source);
            showToast(`已使用${entry.source}封面${result.changed.length ? `，${result.changed.join('，')}` : ''}`, 'success', 5000);
            if (!isSquareImage({ width: result.width, height: result.height })) showToast('这张封面不是正方形，请在裁剪框里选好范围再确认', 'info', 7000);
            setTimeout(() => { renderDiscogsPanel(); renderInlineHints(); }, 1500);
        } catch (error) {
            showToast(error.message || String(error));
        }
    }

    function coverPoolMarkup() {
        const entries = coverCandidates();
        if (!entries.length) return '';
        const current = coverPreviewSize();
        const tiles = entries.map(entry => {
            const size = coverSizeOf(entry);
            const small = size && Math.min(size.width, size.height) < COVER_TARGET;
            const label = size ? (isSquareImage(size) ? `${size.width}²` : `${size.width}×${size.height}`) : '…';
            return `<button class="ua-cover" type="button" data-action="use-cover" data-key="${escapeArtistHtml(entry.key)}" data-small="${Boolean(small)}" title="${escapeArtistHtml(`${entry.source}${size ? ` · ${size.width}×${size.height}` : ''}\n点击使用${small && state.defaults?.coverUpscale !== false ? '（会放大到 500×500）' : ''}${size && !isSquareImage(size) && state.defaults?.coverPad !== 'none' ? '（会补成正方形）' : ''}`)}">
                <img src="${escapeArtistHtml(coverThumbUrl(entry))}" alt="" loading="lazy" referrerpolicy="no-referrer"><span>${escapeArtistHtml(entry.source)}</span><b>${label}</b></button>`;
        }).join('');
        const currentText = current ? `页面当前 ${current.width}×${current.height}${state.coverInfo?.source ? `（${state.coverInfo.source}）` : ''}` : '页面还没有封面';
        return `<div class="ua-sect">封面<span>${escapeArtistHtml(currentText)}</span></div><div class="ua-covers">${tiles}</div>
            <div class="ua-muted ua-cover-note">点一张使用。${state.defaults?.coverUpscale !== false ? '小于 500×500 会放大' : '小于 500×500 不放大'}${Number(state.defaults?.coverMaxSide ?? 1400) ? `，大于 ${Number(state.defaults?.coverMaxSide ?? 1400)} 会缩小` : ''}，不是正方形的${state.defaults?.coverPad === 'none' ? '要自己裁剪' : '会补成正方形'}（设置里可改）。</div>`;
    }

    async function uploadCoverIfPossible() {
        const coverInput = getCoverInput();
        if (!coverInput) return false;
        const form = findAlbumFormInstance();
        if (state.coverHandledInputs.has(coverInput) || (form && state.coverHandledForms.has(form))) return false;
        if (coverInput.files?.length) {
            state.coverHandledInputs.add(coverInput);
            if (form) state.coverHandledForms.add(form);
            return false;
        }
        try {
            const image = form?.getFieldsValue()?.img;
            if (image?.nosKey) {
                state.coverHandledInputs.add(coverInput);
                if (form) state.coverHandledForms.add(form);
                return false;
            }
        } catch (error) { log('Cover', 'Could not inspect current cover form value', error); }
        const embeddedCover = getCoverBlobFromCache();
        const coverBlob = embeddedCover || state.folderCover;
        if (!coverBlob) return false;
        // Mark first: this runs again on every page change while we wait.
        state.coverHandledInputs.add(coverInput);
        if (form) state.coverHandledForms.add(form);
        let blob = coverBlob;
        if (!['image/jpeg', 'image/png'].includes(blob.type)) {
            blob = await convertImageToJpeg(coverBlob);
            if (!blob) {
                log('Cover', `Embedded ${coverBlob.type} cover could not be converted`);
                showToast('内嵌封面不是 JPG/PNG，也没能转换，请手动选择封面');
                return false;
            }
            log('Cover', `Converted embedded ${coverBlob.type} cover to JPEG`);
        }
        const original = await imageSize(blob);
        let result = { blob, width: original?.width, height: original?.height, changed: [] };
        try { result = await normalizeCoverImage(blob); } catch (error) { log('Cover', 'Cover normalising failed, using the original', error); }
        const size = result.width ? { width: result.width, height: result.height } : original;
        uploadCoverBlob(result.blob, size, embeddedCover ? '音频内嵌' : '文件夹');
        log('Cover', `Cover uploaded${size ? ` (${size.width}×${size.height})` : ''}${result.changed.length ? `: ${result.changed.join(', ')}` : ''}`);
        noteActivity(`上传了${embeddedCover ? '音频内嵌' : '文件夹里'}的封面${size ? `（${size.width}×${size.height}）` : ''}${result.changed.length ? `：${result.changed.join('，')}` : ''}`);
        if (result.changed.length && original) showToast(`内嵌封面 ${original.width}×${original.height}：${result.changed.join('，')}`, 'success', 5000);
        // A square cover is confirmed automatically; otherwise the crop box
        // would silently keep the middle, so the choice is left to you.
        if (size && !isSquareImage(size)) showToast(`内嵌封面是 ${size.width}×${size.height}，不是正方形，请在裁剪框里选好范围再确认`, 'info', 7000);
        return true;
    }


    // =========================================================
    // Discogs 资料查询：搜索 → 按曲目数/时长/标题打分 → 面板核对 → 填入空白字段
    // 只在高可信度时自动填入，且只填空白字段；你手动改过的值不会被覆盖。
    // =========================================================
    const DISCOGS_SETTINGS_KEY = 'upload-assistant.discogs.v1';
    const DISCOGS_API = 'https://api.discogs.com';

    function loadDiscogsSettings() {
        try {
            const raw = JSON.parse(localStorage.getItem(DISCOGS_SETTINGS_KEY) || '{}');
            state.discogs.token = String(raw.token || '').trim();
            state.discogs.autoSearch = raw.autoSearch !== false;
            state.discogs.autoFill = raw.autoFill !== false;
            state.discogs.bandcamp = raw.bandcamp !== false;
            state.discogs.musicbrainz = raw.musicbrainz !== false;
            state.discogs.apple = raw.apple !== false;
            state.discogs.deezer = raw.deezer !== false;
            state.discogs.vocadb = raw.vocadb !== false;
            state.discogs.autoCompareTracks = raw.autoCompareTracks !== false;
            state.discogs.strictNames = raw.strictNames === true;
            state.discogs.view = raw.view === 'sources' ? 'sources' : 'merged';
        } catch (error) { log('Discogs', 'Settings read failed', error); }
    }

    function persistDiscogsSettings() {
        try {
            localStorage.setItem(DISCOGS_SETTINGS_KEY, JSON.stringify({
                token: state.discogs.token, autoSearch: state.discogs.autoSearch, autoFill: state.discogs.autoFill, bandcamp: state.discogs.bandcamp,
                musicbrainz: state.discogs.musicbrainz, apple: state.discogs.apple, deezer: state.discogs.deezer, vocadb: state.discogs.vocadb, autoCompareTracks: state.discogs.autoCompareTracks, strictNames: state.discogs.strictNames, view: state.discogs.view
            }));
        } catch (error) { log('Discogs', 'Settings save failed', error); }
    }

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // Requests are serialized and spaced: Discogs allows 25/min without a
    // token and 60/min with one (per IP). The token goes in the query string
    // so the request stays a simple CORS request without a preflight.
    // Every open upload page shares one quota per service (one Discogs token =
    // one account limit). Web Locks serialise the pages; the request times
    // live in localStorage so all pages see them.
    function crossTabRateKey(name) { return `upload-assistant.rate.${name}`; }

    function readRateRecord(name) {
        try {
            const raw = JSON.parse(localStorage.getItem(crossTabRateKey(name)) || '{}');
            return { times: Array.isArray(raw.times) ? raw.times.filter(Number.isFinite) : [], cool: Number(raw.cool) || 0 };
        } catch (error) { return { times: [], cool: 0 }; }
    }

    function crossTabCooldown(name, ms) {
        const record = readRateRecord(name);
        record.cool = Math.max(record.cool, Date.now() + ms);
        try { localStorage.setItem(crossTabRateKey(name), JSON.stringify(record)); } catch (error) { /* ignore */ }
    }

    // The lock is held only to book the next free time slot; the wait happens
    // outside it, so a page whose timers the browser slows down (background
    // tab) cannot hold up the other pages.
    async function crossTabSlot(name, { perMinute, spacing }) {
        const reserve = () => {
            const now = Date.now();
            const record = readRateRecord(name);
            const times = record.times.filter(time => time > now - 60000 && time < now + 600000).sort((a, b) => a - b);
            let at = Math.max(now, record.cool, times.length ? times[times.length - 1] + spacing : 0);
            const inWindow = times.filter(time => time > at - 60000);
            if (inWindow.length >= perMinute) at = Math.max(at, inWindow[inWindow.length - perMinute] + 60000 + 50);
            times.push(at);
            try { localStorage.setItem(crossTabRateKey(name), JSON.stringify({ times: times.slice(-(perMinute + 10)), cool: record.cool })); } catch (error) { /* ignore */ }
            return at;
        };
        const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
        const at = locks?.request ? await locks.request(`upload-assistant-rate-${name}`, reserve) : reserve();
        const wait = at - Date.now();
        if (wait > 2500) noteRateWait(name, at);
        if (wait > 0) await sleep(wait);
    }

    // A long queue for one service means other upload pages are searching
    // too: shown under the 资料 status line while it lasts; a wait of 15 s or
    // more also warns once that many pages at a time slow every lookup down.
    const RATE_LABELS = { discogs: 'Discogs', musicbrainz: 'MusicBrainz', apple: 'Apple Music', bandcamp: 'Bandcamp', deezer: 'Deezer', 'vocadb-vocadb': 'VocaDB', 'vocadb-touhoudb': 'TouhouDB', 'vocadb-utaitedb': 'UtaiteDB', netease: '网易云', 'netease-search': '网易云搜索' };
    function noteRateWait(name, at) {
        state.rateWaits = { ...(state.rateWaits || {}), [name]: at };
        const rerender = () => { try { renderDiscogsPanel(); } catch (error) { /* ignore */ } };
        rerender();
        setTimeout(rerender, Math.max(0, at - Date.now()) + 200);
        if (at - Date.now() >= 15000 && !state.rateWarned) {
            state.rateWarned = true;
            try { showToast(`${RATE_LABELS[name] || name} 要排队约 ${Math.ceil((at - Date.now()) / 1000)} 秒：额度所有上传页共用，同时查询最好不超过 3 页`, 'info', 8000); } catch (error) { /* ignore */ }
        }
    }

    function rateWaitNote() {
        const now = Date.now();
        const waits = Object.entries(state.rateWaits || {}).filter(([, at]) => at > now + 1000);
        if (!waits.length) return '';
        let others = 0;
        try { others = liveOtherTabs().length; } catch (error) { others = 0; }
        return `${waits.map(([name, at]) => `${RATE_LABELS[name] || name} 排队约 ${Math.ceil((at - now) / 1000)} 秒`).join('、')}：请求额度所有上传页共用${others ? `，另外还开着 ${others} 个上传页` : ''}`;
    }

    function discogsRequest(path) {
        const run = async () => {
            if (!state.discogs.token) {
                state.discogs.needsToken = true;
                throw new Error('Discogs 从 2026 年 12 月 1 日起要求个人 token，请先在“资料”里填写');
            }
            await crossTabSlot('discogs', { perMinute: 50, spacing: 350 });
            state.discogs.lastRequestAt = Date.now();
            const url = new URL(DISCOGS_API + path);
            url.searchParams.set('token', state.discogs.token);
            const response = await fetch(url.toString(), { credentials: 'omit' });
            if (response.status === 429) {
                crossTabCooldown('discogs', 60000);
                throw new Error('Discogs 额度暂时用完了（所有上传页共用一个 token 的额度），请等一分钟再试');
            }
            if (response.status === 401) {
                state.discogs.needsToken = true;
                throw new Error('Discogs token 无效或已失效，请在“资料”里重新填写');
            }
            if (response.status === 404) throw new Error('Discogs 上找不到这个条目');
            if (!response.ok) throw new Error(`Discogs 返回 HTTP ${response.status}`);
            return response.json();
        };
        return run();
    }

    function parseDiscogsRef(text) {
        const value = String(text || '').trim();
        const url = value.match(/discogs\.com\/(?:[a-z]{2}\/)?(?:[^/\s]+\/)?(release|master)\/(\d+)/i);
        if (url) return { type: url[1].toLowerCase(), id: url[2] };
        const bare = value.match(/^\[?([rm])?(\d{3,})\]?$/i);
        if (bare) return { type: bare[1]?.toLowerCase() === 'm' ? 'master' : 'release', id: bare[2] };
        return null;
    }

    function cleanDiscogsName(name) {
        // Discogs disambiguates duplicates as "Imperial (3)"; drop that suffix.
        return normalizeText(String(name || '').replace(/\s+\(\d+\)$/, '').replace(/\*$/, ''));
    }

    // Zero-width characters appear in Discogs/Bandcamp titles ("Vol​.​1").
    const ZERO_WIDTH = /[​-‍⁠﻿]/g;

    function normalizeForMatch(value) {
        return String(value || '').replace(ZERO_WIDTH, '').toLocaleLowerCase()
            .replace(/\((?:feat|ft|with)\.?[^)]*\)|\[(?:feat|ft|with)\.?[^\]]*\]/gi, ' ')
            .replace(/[\s\-_.,:;!?'"’“”()[\]{}<>/\\|~*&+]+/g, '')
            .normalize('NFKC');
    }

    function parseDuration(text) {
        const parts = String(text || '').trim().split(':').map(Number);
        if (!parts.length || parts.some(part => !Number.isFinite(part))) return null;
        return parts.reduce((total, part) => total * 60 + part, 0) || null;
    }

    function formatSeconds(seconds) {
        if (!Number.isFinite(seconds) || seconds <= 0) return '';
        const s = Math.round(seconds);
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }

    function probeAudioDuration(file, timeoutMs = 6000) {
        if (typeof Audio === 'undefined' || typeof URL?.createObjectURL !== 'function') return Promise.resolve(null);
        return new Promise(resolve => {
            const audio = new Audio();
            const url = URL.createObjectURL(file);
            let done = false;
            const finish = value => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                audio.removeAttribute('src');
                URL.revokeObjectURL(url);
                resolve(Number.isFinite(value) && value > 0 ? value : null);
            };
            const timer = setTimeout(() => finish(null), timeoutMs);
            audio.preload = 'metadata';
            audio.onloadedmetadata = () => finish(audio.duration);
            audio.onerror = () => finish(null);
            audio.src = url;
        });
    }

    // Album context from the files currently in the track list. Each track
    // keeps its file's key: two files may share a name ("CD1/01.flac",
    // "CD2/01.flac"), so the key, not the name, finds a file's row again.
    function discogsAlbumContext(components) {
        // Test harness: a fixed album context instead of the page's files.
        if (state.labContext) return state.labContext;
        // Once tracks are on the page, only their files count: files picked
        // but never added (or removed) stay out of the comparison.
        const assigned = [...new Set(assignTagsToTracks(components).values())];
        const entries = assigned.length ? assigned : [...cache.values()];
        const listed = entries.map(entry => ({
            key: entry.key,
            title: entry.tags?.title || stripExt(entry.fileName),
            duration: entry.tags?.duration || null,
            trackNo: entry.tags?.trackNo || null,
            discNo: entry.tags?.discNo || 1,
            fileName: entry.fileName,
            fromFileName: Boolean(entry.tags?.titleFromFileName),
            artists: entry.tags?.artists || []
        }));
        // On the page, the rows' order is the one you see (and may have
        // dragged into place); before any row exists the tags decide.
        const tracks = assigned.length ? listed : tagOrderTracks(listed);
        // Album metadata must not flip on a tied tag vote when rows are dragged.
        const keyedTags = new Map(entries.map(entry => [entry.key, entry.tags || {}]));
        const tags = tagOrderTracks(listed).map(track => keyedTags.get(track.key));
        const mostCommon = values => majorityTagValue(values, entries.length);
        const albumInput = getAlbumNameInput();
        const tagAlbum = mostCommon(tags.map(item => item.album));
        const scoped = pick => albumScopedTagValue(tags, pick, tagAlbum, entries.length);
        return {
            album: tagAlbum || normalizeText(albumInput?.value),
            artist: scoped(item => item.albumArtist) || mostCommon(tags.flatMap(item => item.artists || [])),
            year: scoped(item => item.year && String(item.year)) || '',
            catno: scoped(item => item.catno),
            label: scoped(item => item.label),
            releaseId: tags.map(item => item.discogsReleaseId).find(Boolean) || null,
            tracks
        };
    }

    function discogsTracks(release) {
        const out = [];
        for (const track of release?.tracklist || []) {
            const type = track.type_ || 'track';
            if (type === 'track') out.push(track);
            else if (type === 'index' && Array.isArray(track.sub_tracks)) out.push(...track.sub_tracks.filter(sub => (sub.type_ || 'track') === 'track'));
        }
        return out.map(track => ({
            position: track.position || '',
            title: normalizeText(track.title),
            duration: parseDuration(track.duration),
            artists: (track.artists || []).map(artist => cleanDiscogsName(artist.anv || artist.name)).filter(Boolean),
            artistRefs: (track.artists || []).map(artist => ({ name: cleanDiscogsName(artist.name), anv: cleanDiscogsName(artist.anv || ''), id: artist.id ? String(artist.id) : null, mbid: artist.mbid || '' })).filter(artist => artist.name)
        }));
    }

    // Tag order (disc, track number, file name): the order the files claim.
    function tagOrderTracks(tracks) {
        return [...tracks].sort((a, b) => ((Number(a.discNo) || 1) - (Number(b.discNo) || 1)) || ((a.trackNo || 999) - (b.trackNo || 999)) || String(a.fileName || '').localeCompare(String(b.fileName || '')));
    }

    function releaseTrackNumber(position) {
        const match = String(position || '').trim().match(/^(?:(?:cd|disc|dvd)?\s*(\d{1,2})\s*[-.:]\s*)?(\d{1,3})$/i);
        return match ? { disc: match[1] ? Number(match[1]) : null, no: Number(match[2]) } : { disc: null, no: null };
    }

    // How well a local file fits a release track. The same title counts 3, a
    // title inside the other 1.5, a duration within 2 / 5 seconds 2 / 1, the
    // same track number 1. A duration more than 20 seconds off rules the pair
    // out unless the titles are the same. Below 3 there is not enough to pair.
    function trackPairScore(remote, local) {
        const a = normalizeForMatch(remote.title);
        const b = normalizeForMatch(local.title);
        const sameTitle = Boolean(a) && a === b;
        let score = sameTitle ? 3 : 0;
        if (!sameTitle && a && b && Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))) score += 1.5;
        if (remote.duration && local.duration) {
            const gap = Math.abs(remote.duration - local.duration);
            if (gap > 20 && !sameTitle) return 0;
            if (gap <= 2) score += 2;
            else if (gap <= 5) score += 1;
        }
        const position = releaseTrackNumber(remote.position);
        if (position.no && local.trackNo && position.no === Number(local.trackNo) && (!position.disc || !local.discNo || position.disc === Number(local.discNo))) score += 1;
        return score;
    }

    const genericTrackTitle = title => /^(?:track|曲目|音轨)?0*\d+(?:(?:flac|wav|mp3|ape|m4a))?$/i.test(normalizeForMatch(title));

    // Order + duration are weak evidence when different songs have the same
    // length. Keep the ordered alignment everywhere except a demonstrated
    // crossing of unique tag titles. A duplicate or ambiguous entry inside
    // that region is not safe to adopt or to use for per-track artists.
    function reconcileReorderedTitles(remote, local, pairs) {
        const key = track => {
            const title = normalizeText(track.title);
            const bare = title.replace(/\s*[([（【][^)\]）】]*[)\]）】]\s*/g, ' ').trim();
            return !bare || genericTrackTitle(bare) || GENERIC_TRACK_TITLE.test(bare) ? '' : normalizeForMatch(title);
        };
        const indices = keys => {
            const out = new Map();
            keys.forEach((title, i) => {
                if (!title) return;
                if (!out.has(title)) out.set(title, []);
                out.get(title).push(i);
            });
            return out;
        };
        const remoteKeys = remote.map(key);
        const hints = local.map(key);
        const rightHints = indices(hints);
        const left = indices(remoteKeys);
        const right = indices(hints.map((title, i) => local[i].fromFileName ? '' : title));
        const anchors = [];
        for (const [title, hits] of left) {
            const matches = right.get(title);
            if (hits.length === 1 && matches?.length === 1) anchors.push([hits[0], matches[0]]);
        }
        // Mark entire crossing spans in each sequence without disturbing
        // unrelated tracks. Difference arrays avoid scanning every span.
        const rDelta = new Array(remote.length + 1).fill(0);
        const lDelta = new Array(local.length + 1).fill(0);
        for (let a = 0; a < anchors.length; a++) {
            const [i, j] = anchors[a];
            for (let b = a + 1; b < anchors.length; b++) {
                const [k, l] = anchors[b];
                if (j <= l) continue;
                rDelta[i]++; rDelta[k + 1]--;
                lDelta[l]++; lDelta[j + 1]--;
            }
        }
        const mark = differences => {
            let count = 0;
            return differences.map(delta => (count += delta) > 0);
        };
        const crossedRemote = mark(rDelta);
        const crossedLocal = mark(lDelta);
        const conflicts = new Set();
        const reassigned = anchors.filter(([i, j]) => crossedRemote[i] || crossedLocal[j]);
        const reserved = new Set(reassigned.map(([, j]) => j));
        for (let i = 0; i < pairs.length; i++) {
            const j = pairs[i];
            if (crossedRemote[i] || (j >= 0 && (crossedLocal[j] || reserved.has(j)))) {
                pairs[i] = -1;
                conflicts.add(i);
            }
        }
        for (const [i, j] of reassigned) {
            const durationGap = remote[i].duration && local[j].duration ? Math.abs(remote[i].duration - local[j].duration) : null;
            const disc = releaseTrackNumber(remote[i].position).disc;
            if ((durationGap !== null && durationGap > 5) || (disc && local[j].discNo && disc !== Number(local[j].discNo))) {
                conflicts.add(i);
                pairs[i] = -1;
                continue;
            }
            pairs[i] = j;
            conflicts.delete(i);
        }
        // Duplicated titles may not themselves be anchors. A positional pair
        // with two conflicting tag titles and an exact rival is not a safe
        // fallback; simply leave it unmatched rather than guessing the order.
        for (let i = 0; i < pairs.length; i++) {
            const j = pairs[i];
            const a = remoteKeys[i];
            const b = hints[j];
            if (j < 0 || !a || !b || a === b || (!rightHints.has(a) && !left.has(b))) continue;
            pairs[i] = -1;
            conflicts.add(i);
        }
        return conflicts;
    }

    // Ordered alignment first; only a proven title crossing can override it.
    // Missing/extra tracks still leave gaps; weak positional pairs cannot be
    // batch adopted. Comparison, title adoption and artist apply share this map.
    function alignReleaseTracks(remote, local) {
        const n = remote.length;
        const m = local.length;
        const PAIR = 3;
        const score = remote.map(track => local.map(file => trackPairScore(track, file)));
        const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
        for (let i = 1; i <= n; i++) {
            for (let j = 1; j <= m; j++) {
                const pair = score[i - 1][j - 1] >= PAIR ? best[i - 1][j - 1] + score[i - 1][j - 1] : -1;
                best[i][j] = Math.max(best[i - 1][j], best[i][j - 1], pair);
            }
        }
        const pairs = new Array(n).fill(-1);
        for (let i = n, j = m; i > 0 && j > 0;) {
            if (score[i - 1][j - 1] >= PAIR && best[i][j] === best[i - 1][j - 1] + score[i - 1][j - 1]) { pairs[i - 1] = j - 1; i--; j--; }
            else if (best[i - 1][j] >= best[i][j - 1]) i--;
            else j--;
        }
        const used = new Set(pairs.filter(j => j >= 0));
        for (let i = 0; i < n; i++) {
            if (pairs[i] >= 0) continue;
            const key = normalizeForMatch(remote[i].title);
            if (!key) continue;
            const hits = local.map((file, j) => j).filter(j => !used.has(j) && normalizeForMatch(local[j].title) === key);
            const rivals = remote.filter((track, k) => k !== i && pairs[k] < 0 && normalizeForMatch(track.title) === key).length;
            if (hits.length === 1 && !rivals) { pairs[i] = hits[0]; used.add(hits[0]); }
        }
        const conflicts = reconcileReorderedTitles(remote, local, pairs);
        const weak = new Set();
        if (n && n === m && pairs.every((j, i) => j === -1 || j === i)) {
            const open = pairs.map((j, i) => i).filter(i => pairs[i] === -1 && !conflicts.has(i));
            const clash = open.some(i => {
                const file = local[i];
                const track = remote[i];
                const a = normalizeForMatch(track.title);
                const b = normalizeForMatch(file.title);
                const meaningfulTitles = a && b && !file.fromFileName && !genericTrackTitle(a) && !genericTrackTitle(b);
                const gap = file.duration && track.duration ? Math.abs(file.duration - track.duration) : null;
                if (gap !== null && (gap > 20 || (meaningfulTitles && a !== b && gap > 5))) return true;
                const position = releaseTrackNumber(track.position);
                if (position.no && file.trackNo && position.no !== Number(file.trackNo)) return true;
                if (position.disc && file.discNo && position.disc !== Number(file.discNo)) return true;
                const key = normalizeForMatch(file.title);
                return Boolean(key) && remote.some((other, k) => k !== i && normalizeForMatch(other.title) === key);
            });
            if (!clash) for (const i of open) { pairs[i] = i; weak.add(i); }
        }
        const taken = new Set(pairs.filter(j => j >= 0));
        return { pairs, weak, conflicts, extra: local.map((file, j) => j).filter(j => !taken.has(j)) };
    }

    function scoreDiscogsRelease(release, ctx) {
        const tracks = discogsTracks(release);
        const reasons = [];
        let score = 0;
        const local = tagOrderTracks(ctx.tracks);
        const countMatch = local.length > 0 && tracks.length === local.length;
        if (countMatch) { score += 40; reasons.push('曲目数一致'); }
        else if (local.length && Math.abs(tracks.length - local.length) <= 2) score += 10;
        let durationMatch = null;
        let worstGap = null;
        if (countMatch) {
            const pairs = tracks.map((track, index) => [track.duration, local[index]?.duration]).filter(([a, b]) => a && b);
            if (pairs.length >= Math.max(1, Math.ceil(tracks.length * 0.6))) {
                const worst = Math.max(...pairs.map(([a, b]) => Math.abs(a - b)));
                durationMatch = worst <= 4;
                worstGap = worst;
                if (durationMatch) { score += 30; reasons.push('时长吻合'); }
                else if (worst <= 15) score += 10;
            }
        }
        if (countMatch) {
            const matched = tracks.filter((track, index) => normalizeForMatch(track.title) === normalizeForMatch(local[index]?.title)).length;
            if (matched / tracks.length >= 0.8) { score += 15; reasons.push('曲名吻合'); }
        }
        // Discogs writes dual-script titles as "Native = Romanized".
        const titles = String(release.title || '').split(/\s+=\s+/).map(normalizeForMatch).filter(Boolean);
        const cleanedAlbum = cleanAlbumTitle(ctx.album);
        const albums = [...new Set([ctx.album, cleanedAlbum.cleaned, cleanedAlbum.bare].map(normalizeForMatch).filter(Boolean))];
        if (albums.length && titles.some(title => albums.includes(title))) { score += 15; reasons.push('专辑名一致'); }
        else if (albums.length && titles.some(title => albums.some(album => title.includes(album) || album.includes(title)))) score += 6;
        // Artist credit: the album artist (or "Various" for compilations).
        const releaseArtists = (release.artists || []).flatMap(artist => [artist.name, artist.anv]).filter(Boolean).map(name => normalizeArtistName(cleanDiscogsName(name)));
        const releaseIsVarious = releaseArtists.some(name => VA_NAME.test(name));
        const contextArtist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeArtistName(ctx.artist);
        let artistOk = false;
        if (contextArtist && releaseArtists.some(name => name === contextArtist || name.includes(contextArtist) || contextArtist.includes(name))) {
            artistOk = true;
            score += 10;
            reasons.push('艺人一致');
        } else if (releaseIsVarious && isVariousContext(ctx)) artistOk = true;
        // One disc of a multi-disc release (e.g. a box set uploaded per disc).
        if (!countMatch && local.length) {
            const discs = new Map();
            tracks.forEach(track => {
                const key = String(track.position).match(/^(?:cd|dvd|disc|disk)?\s*(\d+)\s*[-.]/i)?.[1];
                if (key) discs.set(key, [...(discs.get(key) || []), track]);
            });
            for (const [disc, discTracks] of discs) {
                if (discs.size < 2 || discTracks.length !== local.length) continue;
                const pairs = discTracks.map((track, index) => [track.duration, local[index]?.duration]).filter(([a, b]) => a && b);
                const ok = pairs.length ? Math.max(...pairs.map(([a, b]) => Math.abs(a - b))) <= 4 : discTracks.every((track, index) => normalizeForMatch(track.title) === normalizeForMatch(local[index]?.title));
                if (ok) { score += 35; reasons.push(`与第 ${disc} 碟吻合`); break; }
            }
            // Deluxe/bonus editions and partial uploads: most titles still match.
            if (!reasons.some(reason => reason.startsWith('与第')) && local.length >= 3 && tracks.length >= 3) {
                const remote = new Set(tracks.map(track => normalizeForMatch(track.title)).filter(Boolean));
                const hits = local.filter(track => remote.has(normalizeForMatch(track.title))).length;
                if (hits >= 3 && hits / Math.min(local.length, tracks.length) >= 0.8) {
                    score += 25;
                    // On a multi-disc release, name the disc the titles belong to.
                    let bestDisc = null;
                    if (discs.size >= 2) {
                        const localTitles = new Set(local.map(track => normalizeForMatch(track.title)));
                        let best = 0;
                        for (const [disc, discTracks] of discs) {
                            const count = discTracks.filter(track => localTitles.has(normalizeForMatch(track.title))).length;
                            if (count > best) { best = count; bestDisc = disc; }
                        }
                        if (best < hits * 0.8) bestDisc = null;
                    }
                    reasons.push(bestDisc ? `与第 ${bestDisc} 碟曲名吻合`
                        : local.length > tracks.length ? `曲名吻合（本地多 ${local.length - tracks.length} 首）` : `曲名吻合（本地少 ${tracks.length - local.length} 首）`);
                }
            }
        }
        // Compilations: per-track artists line up.
        if (countMatch) {
            const pairs = tracks.map((track, index) => [track.artists.map(normalizeArtistName), (local[index]?.artists || []).map(normalizeArtistName)]).filter(([a, b]) => a.length && b.length);
            if (pairs.length >= 3) {
                const hits = pairs.filter(([a, b]) => b.some(name => a.some(other => other === name || other.includes(name) || name.includes(other)))).length;
                if (hits / pairs.length >= 0.6) { score += 10; reasons.push('曲目艺人吻合'); }
            }
        }
        if (ctx.year && String(release.year) === String(ctx.year)) { score += 8; reasons.push('年份一致'); }
        const catnos = (release.labels || []).map(label => normalizeForMatch(label.catno));
        if (ctx.catno && catnos.includes(normalizeForMatch(ctx.catno))) { score += 20; reasons.push('目录号一致'); }
        // Tie-breakers between pressings with the same track list: uploads are
        // digital, so prefer CD/digital releases, then ones with an exact date.
        const formatNames = (release.formats || []).map(format => String(format.name || '').toLowerCase());
        if (formatNames.some(name => ['cd', 'cdr', 'file', 'sacd', 'hybrid'].includes(name))) { score += 5; reasons.push('CD/数字版'); }
        if (discogsReleaseDate(release)) score += 3;
        // Bootlegs copy the track list of popular albums but carry the wrong
        // label, catalog number and date.
        const unofficial = (release.formats || []).some(format => (format.descriptions || []).some(text => /unofficial/i.test(text)));
        if (unofficial) { score -= 25; reasons.push('非官方版本'); }
        const strong = !unofficial && countMatch && (durationMatch === true || (durationMatch === null && reasons.includes('曲名吻合'))) && score >= 70;
        // What does not fit, for the candidate card ("≠曲目数 13/12").
        const diffs = {};
        if (local.length && !countMatch) diffs.tracks = [tracks.length, local.length];
        if (durationMatch === false && worstGap !== null) diffs.gap = Math.round(worstGap);
        if (ctx.year && release.year && String(release.year) !== String(ctx.year)) diffs.year = [String(release.year), String(ctx.year)];
        return { score, reasons, strong, titleOk: reasons.includes('专辑名一致'), artistOk, diffs };
    }

    function discogsSummaryFromRelease(release) {
        const formats = (release.formats || []).flatMap(format => [format.name, ...(format.descriptions || [])]).filter(Boolean);
        return {
            id: String(release.id),
            source: release.source || 'discogs',
            sourceLabel: release.vocadb?.siteName || '',
            title: normalizeText(release.title),
            artist: (release.artists || []).map(artist => cleanDiscogsName(artist.anv || artist.name)).join(', '),
            year: release.year || '',
            country: release.country || '',
            format: [...new Set(formats)].slice(0, 4).join(', '),
            label: (release.labels || []).map(label => `${cleanDiscogsName(label.name)}${label.catno && label.catno !== 'none' ? ` ${label.catno}` : ''}`).slice(0, 2).join(' / '),
            thumb: release.thumb || release.images?.[0]?.uri150 || '',
            uri: release.uri || `https://www.discogs.com/release/${release.id}`
        };
    }

    function discogsSummaryFromSearch(item) {
        const [artist, ...title] = String(item.title || '').split(' - ');
        return {
            id: String(item.id),
            title: normalizeText(title.join(' - ') || item.title),
            artist: cleanDiscogsName(artist),
            year: item.year || '',
            country: item.country || '',
            format: [...new Set(item.format || [])].slice(0, 4).join(', '),
            masterId: item.master_id ? String(item.master_id) : '',
            label: [...new Set((item.label || []).map(cleanDiscogsName))].slice(0, 2).join(' / ') + (item.catno && item.catno !== 'none' ? ` ${item.catno}` : ''),
            thumb: item.thumb || '',
            uri: item.uri ? `https://www.discogs.com${item.uri}` : `https://www.discogs.com/release/${item.id}`
        };
    }

    // Discogs entries that match almost any search and are heavy enough to
    // stall the page: two single-track "every Unicode character" releases
    // (360-500 KB of title text) and a 6666-track one.
    const DISCOGS_BLOCKLIST = new Set(['23116274', '29235688', '29948101']);
    const OVERSIZE_TITLE = 300;
    const OVERSIZE_TRACKS = 400;

    // Cuts absurd titles and tracklists (any source) so matching and rendering
    // stay quick, and marks the release so searches drop it.
    function trimOversizedRelease(release) {
        if (!release || typeof release !== 'object' || release.uaSizeChecked) return release;
        release.uaSizeChecked = true;
        let oversize = false;
        const cut = text => {
            if (typeof text !== 'string' || text.length <= OVERSIZE_TITLE) return text;
            oversize = true;
            return `${Array.from(text.slice(0, 400)).slice(0, 120).join('')}…`;
        };
        release.title = cut(release.title);
        if (Array.isArray(release.tracklist)) {
            if (release.tracklist.length > OVERSIZE_TRACKS) {
                release.uaTrackCount = release.tracklist.length;
                release.tracklist = release.tracklist.slice(0, OVERSIZE_TRACKS);
                oversize = true;
            }
            for (const track of release.tracklist) if (track && typeof track === 'object') track.title = cut(track.title);
        }
        if (oversize) release.uaOversize = true;
        return release;
    }

    async function loadDiscogsRelease(id) {
        return trimOversizedRelease(await loadAnyRelease(id));
    }

    async function loadAnyRelease(id) {
        const key = String(id);
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        if (key.startsWith('mb:')) return loadMusicBrainzRelease(key.slice(3));
        if (key.startsWith('am:')) return loadAppleAlbum(key.slice(3));
        if (key.startsWith('dz:')) return loadDeezerAlbum(key.slice(3));
        if (key.startsWith('vd:')) { const [site, id] = key.slice(3).split(':'); return loadVocaAlbum(site, id); }
        if (key.startsWith('bc:')) {
            const url = state.bandcamp.urlById.get(key);
            if (!url) throw new Error('找不到这个 Bandcamp 条目，请重新搜索');
            return loadBandcampAlbum(url);
        }
        const release = await discogsRequest(`/releases/${encodeURIComponent(key)}`);
        state.discogs.releases.set(key, release);
        return release;
    }

    async function loadDiscogsMaster(id) {
        const key = `master:${id}`;
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        const master = await discogsRequest(`/masters/${encodeURIComponent(String(id))}`);
        state.discogs.releases.set(key, master);
        return master;
    }

    async function resolveDiscogsRef(ref) {
        if (ref.type === 'master') {
            const master = await loadDiscogsMaster(ref.id);
            if (!master?.main_release) throw new Error('这个 Discogs master 没有主版本');
            return String(master.main_release);
        }
        return String(ref.id);
    }

    // A Discogs link wins over a Bandcamp link when both are in 资料来源.
    function discogsRefFromSource() {
        const input = getSourceInput();
        const text = String(input?.value || '');
        const urls = text.match(/https?:\/\/[^\s<>"]*discogs\.com[^\s<>"]*/gi) || [];
        for (const url of urls) {
            const ref = parseDiscogsRef(url);
            if (ref) return ref;
        }
        return parseBandcampRef(text);
    }

    // =========================================================
    // Bandcamp：没有公开 API，网页也不允许跨域读取。通过用户脚本提供的
    // 跨域通道（__uaCrossFetch；Bandcamp 可 GET/POST，其他预留站点只读）读取站内搜索
    // 接口和专辑页内嵌数据，转成和 Discogs 相同的结构，复用打分、核对与填入。
    // =========================================================
    const BANDCAMP_SEARCH_API = 'https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic';

    // What the script did on its own on this page (shown at the bottom of 检查).
    // A key merges repeats within a minute ("重试了 3 次").
    function noteActivity(textOrMaker, key = '') {
        const list = state.activity ||= [];
        const last = list[list.length - 1];
        const make = count => (typeof textOrMaker === 'function' ? textOrMaker(count) : textOrMaker);
        if (key && last?.key === key && Date.now() - last.time < 60000) { last.count++; last.text = make(last.count); last.time = Date.now(); }
        else list.push({ time: Date.now(), key, count: 1, text: make(1) });
        if (list.length > 60) list.splice(0, list.length - 60);
        clearTimeout(state.activityTimer);
        state.activityTimer = setTimeout(() => { try { renderPreSubmitCheck(); } catch (error) { /* ignore */ } }, 400);
    }

    function activityMarkup() {
        const list = state.activity || [];
        if (!list.length) return '';
        const time = at => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
        return `<details class="ua-more ua-activity-box"${state.activityOpen ? ' open' : ''}><summary>脚本自动做过的事（${list.length}）</summary><div class="ua-activity">${list.slice().reverse().map(entry => `<div><time>${time(entry.time)}</time><span>${escapeArtistHtml(entry.text)}</span></div>`).join('')}</div></details>`;
    }

    function crossFetchAvailable() {
        return typeof window.__uaCrossFetch === 'function';
    }

    function crossFetch(url, { method = 'GET', body = '', binary = false, contentType = 'json', anonymous = true } = {}) {
        return new Promise((resolve, reject) => {
            if (!crossFetchAvailable()) {
                reject(new Error(`当前安装的脚本不能跨站访问 ${new URL(url).hostname}，请重新安装最新的正式脚本或 Dev Loader`));
                return;
            }
            window.__uaCrossFetch({ url, method, body, binary, contentType, anonymous }, (error, payload) => {
                if (error) {
                    const detail = String(error).replace(/^network:?\s*/, '');
                    // "Failed to fetch" from the extension means the browser withholds
                    // the site from extensions (Tampermonkey icon: 此站点不允许使用扩展).
                    const host = new URL(url).hostname;
                    reject(new Error(error === 'blocked' ? `${host} 请求被拦截` : error === 'timeout' ? `连接 ${host} 超时`
                        : /failed to fetch/i.test(detail) ? `无法连接 ${new URL(url).hostname}：浏览器禁止扩展在这个网站上运行（Tampermonkey 图标上会提示“此站点不允许使用扩展”）。请在浏览器设置里解除限制，步骤见说明文档`
                        : `无法连接 ${host}${detail ? `（${detail}）` : ''}`));
                    return;
                }
                try { resolve(JSON.parse(payload)); } catch (parseError) { reject(new Error(`${new URL(url).hostname} 返回了无法识别的数据`)); }
            });
        });
    }

    function bandcampRequest(url, options = {}) {
        const run = async () => {
            // Polite but not serial: slots 700 ms apart across all pages.
            await crossTabSlot('bandcamp', { perMinute: 40, spacing: 700 });
            state.bandcamp.lastRequestAt = Date.now();
            const response = await crossFetch(url, options);
            if (response.status === 429) { crossTabCooldown('bandcamp', 30000); throw new Error('Bandcamp 请求过于频繁，请稍后再试'); }
            if (response.status === 404) throw new Error('Bandcamp 上找不到这个页面');
            if (response.status < 200 || response.status >= 300) throw new Error(`Bandcamp 返回 HTTP ${response.status}`);
            return response;
        };
        return run();
    }

    function parseBandcampRef(text) {
        const match = String(text || '').match(/https?:\/\/([a-z0-9-]+)\.bandcamp\.com\/(album|track)\/([^\s?#"'<>]+)/i);
        if (!match) return null;
        const url = `https://${match[1].toLowerCase()}.bandcamp.com/${match[2].toLowerCase()}/${match[3]}`;
        return { type: 'bandcamp', id: url, url };
    }

    function decodeHtmlEntities(text) {
        const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
        return String(text || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (match, code) => {
            if (code[0] === '#') {
                const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
                return Number.isFinite(value) ? String.fromCodePoint(value) : match;
            }
            return named[code.toLowerCase()] ?? match;
        });
    }

    function htmlToText(html) {
        return decodeHtmlEntities(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
            .split('\n').map(line => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    function bandcampDate(text) {
        const time = Date.parse(String(text || ''));
        if (!Number.isFinite(time)) return '';
        return new Date(time).toISOString().slice(0, 10);
    }

    // Album page → Discogs-shaped release. Bandcamp has no per-track artist
    // field for most compilations; "Artist - Title" track names are split.
    function parseBandcampAlbum(html, url) {
        const attr = String(html || '').match(/data-tralbum="([^"]*)"/);
        if (!attr) throw new Error('Bandcamp 页面里没有找到专辑数据（页面结构可能变了）');
        const tralbum = JSON.parse(decodeHtmlEntities(attr[1]));
        let ld = null;
        const ldMatch = html.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/);
        if (ldMatch) { try { ld = JSON.parse(ldMatch[1]); } catch (error) { ld = null; } }
        const current = tralbum.current || {};
        const title = normalizeText(current.title || ld?.name || '');
        const artist = normalizeText(tralbum.artist || ld?.byArtist?.name || '');
        const publisher = normalizeText(ld?.publisher?.name || '');
        const label = publisher && normalizeArtistName(publisher) !== normalizeArtistName(artist) ? publisher : '';
        const released = bandcampDate(tralbum.album_release_date || current.release_date || ld?.datePublished);
        const raw = (tralbum.trackinfo || []).filter(track => track && track.title);
        const dashed = raw.filter(track => !track.artist && / - /.test(track.title)).length;
        const splitTitles = VA_NAME.test(artist) || (raw.length >= 2 && dashed >= raw.length * 0.5);
        const tracklist = raw.map((track, index) => {
            let name = normalizeText(track.title);
            let trackArtist = normalizeText(track.artist || '');
            if (trackArtist && name.toLowerCase().startsWith(`${trackArtist.toLowerCase()} - `)) name = name.slice(trackArtist.length + 3);
            else if (!trackArtist && splitTitles) {
                const at = name.indexOf(' - ');
                if (at > 0) { trackArtist = name.slice(0, at).trim(); name = name.slice(at + 3).trim(); }
            }
            return {
                position: String(track.track_num || index + 1), title: name, type_: 'track',
                duration: formatSeconds(Number(track.duration)),
                artists: trackArtist ? [{ name: trackArtist }] : []
            };
        });
        const artId = tralbum.art_id || current.art_id;
        const image = artId ? `https://f4.bcbits.com/img/a${artId}_10.jpg` : (typeof ld?.image === 'string' ? ld.image : '');
        const thumb = artId ? `https://f4.bcbits.com/img/a${artId}_3.jpg` : image;
        const block = name => { const match = html.match(new RegExp(`<div class="${name}[^"]*"[^>]*>([\\s\\S]*?)</div>`)); return match ? htmlToText(match[1]) : ''; };
        const tags = [...new Set([...html.matchAll(/<a class="tag"[^>]*>([^<]+)<\/a>/g)].map(match => normalizeText(decodeHtmlEntities(match[1]))).filter(Boolean))];
        const id = `bc:${tralbum.id || current.id || url}`;
        return {
            id, source: 'bandcamp', title, artists: [{ name: artist }], year: released ? Number(released.slice(0, 4)) : '', released,
            labels: label ? [{ name: label, catno: '' }] : [], formats: [{ name: 'Bandcamp', descriptions: [tralbum.item_type === 'track' ? 'Single track' : '数字版'] }],
            tracklist, thumb, images: [{ uri: image, uri150: thumb }], uri: url, country: '',
            bandcamp: { image, tags, credits: block('tralbum-credits'), about: block('tralbum-about'), label, publisher }
        };
    }

    async function loadBandcampAlbum(url) {
        const known = state.bandcamp.idByUrl.get(url);
        if (known && state.discogs.releases.has(known)) return state.discogs.releases.get(known);
        const response = await bandcampRequest(url);
        const release = parseBandcampAlbum(response.text, url);
        state.discogs.releases.set(release.id, release);
        state.bandcamp.idByUrl.set(url, release.id);
        state.bandcamp.urlById.set(release.id, url);
        return release;
    }

    // The search endpoint is served on bandcamp.com and on every
    // *.bandcamp.com host. Requests to the bare bandcamp.com can fail on some
    // networks while subdomains work, so try other hosts (and a text/plain
    // body, which the endpoint also accepts) and remember what worked.
    const BANDCAMP_SEARCH_VARIANTS = [
        { host: 'bandcamp.com' }, { host: 'daily.bandcamp.com' }, { host: 'bandcamp.bandcamp.com' },
        { host: 'daily.bandcamp.com', contentType: 'text' }
    ];

    async function bandcampSearch(text, filter = 'a') {
        const body = JSON.stringify({ search_text: text, search_filter: filter, full_page: false, fan_id: null });
        if (state.bandcamp.searchVariant == null) {
            try { const saved = Number(localStorage.getItem('upload-assistant.bandcamp-search-variant')); if (saved >= 0 && saved < BANDCAMP_SEARCH_VARIANTS.length && localStorage.getItem('upload-assistant.bandcamp-search-variant') !== null) state.bandcamp.searchVariant = saved; } catch (error) { /* ignore */ }
        }
        const order = state.bandcamp.searchVariant != null
            ? [state.bandcamp.searchVariant, ...BANDCAMP_SEARCH_VARIANTS.keys()].filter((value, index, list) => list.indexOf(value) === index)
            : [...BANDCAMP_SEARCH_VARIANTS.keys()];
        let response = null;
        let lastError = null;
        for (const variant of order) {
            try {
                const { host, ...options } = BANDCAMP_SEARCH_VARIANTS[variant];
                response = await bandcampRequest(BANDCAMP_SEARCH_API.replace('//bandcamp.com/', `//${host}/`), { method: 'POST', body, ...options });
                if (state.bandcamp.searchVariant !== variant) {
                    state.bandcamp.searchVariant = variant;
                    try { localStorage.setItem('upload-assistant.bandcamp-search-variant', String(variant)); } catch (error) { /* ignore */ }
                }
                break;
            } catch (error) {
                lastError = error;
                if (!/无法连接/.test(error.message)) break;
            }
        }
        if (!response) throw lastError;
        let data;
        try { data = JSON.parse(response.text); } catch (error) { throw new Error('Bandcamp 搜索返回了无法识别的数据'); }
        if (filter === 'b') {
            return (data?.auto?.results || []).filter(item => item.type === 'b' && item.item_url_root).map(item => ({
                root: item.item_url_root, name: normalizeText(item.name), isLabel: Boolean(item.is_label)
            }));
        }
        return (data?.auto?.results || []).filter(item => item.type === 'a' && item.item_url_path).map(item => ({
            url: item.item_url_path, title: normalizeText(item.name), artist: normalizeText(item.band_name), thumb: item.img || ''
        }));
    }

    // An artist's Bandcamp discography ("/music" page), as evidence for the
    // artist check when Discogs has no works for them.
    function parseBandcampDiscography(html) {
        const titles = [];
        const attr = String(html || '').match(/data-client-items="([^"]*)"/);
        if (attr) {
            try { for (const item of JSON.parse(decodeHtmlEntities(attr[1]))) if (item?.title) titles.push(normalizeText(item.title)); } catch (error) { /* fall back to the grid */ }
        }
        for (const match of String(html || '').matchAll(/<p class="title">\s*([\s\S]*?)\s*(?:<br|<\/p>)/g)) {
            const title = normalizeText(decodeHtmlEntities(match[1].replace(/<[^>]+>/g, '')));
            if (title) titles.push(title);
        }
        return [...new Set(titles)].map(title => ({ title }));
    }

    async function bandcampArtistWorks(item) {
        const release = selectedDiscogsRelease();
        let root = '';
        let searchedOne = false;
        if (release?.source === 'bandcamp' && item.roles.has('album') && !release.labels?.length && release.uri) root = new URL(release.uri).origin;
        if (!root && item.mb?.bandcamp?.length) { root = item.mb.bandcamp[0]; item.bandcampVia = 'MusicBrainz'; }
        if (!root) {
            const names = [item.name, ...item.aliases].map(normalizeArtistName);
            const bands = await bandcampSearch(item.name, 'b');
            const same = bands.filter(entry => !entry.isLabel && names.includes(normalizeArtistName(entry.name)) && BANDCAMP_ROOT.test(entry.root || ''));
            if (!same.length) return [];
            if (same.length === 1) { root = same[0].root; searchedOne = true; }
            else {
                // Several same-name bands: only the one whose discography has this album.
                const albumKeys = new Set(titleKeys(discogsAlbumContext().album));
                const fits = [];
                for (const band of same.slice(0, 4)) {
                    const works = await bandcampWorksAt(band.root).catch(() => []);
                    if (works.some(work => titleKeys(work.title).some(key => albumKeys.has(key)))) fits.push(band.root);
                }
                root = fits.length === 1 ? fits[0] : same[0].root;
                if (fits.length !== 1) {
                    item.worksUnconfirmed = same.length;
                    // The right one is often the second or third (A.D.A.M was #2).
                    item.bandcampAlternatives = same.slice(1, 3).map(band => band.root);
                }
            }
        }
        item.bandcampRoot = root;
        const works = await bandcampWorksAt(root);
        // The only same-name page, found by name alone: the one credited here
        // when its discography holds this album; otherwise the tie check decides.
        if (searchedOne && works.length && state.discogs.strictNames) {
            const albumKeys = new Set(titleKeys(discogsAlbumContext().album));
            if (!works.some(work => titleKeys(work.title).some(key => albumKeys.has(key)))) item.worksUnconfirmed = 1;
        }
        return works;
    }

    const BANDCAMP_ROOT = /^https:\/\/[a-z0-9-]+\.bandcamp\.com$/i;

    async function bandcampWorksAt(root) {
        if (!BANDCAMP_ROOT.test(root)) return [];
        return cached(state.artistCheck.cache.bandcampWorks, root, async () => {
            const response = await bandcampRequest(`${root}/music`);
            return parseBandcampDiscography(response.text);
        });
    }

    // Search "artist + title" first (a label account still matches it), then
    // the title alone; read and score at most three close titles.
    function bandcampSearchTexts(ctx, query = '') {
        if (query) return [query];
        const title = cleanAlbumTitle(ctx.album);
        const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
        return [...new Set([artist && title.bare ? `${artist} ${title.bare}` : '', title.bare].filter(Boolean))];
    }

    async function bandcampCandidates(ctx, { query = '', onProgress = null, isCancelled = () => false, onCandidate = null } = {}) {
        const title = cleanAlbumTitle(ctx.album);
        const texts = bandcampSearchTexts(ctx, query);
        const found = new Map();
        const tried = [];
        for (const text of texts) {
            onProgress?.({ phase: 'search', done: tried.length, total: texts.length, label: `Bandcamp · ${text}` });
            const results = await bandcampSearch(text);
            if (isCancelled()) return null;
            tried.push({ plan: { bandcamp: text }, count: results.length });
            // Artist pages on their own domains are outside the cross-origin allowlist.
            for (const item of results) if (!found.has(item.url) && /^https:\/\/[a-z0-9-]+\.bandcamp\.com\//i.test(item.url)) found.set(item.url, item);
            if ([...found.values()].some(item => normalizeForMatch(item.title) === normalizeForMatch(title.bare) || normalizeForMatch(item.title) === normalizeForMatch(ctx.album))) break;
        }
        const albumKeys = [ctx.album, title.cleaned, title.bare].map(normalizeForMatch).filter(Boolean);
        const closeness = item => {
            const key = normalizeForMatch(item.title);
            return albumKeys.includes(key) ? 2 : albumKeys.some(album => key.includes(album) || album.includes(key)) ? 1 : 0;
        };
        const picks = [...found.values()].map((item, index) => ({ item, index }))
            .sort((a, b) => closeness(b.item) - closeness(a.item) || a.index - b.index)
            .filter(({ item }, index) => (query ? index < 4 : closeness(item) > 0)).slice(0, query ? 4 : 3).map(({ item }) => item);
        // Album pages load in parallel (the request slots keep them spaced).
        const candidates = [];
        let firstError = null;
        onProgress?.({ phase: 'compare', done: 0, total: picks.length, label: 'Bandcamp' });
        await Promise.all(picks.map(async pick => {
            let release;
            try { release = await loadBandcampAlbum(pick.url); } catch (error) {
                firstError = firstError || error;
                log('Bandcamp', `Skipped ${pick.url}`, error);
                return;
            }
            if (isCancelled()) return;
            candidates.push({ ...discogsSummaryFromRelease(release), loaded: true, ...scoreDiscogsRelease(release, ctx) });
            onCandidate?.(candidates[candidates.length - 1]);
            onProgress?.({ phase: 'compare', done: candidates.length, total: picks.length, label: `Bandcamp · ${pick.title}` });
        }));
        if (isCancelled()) return null;
        if (!candidates.length && firstError) throw firstError;
        return { candidates, tried, partialError: firstError?.message || (firstError ? String(firstError) : '') };
    }

    async function applyBandcampCover(release) {
        const image = release?.bandcamp?.image;
        const input = getCoverInput();
        if (!image) throw new Error('这个 Bandcamp 条目没有封面');
        if (!input) throw new Error('页面上没有找到专辑图片上传框');
        const response = await bandcampRequest(image, { binary: true });
        if (!response.base64) throw new Error('封面下载失败');
        const bytes = Uint8Array.from(atob(response.base64), char => char.charCodeAt(0));
        const type = /png/i.test(response.type) ? 'image/png' : 'image/jpeg';
        const file = new File([bytes], coverFileName(type), { type });
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        state.coverHandledInputs.add(input);
        log('Bandcamp', `Cover set from ${image}`);
        watchCropModal();
    }

    // Lookup results are cached per album (title, artist, track count and
    // rough durations) so a page reload does not spend the Discogs quota again.
    const LOOKUP_CACHE_KEY = 'upload-assistant.lookup-cache.v1';
    // Bumped whenever a source's parsed result changes shape or content (here:
    // VocaDB credits split by its artist list, oversized releases cut down), so
    // lookups saved by an older version are searched again.
    const LOOKUP_CACHE_VERSION = 4;
    const LOOKUP_CACHE_LIMIT = 25;
    const LOOKUP_CACHE_TTL = 14 * 24 * 3600 * 1000;
    // Discogs API terms: data may not be shown when it is more than six hours
    // older than the website. Bandcamp-only lookups can stay longer.
    const DISCOGS_CACHE_TTL = 6 * 3600 * 1000;

    function lookupCacheTtl(entry) {
        const candidates = entry?.result?.candidates || [];
        return candidates.some(candidate => (candidate.source || 'discogs') === 'discogs') ? DISCOGS_CACHE_TTL : LOOKUP_CACHE_TTL;
    }

    function lookupCacheKey(ctx) {
        if (!ctx.album) return '';
        const d = state.discogs;
        return JSON.stringify([normalizeText(ctx.album), normalizeText(ctx.artist), ctx.releaseId || null,
            normalizeText(ctx.catno), normalizeText(ctx.label), normalizeText(ctx.year),
            [Boolean(d.token), ...['bandcamp', 'musicbrainz', 'apple', 'deezer', 'vocadb'].map(name => d[name] !== false)],
            ctx.tracks.map(track => [normalizeText(track.title), Number(track.duration) || null, track.trackNo || null, track.discNo || null,
                Boolean(track.fromFileName), track.artists || []])]);
    }

    function trimReleaseForCache(release) {
        const artist = item => ({ name: item.name, anv: item.anv || '', id: item.id || null, ...(item.mbid ? { mbid: item.mbid } : {}) });
        const track = item => ({
            position: item.position || '', title: item.title || '', duration: item.duration || '', type_: item.type_ || 'track',
            artists: (item.artists || []).map(artist),
            ...(Array.isArray(item.sub_tracks) ? { sub_tracks: item.sub_tracks.map(track) } : {})
        });
        return {
            id: release.id, source: release.source || 'discogs', title: release.title, artists: (release.artists || []).map(artist),
            year: release.year || '', released: release.released || '', country: release.country || '', master_id: release.master_id || null,
            labels: (release.labels || []).map(label => ({ name: label.name, catno: label.catno || '', ...(label.id ? { id: label.id } : {}), ...(label.mbid ? { mbid: label.mbid } : {}) })),
            formats: (release.formats || []).map(format => ({ name: format.name, descriptions: format.descriptions || [] })),
            tracklist: (release.tracklist || []).map(track), genres: release.genres || [], styles: release.styles || [],
            thumb: release.thumb || release.images?.[0]?.uri150 || '', images: release.images?.length ? [{ uri: release.images[0].uri || '', uri150: release.images[0].uri150 || '' }] : [],
            uri: release.uri || '', ...(release.bandcamp ? { bandcamp: release.bandcamp } : {}),
            ...(release.covers?.length ? { covers: release.covers } : {}), ...(release.musicbrainz ? { musicbrainz: release.musicbrainz } : {}), ...(release.apple ? { apple: release.apple } : {}),
            ...(release.deezer ? { deezer: release.deezer } : {}), ...(release.vocadb ? { vocadb: release.vocadb } : {})
        };
    }

    function readLookupCache() {
        try { return JSON.parse(localStorage.getItem(LOOKUP_CACHE_KEY) || '[]').filter(entry => entry && Date.now() - entry.time < lookupCacheTtl(entry)); }
        catch (error) { return []; }
    }

    function saveLookupCache(ctx, result) {
        const key = lookupCacheKey(ctx);
        if (!key || !result) return;
        if (result.discogsError || result.bandcamp?.error || Object.values(result.sourceErrors || {}).some(Boolean)
            || Object.values(state.discogs.sourceStatus || {}).some(status => status === 'error' || status === 'partial')) {
            // Do not let a previous conclusion mask a failed refresh.
            try { localStorage.setItem(LOOKUP_CACHE_KEY, JSON.stringify(readLookupCache().filter(item => item.key !== key))); }
            catch (error) { /* ignore unavailable storage */ }
            return;
        }
        if (!['ready', 'empty'].includes(result.status)) return;
        const releases = {};
        for (const candidate of result.candidates.slice(0, 6)) {
            const release = state.discogs.releases.get(candidate.id);
            if (release) releases[candidate.id] = trimReleaseForCache(release);
        }
        const entry = {
            key, v: LOOKUP_CACHE_VERSION, time: Date.now(), releases,
            result: { status: result.status, exact: result.exact, matchSource: result.matchSource, candidates: result.candidates, confident: result.confident, ambiguousStrong: result.ambiguousStrong, queries: result.queries, bandcamp: result.bandcamp, searched: result.searched }
        };
        let list = [entry, ...readLookupCache().filter(item => item.key !== key)].slice(0, LOOKUP_CACHE_LIMIT);
        while (list.length) {
            try { localStorage.setItem(LOOKUP_CACHE_KEY, JSON.stringify(list)); return; }
            catch (error) { list = list.slice(0, Math.max(0, list.length - 5)); }
        }
    }

    function loadLookupCache(ctx) {
        const key = lookupCacheKey(ctx);
        const entry = key && readLookupCache().find(item => item.key === key);
        if (!entry || entry.v !== LOOKUP_CACHE_VERSION) return null;
        if (ctx.releaseId && state.discogs.token && !entry.result?.candidates?.some(candidate => candidate.pinned
            && String(candidate.id) === String(ctx.releaseId) && (candidate.source || 'discogs') === 'discogs')) return null;
        if (state.discogs.token && entry.result?.searched?.discogs === false) return null;
        if ((state.discogs.musicbrainz !== false || state.discogs.apple !== false) && entry.result?.searched?.musicbrainz === undefined) return null;
        // Saved before Deezer / VocaDB existed: search again.
        if ((state.discogs.deezer !== false && entry.result?.searched?.deezer === undefined) || (state.discogs.vocadb !== false && entry.result?.searched?.vocadb === undefined)) return null;
        if ((entry.result?.candidates || []).some(candidate => DISCOGS_BLOCKLIST.has(String(candidate.id)))
            || Object.values(entry.releases || {}).some(release => trimOversizedRelease(release)?.uaOversize)) return null;
        for (const [id, release] of Object.entries(entry.releases || {})) {
            if (!state.discogs.releases.has(id)) state.discogs.releases.set(id, release);
            if (release.source === 'bandcamp' && release.uri) { state.bandcamp.urlById.set(id, release.uri); state.bandcamp.idByUrl.set(release.uri, id); }
        }
        return { ...entry.result, cachedAt: entry.time };
    }

    function setDiscogsStatus(status, message = '', meta = '') {
        state.discogs.status = status;
        state.discogs.message = message;
        state.discogs.statusMeta = meta;
        renderDiscogsPanel();
        renderHealth();
    }

    const SOURCE_NAMES = { discogs: 'Discogs', bandcamp: 'Bandcamp', musicbrainz: 'MusicBrainz', apple: 'Apple Music', deezer: 'Deezer', vocadb: 'VocaDB' };
    function sourceNameOf(release) { return release?.vocadb?.siteName || SOURCE_NAMES[release?.source || 'discogs'] || 'Discogs'; }
    // In sentences: the VocaDB family is searched together.
    const SOURCE_TEXT = { ...SOURCE_NAMES, vocadb: 'VocaDB/TouhouDB/UtaiteDB' };
    // Album links the search box (and the 资料来源 clipboard) understands.
    const LINK_SOURCES_TEXT = 'Discogs、Bandcamp、MusicBrainz、Apple Music、Deezer、VocaDB/TouhouDB/UtaiteDB';
    function candidateSourceName(candidate) { return candidate?.sourceLabel || SOURCE_NAMES[candidate?.source || 'discogs'] || candidate?.source || 'Discogs'; }

    // The version fixed by an ID or a link stays first; the rest best match first.
    function candidateOrder(a, b) {
        return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.score || 0) - (a.score || 0);
    }

    const VA_NAME = /^(various(\s+artists?)?|v\.?\s?a\.?|群星|多位艺人|多位藝人|オムニバス|omnibus|compilation)$/i;

    // Album titles from tags often carry release noise: catalog numbers,
    // quality markers, label/year notes. Returns search variants and any
    // catalog number found in brackets.
    function cleanAlbumTitle(title) {
        // NFKC folds full-width punctuation (！？（）) that Discogs stores as ASCII.
        const original = normalizeText(String(title ?? '').normalize('NFKC').replace(ZERO_WIDTH, ''));
        let catno = '';
        let disc = null;
        let text = original.replace(/[[{(]\s*([A-Z]{2,8}[- ]?\d{2,6}[A-Z]?(?:[- ]?CD\d{1,2})?)\s*[\]})]/g, (match, code) => { catno ||= code; return ' '; });
        // Box sets uploaded per disc: "Title Disc 09: Tape & Live (3)", "Title [CD2]".
        text = text.replace(/\s*[-–—:]?\s*[[({]?\s*\b(?:disc|disk|cd)\s*0*(\d{1,2})\b(?:[^\])}:]*[\])}])?(?:\s*[:：\-–—].*)?$/i, (match, number) => { disc = Number(number); return ' '; });
        text = text
            .replace(/[[({][^\])}]*(?:\d{2,3}\s?bit|\d{2,3}(?:\.\d)?\s?khz|flac|mp3|wav|aac|alac|web|cd-?rip|vinyl\s?rip|hi-?res|lossless|320|v0)[^\])}]*[\])}]/gi, ' ')
            // Short year notes only: "(1983)", "(M.A.D., 1983)". A long bracket
            // with a year is part of the title ("(Original Artyfacts … 1965-1968)").
            .replace(/[[({]([^\])}]*\b(?:19|20)\d{2}\b[^\])}]*)[\])}]/g, (match, inner) => (inner.trim().split(/\s+/).length <= 3 ? ' ' : match))
            .replace(/[[({]\s*(?:deluxe|expanded|remaster(?:ed)?|anniversary|bonus tracks?|special|limited|collector'?s)[^\])}]*[\])}]/gi, ' ')
            .replace(/\s{2,}/g, ' ').trim();
        const bare = normalizeText(text.replace(/[[({][^\])}]*[\])}]/g, ' '));
        const variants = [...new Set([text, bare].filter(value => value && value.length >= 2 && value !== original))];
        return { original, cleaned: text || original, bare: bare || text || original, variants, catno, disc };
    }

    function isVariousContext(ctx) {
        if (VA_NAME.test(normalizeText(ctx.artist))) return true;
        const names = ctx.tracks.flatMap(track => track.artists || []).map(normalizeArtistName).filter(Boolean);
        const distinct = new Set(names).size;
        if (ctx.tracks.length >= 3 && distinct >= Math.max(3, Math.ceil(ctx.tracks.length * 0.5))) return true;
        // Untagged files named "01 - Artist - Title" with many different names
        // in front read as a compilation. Only for searching and hints: the
        // names are never written as artists ("leroy - snare of a lifetime
        // (S4y0r1x flip)" is a title, not leroy's track).
        const fronts = fileNameFronts(ctx.tracks);
        return fronts.count >= 3 && fronts.distinct >= Math.max(3, Math.ceil(ctx.tracks.length * 0.5));
    }

    function fileNameFronts(tracks) {
        const fronts = (tracks || []).filter(track => track.fromFileName)
            .map(track => normalizeText(track.title).split(' - '))
            .filter(parts => parts.length >= 2 && parts[0] && normalizeText(parts.slice(1).join(' - ')))
            .map(parts => normalizeArtistName(parts[0]));
        return { count: fronts.length, distinct: new Set(fronts).size };
    }

    // Match keys of a local title: a title taken from "01 - Artist - Title"
    // also matches by the part after the first " - ".
    function titleMatchKeys(track) {
        const text = normalizeText(track?.title);
        const rest = track?.fromFileName && text.includes(' - ') ? text.slice(text.indexOf(' - ') + 3) : '';
        return [...new Set([text, rest].map(normalizeForMatch).filter(Boolean))];
    }

    // Query plan for a search. Plans are tried in order and their results are
    // merged until there are enough candidates (at most three requests).
    function buildDiscogsQueries(ctx, query) {
        if (query) return [{ q: query }];
        const title = cleanAlbumTitle(ctx.album);
        const various = isVariousContext(ctx);
        const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
        const plans = [];
        const add = plan => {
            const key = JSON.stringify(plan);
            if (!plans.some(item => JSON.stringify(item) === key)) plans.push(plan);
        };
        if (ctx.catno || title.catno) add({ catno: ctx.catno || title.catno });
        if (various) {
            // Compilations: Discogs credits them to "Various", while the album
            // artist tag is often a curator, label or the remixed artist; a
            // keyword search with it is the most forgiving first try.
            if (artist) add({ q: `${artist} ${title.bare}` });
            add({ artist: 'Various', release_title: title.cleaned });
            add({ q: title.bare });
            add({ release_title: title.cleaned });
        } else {
            if (artist) add({ artist, release_title: title.original });
            if (artist && title.cleaned !== title.original) add({ artist, release_title: title.cleaned });
            if (artist) add({ q: `${artist} ${title.bare}` });
            const firstArtist = artist.split(/\s+(?:&|and|with|feat\.?|ft\.?|×|x|,)\s+|\s*[,&\/]\s*/i)[0];
            if (firstArtist && firstArtist !== artist) add({ artist: firstArtist, release_title: title.bare });
            add({ release_title: title.bare });
        }
        return plans;
    }

    // Pure lookup: no UI, no form writes. Used by the panel and by the lab hook.

    // =========================================================
    // MusicBrainz（含 Cover Art Archive 封面）与 Apple Music（iTunes 搜索）。
    // 两者都允许网页直接跨域请求，不经过脚本管理器。
    // =========================================================
    const MB_API = 'https://musicbrainz.org/ws/2/';

    // MusicBrainz asks for at most one request per second per address.
    async function mbRequest(path) {
        let response;
        for (let attempt = 0; ; attempt++) {
            await crossTabSlot('musicbrainz', { perMinute: 45, spacing: 1200 });
            try { response = await fetch(`${MB_API}${path}${path.includes('?') ? '&' : '?'}fmt=json`, { credentials: 'omit' }); }
            catch (error) { if (attempt < 1) { await sleep(1500); continue; } throw new Error('连不上 MusicBrainz'); }
            if (response.status !== 503) break;
            if (attempt >= 2) { crossTabCooldown('musicbrainz', 15000); throw new Error('MusicBrainz 暂时限流，请稍后再试'); }
            await sleep(2000 * (attempt + 1));
        }
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`MusicBrainz 返回 HTTP ${response.status}`);
        return response.json();
    }

    const mbPhrase = text => `"${String(text || '').replace(/["\\]/g, '\\$&')}"`;

    function mbCredit(credit) {
        return (credit || []).map(part => ({ name: normalizeText(part.name || part.artist?.name || ''), mbid: part.artist?.id || '', joinphrase: part.joinphrase || '' })).filter(part => part.name);
    }

    function mbToRelease(data) {
        const media = data.media || [];
        const multi = media.length > 1;
        const tracklist = media.flatMap((medium, index) => (medium.tracks || []).map(track => ({
            position: multi ? `${index + 1}-${track.number || track.position}` : String(track.number || track.position || ''),
            title: normalizeText(track.title || track.recording?.title || ''), type_: 'track',
            duration: track.length ? formatSeconds(track.length / 1000) : '',
            artists: mbCredit(track['artist-credit'] || track.recording?.['artist-credit']).map(part => ({ name: part.name, mbid: part.mbid }))
        })));
        const group = data['release-group'] || {};
        const types = [group['primary-type'], ...(group['secondary-types'] || [])].filter(Boolean);
        if (/bootleg/i.test(data.status || '')) types.push('Unofficial Release');
        const formats = [...new Set(media.map(medium => medium.format).filter(Boolean))];
        const date = String(data.date || '');
        const caa = data['cover-art-archive'] || {};
        return {
            id: `mb:${data.id}`, source: 'musicbrainz', title: normalizeText(data.title),
            artists: mbCredit(data['artist-credit']).map(part => ({ name: part.name, mbid: part.mbid })),
            year: Number(date.slice(0, 4)) || '', released: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '', country: data.country || '',
            labels: (data['label-info'] || []).map(info => ({ name: normalizeText(info.label?.name || ''), catno: normalizeText(info['catalog-number'] || ''), mbid: info.label?.id || '' })).filter(label => label.name || label.catno),
            formats: [{ name: formats.join(' + ') || 'Release', descriptions: types }],
            tracklist, genres: [], styles: [],
            thumb: caa.front ? `https://coverartarchive.org/release/${data.id}/front-250` : '',
            images: [],
            // Cover Art Archive: MusicBrainz's community cover archive.
            covers: caa.front ? [{ key: `caa:${data.id}`, source: 'Cover Art Archive', url: `https://coverartarchive.org/release/${data.id}/front` }] : [],
            uri: `https://musicbrainz.org/release/${data.id}`,
            musicbrainz: {
                id: data.id, groupId: group.id || '', barcode: data.barcode || '', status: data.status || '',
                links: (data.relations || []).map(rel => rel.url?.resource).filter(Boolean)
            }
        };
    }

    async function loadMusicBrainzRelease(mbid) {
        const key = `mb:${mbid}`;
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        const data = await mbRequest(`release/${encodeURIComponent(mbid)}?inc=recordings+artist-credits+labels+release-groups+media+url-rels`);
        if (!data) throw new Error('MusicBrainz 上找不到这个条目');
        const release = mbToRelease(data);
        state.discogs.releases.set(key, release);
        return release;
    }

    function albumCloseness(title, ctx) {
        const cleaned = cleanAlbumTitle(ctx.album);
        const keys = [ctx.album, cleaned.cleaned, cleaned.bare].map(normalizeForMatch).filter(Boolean);
        const key = normalizeForMatch(title);
        return keys.includes(key) ? 2 : keys.some(album => key && (key.includes(album) || album.includes(key))) ? 1 : 0;
    }

    async function musicbrainzCandidates(ctx, { query = '', onProgress = null, isCancelled = () => false, onCandidate = null } = {}) {
        const title = cleanAlbumTitle(ctx.album);
        const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
        const plans = query ? [query] : [...new Set([
            ctx.catno ? `catno:${mbPhrase(ctx.catno)}` : '',
            title.bare && artist ? `release:${mbPhrase(title.bare)} AND artist:${mbPhrase(artist)}` : '',
            title.bare ? `release:${mbPhrase(title.bare)}` : ''
        ].filter(Boolean))];
        const found = new Map();
        const tried = [];
        for (const plan of plans) {
            onProgress?.({ phase: 'search', done: tried.length, total: plans.length, label: `MusicBrainz · ${plan}` });
            const result = await mbRequest(`release?query=${encodeURIComponent(plan)}&limit=15`);
            if (isCancelled()) return null;
            tried.push({ plan: { musicbrainz: plan }, count: result?.releases?.length || 0 });
            for (const item of result?.releases || []) if (!found.has(item.id)) found.set(item.id, item);
            if ([...found.values()].some(item => albumCloseness(item.title, ctx) === 2)) break;
        }
        const local = ctx.tracks.length;
        const rank = item => albumCloseness(item.title, ctx) * 10 + (local && Number(item['track-count']) === local ? 5 : 0) + (item.score || 0) / 100;
        const picks = [...found.values()].filter(item => query || albumCloseness(item.title, ctx) > 0)
            .sort((a, b) => rank(b) - rank(a)).slice(0, query ? 4 : 3);
        const candidates = [];
        let firstError = null;
        await Promise.all(picks.map(async pick => {
            let release;
            try { release = await loadMusicBrainzRelease(pick.id); } catch (error) { firstError = firstError || error; return; }
            if (isCancelled()) return;
            const candidate = { ...discogsSummaryFromRelease(release), loaded: true, ...scoreDiscogsRelease(release, ctx) };
            candidates.push(candidate);
            onCandidate?.(candidate);
        }));
        if (!candidates.length && firstError) throw firstError;
        return { candidates, tried, partialError: firstError?.message || (firstError ? String(firstError) : '') };
    }

    // ---- Apple Music (iTunes Search API, about 20 requests a minute)
    async function appleRequest(url) {
        let response;
        for (let attempt = 0; ; attempt++) {
            await crossTabSlot('apple', { perMinute: 18, spacing: 1500 });
            try { response = await fetch(url, { credentials: 'omit' }); break; }
            catch (error) { if (attempt >= 1) throw new Error('连不上 Apple Music'); await sleep(1500); }
        }
        if (response.status === 403 || response.status === 429) { crossTabCooldown('apple', 60000); throw new Error('Apple Music 暂时限流，请稍后再试'); }
        if (!response.ok) throw new Error(`Apple Music 返回 HTTP ${response.status}`);
        return response.json();
    }

    // The Japanese store names genres in Japanese; the genre rules match English.
    const APPLE_GENRES_JA = {
        'エレクトロニック': 'Electronic', 'ダンス': 'Dance', 'アニメ': 'Anime', 'ロック': 'Rock', 'オルタナティブ': 'Alternative', 'ジャズ': 'Jazz',
        'ポップ': 'Pop', 'ヒップホップ/ラップ': 'Hip-Hop/Rap', 'クラシック': 'Classical', 'サウンドトラック': 'Soundtrack', 'ワールド': 'World',
        'R&B/ソウル': 'R&B/Soul', 'インストゥルメンタル': 'Instrumental', 'ニューエイジ': 'New Age', 'ヒーリング': 'Healing', 'アイドル': 'Idol',
        'メタル': 'Metal', 'パンク': 'Punk', 'ブルース': 'Blues', 'レゲエ': 'Reggae', 'イージーリスニング': 'Easy Listening', 'キッズ': "Children's Music"
    };

    // Stores by script: kana -> Japan; Hangul -> Korea; Han only -> mainland
    // China, Taiwan, Japan; anything else -> US, Japan, UK.
    function appleStores(ctx) {
        const text = [ctx.album, ctx.artist, ...ctx.tracks.map(track => track.title)].join(' ');
        if (/[\u3040-\u30ff]/.test(text)) return ['jp', 'us'];
        if (/[\uac00-\ud7af]/.test(text)) return ['kr', 'us'];
        if (/[\u3400-\u9fff]/.test(text)) return ['cn', 'tw', 'jp'];
        return ['us', 'jp', 'gb'];
    }

    const appleAlbumTitle = name => normalizeText(String(name || '').replace(/\s+-\s+(?:Single|EP)$/i, ''));

    function appleLabel(copyright) {
        const match = String(copyright || '').match(/^(?:℗|©|\(P\)|\(C\))?\s*\d{4}(?:\s*[-–]\s*\d{4})?\s+(.+)$/i);
        return match ? normalizeText(match[1].replace(/,?\s*(?:under exclusive licen[cs]e.*|all rights reserved.*|distributed by.*)$/i, '')) : '';
    }

    // The release day in the store's own calendar: midnight east of UTC is the
    // previous day in UTC, so a timestamp at or after 12:00 UTC rounds up.
    function appleReleaseDay(value) {
        const text = String(value || '');
        const match = text.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})/);
        if (!match) return text.slice(0, 10);
        if (Number(match[2]) < 12) return match[1];
        return new Date(Date.parse(`${match[1]}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
    }

    function appleToRelease(collection, songs, store) {
        const name = String(collection.collectionName || '');
        const various = VA_NAME.test(normalizeText(collection.artistName));
        const type = / - Single$/i.test(name) ? 'Single' : / - EP$/i.test(name) ? 'EP' : various ? 'Compilation' : 'Album';
        const tracks = songs.filter(song => song.wrapperType === 'track').sort((a, b) => (a.discNumber - b.discNumber) || (a.trackNumber - b.trackNumber));
        const multi = Math.max(1, ...tracks.map(song => song.discCount || 1)) > 1;
        const date = appleReleaseDay(collection.releaseDate);
        const label = appleLabel(collection.copyright);
        const genre = normalizeText(collection.primaryGenreName || '');
        const cover = String(collection.artworkUrl100 || '').replace(/\/\d+x\d+bb\./, '/3000x3000bb.');
        return {
            id: `am:${collection.collectionId}`, source: 'apple', title: appleAlbumTitle(name), artists: [{ name: normalizeText(collection.artistName) }],
            year: Number(date.slice(0, 4)) || '', released: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '', country: store.toUpperCase(),
            labels: label ? [{ name: label, catno: '' }] : [], formats: [{ name: 'Apple Music', descriptions: [type] }],
            tracklist: tracks.map(song => ({
                position: multi ? `${song.discNumber}-${song.trackNumber}` : String(song.trackNumber), title: normalizeText(song.trackName), type_: 'track',
                duration: song.trackTimeMillis ? formatSeconds(song.trackTimeMillis / 1000) : '', artists: [{ name: normalizeText(song.artistName) }]
            })),
            genres: genre ? [APPLE_GENRES_JA[genre] || genre] : [], styles: [],
            thumb: collection.artworkUrl100 || '', images: [],
            covers: cover ? [{ key: `am:${collection.collectionId}`, source: 'Apple Music', url: cover }] : [],
            uri: String(collection.collectionViewUrl || '').replace(/\?.*$/, ''),
            apple: { id: String(collection.collectionId), store, copyright: collection.copyright || '' }
        };
    }

    async function loadAppleAlbum(collectionId, store = 'us') {
        const key = `am:${collectionId}`;
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        const data = await appleRequest(`https://itunes.apple.com/lookup?id=${encodeURIComponent(collectionId)}&entity=song&country=${store}&limit=200`);
        const [collection, ...songs] = data?.results || [];
        if (!collection) throw new Error('Apple Music 上找不到这个条目');
        const release = appleToRelease(collection, songs, store);
        state.discogs.releases.set(key, release);
        return release;
    }

    async function appleCandidates(ctx, { query = '', onProgress = null, isCancelled = () => false, onCandidate = null } = {}) {
        const title = cleanAlbumTitle(ctx.album);
        const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
        const terms = query ? [query] : [...new Set([artist && title.bare ? `${artist} ${title.bare}` : '', title.bare].filter(Boolean))];
        const found = new Map();
        const tried = [];
        // Further stores only try the first (most specific) term.
        search: for (const [storeIndex, store] of appleStores(ctx).entries()) {
            for (const term of storeIndex ? terms.slice(0, 1) : terms) {
                onProgress?.({ phase: 'search', done: tried.length, total: terms.length * 2, label: `Apple Music · ${term}` });
                const result = await appleRequest(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&country=${store}&limit=15`);
                if (isCancelled()) return null;
                tried.push({ plan: { apple: `${store.toUpperCase()} · ${term}` }, count: result?.resultCount || 0 });
                for (const item of result?.results || []) if (item.collectionId && !found.has(item.collectionId)) found.set(item.collectionId, { ...item, store });
                if ([...found.values()].some(item => albumCloseness(appleAlbumTitle(item.collectionName), ctx) === 2)) break search;
            }
        }
        const local = ctx.tracks.length;
        const rank = item => albumCloseness(appleAlbumTitle(item.collectionName), ctx) * 10 + (local && item.trackCount === local ? 5 : 0);
        const picks = [...found.values()].filter(item => query || albumCloseness(appleAlbumTitle(item.collectionName), ctx) > 0)
            .sort((a, b) => rank(b) - rank(a)).slice(0, query ? 4 : 3);
        const candidates = [];
        let firstError = null;
        await Promise.all(picks.map(async pick => {
            let release;
            try { release = await loadAppleAlbum(pick.collectionId, pick.store); } catch (error) { firstError = firstError || error; return; }
            if (isCancelled()) return;
            const candidate = { ...discogsSummaryFromRelease(release), loaded: true, ...scoreDiscogsRelease(release, ctx) };
            candidates.push(candidate);
            onCandidate?.(candidate);
        }));
        if (!candidates.length && firstError) throw firstError;
        return { candidates, tried, partialError: firstError?.message || (firstError ? String(firstError) : '') };
    }

    // =========================================================
    // Deezer：公开接口，不需要 key，但网页不能直接跨域读取，走跨域通道。
    // VocaDB / TouhouDB / UtaiteDB：同一套公开接口，跨域只对白名单网站开放，
    // 也走跨域通道。都转成和 Discogs 相同的结构，复用打分、合并和填入。
    // =========================================================
    // A 403 that is a web page from the site's CDN, not an answer from its
    // API: Akamai's "Access Denied" (with a Reference number, as Deezer sends
    // to some networks) or Cloudflare's block page. The site refuses this
    // network, usually by IP or region. Unlike a rate limit, waiting does not help.
    function edgeBlockInfo(response) {
        if (!response || Number(response.status) !== 403) return null;
        const raw = String(response.text || '').slice(0, 6000);
        if (!/text\/html/i.test(response.type || '') && !/^\s*</.test(raw)) return null;
        // Akamai writes the page with entities (&#35; &#46;).
        const text = raw.replace(/&#(\d{1,4});/g, (match, code) => String.fromCharCode(Number(code)));
        const reference = (text.match(/Reference\s*#\s*([0-9a-f]+(?:\.[0-9a-f]+){2,})/i) || [])[1] || '';
        if (reference || /errors\.edgesuite\.net/i.test(text) || /<title>\s*Access Denied\s*<\/title>/i.test(text)) return { cdn: 'Akamai', reference };
        if (/cloudflare/i.test(text)) return { cdn: 'Cloudflare', reference: (text.match(/Ray ID:\s*(?:<[^>]+>\s*)*([0-9a-f]{16})/i) || [])[1] || '' };
        return { cdn: '', reference: '' };
    }

    // A refused network is remembered for 30 minutes (all upload pages share
    // it): lookups started on their own skip the source without a request; one
    // you start (search, "只重查", "全部重查") still tries, in case the network changed.
    const SOURCE_BLOCK_MS = 30 * 60 * 1000;
    const sourceBlockKey = slot => `upload-assistant.blocked.${slot}`;
    function readSourceBlock(slot, now = Date.now()) {
        try {
            const raw = JSON.parse(localStorage.getItem(sourceBlockKey(slot)) || 'null');
            return raw && Number(raw.until) > now ? raw : null;
        } catch (error) { return null; }
    }
    function writeSourceBlock(slot, block) {
        try {
            if (block) localStorage.setItem(sourceBlockKey(slot), JSON.stringify(block));
            else localStorage.removeItem(sourceBlockKey(slot));
        } catch (error) { /* ignore */ }
    }
    const sourceBlockedText = label => `${label} 拒绝了当前网络的访问（多半是按 IP 或地区屏蔽，不是限流，等待没有用）。换个网络后点“只重查”，或在设置里关掉 ${label}`;

    async function bridgeJson(url, slot, limits, label) {
        if (!crossFetchAvailable()) throw new Error(`当前安装的脚本不能访问 ${label}，请更新 Dev Loader 或正式脚本`);
        if (readSourceBlock(slot) && !state.discogs?.lookupManual) throw new Error(`${sourceBlockedText(label)}。30 分钟内不会自动再查`);
        await crossTabSlot(slot, limits);
        let response;
        try { response = await crossFetch(url); }
        catch (error) {
            const text = String(error?.message || '');
            throw new Error(/不允许扩展/.test(text) ? text : /拦截/.test(text) ? `${label} 请求被拦截，请更新 Dev Loader 或正式脚本` : /超时/.test(text) ? `连接 ${label} 超时` : `连不上 ${label}`);
        }
        const block = edgeBlockInfo(response);
        if (block) {
            writeSourceBlock(slot, { until: Date.now() + SOURCE_BLOCK_MS, cdn: block.cdn, reference: block.reference });
            log('Sources', `${label} refused this network (${block.cdn || 'HTTP 403 page'})`, block.reference || '');
            throw new Error(sourceBlockedText(label));
        }
        if (response.status === 429 || response.status === 403) { crossTabCooldown(slot, 60000); throw new Error(`${label} 暂时限流，请稍后再试`); }
        if (response.status >= 200 && response.status < 300 && readSourceBlock(slot)) writeSourceBlock(slot, null);
        if (response.status === 404) throw new Error(`${label} 上找不到这个条目`);
        if (response.status < 200 || response.status >= 300) throw new Error(`${label} 返回 HTTP ${response.status}`);
        try { return JSON.parse(response.text); } catch (error) { throw new Error(`${label} 返回了无法识别的数据`); }
    }

    // Load the chosen candidates in parallel; each shows up when compared.
    async function loadPicks(picks, load, ctx, { isCancelled, onCandidate, tried }) {
        const candidates = [];
        let firstError = null;
        await Promise.all(picks.map(async pick => {
            let release;
            try { release = await load(pick); } catch (error) { firstError = firstError || error; return; }
            if (isCancelled()) return;
            const candidate = { ...discogsSummaryFromRelease(release), loaded: true, ...scoreDiscogsRelease(release, ctx) };
            candidates.push(candidate);
            onCandidate?.(candidate);
        }));
        if (!candidates.length && firstError) throw firstError;
        return { candidates, tried, partialError: firstError?.message || (firstError ? String(firstError) : '') };
    }

    async function deezerRequest(path) {
        const data = await bridgeJson(`https://api.deezer.com${path}`, 'deezer', { perMinute: 40, spacing: 300 }, 'Deezer');
        if (data?.error) {
            if (Number(data.error.code) === 4) { crossTabCooldown('deezer', 10000); throw new Error('Deezer 暂时限流，请稍后再试'); }
            if (Number(data.error.code) === 800) throw new Error('Deezer 上找不到这个条目');
            throw new Error(`Deezer：${data.error.message || '请求失败'}`);
        }
        return data;
    }

    function deezerToRelease(album, tracks) {
        const type = { album: 'Album', ep: 'EP', single: 'Single', compile: 'Compilation' }[album.record_type] || 'Album';
        const albumArtist = normalizeText(album.artist?.name || '');
        const multi = Math.max(1, ...tracks.map(track => track.disk_number || 1)) > 1;
        const day = String(album.release_date || '');
        const cover = album.cover_xl || album.cover_big || '';
        return {
            id: `dz:${album.id}`, source: 'deezer', title: normalizeText(album.title), artists: albumArtist ? [{ name: albumArtist }] : [],
            year: Number(day.slice(0, 4)) || '', released: /^\d{4}-\d{2}-\d{2}$/.test(day) && !/^0000/.test(day) ? day : '', country: '',
            labels: album.label ? [{ name: normalizeText(album.label), catno: '' }] : [],
            formats: [{ name: 'Deezer', descriptions: [type === 'Album' && VA_NAME.test(albumArtist) ? 'Compilation' : type] }],
            tracklist: tracks.map((track, index) => {
                const artist = normalizeText(track.artist?.name || '');
                return {
                    position: multi ? `${track.disk_number || 1}-${track.track_position || index + 1}` : String(track.track_position || index + 1),
                    title: normalizeText(track.title), duration: formatSeconds(Number(track.duration)), type_: 'track',
                    artists: artist && artist !== albumArtist ? [{ name: artist }] : []
                };
            }),
            genres: (album.genres?.data || []).map(genre => normalizeText(genre.name)).filter(Boolean), styles: [],
            thumb: album.cover_medium || '', images: [],
            covers: cover ? [{ key: `dz:${album.id}`, source: 'Deezer', url: cover }] : [],
            uri: album.link || `https://www.deezer.com/album/${album.id}`,
            deezer: { upc: album.upc || '' }
        };
    }

    async function loadDeezerAlbum(id) {
        const key = `dz:${id}`;
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        const album = await deezerRequest(`/album/${encodeURIComponent(id)}`);
        // The album's own track list has no disc numbers; this one does.
        const list = await deezerRequest(`/album/${encodeURIComponent(id)}/tracks?limit=200`).catch(() => null);
        const release = deezerToRelease(album, list?.data?.length ? list.data : album.tracks?.data || []);
        state.discogs.releases.set(key, release);
        return release;
    }

    async function deezerCandidates(ctx, { query = '', onProgress = null, isCancelled = () => false, onCandidate = null } = {}) {
        const title = cleanAlbumTitle(ctx.album);
        const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
        const terms = query ? [query] : [...new Set([artist && title.bare ? `artist:"${artist}" album:"${title.bare}"` : '', title.bare].filter(Boolean))];
        const found = new Map();
        const tried = [];
        for (const term of terms) {
            onProgress?.({ phase: 'search', done: tried.length, total: terms.length, label: `Deezer · ${term}` });
            const result = await deezerRequest(`/search/album?q=${encodeURIComponent(term)}&limit=15`);
            if (isCancelled()) return null;
            tried.push({ plan: { deezer: term }, count: result?.data?.length || 0 });
            for (const item of result?.data || []) if (item.id && !found.has(item.id)) found.set(item.id, item);
            if ([...found.values()].some(item => albumCloseness(item.title, ctx) === 2)) break;
        }
        const local = ctx.tracks.length;
        const rank = item => albumCloseness(item.title, ctx) * 10 + (local && item.nb_tracks === local ? 5 : 0);
        const picks = [...found.values()].filter(item => query || albumCloseness(item.title, ctx) > 0)
            .sort((a, b) => rank(b) - rank(a)).slice(0, query ? 4 : 3);
        return loadPicks(picks, item => loadDeezerAlbum(item.id), ctx, { isCancelled, onCandidate, tried });
    }

    const VOCA_SITES = {
        vocadb: { host: 'https://vocadb.net', name: 'VocaDB' },
        touhoudb: { host: 'https://touhoudb.com', name: 'TouhouDB' },
        utaitedb: { host: 'https://utaitedb.net', name: 'UtaiteDB' }
    };

    function vocaRequest(site, path) {
        return bridgeJson(`${VOCA_SITES[site].host}/api${path}`, `vocadb-${site}`, { perMinute: 30, spacing: 500 }, VOCA_SITES[site].name);
    }

    // A VocaDB artistString ("喜々, 朽チ縄", "P feat. V") is split at ", " only
    // where every part is one of the listed main artists (producer, circle,
    // band, vocalist; not characters, illustrators or support roles).
    function vocaCreditNames(credit, entries) {
        const listed = new Set((entries || [])
            .filter(entry => !entry.isSupport && /Producer|Circle|Band|Vocalist|Unknown/.test(entry.categories || '') && !/^unknown\b/i.test(entry.name || ''))
            .map(entry => normalizeArtistName(entry.name || '')).filter(Boolean));
        return splitFeatCredit(normalizeText(credit || '')).flatMap(name => {
            const pieces = name.split(/\s*,\s*/).map(piece => normalizeText(piece)).filter(Boolean);
            return pieces.length > 1 && pieces.every(piece => listed.has(normalizeArtistName(piece))) ? pieces : [name];
        });
    }

    function vocaToRelease(site, album) {
        const date = album.releaseDate || {};
        const pad = value => String(value).padStart(2, '0');
        const tracks = (album.tracks || []).slice().sort((a, b) => ((a.discNumber || 1) - (b.discNumber || 1)) || ((a.trackNumber || 0) - (b.trackNumber || 0)));
        const multi = Math.max(1, ...tracks.map(track => track.discNumber || 1)) > 1;
        // A doujin release names its circle where a label would be.
        const labels = (album.artists || []).filter(entry => /Label|Circle/.test(entry.categories || '')).map(entry => ({ name: normalizeText(entry.name), catno: '' }));
        if (album.catalogNumber) { if (labels.length) labels[0].catno = album.catalogNumber; else labels.push({ name: '', catno: album.catalogNumber }); }
        const type = { Single: 'Single', EP: 'EP', Compilation: 'Compilation' }[album.discType] || 'Album';
        const credit = normalizeText(album.artistString || '');
        const siteName = VOCA_SITES[site].name;
        return {
            id: `vd:${site}:${album.id}`, source: 'vocadb', title: normalizeText(album.name || album.defaultName),
            artists: VA_NAME.test(credit) ? [{ name: 'Various Artists' }] : vocaCreditNames(credit, album.artists).map(name => ({ name })),
            year: date.year || '', released: date.year && date.month && date.day ? `${date.year}-${pad(date.month)}-${pad(date.day)}` : '', country: '',
            labels, formats: [{ name: siteName, descriptions: [type] }],
            tracklist: tracks.map((track, index) => ({
                position: multi ? `${track.discNumber || 1}-${track.trackNumber || index + 1}` : String(track.trackNumber || index + 1),
                title: normalizeText(track.name), duration: track.song?.lengthSeconds ? formatSeconds(track.song.lengthSeconds) : '', type_: 'track',
                artists: track.song?.artistString ? vocaCreditNames(track.song.artistString, track.song.artists).map(name => ({ name })) : []
            })),
            genres: [], styles: (album.tags || []).map(entry => normalizeText(entry.tag?.name || '')).filter(Boolean),
            thumb: album.mainPicture?.urlThumb || '', images: [],
            covers: album.mainPicture?.urlOriginal ? [{ key: `vd:${site}:${album.id}`, source: siteName, url: album.mainPicture.urlOriginal }] : [],
            uri: `${VOCA_SITES[site].host}/Al/${album.id}`,
            vocadb: { site, siteName, names: (album.names || []).map(entry => normalizeText(entry.value)).filter(Boolean) }
        };
    }

    async function loadVocaAlbum(site, id) {
        if (!VOCA_SITES[site]) throw new Error('不认识的 VocaDB 系站点');
        const key = `vd:${site}:${id}`;
        if (state.discogs.releases.has(key)) return state.discogs.releases.get(key);
        const album = await vocaRequest(site, `/albums/${encodeURIComponent(id)}?fields=Artists,Tracks,MainPicture,Names,Tags&songFields=Artists&lang=Default`);
        const release = vocaToRelease(site, album);
        state.discogs.releases.set(key, release);
        return release;
    }

    // One search on each of the three sites; details only for close titles
    // (any of an entry's names counts: Japanese, romaji, English).
    async function vocadbCandidates(ctx, { query = '', onProgress = null, isCancelled = () => false, onCandidate = null } = {}) {
        const term = query || cleanAlbumTitle(ctx.album).bare || ctx.album;
        const tried = [];
        const found = [];
        const searchAll = async words => {
            onProgress?.({ phase: 'search', done: 0, total: 1, label: `VocaDB 系 · ${words}` });
            await Promise.all(Object.keys(VOCA_SITES).map(async site => {
                try {
                    const result = await vocaRequest(site, `/albums?query=${encodeURIComponent(words)}&maxResults=10&nameMatchMode=Auto&lang=Default`);
                    tried.push({ plan: { [site]: words }, count: result?.items?.length || 0 });
                    for (const item of result?.items || []) found.push({ ...item, site });
                } catch (error) { tried.push({ plan: { [site]: words }, count: 0, error: error.message || String(error) }); }
            }));
        };
        await searchAll(term);
        if (isCancelled()) return null;
        const failed = tried.filter(item => item.error);
        if (failed.length === Object.keys(VOCA_SITES).length) throw new Error(failed[0].error);
        // "艺人 专辑" typed in the box: these sites search album names only, so
        // try the words after the first ones, then all but the last word.
        const words = query ? query.split(/\s+/).filter(Boolean) : [];
        if (!found.length && words.length > 1) {
            const variants = [...words.slice(1).map((word, index) => words.slice(index + 1).join(' ')), words.slice(0, -1).join(' ')]
                .filter((variant, index, list) => variant && list.indexOf(variant) === index).slice(0, 3);
            for (const variant of variants) {
                await searchAll(variant);
                if (isCancelled()) return null;
                if (found.length) break;
            }
        }
        const closeness = item => Math.max(0, ...[item.name, item.defaultName, ...String(item.additionalNames || '').split(',')].map(name => albumCloseness(normalizeText(name || ''), ctx)));
        const picks = found.filter(item => query || closeness(item) > 0).sort((a, b) => closeness(b) - closeness(a)).slice(0, query ? 4 : 3);
        return loadPicks(picks, item => loadVocaAlbum(item.site, item.id), ctx, { isCancelled, onCandidate, tried });
    }

    // Links pasted into the search box.
    function parseOtherRef(text) {
        const value = String(text || '');
        const mb = value.match(/musicbrainz\.org\/release\/([0-9a-f-]{36})/i);
        if (mb) return { type: 'musicbrainz', key: `mb:${mb[1].toLowerCase()}` };
        const apple = value.match(/(?:music|itunes)\.apple\.com\/([a-z]{2})\/album\/(?:[^/\s]+\/)?(\d+)/i);
        if (apple) return { type: 'apple', key: `am:${apple[2]}`, store: apple[1].toLowerCase() };
        const deezer = value.match(/deezer\.com\/(?:[a-z]{2}\/)?album\/(\d+)/i);
        if (deezer) return { type: 'deezer', key: `dz:${deezer[1]}` };
        const voca = value.match(/(vocadb|touhoudb|utaitedb)\.(?:net|com)\/(?:Al|Album\/Details)\/(\d+)/i);
        if (voca) return { type: 'vocadb', key: `vd:${voca[1].toLowerCase()}:${voca[2]}` };
        return null;
    }

    // only: search just this one source (a chip); the caller keeps the rest.
    async function discogsLookupCore(ctx, { query = '', sourceRef = null, onProgress = null, isCancelled = () => false, only = '', onPartial = null, onSources = null } = {}) {
        const manualRef = query ? (parseOtherRef(query) || parseDiscogsRef(query) || parseBandcampRef(query)) : null;
        // A link asks for that release and every other source.
        if (manualRef) only = '';
        let exact = null;
        if (manualRef) exact = { ref: manualRef, source: 'manual' };
        // One source again: a version fixed by an ID or link is in the kept list.
        else if (only) exact = null;
        else if (!query && ctx.releaseId && state.discogs.token) exact = { ref: { type: 'release', id: ctx.releaseId }, source: 'tag' };
        else if (!query && sourceRef && (sourceRef.type === 'bandcamp' || state.discogs.token)) exact = { ref: sourceRef, source: 'link' };
        if (!exact && !query && !ctx.album) return { status: 'idle', candidates: [], queries: [] };
        // A typed query and no files yet: rank by how close titles are to the query.
        if (query && !manualRef && !ctx.album) ctx = { ...ctx, album: query };

        // The ID / link fixes the version. The other sources are still searched
        // for the same album (merged card, more covers): by the tags, or by
        // this release's own title and artist when there are no files yet.
        let pinned = null;
        if (exact) {
            onProgress?.({ phase: 'release', done: 0, total: 1 });
            const release = exact.ref.type === 'bandcamp' ? await loadBandcampAlbum(exact.ref.url)
                : exact.ref.type === 'apple' ? await loadAppleAlbum(exact.ref.key.slice(3), exact.ref.store)
                : exact.ref.key ? await loadDiscogsRelease(exact.ref.key)
                : await loadDiscogsRelease(await resolveDiscogsRef(exact.ref));
            pinned = { ...discogsSummaryFromRelease(release), loaded: true, ...scoreDiscogsRelease(release, ctx), pinned: true };
            onProgress?.({ phase: 'release', done: 1, total: 1 });
            if (isCancelled()) return null;
            onPartial?.([pinned]);
            if (!ctx.album) ctx = { ...ctx, album: normalizeText(release.title), artist: ctx.artist || pinned.artist };
            query = '';
        }

        // Every source is searched at the same time; each candidate is shown
        // as soon as it has been compared with the local tracks, best first.
        const reported = new Map(pinned ? [[pinned.id, pinned]] : []);
        const report = list => {
            for (const candidate of list) if (candidate?.loaded) reported.set(candidate.id, candidate);
            onPartial?.([...reported.values()].sort(candidateOrder));
        };
        // The pinned version's own source is not searched again (it would only
        // find other pressings, and Discogs' quota is shared by every tab).
        const pinnedSource = pinned ? pinned.source || 'discogs' : '';
        const want = key => !only || key === only;
        // A source turned off in the settings is still searched when asked for by itself.
        const enabled = key => only === key || (key === 'bandcamp' ? Boolean(state.discogs.bandcamp) : state.discogs[key] !== false);
        const sources = {
            discogs: !want('discogs') ? 'skipped' : pinnedSource === 'discogs' ? 'done' : state.discogs.token ? 'busy' : 'skipped',
            bandcamp: !want('bandcamp') ? 'off' : pinnedSource === 'bandcamp' ? 'done' : enabled('bandcamp') && (ctx.album || query) ? 'busy' : 'off',
            musicbrainz: !want('musicbrainz') ? 'off' : pinnedSource === 'musicbrainz' ? 'done' : enabled('musicbrainz') && (ctx.album || query) ? 'busy' : 'off',
            apple: !want('apple') ? 'off' : pinnedSource === 'apple' ? 'done' : enabled('apple') && (ctx.album || query) ? 'busy' : 'off',
            deezer: !want('deezer') ? 'off' : pinnedSource === 'deezer' ? 'done' : enabled('deezer') && (ctx.album || query) ? 'busy' : 'off',
            vocadb: !want('vocadb') ? 'off' : pinnedSource === 'vocadb' ? 'done' : enabled('vocadb') && (ctx.album || query) ? 'busy' : 'off'
        };
        // One source again: report only that one (the others keep their state).
        const emitSources = () => onSources?.(only ? { [only]: sources[only] } : { ...sources });
        emitSources();
        const searchDiscogs = async () => {
            const plans = buildDiscogsQueries(ctx, query);
            const byId = new Map();
            const tried = [];
            for (const plan of plans) {
                if (byId.size >= 8) break;
                const params = new URLSearchParams({ type: 'release', per_page: '12' });
                for (const [key, value] of Object.entries(plan)) if (value) params.set(key, value);
                onProgress?.({ phase: 'search', done: tried.length, total: plans.length, label: Object.values(plan).join(' · ') });
                const result = await discogsRequest(`/database/search?${params}`);
                if (isCancelled()) return null;
                tried.push({ plan, count: result?.results?.length || 0 });
                for (const item of result?.results || []) {
                    if (DISCOGS_BLOCKLIST.has(String(item.id))) continue;
                    if (!byId.has(String(item.id))) byId.set(String(item.id), { ...discogsSummaryFromSearch(item), score: 0, reasons: [], strong: false });
                }
                // Merge results from up to three plans: one plan is often too
                // narrow (title variants, compilation credits, catalog numbers).
                // While nothing is found, keep going through the plan (max five).
                if (byId.size >= 6 || (tried.length >= 3 && byId.size > 0) || tried.length >= 5) break;
            }
            // Popular albums have dozens of pressings and the first search page
            // is often bootlegs or reissues: add the master's main release.
            const masterCounts = new Map();
            for (const candidate of byId.values()) if (candidate.masterId) masterCounts.set(candidate.masterId, (masterCounts.get(candidate.masterId) || 0) + 1);
            const masterIds = [...masterCounts.entries()].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id]) => id);
            const mainIds = new Set();
            for (const masterId of masterIds) {
                onProgress?.({ phase: 'search', done: tried.length, total: plans.length, label: 'master' });
                const master = await loadDiscogsMaster(masterId).catch(() => null);
                if (isCancelled()) return null;
                if (!master?.main_release || DISCOGS_BLOCKLIST.has(String(master.main_release))) continue;
                const id = String(master.main_release);
                mainIds.add(id);
                if (!byId.has(id)) byId.set(id, { id, title: normalizeText(master.title), artist: (master.artists || []).map(artist => cleanDiscogsName(artist.name)).join(', '), year: master.year || '', masterId, format: '', label: '', thumb: '', uri: `https://www.discogs.com/release/${id}`, score: 0, reasons: [], strong: false });
            }
            // Compare main releases first and bootlegs last.
            const rank = candidate => (mainIds.has(candidate.id) ? 0 : /unofficial/i.test(candidate.format || '') ? 2 : 1);
            const candidates = [...byId.values()].map((candidate, index) => ({ candidate, index }))
                .sort((a, b) => rank(a.candidate) - rank(b.candidate) || a.index - b.index).map(item => item.candidate);
            const detailCount = Math.min(mainIds.size ? 6 : 5, candidates.length);
            // Compare the top candidates in parallel; each shows up when ready.
            let compared = 0;
            let detailError = null;
            onProgress?.({ phase: 'compare', done: 0, total: detailCount });
            await Promise.all(candidates.slice(0, detailCount).map(async candidate => {
                let release;
                try { release = await loadDiscogsRelease(candidate.id); } catch (error) { detailError = detailError || error; return; }
                if (isCancelled()) return;
                // Absurdly long titles or tracklists: never the album being uploaded.
                if (release?.uaOversize) { candidate.hidden = true; compared++; return; }
                Object.assign(candidate, discogsSummaryFromRelease(release), { thumb: candidate.thumb || discogsSummaryFromRelease(release).thumb, loaded: true }, scoreDiscogsRelease(release, ctx));
                report([candidate]);
                onProgress?.({ phase: 'compare', done: ++compared, total: detailCount, label: candidate.title });
            }));
            if (isCancelled()) return null;
            if (detailError && !compared) throw detailError;
            onProgress?.({ phase: 'compare', done: detailCount, total: detailCount });
            for (const candidate of candidates) {
                // Only a tie-breaker: being the main release is no evidence by itself.
                if (mainIds.has(candidate.id) && candidate.loaded && (candidate.titleOk || candidate.score >= 40)) { candidate.score += 4; candidate.reasons = [...candidate.reasons, '主版本']; }
            }
            // Nothing fits: titles with odd characters (zero-width joiners, typos)
            // defeat Discogs' title index, but the artist credit still finds them.
            const fallbackArtist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
            const nothingFits = !candidates.some(candidate => (candidate.score || 0) >= 45 || (candidate.titleOk && candidate.artistOk));
            if (!query && nothingFits && fallbackArtist && !tried.some(item => item.plan.q === fallbackArtist)) {
                onProgress?.({ phase: 'search', done: tried.length, total: tried.length + 1, label: fallbackArtist });
                const params = new URLSearchParams({ type: 'release', per_page: '25', q: fallbackArtist });
                const result = await discogsRequest(`/database/search?${params}`);
                if (isCancelled()) return null;
                tried.push({ plan: { q: fallbackArtist }, count: result?.results?.length || 0 });
                const albumKeys = [ctx.album, cleanAlbumTitle(ctx.album).bare].map(normalizeForMatch).filter(Boolean);
                const closeness = item => {
                    const title = normalizeForMatch(item.title);
                    return albumKeys.some(key => key === title) ? 2 : albumKeys.some(key => key && (title.includes(key) || key.includes(title))) ? 1 : 0;
                };
                const fresh = (result?.results || []).map(item => discogsSummaryFromSearch(item))
                    .filter(item => !byId.has(item.id) && !DISCOGS_BLOCKLIST.has(String(item.id)) && closeness(item) > 0)
                    .sort((a, b) => closeness(b) - closeness(a)).slice(0, 3);
                for (let index = 0; index < fresh.length; index++) {
                    onProgress?.({ phase: 'compare', done: index, total: fresh.length, label: fresh[index].title });
                    const release = await loadDiscogsRelease(fresh[index].id);
                    if (isCancelled()) return null;
                    if (release?.uaOversize) continue;
                    const candidate = { ...fresh[index], ...discogsSummaryFromRelease(release), thumb: fresh[index].thumb || discogsSummaryFromRelease(release).thumb, loaded: true, ...scoreDiscogsRelease(release, ctx) };
                    byId.set(candidate.id, candidate);
                    candidates.push(candidate);
                    report([candidate]);
                }
            }
            return { candidates: candidates.filter(candidate => !candidate.hidden), tried };
        };
        const bandcamp = { searched: sources.bandcamp === 'busy', error: '' };
        const sourceErrors = {};
        let discogsError = null;
        const settle = (name, promise) => promise.then(part => {
            sources[name] = part?.partialError ? 'error' : 'done';
            if (part?.partialError) {
                if (name === 'bandcamp') bandcamp.error = part.partialError;
                else if (name === 'discogs') discogsError = new Error(part.partialError);
                else sourceErrors[name] = part.partialError;
            }
            emitSources();
            return part;
        }, error => {
            sources[name] = 'error';
            emitSources();
            if (name === 'discogs') discogsError = error;
            else if (name === 'bandcamp') bandcamp.error = error.message || String(error);
            else sourceErrors[name] = error.message || String(error);
            return null;
        });
        const onCandidate = candidate => report([candidate]);
        const [discogsPart, bandcampPart, musicbrainzPart, applePart, deezerPart, vocadbPart] = await Promise.all([
            sources.discogs === 'busy' ? settle('discogs', searchDiscogs()) : null,
            bandcamp.searched ? settle('bandcamp', bandcampCandidates(ctx, { query, onProgress, isCancelled, onCandidate })) : null,
            sources.musicbrainz === 'busy' ? settle('musicbrainz', musicbrainzCandidates(ctx, { query, onProgress, isCancelled, onCandidate })) : null,
            sources.apple === 'busy' ? settle('apple', appleCandidates(ctx, { query, onProgress, isCancelled, onCandidate })) : null,
            sources.deezer === 'busy' ? settle('deezer', deezerCandidates(ctx, { query, onProgress, isCancelled, onCandidate })) : null,
            sources.vocadb === 'busy' ? settle('vocadb', vocadbCandidates(ctx, { query, onProgress, isCancelled, onCandidate })) : null
        ]);
        if (isCancelled()) return null;
        const others = [bandcampPart, musicbrainzPart, applePart, deezerPart, vocadbPart].flatMap(part => part?.candidates || []);
        if (discogsError && !others.length && !pinned && !only) throw discogsError;
        const byId = new Map();
        for (const candidate of [...(pinned ? [pinned] : []), ...(discogsPart?.candidates || []), ...others]) if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
        const candidates = [...byId.values()].sort(candidateOrder);
        // Several sources can each hold this album: count strong matches per
        // source, so the same album on Discogs and Apple Music isn't "two versions".
        const strongBySource = new Map();
        for (const candidate of candidates.filter(candidate => candidate.strong)) {
            const source = candidate.source || 'discogs';
            strongBySource.set(source, [...(strongBySource.get(source) || []), candidate]);
        }
        const searched = { discogs: sources.discogs !== 'skipped', bandcamp: sources.bandcamp !== 'off', musicbrainz: sources.musicbrainz !== 'off', apple: sources.apple !== 'off', deezer: sources.deezer !== 'off', vocadb: sources.vocadb !== 'off' };
        if (pinned) {
            return {
                status: 'ready', exact: true, matchSource: exact.source, candidates, confident: true, ambiguousStrong: 0,
                queries: [discogsPart, bandcampPart, musicbrainzPart, applePart, deezerPart, vocadbPart].flatMap(part => part?.tried || []), bandcamp, sourceErrors,
                discogsError: discogsError ? (discogsError.message || String(discogsError)) : '', searched
            };
        }
        const topSource = candidates[0]?.source || 'discogs';
        const strong = strongBySource.get(topSource) || [];
        const confident = Boolean(candidates[0]?.strong) && strong.length === 1;
        return {
            status: candidates.length ? 'ready' : 'empty', exact: false, matchSource: 'search', candidates, confident,
            ambiguousStrong: strong.length > 1 ? strong.length : 0,
            queries: [discogsPart, bandcampPart, musicbrainzPart, applePart, deezerPart, vocadbPart].flatMap(part => part?.tried || []), bandcamp, sourceErrors,
            discogsError: discogsError ? (discogsError.message || String(discogsError)) : '',
            searched
        };
    }

    // trigger: 'files' (after tags were read), 'source' (a Discogs link appeared
    // in 资料来源), 'manual' (search box), 'refresh', 'requery' (one source again).
    // only: search just this source. merge: keep the other sources' results (a
    // chip); a one-source search with its own keywords starts a new list.
    async function runDiscogsLookup({ trigger = 'files', query = '', only = '', merge = false, bandcampOnly = false } = {}) {
        if (bandcampOnly && !only) only = 'bandcamp';
        // Started by you: a source that refused this network gets one more try.
        state.discogs.lookupManual = trigger !== 'files';
        const ctx = discogsAlbumContext();
        const chipOnly = Boolean(only) && (merge || !query);
        // Is it on NetEase already? Runs beside the lookup (NetEase has its own quota).
        if (ctx.tracks.length && !chipOnly) checkNeteaseExisting().catch(() => {});
        // One source again: with the keywords of the last search (a link fixed
        // one release; the kept list has it).
        if (chipOnly && !query) {
            const last = state.discogs.lastQuery || '';
            if (last && !parseOtherRef(last) && !parseDiscogsRef(last) && !parseBandcampRef(last)) query = last;
        }
        if (!chipOnly) state.discogs.lastQuery = query;
        if (only === 'discogs' && !state.discogs.token) { state.discogs.needsToken = true; showToast('Discogs 需要先填写个人 token'); renderDiscogsPanel(); return; }
        // No files and no keywords: search by the fixed version's title, as the first lookup did.
        if (chipOnly && !query && !ctx.album) {
            const fixed = state.discogs.candidates.find(candidate => candidate.pinned);
            if (fixed) Object.assign(ctx, { album: normalizeText(fixed.title || ''), artist: ctx.artist || fixed.artist || '' });
        }
        if (only && !query && !ctx.album) {
            if (chipOnly && state.discogs.candidates.length) showToast('请先上传带标签的音频，或在上方输入“艺人 专辑”。', 'info');
            else setDiscogsStatus('idle', '请先上传带标签的音频，或在上方输入“艺人 专辑”。');
            return;
        }
        // Discogs rejects unauthenticated API calls since 2026-12-01. Without a
        // token, search the other sources only (or explain when a Discogs link was given).
        let tokenNote = '';
        if (!state.discogs.token && !only && !(query && (parseBandcampRef(query) || parseOtherRef(query)))) {
            state.discogs.needsToken = true;
            const ref = query ? parseDiscogsRef(query) : (discogsRefFromSource() || (ctx.releaseId ? { type: 'release', id: ctx.releaseId } : null));
            const others = state.discogs.bandcamp || state.discogs.musicbrainz !== false || state.discogs.apple !== false || state.discogs.deezer !== false || state.discogs.vocadb !== false;
            // A Discogs link typed into the search box asks for exactly that
            // release: nothing else to do without a token. An ID in the tags or a
            // link in 资料来源 is only a hint: search the other sources.
            if ((query && ref && ref.type !== 'bandcamp') || !others) {
                state.discogs.runId++;
                setDiscogsStatus('error', 'Discogs 从 12 月 1 日起要求个人 token，填写后才能查询');
                return;
            }
            tokenNote = ref && ref.type !== 'bandcamp' ? '没填 Discogs token：标签或资料来源里的 Discogs 版本读不了' : '没填 Discogs token，这次没查 Discogs';
        }
        const token = ++state.discogs.runId;
        state.discogs.lastContextKey = `${ctx.album}|${ctx.artist}|${ctx.tracks.length}`;
        state.discogs.progress = null;
        // One source again: everything else stays (and versions fixed by an ID
        // or link); any other search starts from an empty list.
        const prev = { matchSource: state.discogs.matchSource, queries: state.discogs.lastQueries || [], bandcampSearched: Boolean(state.discogs.bandcampSearched) };
        const keep = chipOnly ? state.discogs.candidates.filter(candidate => candidate.pinned || (candidate.source || 'discogs') !== only) : [];
        const pinnedIds = new Set(keep.filter(candidate => candidate.pinned).map(candidate => candidate.id));
        const withKept = list => {
            const merged = new Map(keep.map(candidate => [candidate.id, candidate]));
            for (const candidate of list) if (!pinnedIds.has(candidate.id)) merged.set(candidate.id, candidate);
            return [...merged.values()].sort(candidateOrder);
        };
        // Fresh data for the source asked for again (Discogs releases stay
        // cached: its quota is shared by every upload page).
        const releasePrefix = { bandcamp: 'bc:', musicbrainz: 'mb:', apple: 'am:', deezer: 'dz:', vocadb: 'vd:' }[only];
        if (chipOnly && releasePrefix) for (const id of [...state.discogs.releases.keys()]) if (String(id).startsWith(releasePrefix) && !pinnedIds.has(id)) state.discogs.releases.delete(id);
        state.discogs.candidates = keep;
        if (!chipOnly) state.mergePick = { choice: {}, links: {}, open: '' };
        if (!keep.some(candidate => candidate.id === state.discogs.selectedId)) state.discogs.selectedId = keep[0]?.id || null;
        state.discogs.userPicked = keep.some(candidate => candidate.id === state.discogs.userPicked) ? state.discogs.userPicked : '';
        state.discogs.confident = false;
        state.discogs.weak = false;
        state.discogs.matchSource = '';
        if (!chipOnly) { state.discogs.sourceStatus = {}; state.discogs.sourceErrors = {}; }
        state.discogs.cachedAt = 0;
        // While one source runs again, the other chips stay as they were.
        state.discogs.requeryOnly = chipOnly ? only : '';
        const searching = () => {
            const busy = Object.entries(state.discogs.sourceStatus || {}).filter(([, value]) => value === 'busy').map(([key]) => SOURCE_TEXT[key] || key);
            const found = state.discogs.candidates.length;
            return `正在查询 ${busy.length ? busy.join('、') : (only ? SOURCE_TEXT[only] || only : 'Discogs')}…${found ? `（已找到 ${found} 个，最匹配的排在最前）` : ''}`;
        };
        // Fill as soon as the best match is certain; again when another source
        // joins the same album (the merged values may change).
        let earlyFilled = '';
        const earlyChanged = new Set();
        const earlyFill = () => {
            if (token !== state.discogs.runId || !state.discogs.autoFill || trigger === 'manual' || state.discogs.userPicked || !provisionalConfident()) return;
            const id = String(state.discogs.selectedId || '');
            const release = id ? state.discogs.releases.get(id) : null;
            if (!release) return;
            const key = `${id}|${(computeMergeGroup()?.members || []).map(member => member.id).join(',')}`;
            if (key === earlyFilled) return;
            earlyFilled = key;
            for (const field of autoFillFromRelease(release, { early: true })) earlyChanged.add(field);
        };
        const planned = only ? [only]
            : [state.discogs.token ? 'discogs' : '', state.discogs.bandcamp ? 'bandcamp' : '', ...['musicbrainz', 'apple', 'deezer', 'vocadb'].filter(key => state.discogs[key] !== false)].filter(Boolean);
        setDiscogsStatus('searching', `正在查询 ${planned.map(key => SOURCE_TEXT[key] || key).join('、') || 'Discogs'}…`);
        try {
            const sourceRef = query || only ? null : discogsRefFromSource();
            const useCache = !query && !only && !sourceRef && trigger !== 'refresh';
            if (trigger === 'refresh') state.discogs.releases.clear();
            const cachedResult = useCache ? loadLookupCache(ctx) : null;
            const result = cachedResult || await discogsLookupCore(ctx, {
                query,
                only,
                sourceRef,
                isCancelled: () => token !== state.discogs.runId,
                onProgress: progress => {
                    if (token !== state.discogs.runId) return;
                    if (!/^Bandcamp/.test(progress.label || '')) state.discogs.progress = progress;
                    state.discogs.message = searching();
                    renderDiscogsPanel();
                },
                onSources: sources => {
                    if (token !== state.discogs.runId) return;
                    state.discogs.sourceStatus = { ...(state.discogs.sourceStatus || {}), ...sources };
                    if (sources.bandcamp && sources.bandcamp !== 'off') state.discogs.bandcampSearched = true;
                    state.discogs.message = searching();
                    renderDiscogsPanel();
                    earlyFill();
                },
                onPartial: list => {
                    if (token !== state.discogs.runId) return;
                    state.discogs.candidates = withKept(list);
                    // Follow the best match until you pick one yourself.
                    if (!state.discogs.userPicked) state.discogs.selectedId = state.discogs.candidates[0]?.id || null;
                    state.discogs.message = searching();
                    renderDiscogsPanel();
                    earlyFill();
                }
            });
            if (!result || token !== state.discogs.runId) return;
            state.discogs.progress = null;
            if (!cachedResult && !query && !sourceRef && !only) saveLookupCache(ctx, result);
            if (cachedResult) state.discogs.sourceStatus = {
                discogs: cachedResult.searched?.discogs === false ? 'skipped' : 'done', bandcamp: cachedResult.bandcamp?.searched ? 'done' : 'off',
                musicbrainz: cachedResult.searched?.musicbrainz ? 'done' : 'off', apple: cachedResult.searched?.apple ? 'done' : 'off',
                deezer: cachedResult.searched?.deezer ? 'done' : 'off', vocadb: cachedResult.searched?.vocadb ? 'done' : 'off'
            };
            if (result.status === 'idle') {
                setDiscogsStatus('idle', '读到专辑名后会自动查询。也可以在上方输入“艺人 专辑”，或粘贴专辑页链接。');
                return;
            }
            // Errors show on their chips (tooltip), not in the status line.
            const errors = { ...(result.bandcamp?.error ? { bandcamp: result.bandcamp.error } : {}), ...(result.discogsError ? { discogs: result.discogsError } : {}), ...(result.sourceErrors || {}) };
            if (chipOnly) { const kept = { ...(state.discogs.sourceErrors || {}) }; delete kept[only]; state.discogs.sourceErrors = { ...kept, ...errors }; }
            else state.discogs.sourceErrors = errors;
            state.discogs.cachedAt = cachedResult ? cachedResult.cachedAt : 0;
            const list = withKept(result.candidates);
            state.discogs.candidates = list;
            const top = list[0];
            if (chipOnly) {
                // The kept results count again: the same rules as a full lookup.
                const fixed = list.some(candidate => candidate.pinned);
                const topSource = top?.source || 'discogs';
                const strong = list.filter(candidate => candidate.strong && (candidate.source || 'discogs') === topSource);
                state.discogs.matchSource = fixed ? prev.matchSource : 'search';
                state.discogs.confident = fixed || (Boolean(top?.strong) && strong.length === 1);
                state.discogs.ambiguousStrong = !fixed && strong.length > 1 ? strong.length : 0;
                state.discogs.lastQueries = [...prev.queries, ...(result.queries || [])].slice(-40);
                state.discogs.bandcampSearched = prev.bandcampSearched || only === 'bandcamp';
            } else {
                state.discogs.matchSource = result.matchSource;
                state.discogs.confident = result.confident;
                state.discogs.ambiguousStrong = result.ambiguousStrong;
                state.discogs.lastQueries = result.queries;
                state.discogs.bandcampSearched = Boolean(result.bandcamp?.searched);
            }
            const exactNow = chipOnly ? pinnedIds.size > 0 : Boolean(result.exact);
            // Every candidate is a poor fit: the sources probably lack this album.
            // Without local tracks or an album name there is nothing to compare.
            state.discogs.weak = !exactNow && (ctx.tracks.length > 0 || Boolean(ctx.album)) && isWeakDiscogsResult({ exact: exactNow, candidates: list });
            state.discogs.selectedId = list.some(candidate => candidate.id === state.discogs.userPicked) ? state.discogs.userPicked : list[0]?.id || null;
            // A source asked for again changes the saved lookup too (else a reload shows the old one).
            if (chipOnly && !query && !pinnedIds.size) {
                const st = state.discogs.sourceStatus || {};
                saveLookupCache(ctx, {
                    status: list.length ? 'ready' : 'empty', exact: false, matchSource: 'search', candidates: list,
                    confident: state.discogs.confident, ambiguousStrong: state.discogs.ambiguousStrong, queries: state.discogs.lastQueries,
                    bandcamp: { searched: state.discogs.bandcampSearched, error: '' },
                    searched: { discogs: Boolean(st.discogs) && st.discogs !== 'skipped', bandcamp: Boolean(st.bandcamp) && st.bandcamp !== 'off', musicbrainz: Boolean(st.musicbrainz) && st.musicbrainz !== 'off', apple: Boolean(st.apple) && st.apple !== 'off', deezer: Boolean(st.deezer) && st.deezer !== 'off', vocadb: Boolean(st.vocadb) && st.vocadb !== 'off' }
                });
            }
            const label = { tag: '音频标签中的 Discogs ID', link: '资料来源中的链接', manual: '你输入的链接 / ID' }[state.discogs.matchSource];
            const fromSource = top && (top.source || 'discogs') !== 'discogs' && !label ? `来自 ${candidateSourceName(top)}` : '';
            const onlyNote = chipOnly ? `只重查了 ${SOURCE_TEXT[only] || only}：${result.candidates.length ? `找到 ${result.candidates.length} 个` : '没有找到'}` : '';
            // Filled early from the first certain match, but the final best match
            // is not certain: say which fields to check.
            const earlyNote = earlyChanged.size && !state.discogs.confident
                ? `先自动填了${[...earlyChanged].join('、')}，之后出现了更像但不确定的版本，请核对这几项` : '';
            if (earlyNote) {
                const session = state.autoFillSession?.run === token ? state.autoFillSession : null;
                session?.toast?.remove();
                showToast(earlyNote, 'info', 10000, session ? [{ label: '撤销', run: () => undoAutoFill(session.undo) }] : []);
            }
            const count = list.length;
            state.discogs.requeryOnly = '';
            setDiscogsStatus(count ? 'ready' : 'empty', (count
                ? (label ? `已按${label}定位`
                    : state.discogs.confident ? `已自动匹配（${(top?.reasons || []).includes('时长吻合') ? '曲目数与时长一致' : '曲目数与曲名一致'}）`
                    : state.discogs.ambiguousStrong ? `${state.discogs.ambiguousStrong} 个版本的曲目和时长都吻合，请选定版本再填入（CD/数字版排在前）`
                    : state.discogs.weak ? `${count} 个结果都对不上曲目和标题，可能没有来源收录这张`
                    : `找到 ${count} 个版本，请核对后选择`)
                : only ? `${SOURCE_TEXT[only] || only} 上没有找到匹配的专辑。` : '没有找到匹配的版本：可以换个关键词，或粘贴专辑页链接（搜索框的提示里有支持的网站）。'),
                [onlyNote, tokenNote, earlyNote, fromSource].filter(Boolean).join(' · '));
            if (count && state.discogs.confident && state.discogs.autoFill && trigger !== 'manual' && !state.discogs.userPicked) {
                const release = await loadDiscogsRelease(state.discogs.selectedId);
                if (token === state.discogs.runId) autoFillFromRelease(release);
            }
            if (count) markDiscogsAttention();
            if (!ctx.tracks.length && count && !chipOnly) checkNeteaseExisting().catch(() => {});
            resolveCircleArtists({ recheck: true }).catch(() => {});
            if (typeof renderArtistCheck === 'function') renderArtistCheck();
            autoCheckAlbumArtists();
        } catch (error) {
            if (token !== state.discogs.runId) return;
            state.discogs.progress = null;
            state.discogs.requeryOnly = '';
            log('Discogs', 'Lookup failed', error);
            setDiscogsStatus('error', error.message || String(error));
        }
    }

    // While other sources are still being searched: is the best match already
    // certain? A version fixed by an ID or link is. Otherwise it must fit the
    // local tracks, and its own source must have finished with no second
    // fitting version (the same rule as the final "高可信").
    function provisionalConfident() {
        const d = state.discogs;
        const top = d.candidates[0];
        if (!top || String(top.id) !== String(d.selectedId)) return false;
        if (top.pinned) return true;
        if (!top.strong) return false;
        const source = top.source || 'discogs';
        if (d.sourceStatus?.[source] !== 'done') return false;
        return d.candidates.filter(candidate => candidate.strong && (candidate.source || 'discogs') === source).length === 1;
    }

    function autoFillFromRelease(release, { early = false } = {}) {
        // Undone once for this album: no more automatic filling for it.
        if (state.discogs.autoFillBlocked && state.discogs.autoFillBlocked === discogsAlbumContext().album) return [];
        // Fills within one lookup (each source that joins may change the
        // merged values) share one toast, one log line and one undo point.
        const run = state.discogs.runId;
        const session = state.autoFillSession?.run === run ? state.autoFillSession : null;
        const current = albumFieldSnapshot();
        const changed = applyDiscogsToForm(release, { onlyEmpty: true, auto: true });
        if (changed.length) {
            const previous = session?.undo || {};
            const after = albumFieldSnapshot();
            const undo = { ...previous };
            if (changed.includes('发行公司')) undo.company = { before: previous.company?.after === current.company ? previous.company.before : current.company, after: after.company };
            if (changed.includes('发行时间')) undo.date = { before: previous.date?.after === current.date ? previous.date.before : current, after: after.date };
            if (changed.includes('资料来源')) {
                const prefix = current.source && !current.source.endsWith('\n') ? current.source + '\n' : current.source;
                if (after.source.startsWith(prefix)) {
                    const added = after.source.slice(prefix.length).split('\n').filter(Boolean);
                    undo.lines = [...new Set([...(previous.lines || []), ...added])];
                    undo.source = { before: previous.source?.after === current.source ? previous.source.before : current.source, after: after.source };
                    undo.sourceBefore = previous.sourceBefore ?? current.source;
                }
            }
            const from = activeMergeGroup(release) ? '多个来源' : sourceNameOf(release);
            const fields = [...new Set([...(session?.fields || []), ...changed])];
            noteActivity(() => `从 ${from} 自动填入：${fields.join('、')}`, `autofill-${run}`);
            session?.toast?.remove();
            const toast = showToast(`已${early ? '先' : ''}从 ${from} 填入：${fields.join('、')}${early ? '（其他来源查完若不同会更新，你改过的不动）' : ''}`, 'success', 9000,
                [{ label: '撤销', run: () => undoAutoFill(undo) }]);
            state.autoFillSession = { run, undo, fields, toast };
        }
        return changed;
    }

    function albumFieldSnapshot() {
        const form = findAlbumFormInstance();
        let values = {};
        try { values = form?.getFieldsValue() || {}; } catch (error) { /* ignore */ }
        return {
            company: document.getElementById('company')?.value ?? '', publishTime: values.publishTime ?? null, date: formatDateValue(values.publishTime),
            source: getSourceInput()?.value ?? '', autoFilled: { ...state.autoFilled }, autoPublishTime: state.autoPublishTime, autoPublishFull: state.autoPublishFull
        };
    }

    // Puts back what an automatic fill replaced, field by field, only where
    // the value is still the one it wrote (you may have edited it since).
    function undoAutoFill(undo) {
        const now = albumFieldSnapshot();
        const undone = [];
        if (undo.company && now.company === undo.company.after) {
            const input = document.getElementById('company');
            if (input) { setNativeValue(input, undo.company.before); undone.push('发行公司'); }
        }
        if (undo.date && now.date === undo.date.after) {
            try {
                findAlbumFormInstance()?.setFieldsValue({ publishTime: undo.date.before.publishTime ?? undefined });
                state.autoPublishTime = undo.date.before.autoPublishTime;
                state.autoPublishFull = undo.date.before.autoPublishFull;
                undone.push('发行时间');
            } catch (error) { /* ignore */ }
        }
        if (undo.lines?.length) {
            const input = getSourceInput();
            const lines = now.source.split('\n');
            const removable = new Set(undo.lines.filter(line => lines.filter(item => item === line).length === 1));
            const value = now.source === undo.source.after && undo.source.before === undo.sourceBefore
                ? undo.source.before : lines.filter(line => !removable.has(line)).join('\n');
            if (input && value !== now.source) {
                state.writingSource = true;
                try { setNativeValue(input, value); } finally { state.writingSource = false; }
                undone.push('资料来源');
            }
        }
        delete state.autoFilled.company;
        delete state.autoFilled.date;
        state.discogs.autoFillBlocked = discogsAlbumContext().album || '';
        if (undone.length) noteActivity(`撤销了自动填入：${undone.join('、')}`);
        showToast(undone.length ? `已撤销：${undone.join('、')}。这张专辑不再自动填入` : '这几项已经改过了，没有撤销', 'info', 4000);
        renderDiscogsPanel();
        setTimeout(() => { try { renderPreSubmitCheck(); } catch (error) { /* ignore */ } }, 300);
    }

    // "Probably not on Discogs": no candidate scores well, and none has both
    // a matching title and a matching artist credit (partial uploads of a
    // real release still have those two).
    function isWeakDiscogsResult(result) {
        if (!result || result.exact || !result.candidates?.length) return false;
        return !result.candidates.some(candidate => (candidate.score || 0) >= 45 || (candidate.titleOk && candidate.artistOk));
    }

    function scheduleDiscogsLookup(trigger, delay = 600) {
        if (!state.discogs.autoSearch && trigger !== 'source') return;
        clearTimeout(state.discogs.timer);
        state.discogs.timer = setTimeout(() => runDiscogsLookup({ trigger }).catch(() => {}), delay);
    }

    function markDiscogsAttention() {
        const orb = document.getElementById(RESEARCH_ORB_ID);
        if (orb && !state.researchOpen) orb.dataset.attention = 'true';
        // A finished lookup in a background tab shows up in its tab title.
        try {
            if (window.top.document.visibilityState === 'hidden') { state.titleNews = true; renderShell(); }
        } catch (error) { /* cross-origin top */ }
    }

    function discogsTypeSuggestion(release) {
        const descriptions = (release.formats || []).flatMap(format => format.descriptions || []).map(item => item.toLowerCase());
        const various = (release.artists || []).some(artist => /^various/i.test(artist.name));
        if (descriptions.some(item => item.includes('single'))) return 'Single';
        if (descriptions.some(item => item === 'ep' || item.includes('mini-album'))) return 'EP';
        if (descriptions.includes('compilation')) return various ? '合集' : '精选集';
        if (descriptions.some(item => ['album', 'lp'].includes(item))) return '专辑';
        return '';
    }

    function discogsReleaseDate(release) {
        const match = String(release.released || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (match && match[2] !== '00' && match[3] !== '00') return normalizeReleaseDate(`${match[1]}-${match[2]}-${match[3]}`);
        return null;
    }

    function discogsFieldValues(release) {
        const labels = [...new Set((release.labels || []).map(label => cleanDiscogsName(label.name)).filter(name => name && !/^not on label/i.test(name)))];
        return {
            company: labels[0] || '',
            companyAll: labels,
            date: discogsReleaseDate(release),
            year: release.year || '',
            type: discogsTypeSuggestion(release),
            uri: release.uri || `https://www.discogs.com/release/${release.id}`
        };
    }

    function currentAlbumFields() {
        const form = findAlbumFormInstance();
        let values = {};
        try { values = form?.getFieldsValue() || {}; } catch (error) { /* ignore */ }
        return {
            form,
            company: normalizeText(document.getElementById('company')?.value ?? values.company),
            date: formatDateValue(values.publishTime),
            type: values.albumType || '',
            source: getSourceInput()?.value || ''
        };
    }

    // One key per page: Discogs release/master by id (the slug after it varies),
    // MusicBrainz by MBID, Apple Music by album id, anything else by its address.
    function referenceKey(url) {
        const text = normalizeReferenceUrl(url).replace(/^https?:\/\/(www\.)?/, '');
        const discogs = text.match(/discogs\.com\/(?:[a-z]{2}\/)?(release|master)\/(\d+)/);
        if (discogs) return `discogs:${discogs[1]}:${discogs[2]}`;
        const mb = text.match(/musicbrainz\.org\/(release|release-group)\/([0-9a-f-]{36})/);
        if (mb) return `mb:${mb[1]}:${mb[2]}`;
        const apple = text.match(/music\.apple\.com\/(?:[a-z]{2}\/)?album\/(?:[^/?]+\/)?(\d+)/);
        if (apple) return `am:${apple[1]}`;
        const deezer = text.match(/deezer\.com\/(?:[a-z]{2}\/)?album\/(\d+)/);
        if (deezer) return `dz:${deezer[1]}`;
        const voca = text.match(/(vocadb|touhoudb|utaitedb)\.(?:net|com)\/(?:al|album\/details)\/(\d+)/);
        if (voca) return `vd:${voca[1]}:${voca[2]}`;
        return text.replace(/\?.*$/, '');
    }

    function sourceHasUrl(source, uri) {
        const key = referenceKey(uri);
        return Boolean(key) && extractReferenceUrls(source).some(url => referenceKey(url) === key);
    }

    // =========================================================
    // 多来源合并：同一张专辑在几个来源里的版本合成一张卡。
    // · 字段不一致时按 Discogs › MusicBrainz › VocaDB › Apple Music › Deezer › Bandcamp 取值，
    //   卡片上照样显示几个来源一致，可以展开改选。
    // · 只是精确度不同（一家只有年份、另一家有同一年的具体日期）不算冲突，用具体日期。
    // · 资料来源默认每个来源加一个链接（主版本的排第一），可以逐个取消。
    // · 各来源曲名写法不同只提示，不改。
    // =========================================================
    // Community databases before stores (a store's date is when it went on sale).
    const SOURCE_PRIORITY = ['discogs', 'musicbrainz', 'vocadb', 'apple', 'deezer', 'bandcamp'];

    function sourceRank(release) {
        const index = SOURCE_PRIORITY.indexOf(release?.source || 'discogs');
        return index < 0 ? SOURCE_PRIORITY.length : index;
    }

    function albumTitleKey(release) {
        return normalizeForMatch(cleanAlbumTitle(normalizeText(release?.title || '')).bare);
    }

    function albumArtistKeys(release) {
        return new Set((release?.artists || []).map(artist => normalizeText(cleanDiscogsName(artist.name || '')))
            .filter(Boolean).map(name => (VA_NAME.test(name) ? 'various' : normalizeArtistName(name))));
    }

    // Without credits on one side there is nothing to contradict.
    function shareAlbumArtist(a, b) {
        const left = albumArtistKeys(a);
        const right = albumArtistKeys(b);
        return !left.size || !right.size || [...left].some(key => right.has(key));
    }

    // Same album = the selected release, plus every loaded candidate that
    // also fits the local tracks (both "strong"); when the selected one does
    // not fit them, the same album title, track count and album artist.
    // Bootlegs never join: their label and date are wrong by design.
    function computeMergeGroup() {
        const d = state.discogs;
        const primary = d.selectedId ? d.releases.get(d.selectedId) : null;
        if (!primary) return null;
        const primaryId = String(d.selectedId);
        const primaryCandidate = d.candidates.find(candidate => candidate.id === primaryId);
        const count = discogsTracks(primary).length;
        const titleKey = albumTitleKey(primary);
        const member = (id, candidate, release) => ({ id, candidate, release, values: discogsFieldValues(release), source: release.source || 'discogs' });
        const members = [];
        for (const candidate of d.candidates) {
            const release = d.releases.get(candidate.id);
            if (!release) continue;
            if (candidate.id !== primaryId) {
                if (!candidate.loaded || (candidate.reasons || []).includes('非官方版本')) continue;
                // The selected version fits the local tracks: only versions that
                // fit them too join. Same title and count with other durations is
                // another edit, and its label/date must not override this one.
                if (primaryCandidate?.strong) {
                    if (!candidate.strong) continue;
                    const tracks = discogsTracks(release);
                    if (count === 1 && tracks.length === 1) {
                        const sameAlbum = Boolean(titleKey) && titleKey === albumTitleKey(release) && shareAlbumArtist(primary, release);
                        const key = distinctiveTrackKey(discogsTracks(primary)[0].title);
                        if (!sameAlbum && !(key && key === distinctiveTrackKey(tracks[0].title) && shareAlbumArtist(primary, release))) continue;
                    }
                }
                else if (!(count > 0 && Boolean(titleKey) && discogsTracks(release).length === count && albumTitleKey(release) === titleKey && shareAlbumArtist(primary, release))) continue;
            }
            members.push(member(candidate.id, candidate, release));
        }
        if (!members.some(item => item.id === primaryId)) members.unshift(member(primaryId, primaryCandidate || { id: primaryId }, primary));
        // Field priority: source order; within one source the selected
        // version first, then the best match.
        const ordered = [...members].sort((a, b) => sourceRank(a.release) - sourceRank(b.release)
            || (b.id === primaryId) - (a.id === primaryId) || (b.candidate.score || 0) - (a.candidate.score || 0));
        return { primaryId, primary, members, ordered, sources: [...new Set(ordered.map(item => item.source))] };
    }

    // The merged card is used when two or more sources hold the selected
    // album, unless you switched to 按来源看.
    function activeMergeGroup(release = null) {
        if (state.discogs.view === 'sources') return null;
        const group = computeMergeGroup();
        if (!group || group.sources.length < 2) return null;
        if (release && release !== group.primary && String(release.id) !== group.primaryId) return null;
        return group;
    }

    function mergedVersionLabel(member) {
        const summary = discogsSummaryFromRelease(member.release);
        const sourceName = sourceNameOf(member.release);
        const format = String(summary.format || '').split(',').map(part => part.trim()).find(part => part && part.toLowerCase() !== sourceName.toLowerCase()) || '';
        const catno = (member.release.labels || []).map(label => normalizeText(label.catno)).find(value => value && !/^none$/i.test(value)) || '';
        const place = summary.country || (member.source === 'apple' && member.release.apple?.store ? `${member.release.apple.store.toUpperCase()} 商店` : '');
        return [format, place, catno, summary.year].filter(Boolean).join(' · ') || summary.title;
    }

    // One field across the group: every version's value, the one used by
    // default (or the one you picked), and whether the sources agree.
    function mergedFieldOption(group, field) {
        const options = [];
        for (const member of group.ordered) {
            if (field === 'type' && member.source === 'bandcamp') continue;
            const values = member.values;
            const value = field === 'date' ? (values.date || '') : normalizeText(values[field] || '');
            const year = field === 'date' ? String(values.date ? values.date.slice(0, 4) : values.year || '') : '';
            if (!value && !year) continue;
            options.push({ id: member.id, source: member.source, sourceName: sourceNameOf(member.release), value, year, member });
        }
        if (!options.length) return { options, chosen: null, value: '', filledFrom: '', agree: '', ok: true, agreeing: () => true };
        const picked = state.mergePick.choice[field];
        let chosen = options.find(option => option.id === picked && option.value) || options[0];
        let filledFrom = '';
        if (field === 'date' && !chosen.value) {
            const exact = options.find(option => option.value && option.year === chosen.year);
            if (exact) { filledFrom = chosen.sourceName; chosen = exact; }
        }
        const agreeing = option => field === 'date'
            ? (option.value && chosen.value ? option.value === chosen.value : option.year === chosen.year)
            : normalizeForMatch(option.value) === normalizeForMatch(chosen.value);
        const conflict = options.some(option => !agreeing(option));
        const agreeSources = new Set(options.filter(agreeing).map(option => option.source));
        const agree = conflict ? '来源不一致' : agreeSources.size >= 2 ? `${agreeSources.size} 个来源一致` : `只有 ${chosen.sourceName}`;
        return { options, chosen, value: chosen.value, filledFrom, agree, ok: !conflict, agreeing };
    }

    // 资料来源: one link per source (the version used for that source);
    // other versions of the same source are listed, unticked.
    function mergedLinks(group) {
        const seen = new Set();
        const firstOfSource = new Set();
        const list = [];
        const order = [...group.ordered].sort((a, b) => (b.id === group.primaryId) - (a.id === group.primaryId));
        for (const member of order) {
            const uri = member.values.uri;
            const key = uri && normalizeReferenceUrl(uri);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            const first = !firstOfSource.has(member.source);
            firstOfSource.add(member.source);
            list.push({ id: member.id, source: member.source, sourceName: sourceNameOf(member.release), uri, label: mergedVersionLabel(member), on: state.mergePick.links[member.id] ?? first });
        }
        return list;
    }

    function mergedValues(group) {
        const company = mergedFieldOption(group, 'company');
        const date = mergedFieldOption(group, 'date');
        const type = mergedFieldOption(group, 'type');
        const links = mergedLinks(group);
        const primary = discogsFieldValues(group.primary);
        return {
            company: company.value, companyAll: [...new Set(company.options.map(option => option.value))],
            date: date.value || null, year: date.chosen?.year || primary.year, type: type.value,
            uri: primary.uri, uris: links.filter(link => link.on).map(link => link.uri),
            from: { company: company.chosen?.sourceName || '', date: date.chosen?.sourceName || '', type: type.chosen?.sourceName || '' },
            merged: { company, date, type, links }
        };
    }

    // What 填入 uses for a release: the merged values when the merged card
    // is showing it, otherwise that release's own values.
    function effectiveFieldValues(release) {
        const group = activeMergeGroup(release);
        if (group) return mergedValues(group);
        const values = discogsFieldValues(release);
        return { ...values, uris: values.uri ? [values.uri] : [], from: {} };
    }

    function mergedFieldRows(group) {
        const values = mergedValues(group);
        const current = currentAlbumFields();
        const placeholderDate = Boolean(current.date && current.date === state.autoPublishTime && !state.autoPublishFull);
        const { company, date, type, links } = values.merged;
        const digital = source => source === 'apple' || source === 'bandcamp' || source === 'deezer';
        const dateNote = !date.chosen ? ''
            : !date.value ? `${date.chosen.sourceName} 只有年份 ${date.chosen.year}`
            : [date.filledFrom ? `${date.filledFrom} 只有年份，用 ${date.chosen.sourceName} 的具体日期` : '',
                digital(date.chosen.source) ? `${date.chosen.sourceName} 上架日期，可能与实体发行不同` : ''].filter(Boolean).join('；');
        const rows = [
            { field: 'company', label: '发行公司', value: company.value, current: current.company, merge: company, sourceName: company.chosen?.sourceName },
            { field: 'date', label: '发行时间', value: date.value || '', current: current.date, soft: placeholderDate, note: dateNote, merge: date, sourceName: date.chosen?.sourceName },
            { field: 'type', label: '类型', value: type.value, current: current.type, merge: type, sourceName: type.chosen?.sourceName }
        ];
        const on = links.filter(link => link.on);
        const missing = on.filter(link => !sourceHasUrl(current.source, link.uri));
        rows.push({
            field: 'source', label: '资料来源', value: on.length ? `${on.length} 个链接` : '', current: '', links, sourceName: '多来源',
            same: on.length > 0 && !missing.length,
            curText: !on.length ? '没有勾选链接' : !missing.length ? '都已在资料来源里' : missing.length < on.length ? `还有 ${missing.length} 个没加入` : '尚未加入',
            note: [...new Set(on.map(link => link.sourceName))].join(' / ')
        });
        return rows;
    }

    function mergedGenreBasis(group) {
        const all = pick => [...new Set(group.members.flatMap(member => pick(member.release) || []))];
        return { source: 'merged', genres: all(release => release.genres), styles: all(release => release.styles), bandcamp: { tags: all(release => release.bandcamp?.tags) } };
    }

    // Track titles written differently between sources (e.g. "feat." in the
    // title on Apple Music): shown, never applied.
    function sourceTitleDiffMarkup(group) {
        const base = discogsTracks(group.primary);
        if (!base.length) return '';
        const seen = new Set([group.primary.source || 'discogs']);
        const compared = [];
        for (const member of group.ordered) {
            if (member.id === group.primaryId || seen.has(member.source)) continue;
            const tracks = discogsTracks(member.release);
            if (tracks.length !== base.length) continue;
            seen.add(member.source);
            compared.push({ member, tracks });
        }
        if (!compared.length) return '';
        const diffs = [];
        base.forEach((track, index) => {
            const lines = compared.filter(item => normalizeText(item.tracks[index].title) !== normalizeText(track.title))
                .map(item => ({ source: sourceNameOf(item.member.release), title: item.tracks[index].title }));
            if (lines.length) diffs.push({ position: track.position || String(index + 1), title: track.title, lines });
        });
        const against = `${sourceNameOf(group.primary)} 对照 ${compared.map(item => sourceNameOf(item.member.release)).join('、')}`;
        if (!diffs.length) return `<div class="ua-track-summary" data-state="ok">各来源曲名写法一致（${escapeArtistHtml(against)}）</div>`;
        return `<details class="ua-more ua-title-diff"><summary>各来源曲名写法不同 ${diffs.length} 处 · 只提示，不会自动改</summary>
            <div class="ua-muted ua-cover-note">${escapeArtistHtml(against)}</div>
            ${diffs.slice(0, 40).map(diff => `<div class="ua-diff"><b>${escapeArtistHtml(diff.position)} · ${escapeArtistHtml(diff.title)}</b>${diff.lines.map(line => `<span>${escapeArtistHtml(line.source)}：${escapeArtistHtml(line.title)}</span>`).join('')}</div>`).join('')}
        </details>`;
    }

    function mergeViewToggleMarkup(group, merged) {
        return `<div class="ua-view-toggle"><span>${group.sources.length} 个来源找到同一张专辑</span><span class="ua-viewseg">`
            + `<button type="button" data-action="merge-view" data-view="merged" aria-pressed="${merged}">合并看</button>`
            + `<button type="button" data-action="merge-view" data-view="sources" aria-pressed="${!merged}">按来源看</button></span></div>`;
    }

    function mergedCardMarkup(group) {
        const release = group.primary;
        const summary = discogsSummaryFromRelease(release);
        const values = mergedValues(group);
        const { trackSummary, trackRows, tracks, local, alignment } = trackSectionParts(release);
        const allFit = group.members.every(member => member.candidate.strong);
        const timeDiffs = tracks.flatMap((track, i) => {
            const mine = local[alignment.pairs[i]];
            return mine?.duration > 0 && track.duration > 0 && !alignment.weak.has(i) ? [Math.abs(mine.duration - track.duration)] : [];
        });
        const maxDiff = timeDiffs.length ? Math.max(...timeDiffs) : null;
        const verification = !local.length ? '' : !timeDiffs.length ? ' · 主版本时长缺失'
            : timeDiffs.length === tracks.length && tracks.length === local.length && maxDiff <= 4 ? ' · 主版本曲目数和时长吻合'
            : ` · 主版本时长可比 ${timeDiffs.length}/${Math.max(tracks.length, local.length)}，最大差 ${Number(maxDiff.toFixed(1))} 秒`;
        const trusted = releaseTrusted(group.primaryId);
        const attribution = group.ordered.filter((member, index, list) => list.findIndex(other => other.source === member.source) === index).map(member => {
            const text = member.source === 'discogs' ? 'Data provided by Discogs'
                : member.source === 'musicbrainz' ? `MusicBrainz（CC0）${member.release.covers?.length ? ' · 封面 Cover Art Archive' : ''}`
                : member.source === 'apple' ? `Apple Music${member.release.apple?.store ? `（${member.release.apple.store.toUpperCase()}）` : ''}`
                : member.source === 'bandcamp' ? 'Bandcamp' : `数据来自 ${sourceNameOf(member.release)}`;
            return `<a class="ua-attr" href="${escapeArtistHtml(member.values.uri)}" target="_blank" rel="noopener noreferrer">${escapeArtistHtml(text)}</a>`;
        }).join(' · ');
        const versions = group.members.slice(0, 10).map(member => `<button class="ua-version" type="button" data-action="discogs-select" data-id="${escapeArtistHtml(member.id)}" aria-pressed="${member.id === group.primaryId}" title="${escapeArtistHtml(`${sourceNameOf(member.release)} · ${mergedVersionLabel(member)}`)}"><b>${escapeArtistHtml(sourceNameOf(member.release))}</b> ${escapeArtistHtml(mergedVersionLabel(member))}</button>`).join('');
        const year = values.date ? values.date.slice(0, 4) : values.year || summary.year;
        return `
            <div class="ua-release">
                ${summary.thumb ? `<img src="${escapeArtistHtml(summary.thumb)}" alt="" referrerpolicy="no-referrer">` : ''}
                <div class="ua-release-main">
                    <span class="ua-release-title">${escapeArtistHtml(summary.title)}</span>
                    <div class="ua-candidate-meta">${escapeArtistHtml([summary.artist, year, tracks.length ? `${tracks.length} 首` : ''].filter(Boolean).join(' · '))}</div>
                    <span class="ua-merge-badge" data-ok="${allFit}">${group.sources.length} 个来源都是这张${verification}</span>
                    <div>${attribution}</div>
                </div>
                ${trusted ? '' : '<button class="ua-mini ua-confirm" type="button" data-action="confirm-release" title="确认后会预先勾选可以填的项，表单旁也会出现一键填入">就是这张</button>'}
            </div>
            <div class="ua-sect">主版本<span>决定曲目对照用哪一份，以及哪个链接排第一</span></div>
            <div class="ua-versions">${versions}</div>
            <div class="ua-sect">应用到表单<span>${trusted ? '勾选后点下方“填入所选”' : '还没确认是这张，没有预先勾选'}</span></div>
            <div class="ua-apply">${applyRowsMarkup(release)}</div>
            ${genreRowMarkup(mergedGenreBasis(group), '各来源的风格与标签')}
            <div class="ua-group-title">曲目对照 <span>主版本 ${escapeArtistHtml(sourceNameOf(release))} ${tracks.length} 首 · 本地 ${local.length} 首</span></div>
            ${trackSummary}
            <div class="ua-tracks">${trackRows || '<div class="ua-empty">主版本没有提供曲目表</div>'}</div>
            ${sourceTitleDiffMarkup(group)}
        `;
    }

    // fields: subset of company/date/type/source; onlyEmpty: never overwrite
    // a value unless it is empty (or the 1 January placeholder set by us).
    // auto: an automatic fill. Besides empty fields it may replace a value an
    // earlier automatic fill wrote (still unchanged on the page). A value you
    // filled with a click is yours from then on.
    function applyDiscogsToForm(release, { fields = ['company', 'date', 'source'], onlyEmpty = true, auto = false } = {}) {
        const values = effectiveFieldValues(release);
        const current = currentAlbumFields();
        const changed = [];
        if (fields.includes('company') && values.company) {
            const input = document.getElementById('company');
            const ownCompany = auto && Boolean(current.company) && current.company === state.autoFilled.company;
            if (input && (!onlyEmpty || !current.company || ownCompany) && current.company !== values.company) {
                setNativeValue(input, values.company);
                changed.push('发行公司');
                if (auto) state.autoFilled.company = values.company; else delete state.autoFilled.company;
            }
        }
        if (fields.includes('date') && values.date && current.form) {
            const placeholder = current.date && current.date === state.autoPublishTime && !state.autoPublishFull;
            const ownDate = auto && Boolean(current.date) && current.date === state.autoFilled.date;
            if ((!onlyEmpty || !current.date || placeholder || ownDate) && current.date !== values.date) {
                const [y, m, d] = values.date.split('-').map(Number);
                const value = makeReleaseDate(y, m - 1, d);
                if (value) {
                    current.form.setFieldsValue({ publishTime: value });
                    state.autoPublishTime = values.date;
                    state.autoPublishFull = true;
                    changed.push('发行时间');
                    if (auto) state.autoFilled.date = values.date; else delete state.autoFilled.date;
                }
            }
        }
        if (fields.includes('type') && values.type && current.form && current.type !== values.type) {
            current.form.setFieldsValue({ albumType: values.type });
            changed.push('类型');
        }
        if (fields.includes('source') && values.uris.length) {
            const input = getSourceInput();
            const fresh = input ? values.uris.filter((uri, index, list) => list.indexOf(uri) === index && !sourceHasUrl(input.value, uri)) : [];
            if (fresh.length) {
                const seen = seenSourceUrls(input);
                for (const uri of fresh) seen.add(normalizeReferenceUrl(uri));
                const separator = input.value && !input.value.endsWith('\n') ? '\n' : '';
                // Our own write must not look like a link you pasted (that would
                // start a second lookup pinned to it).
                state.writingSource = true;
                try { setNativeValue(input, `${input.value}${separator}${fresh.join('\n')}`); } finally { state.writingSource = false; }
                claimLinks(fresh);
                changed.push('资料来源');
            }
        }
        if (changed.length) log('Discogs', `Applied ${changed.join(', ')} from release ${release.id}`);
        renderDiscogsPanel();
        return changed;
    }

    // The core match checks as compact ticks; other reasons stay as badges.
    const MATCH_CHECKS = [
        ['曲目数', reasons => reasons.includes('曲目数一致') || reasons.some(reason => /^与第 .* 碟/.test(reason))],
        ['时长', reasons => reasons.includes('时长吻合') || reasons.some(reason => /^与第 \S+ 碟吻合$/.test(reason))],
        ['曲名', reasons => reasons.some(reason => reason.startsWith('曲名吻合') || reason.includes('曲名吻合'))],
        ['专辑名', reasons => reasons.includes('专辑名一致')],
        ['艺人', reasons => reasons.includes('艺人一致') || reasons.includes('曲目艺人吻合')]
    ];

    function matchChecksMarkup(reasons = [], diffs = {}) {
        const detail = {
            '曲目数': diffs.tracks ? [`${diffs.tracks[0]}/${diffs.tracks[1]}`, `资料 ${diffs.tracks[0]} 首，本地 ${diffs.tracks[1]} 首`] : null,
            '时长': diffs.gap ? [`差${diffs.gap}秒`, `有一首相差 ${diffs.gap} 秒`] : null
        };
        const marks = MATCH_CHECKS.map(([label, test]) => {
            const ok = test(reasons);
            const extra = !ok && detail[label];
            return `<i data-ok="${ok}"${extra ? ` data-diff="true" title="${escapeArtistHtml(extra[1])}"` : ''}>${ok ? '✓' : extra ? '≠' : '·'}${label}${extra ? ` ${escapeArtistHtml(extra[0])}` : ''}</i>`;
        });
        if (diffs.year) marks.push(`<i data-ok="false" data-diff="true" title="资料 ${escapeArtistHtml(diffs.year[0])} 年，标签 ${escapeArtistHtml(diffs.year[1])} 年">≠年份 ${escapeArtistHtml(diffs.year[0])}</i>`);
        return `<span class="ua-checks">${marks.join('')}</span>`;
    }

    function discogsCandidateMarkup(candidate) {
        const selected = candidate.id === state.discogs.selectedId;
        const checkLike = /^(曲目数一致|时长吻合|曲名吻合.*|专辑名一致|艺人一致|曲目艺人吻合|与第 .* 碟.*)$/;
        const badges = matchChecksMarkup(candidate.reasons || [], candidate.diffs || {}) + (candidate.reasons || []).filter(reason => !checkLike.test(reason))
            .map(reason => `<span class="ua-badge${reason === '非官方版本' ? ' ua-badge-bad' : ''}">${escapeArtistHtml(reason)}</span>`).join('');
        return `
            <button class="ua-candidate" type="button" data-action="discogs-select" data-id="${escapeArtistHtml(candidate.id)}" aria-pressed="${selected}">
                ${candidate.thumb ? `<img src="${escapeArtistHtml(candidate.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="ua-thumb-empty">♪</span>'}
                <span class="ua-candidate-main">
                    <span class="ua-candidate-title">${candidate.source && candidate.source !== 'discogs' ? `<span class="ua-badge ua-badge-${candidate.source === 'bandcamp' ? 'bc' : candidate.source}">${escapeArtistHtml(candidate.sourceLabel || SOURCE_NAMES[candidate.source] || candidate.source)}</span> ` : ''}${escapeArtistHtml(candidate.title)}${candidate.strong ? ' <span class="ua-badge ua-badge-strong">推荐</span>' : ''}</span>
                    <span class="ua-candidate-meta">${escapeArtistHtml([candidate.artist, candidate.year, candidate.country].filter(Boolean).join(' · '))}</span>
                    <span class="ua-candidate-meta">${escapeArtistHtml([candidate.format, candidate.label].filter(Boolean).join(' · '))}</span>
                    ${badges ? `<span class="ua-badges">${badges}</span>` : ''}
                </span>
            </button>`;
    }

    function discogsFieldRow(label, value, current, field, actionLabel = '填入', note = '') {
        const same = value && normalizeText(value) === normalizeText(current);
        return `
            <div class="ua-field-row">
                <div class="ua-field-label">${label}</div>
                <div class="ua-field-values">
                    <div class="ua-field-new">${value ? escapeArtistHtml(value) : '<span class="ua-muted">未提供</span>'}${note ? ` <span class="ua-muted">${escapeArtistHtml(note)}</span>` : ''}</div>
                    <div class="ua-field-cur">页面：${current ? escapeArtistHtml(current) : '<span class="ua-muted">空</span>'}</div>
                </div>
                ${value ? (same ? '<span class="ua-ok-mark">✓ 一致</span>' : `<button class="ua-mini" type="button" data-action="discogs-apply" data-field="${field}">${actionLabel}</button>`) : ''}
            </div>`;
    }

    function discogsDetailMarkup(release) {
        const values = discogsFieldValues(release);
        const current = currentAlbumFields();
        const summary = discogsSummaryFromRelease(release);
        const ctx = discogsAlbumContext();
        const tracks = discogsTracks(release);
        const local = ctx.tracks;
        const sourceAdded = sourceHasUrl(current.source, values.uri);
        const isBandcamp = release.source === 'bandcamp';
        const sourceName = sourceNameOf(release);
        const bc = release.bandcamp || {};
        const bandcampExtra = isBandcamp ? `
            ${bc.tags?.length || bc.credits || bc.about ? `<details class="ua-more"><summary>Bandcamp 标签与说明</summary>
                ${bc.tags?.length ? `<div class="ua-badges">${bc.tags.map(tag => `<span class="ua-badge">${escapeArtistHtml(tag)}</span>`).join('')}</div>` : ''}
                ${bc.about ? `<div class="ua-bc-text">${escapeArtistHtml(bc.about)}</div>` : ''}
                ${bc.credits ? `<div class="ua-bc-text">${escapeArtistHtml(bc.credits)}</div>` : ''}
            </details>` : ''}` : '';
        const { trackSummary, trackRows } = trackSectionParts(release);
        const extra = '';
        const genreRow = genreRowMarkup(release, isBandcamp ? 'Bandcamp 标签' : release.source === 'apple' ? 'Apple Music 分类' : release.source === 'musicbrainz' ? 'MusicBrainz 标签' : release.source === 'deezer' ? 'Deezer 分类' : release.source === 'vocadb' ? `${sourceName} 标签` : 'Discogs 风格');
        return `
            <div class="ua-release">
                ${summary.thumb ? `<img src="${escapeArtistHtml(summary.thumb)}" alt="" referrerpolicy="no-referrer">` : ''}
                <div class="ua-release-main">
                    <a href="${escapeArtistHtml(values.uri)}" target="_blank" rel="noopener noreferrer" class="ua-release-title">${escapeArtistHtml(summary.title)} ↗</a>
                    <div class="ua-candidate-meta">${escapeArtistHtml([summary.artist, summary.year, summary.country].filter(Boolean).join(' · '))}</div>
                    <div class="ua-candidate-meta">${escapeArtistHtml([summary.format, summary.label].filter(Boolean).join(' · '))}</div>
                    ${isBandcamp ? '' : release.source === 'musicbrainz' ? `<a class="ua-attr" href="${escapeArtistHtml(values.uri)}" target="_blank" rel="noopener noreferrer">数据来自 MusicBrainz（CC0）${release.covers?.length ? ' · 封面来自 Cover Art Archive' : ''}</a>`
                        : release.source === 'apple' ? `<a class="ua-attr" href="${escapeArtistHtml(values.uri)}" target="_blank" rel="noopener noreferrer">来自 Apple Music（${escapeArtistHtml(release.apple?.store?.toUpperCase() || '')} 商店）</a>`
                        : release.source === 'deezer' || release.source === 'vocadb' ? `<a class="ua-attr" href="${escapeArtistHtml(values.uri)}" target="_blank" rel="noopener noreferrer">数据来自 ${escapeArtistHtml(sourceName)}</a>`
                        : `<a class="ua-attr" href="${escapeArtistHtml(values.uri)}" target="_blank" rel="noopener noreferrer">Data provided by Discogs</a>`}
                </div>
                ${releaseTrusted(String(release.id || '')) ? '' : '<button class="ua-mini ua-confirm" type="button" data-action="confirm-release" title="确认后会预先勾选可以填的项，表单旁也会出现一键填入">就是这个版本</button>'}
            </div>
            <div class="ua-sect">应用到表单<span>${releaseTrusted(String(release.id || '')) ? '勾选后点下方“填入所选”' : '还没确认是这个版本，没有预先勾选'}</span></div>
            <div class="ua-apply">${applyRowsMarkup(release)}</div>
            ${genreRow}
            ${bandcampExtra}
            <div class="ua-group-title">曲目对照 <span>${sourceName} ${tracks.length} 首 · 本地 ${local.length} 首</span></div>
            ${trackSummary}
            <div class="ua-tracks">${trackRows || `<div class="ua-empty">${sourceName} 没有提供曲目表</div>`}</div>
            ${extra}
        `;
    }

    // Track comparison (selected release vs local tracks), shared by the
    // single-source detail and the merged card.
    function trackSectionParts(release, ctx = discogsAlbumContext()) {
        const tracks = discogsTracks(release);
        const local = ctx.tracks;
        const map = alignReleaseTracks(tracks, local);
        const rows = tracks.map((track, index) => {
            const mine = map.pairs[index] >= 0 ? local[map.pairs[index]] : null;
            const titleOk = mine && normalizeForMatch(mine.title) === normalizeForMatch(track.title);
            const diff = mine?.duration && track.duration ? Math.abs(mine.duration - track.duration) : null;
            const timeOk = diff === null ? null : diff <= 4;
            const stateName = !mine ? 'missing' : titleOk && timeOk !== false ? 'ok' : 'diff';
            const artists = track.artists.length ? `<span class="ua-track-artist">${escapeArtistHtml(track.artists.join(', '))}</span>` : '';
            // Case / punctuation-only differences still match, but can be adopted.
            const styleDiff = Boolean(mine && titleOk && normalizeText(mine.title) !== normalizeText(track.title));
            const adopt = mine && (!titleOk || styleDiff) ? `<button class="ua-mini ua-adopt" type="button" data-action="adopt-title" data-index="${index}" title="把本地曲名改成资料库曲名">采用</button>` : '';
            return { stateName, titleDiff: Boolean(mine && !map.weak.has(index) && (!titleOk || styleDiff)), html: `
                <div class="ua-track" data-state="${stateName}">
                    <span class="ua-track-pos">${escapeArtistHtml(track.position || String(index + 1))}</span>
                    <span class="ua-track-main">
                        <span class="ua-track-title">${escapeArtistHtml(track.title)}</span>${artists}
                        ${mine && !titleOk ? `<span class="ua-track-local">本地：${escapeArtistHtml(mine.title)}</span>` : ''}
                        ${styleDiff ? `<span class="ua-track-local ua-track-style">本地：${escapeArtistHtml(mine.title)}（大小写或标点不同）</span>` : ''}
                        ${mine && map.weak.has(index) ? '<span class="ua-track-local">仅按位置暂配，请逐首核对；不会批量采用</span>' : ''}
                        ${!mine ? '<span class="ua-track-local">' + (map.conflicts.has(index) ? '曲名与顺序冲突，未自动配对' : '本地没有对应曲目') + '</span>' : ''}
                    </span>
                    <span class="ua-track-time" title="${mine?.duration ? `本地 ${formatSeconds(mine.duration)}` : ''}">${formatSeconds(track.duration) || '–'}${timeOk === false ? ` <b>本地 ${formatSeconds(mine.duration)}</b>` : ''}</span>
                    ${adopt}
                </div>` };
        });
        // Local files the release has no track for.
        const extraRows = map.extra.map(j => ({ stateName: 'extra', titleDiff: false, html: `
                <div class="ua-track" data-state="extra">
                    <span class="ua-track-pos">+</span>
                    <span class="ua-track-main">
                        <span class="ua-track-title">${escapeArtistHtml(local[j].title)}</span>
                        <span class="ua-track-local">本地多出的曲目，资料里没有对应</span>
                    </span>
                    <span class="ua-track-time">${formatSeconds(local[j].duration) || '–'}</span>
                </div>` }));
        const okRows = rows.filter(row => row.stateName === 'ok');
        const otherRows = [...rows.filter(row => row.stateName !== 'ok'), ...extraRows];
        const titleDiffs = rows.filter(row => row.titleDiff).length;
        const diffCount = rows.filter(row => row.stateName === 'diff').length;
        const missing = rows.filter(row => row.stateName === 'missing').length;
        const summaryParts = local.length ? [
            `${tracks.length} 首中 ${okRows.length} 首吻合`,
            diffCount ? `${diffCount} 首有差异` : '',
            missing ? `本地少 ${missing} 首` : '',
            extraRows.length ? `本地多 ${extraRows.length} 首` : ''
        ].filter(Boolean) : [];
        const trackRows = !local.length ? rows.map(row => row.html).join('')
            : otherRows.map(row => row.html).join('') + (okRows.length ? `<details class="ua-more ua-ok-fold"${otherRows.length ? '' : ' open'}><summary>${otherRows.length ? `其余 ${okRows.length} 首一致` : `全部 ${okRows.length} 首一致`}</summary>${okRows.map(row => row.html).join('')}</details>` : '');
        const trackSummary = summaryParts.length ? `<div class="ua-track-summary" data-state="${otherRows.length ? 'warn' : 'ok'}">${escapeArtistHtml(summaryParts.join(' · '))}${titleDiffs > 1 ? `<button class="ua-mini" type="button" data-action="adopt-title" data-index="all">全部采用资料库曲名（${titleDiffs}）</button>` : ''}</div>` : '';
        return { trackSummary, trackRows, tracks, local, alignment: map };
    }

    function genreRowMarkup(release, basis) {
        const genres = discogsGenreSuggestions(release);
        const currentGenres = currentGenreIds();
        const genreRow = genres.length ? `
            <div class="ua-field-row">
                <div class="ua-field-label">建议曲风</div>
                <div class="ua-field-values"><div class="ua-genre-chips">${genres.map(genre => currentGenres.has(genre.id)
                    ? `<span class="ua-chip-on" title="已在曲风中">✓ ${escapeArtistHtml(genre.name)}</span>`
                    : `<button class="ua-mini" type="button" data-action="add-genre" data-id="${genre.id}" title="依据：${escapeArtistHtml(genre.from.join('、'))}">+ ${escapeArtistHtml(genre.name)}</button>`).join('')}</div>
                <div class="ua-field-cur">依据 ${escapeArtistHtml(basis)}，只作参考</div></div>
            </div>` : '';
        return genreRow;
    }

    // Discogs genres/styles and Bandcamp tags → NetEase genre options (ids
    // from the page's own genre list). Suggestions only; never applied alone.
    const GENRE_RULES = [
        [1252, /anime|vocaloid|touhou|東方|doujin|同人|\bacg\b|j-?core|denpa|utaite|bemani|rhythm game/i],
        [1015, /electro|techno|\bhouse\b|\bidm\b|ambient|breakcore|drum ?(?:and|&|n|'n') ?bass|\bdnb\b|dubstep|trance|uptempo|gabber|hardstyle|speedcore|glitch|synthwave|\bedm\b|chiptune|vaporwave|footwork|jungle|downtempo|trip[- ]?hop|electronica|future bass|bass music|minimal|microsound|\bdance\b|frenchcore|hardcore techno|happy hardcore/i],
        [1011, /jazz|improvis|fire music|bebop|hard bop|swing|big band|fusion/i],
        [1014, /indie|alternative|experimental|avant|noise|lo-?fi|post-everything|drone|musique concr|sound art|field record|outsider/i],
        [152124, /\bpunk|post-punk|hardcore punk/i],
        [1041, /metal|grindcore|\bdoom\b|sludge/i],
        [1008, /\brock|shoegaze|psychedel|garage|grunge|krautrock|math rock|\bemo\b|post-rock/i],
        [1000, /\bpop\b|j-?pop|k-?pop|city pop|dream-?pop|synth-?pop|idol|electropop/i],
        [1003, /\bfolk|singer-songwriter|acoustic/i],
        [1077, /country|bluegrass/i],
        [1037, /blues/i],
        [1029, /\bfunk|disco|boogie/i],
        [1028, /r&b|\brnb\b|\bsoul\b|neo-soul/i],
        [1017, /hip[- ]?hop|\brap\b|\btrap\b|boom bap|grime/i],
        [1043, /reggae|\bdub\b|\bska\b|dancehall/i],
        [1071, /latin|salsa|bossa|samba|tango|cumbia/i],
        [1022, /classical|baroque|orchestral|chamber|opera|modern composition|contemporary classical|minimalism/i],
        [1010, /soundtrack|\bost\b|\bscore\b|stage & screen|game music|video game|film music/i],
        [1012, /\bworld\b|african|traditional|ethnic|gamelan|folk world/i],
        [1007, /new age/i],
        [1006, /easy listening|lounge|chill ?out|relaxing|healing/i],
        [1026, /children/i],
        [1060683, /instrumental/i]
    ];

    function discogsGenreSuggestions(release) {
        const terms = [
            ...(release.genres || []).map(term => [term, 2]),
            ...(release.styles || []).map(term => [term, 1]),
            ...(release.bandcamp?.tags || []).map(term => [term, 1])
        ];
        if (!terms.length) return [];
        const options = new Map(availableGenreOptions().map(option => [Number(option.id ?? option.value), option]));
        const scores = new Map();
        for (const [term, weight] of terms) {
            for (const [id, pattern] of GENRE_RULES) {
                if (!options.has(id) || !pattern.test(term)) continue;
                const entry = scores.get(id) || { id, name: normalizeText(options.get(id).name ?? options.get(id).label), score: 0, from: [] };
                entry.score += weight;
                if (!entry.from.includes(term)) entry.from.push(term);
                scores.set(id, entry);
                break;
            }
        }
        return [...scores.values()].sort((a, b) => b.score - a.score).slice(0, 4);
    }

    function currentGenreIds() {
        try {
            const values = findAlbumFormInstance()?.getFieldsValue()?.songTags;
            return new Set((Array.isArray(values) ? values : []).map(genre => Number(genre?.id ?? genre?.value)).filter(Number.isFinite));
        } catch (error) { return new Set(); }
    }

    function addSuggestedGenre(id) {
        const form = findAlbumFormInstance();
        if (!form) return showToast('没有找到网易云专辑表单，请刷新页面后再试', 'error');
        const option = availableGenreOptions().find(item => Number(item.id ?? item.value) === Number(id));
        if (!option) return showToast('网易云的曲风列表里没有这一项', 'error');
        let current = [];
        try { current = form.getFieldsValue()?.songTags || []; } catch (error) { current = []; }
        current = (Array.isArray(current) ? current : []).filter(genre => Number.isFinite(Number(genre?.id ?? genre?.value)));
        if (current.some(genre => Number(genre?.id ?? genre?.value) === Number(id))) return;
        if (current.length >= 3) return showToast('网易云最多选 3 个曲风，请先删掉一个', 'error', 4000);
        const next = [...current.map(toGenreControlValue), toGenreControlValue(option)];
        form.setFieldsValue({ songTags: next });
        syncGenreControl(next);
        showToast(`已添加曲风：${normalizeText(option.name ?? option.label)}`, 'success');
        renderDiscogsPanel();
    }

    // Replace local track titles with the selected release's titles. The tag
    // entry's title follows, so the upload-complete restore keeps the new one.
    function adoptReleaseTitles(which, components = getJaComponents()) {
        const release = state.discogs.releases.get(state.discogs.selectedId);
        if (!release) return;
        const remote = discogsTracks(release);
        const ctx = discogsAlbumContext(components);
        const map = alignReleaseTracks(remote, ctx.tracks);
        const paired = remote.map((track, index) => index).filter(index => map.pairs[index] >= 0);
        const indices = which === 'all'
            ? paired.filter(index => !map.weak.has(index) && normalizeText(ctx.tracks[map.pairs[index]].title) !== normalizeText(remote[index].title))
            : paired.filter(index => index === Number(which));
        if (which !== 'all' && !indices.length) return showToast('这首在本地没有对应的曲目，没有改动', 'info');
        // Rows are found by their file's key, never by position or file name.
        const titleByKey = new Map(indices.map(index => [ctx.tracks[map.pairs[index]].key, remote[index].title]));
        const assignments = assignTagsToTracks(components);
        let updated = 0;
        for (const component of components) {
            const { dataSource, onChange } = component.memoizedProps || {};
            if (!Array.isArray(dataSource) || typeof onChange !== 'function') continue;
            let changed = false;
            const next = dataSource.map(row => {
                const entry = assignments.get(row);
                const title = entry ? titleByKey.get(entry.key) : undefined;
                if (title === undefined) return row;
                entry.tags = { ...(entry.tags || {}), title };
                entry.titleHandled = true;
                if (row.songName === title) return row;
                // Still uploading: NetEase may rebuild the row from a stale copy
                // when the upload finishes; the existing restore step then puts
                // the adopted title back.
                if (row?.uploadTask?.status !== 'success') { entry.titleSeed = row.songName; entry.titlePendingUpload = true; }
                changed = true;
                updated++;
                return { ...row, songName: title };
            });
            if (changed) onChange(next);
        }
        showToast(updated ? `已采用 ${updated} 首曲目的资料库曲名` : '页面上没有找到对应的曲目行', updated ? 'success' : 'info');
        renderDiscogsPanel();
    }

    const SOURCE_DEFS = [
        { key: 'discogs', label: 'Discogs' },
        { key: 'bandcamp', label: 'Bandcamp' },
        { key: 'musicbrainz', label: 'MusicBrainz' },
        { key: 'apple', label: 'Apple Music' },
        { key: 'deezer', label: 'Deezer' },
        { key: 'vocadb', label: 'VocaDB' }
    ];

    // Chips: the VocaDB family is searched together but shown per site.
    const SOURCE_CHIPS = [
        ...SOURCE_DEFS.filter(def => def.key !== 'vocadb'),
        { key: 'vocadb', label: 'VocaDB' },
        { key: 'touhoudb', label: 'TouhouDB' },
        { key: 'utaitedb', label: 'UtaiteDB' }
    ];

    function candidateFilterKey(candidate) {
        const source = candidate?.source || 'discogs';
        return source === 'vocadb' ? String(candidate.sourceLabel || 'VocaDB').toLowerCase() : source;
    }

    function sourceChipState(key) {
        const d = state.discogs;
        const count = d.candidates.filter(candidate => candidateFilterKey(candidate) === key).length;
        const status = d.sourceStatus?.[['touhoudb', 'utaitedb'].includes(key) ? 'vocadb' : key];
        if (status === 'busy' && d.status === 'searching') return { state: 'busy', text: count ? String(count) : '', count };
        if (key === 'discogs' && !d.token) return { state: 'bad', text: '需要 token', count };
        if (count) return { state: 'ok', text: String(count), count };
        if (status === 'error' || (key === 'discogs' && d.status === 'error')) return { state: 'bad', text: '出错', count };
        if (key === 'bandcamp' && (status === 'off' || (!status && !d.bandcampSearched))) return { state: '', text: '未查', count };
        if (key !== 'discogs' && key !== 'bandcamp' && (status === 'off' || !status)) return { state: '', text: '未查', count };
        const family = ['touhoudb', 'utaitedb'].includes(key) ? 'vocadb' : key;
        const finished = d.status === 'ready' || d.status === 'empty' || Boolean(d.requeryOnly && d.requeryOnly !== family);
        return { state: finished ? 'warn' : '', text: finished ? '0' : '', count };
    }

    function sourcesMarkup(filter) {
        // Sources with no result fold behind "另 N 个" (still listed in its tooltip).
        const states = SOURCE_CHIPS.map(def => ({ def, chip: sourceChipState(def.key) }));
        // Only after a lookup: before it, every chip still says what will be searched.
        const finished = ['ready', 'empty'].includes(state.discogs.status) || Boolean(state.discogs.requeryOnly);
        const quiet = finished ? states.filter(({ def, chip }) => !chip.count && ['0', '未查'].includes(chip.text) && filter !== def.key) : [];
        const expanded = Boolean(state.discogs.showAllSources);
        const shownDefs = expanded ? states : states.filter(item => !quiet.includes(item));
        const toggleChip = quiet.length
            ? `<button class="ua-src-tool" type="button" data-action="sources-expand" title="${escapeArtistHtml(quiet.map(({ def, chip }) => `${def.label}：${chip.text === '0' ? '没找到' : '未查'}`).join('\n'))}">${expanded ? '收起' : `另 ${quiet.length} 个 ▾`}</button>` : '';
        const busy = state.discogs.status === 'searching';
        const family = key => ['vocadb', 'touhoudb', 'utaitedb'].includes(key);
        const requeryTitle = def => `只重新查询 ${family(def.key) ? 'VocaDB、TouhouDB、UtaiteDB（三站一起查）' : def.label}，其他来源的结果保留`;
        const chips = shownDefs.map(({ def, chip }) => {
            // A click while searching would cancel the running lookup.
            const action = chip.count ? 'discogs-filter'
                : def.key === 'discogs' && !state.discogs.token ? 'focus-token'
                : busy ? 'noop' : 'source-requery';
            const title = action === 'discogs-filter' ? `只看 ${def.label} 的结果（再点一次显示全部）`
                : action === 'focus-token' ? '填写 Discogs token'
                : action === 'noop' ? '正在查询…'
                : chip.state === 'bad' && state.discogs.sourceErrors?.[family(def.key) ? 'vocadb' : def.key] ? `${escapeArtistHtml(state.discogs.sourceErrors[family(def.key) ? 'vocadb' : def.key])}\n${requeryTitle(def)}`
                : requeryTitle(def);
            return `<button class="ua-src" type="button" data-action="${action}" data-filter="${def.key}" aria-pressed="${filter === def.key}" title="${title}"><i data-state="${chip.state}"></i>${def.label}${chip.text ? ` <b>${escapeArtistHtml(chip.text)}</b>` : ''}</button>`;
        }).join('');
        // Showing one source: it can be asked again even with results.
        const filterDef = !busy && SOURCE_CHIPS.find(def => def.key === filter);
        const onlyTool = filterDef ? `<button class="ua-src-tool" type="button" data-action="source-requery" data-filter="${filterDef.key}" title="${requeryTitle(filterDef)}">↻ 只重查 ${family(filterDef.key) ? 'VocaDB 系' : filterDef.label}</button>` : '';
        const age = state.discogs.cachedAt ? (Date.now() - state.discogs.cachedAt) / 3600000 : -1;
        const cacheTag = age >= 0 && !busy ? `<span class="ua-src-note" title="这是缓存的结果，点“↻ 全部重查”重新查">缓存 · ${age < 1 ? '1 小时内' : age < 48 ? `${Math.round(age)} 小时前` : `${Math.round(age / 24)} 天前`}</span>` : '';
        return `<div class="ua-sources">${chips}${toggleChip}${onlyTool}${cacheTag}<button class="ua-src-tool" type="button" data-action="discogs-refresh" title="所有来源按音频标签重新查询（不用缓存）">↻ 全部重查</button></div>`;
    }

    function renderTokenCard(panel = document.getElementById(RESEARCH_PANEL_ID)) {
        const root = panel?.querySelector('[data-role="token-card"]');
        if (!root) return;
        setHtmlIfChanged(root, state.discogs.token ? '' : `
            <div class="ua-token">
                <b>Discogs 需要个人 token</b>
                <p>Discogs 从 12 月 1 日起要求登录才能查。到 Discogs 设置 → Developers 点“Generate new token”，复制后贴到这里，所有上传页共用。不填也行，只是不查 Discogs。</p>
                <form data-role="token-form"><input class="ua-input" name="token" type="password" autocomplete="off" placeholder="粘贴 Discogs token"><button class="ua-btn ua-btn-primary" type="submit">保存</button></form>
                <a href="https://www.discogs.com/settings/developers" target="_blank" rel="noopener noreferrer">打开 Discogs 开发者设置 ↗</a>
            </div>`);
    }

    function saveDiscogsToken(value) {
        const token = String(value || '').trim();
        if (!token) return showToast('请先粘贴 token', 'info');
        state.discogs.token = token;
        state.discogs.needsToken = false;
        persistDiscogsSettings();
        showToast('已保存 Discogs token，所有上传页都会用它', 'success');
        renderResearchPanel();
        runDiscogsLookup({ trigger: 'refresh' }).catch(() => {});
    }

    function renderDiscogsPanel() {
        const panel = document.getElementById(RESEARCH_PANEL_ID);
        renderTokenCard(panel);
        const root = panel?.querySelector('[data-role="discogs-results"]');
        if (!root || state.researchTab !== 'version' || panel.hidden) { renderShell(); return; }
        const d = state.discogs;
        const statusClass = d.status === 'error' ? 'bad' : d.status === 'ready' && d.confident ? 'ok' : d.weak ? 'warn' : '';
        const progress = d.progress && d.progress.total ? `<div class="ua-progress"><i style="width:${Math.round((d.progress.done / d.progress.total) * 100)}%"></i></div>` : '';
        const confidence = d.status === 'ready' && d.candidates.length
            ? (d.confident ? ['高可信', 'ok'] : d.userPicked && d.userPicked === String(d.selectedId) ? ['已确认', 'ok'] : d.weak ? ['可能未收录', 'bad'] : ['待确认', 'warn']) : null;
        const statusHtml = (d.message ? `<div class="ua-status-line" data-state="${statusClass}">${d.status === 'searching' ? '<span class="ua-spinner"></span>' : ''}<span class="ua-status-text">${escapeArtistHtml(d.message)}${d.statusMeta ? `<small class="ua-status-meta">${escapeArtistHtml(d.statusMeta)}</small>` : ''}</span>${confidence ? `<span class="ua-conf" data-state="${confidence[1]}">${confidence[0]}</span>` : ''}</div>` : '') + progress
            + (d.status === 'searching' && rateWaitNote() ? `<div class="ua-ac-hint ua-hint-compact">${escapeArtistHtml(rateWaitNote())}</div>` : '')
            + (!d.message && !d.candidates.length && state.folderScan ? '<div class="ua-empty">上传后会自动按标签查询资料。</div>' : '')
            + ((d.weak && d.status === 'ready') || d.status === 'empty' ? `<div class="ua-ac-hint ua-hint-compact">没有可靠的结果，可以到这些网站查一下：${externalSearchLinks(discogsAlbumContext().album, 'album')}</div>` : '');
        const selected = d.selectedId && d.releases.get(d.selectedId);
        const filter = d.sourceFilter !== 'all' && d.candidates.some(candidate => candidateFilterKey(candidate) === d.sourceFilter) ? d.sourceFilter : 'all';
        const visible = candidate => filter === 'all' || candidateFilterKey(candidate) === filter;
        let body = '';
        if (selected) {
            const group = computeMergeGroup();
            const multi = Boolean(group && group.sources.length >= 2);
            const merged = multi && d.view !== 'sources';
            if (multi) body += mergeViewToggleMarkup(group, merged);
            body += merged ? mergedCardMarkup(group) : discogsDetailMarkup(selected);
            const shown = new Set(merged ? group.members.map(member => member.id) : [String(d.selectedId)]);
            const rest = d.candidates.filter(candidate => !shown.has(candidate.id));
            if (rest.length) {
                body += `<details class="ua-more"${d.confident || merged ? '' : ' open'}><summary>${merged ? `不是同一张或没对上的候选（${rest.length}）` : `其他候选版本（${rest.length}）`}</summary>${rest.filter(visible).map(discogsCandidateMarkup).join('') || '<div class="ua-empty">这个来源没有其他候选</div>'}</details>`;
            }
        } else if (d.candidates.length) {
            body += d.candidates.filter(visible).map(discogsCandidateMarkup).join('');
        }
        setHtmlIfChanged(root, importMarkup() + existingMarkup() + sourcesMarkup(filter) + statusHtml + body + coverPoolMarkup());
        renderShell();
    }

    // "应用到表单": one row per field with a checkbox. Empty page fields (and
    // our own 1 January placeholder) are ticked; a value you typed is not.
    function applyFieldRows(release) {
        const group = activeMergeGroup(release);
        if (group) return finishApplyRows(mergedFieldRows(group));
        const values = discogsFieldValues(release);
        const current = currentAlbumFields();
        const isBandcamp = release.source === 'bandcamp';
        const isDigital = isBandcamp || release.source === 'apple' || release.source === 'deezer';
        const sourceName = sourceNameOf(release);
        const placeholderDate = Boolean(current.date && current.date === state.autoPublishTime && !state.autoPublishFull);
        const rows = [
            { field: 'company', label: '发行公司', value: values.company, current: current.company, note: values.companyAll.length > 1 ? `另有 ${values.companyAll.slice(1).join(' / ')}` : '' },
            { field: 'date', label: '发行时间', value: values.date || '', current: current.date, soft: placeholderDate, note: values.date ? (isDigital ? `${sourceName} 上架日期，可能与实体发行不同` : '') : values.year ? `${sourceName} 只有年份 ${values.year}` : '' }
        ];
        if (!isBandcamp) rows.push({ field: 'type', label: '类型', value: values.type, current: current.type });
        const sourceAdded = sourceHasUrl(current.source, values.uri);
        rows.push({ field: 'source', label: '资料来源', value: `${sourceName} 链接`, current: '', same: sourceAdded, curText: sourceAdded ? '已在资料来源里' : '尚未加入' });
        return finishApplyRows(rows);
    }

    function finishApplyRows(rows) {
        for (const row of rows) {
            if (row.same === undefined) row.same = Boolean(row.value) && normalizeText(row.value) === normalizeText(row.current || '');
            row.conflict = Boolean(row.value && row.current && !row.same && !row.soft);
            row.defaultPick = Boolean(row.value) && !row.same && (!row.current || row.soft || row.field === 'source');
        }
        return rows;
    }

    function applyPicks(release, rows) {
        const id = String(release.id || state.discogs.selectedId || '');
        if (state.applyPick.id !== id) state.applyPick = { id, picks: {} };
        const trusted = releaseTrusted(id);
        const picks = {};
        for (const row of rows) picks[row.field] = row.same || !row.value ? false : (state.applyPick.picks[row.field] ?? (trusted && row.defaultPick));
        return picks;
    }

    function releaseTrusted(id = state.discogs.selectedId) {
        const d = state.discogs;
        return Boolean(id) && String(id) === String(d.selectedId) && (d.status === 'ready' && d.confident || d.userPicked === String(id) || ['tag', 'link', 'manual'].includes(d.matchSource));
    }

    function applyRowsMarkup(release) {
        const rows = applyFieldRows(release);
        const picks = applyPicks(release, rows);
        return rows.map(row => {
            const mark = row.same ? '<span class="ua-apply-mark">✓</span>'
                : !row.value ? '<span class="ua-apply-mark">–</span>'
                : `<input type="checkbox" data-role="apply-pick" data-field="${row.field}"${picks[row.field] ? ' checked' : ''}>`;
            const cur = row.curText ? escapeArtistHtml(row.curText) : row.same ? '与页面一致' : row.current ? `页面：${row.conflict && picks[row.field] ? `<s>${escapeArtistHtml(row.current)}</s>` : escapeArtistHtml(row.current)}` : '页面：空';
            const open = state.mergePick.open === row.field;
            const chip = row.merge?.options.length ? `<button class="ua-agree" type="button" data-action="merge-open" data-field="${row.field}" data-ok="${row.merge.ok}" aria-expanded="${open}">${escapeArtistHtml(row.merge.agree)}</button>`
                : row.links?.length ? `<button class="ua-agree" type="button" data-action="merge-open" data-field="${row.field}" data-ok="true" aria-expanded="${open}">${row.links.length} 个可选</button>` : '';
            return `<label class="ua-apply-row" data-same="${row.same}" data-empty="${!row.value}" data-conflict="${row.conflict}">
                ${mark}
                <span class="ua-apply-label">${row.label}</span>
                <span class="ua-apply-val"><span class="ua-apply-new">${row.value ? escapeArtistHtml(row.value) : '<span class="ua-muted">未提供</span>'}${row.note ? ` <span class="ua-muted">${escapeArtistHtml(row.note)}</span>` : ''}</span><span class="ua-apply-cur">${cur}</span></span>
                ${chip}
            </label>${open && chip ? mergeAltsMarkup(row) : ''}`;
        }).join('');
    }

    // The alternatives under a merged row: every source's value (or link).
    function mergeAltsMarkup(row) {
        if (row.links) {
            return `<div class="ua-merge-alts">${row.links.map(link => `<button class="ua-merge-alt" type="button" data-action="merge-link" data-id="${escapeArtistHtml(link.id)}" aria-pressed="${link.on}" title="${escapeArtistHtml(link.uri)}"><span>${escapeArtistHtml(link.sourceName)}</span><span>${escapeArtistHtml(link.label || link.uri)}</span><b>${link.on ? '✓' : ''}</b></button>`).join('')}
                <div class="ua-merge-note">点一行取消或加回。默认每个来源加一个链接，主版本的排第一。</div></div>`;
        }
        const merge = row.merge;
        return `<div class="ua-merge-alts">${merge.options.map(option => {
            const chosen = option.id === merge.chosen?.id;
            const text = option.value || `${option.year}（只有年份）`;
            return `<button class="ua-merge-alt" type="button" data-action="merge-choose" data-field="${row.field}" data-id="${escapeArtistHtml(option.id)}" aria-pressed="${chosen}" title="${escapeArtistHtml(`${option.sourceName} · ${mergedVersionLabel(option.member)}`)}"${option.value ? '' : ' disabled'}><span>${escapeArtistHtml(option.sourceName)}</span><span>${escapeArtistHtml(text)}</span><b>${chosen ? '✓' : merge.agreeing(option) ? '=' : ''}</b></button>`;
        }).join('')}
            <div class="ua-merge-note">${merge.ok ? '各来源的值一致。' : '不一致时按 Discogs › MusicBrainz › VocaDB 系 › Apple Music › Deezer › Bandcamp 取值。'}点一行改用它。</div></div>`;
    }


    // =========================================================
    // 选文件夹上传：在本地读一遍文件夹（标签、碟号、封面、500MB），再像你手动
    // 操作一样点网易云自己的“添加光盘”“批量上传歌曲”，把文件放进它自己的上传框。
    // 曲目行全部由网易云自己的代码生成，脚本不拼曲目数据。
    // =========================================================
    const DISC_FOLDER = /^(?:cd|disc|disk|dvd|disco)\s*[-_.#]?\s*(\d{1,2})\b|^(\d{1,2})$/i;
    const COVER_FILE_NAME = /(?:^|[\s_.()\[\]-])(cover|folder|front|jacket|album|artwork)(?:[\s_.()\[\]-]|$)/i;
    const NETEASE_FILE_LIMIT = 500 * 1024 * 1024;

    function fileRelativePath(file) { return String(file.uaPath || file.webkitRelativePath || file.name); }

    function mostCommonValue(values) {
        const counts = new Map();
        for (const value of values.map(item => normalizeText(item || '')).filter(Boolean)) counts.set(value, (counts.get(value) || 0) + 1);
        return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    }

    // An album-level value read from tags (album name, year, label, album
    // artist) counts only when at least half of the tracks carry it: one
    // track tagged "X - Single" in an untagged compilation is not its name.
    function majorityTagValue(values, total) {
        const counts = new Map();
        for (const value of values.map(item => normalizeText(item || '')).filter(Boolean)) counts.set(value, (counts.get(value) || 0) + 1);
        const [value, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || ['', 0];
        return value && count * 2 >= Math.max(1, total) ? value : '';
    }

    // Album artist, year, label, catalog number: read from the files that
    // carry the chosen album name (the most common value, as on any partly
    // tagged album); without an album name, half of the files must agree.
    function albumScopedTagValue(tags, pick, album, total) {
        if (album) return majorityTagValue(tags.filter(item => normalizeText(item?.album || '') === album).map(item => pick(item || {})), 0);
        return majorityTagValue(tags.map(item => pick(item || {})), total);
    }

    function formatBytes(bytes) {
        return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
    }

    // Folders dropped on the panel arrive as entries; walk them for files.
    async function collectDroppedFiles(dataTransfer) {
        const entries = [...(dataTransfer?.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
        if (!entries.length) return [...(dataTransfer?.files || [])];
        const files = [];
        const walk = async (entry, prefix) => {
            if (entry.isFile) {
                const file = await new Promise((resolve, reject) => entry.file(resolve, reject)).catch(() => null);
                if (file) { file.uaPath = `${prefix}${file.name}`; files.push(file); }
            } else if (entry.isDirectory) {
                const reader = entry.createReader();
                for (;;) {
                    const batch = await new Promise(resolve => reader.readEntries(resolve, () => resolve([])));
                    if (!batch.length) break;
                    for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
                }
            }
        };
        for (const entry of entries) await walk(entry, '');
        return files;
    }

    // One album per folder; CD1 / Disc 2 / 2 subfolders are discs of their
    // parent folder. Disc and track come from the tags first, then the folder
    // and the file name.
    async function scanAlbumFiles(files) {
        const audio = files.filter(isAudio);
        const images = files.filter(file => /\.(jpe?g|png|webp)$/i.test(file.name) && file.size > 2048);
        const groups = new Map();
        const albumKeyOf = file => {
            const parts = fileRelativePath(file).split('/');
            parts.pop();
            let folderDisc = null;
            const match = (parts[parts.length - 1] || '').match(DISC_FOLDER);
            if (match && parts.length > 1) { folderDisc = Number(match[1] || match[2]); parts.pop(); }
            return { key: parts.join('/') || '.', folder: parts[parts.length - 1] || '', folderDisc };
        };
        for (const file of audio) {
            const where = albumKeyOf(file);
            if (!groups.has(where.key)) groups.set(where.key, { key: where.key, folder: where.folder, entries: [] });
            groups.get(where.key).entries.push({ file, folderDisc: where.folderDisc, tags: null });
        }
        const all = [...groups.values()].flatMap(group => group.entries);
        let next = 0;
        const worker = async () => {
            while (next < all.length) {
                const entry = all[next++];
                try { entry.tags = await parseTags(entry.file); } catch (error) { entry.tags = null; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, all.length) }, worker));
        const albums = [];
        for (const group of groups.values()) {
            const tags = group.entries.map(entry => entry.tags).filter(Boolean);
            const discs = new Map();
            const oversize = [];
            for (const entry of group.entries) {
                if (entry.file.size > NETEASE_FILE_LIMIT) { oversize.push(entry.file); continue; }
                const fromName = fileNameTitleParts(entry.file.name);
                entry.disc = entry.tags?.discNo || entry.folderDisc || fromName.discNo || 1;
                entry.track = entry.tags?.trackNo || fromName.trackNo || 0;
                if (!discs.has(entry.disc)) discs.set(entry.disc, []);
                discs.get(entry.disc).push(entry);
            }
            const collator = new Intl.Collator(undefined, { numeric: true });
            for (const list of discs.values()) list.sort((a, b) => (a.track || 9999) - (b.track || 9999) || collator.compare(fileRelativePath(a.file), fileRelativePath(b.file)));
            const prefix = group.key === '.' ? '' : `${group.key}/`;
            const folderImages = images.filter(image => {
                const imagePath = fileRelativePath(image);
                if (!imagePath.startsWith(prefix) && prefix) return false;
                const rest = imagePath.slice(prefix.length).split('/');
                return rest.length === 1 || (rest.length === 2 && DISC_FOLDER.test(rest[0]));
            }).sort((a, b) => Number(COVER_FILE_NAME.test(b.name)) - Number(COVER_FILE_NAME.test(a.name)) || b.size - a.size);
            const tagAlbum = majorityTagValue(tags.map(item => item.album), group.entries.length);
            albums.push({
                key: group.key,
                name: tagAlbum || group.folder || '未命名专辑',
                artist: albumScopedTagValue(tags, item => item.albumArtist, tagAlbum, group.entries.length) || majorityTagValue(tags.flatMap(item => item.artists || []), group.entries.length),
                discs: [...discs.entries()].sort((a, b) => a[0] - b[0]).map(([disc, list]) => ({ disc, files: list.map(entry => entry.file) })),
                trackCount: group.entries.length - oversize.length,
                untagged: group.entries.filter(entry => !entry.tags || !normalizeText(entry.tags.title) || entry.tags.parser === 'filename').length,
                oversize,
                cover: folderImages[0] || null,
                embedded: tags.map(item => item.picture).find(Boolean) || null,
                status: 'ready'
            });
        }
        albums.sort((a, b) => a.key.localeCompare(b.key));
        return albums;
    }

    function pickFolder() {
        // Detached: its change event must not reach the page's own upload logic.
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.webkitdirectory = true;
        input.addEventListener('change', () => { if (input.files?.length) importFolderFiles([...input.files]); });
        input.click();
    }

    async function importFolderFiles(files) {
        const audioCount = files.filter(isAudio).length;
        if (!audioCount) return showToast('这个文件夹里没有音频文件（MP3、FLAC、WAV、M4A、APE）', 'info');
        state.folderScan = { status: 'scanning', count: audioCount, albums: [] };
        showResearchTab('version');
        try {
            state.folderScan = { status: 'ready', albums: await scanAlbumFiles(files) };
        } catch (error) {
            state.folderScan = null;
            showToast(`读取文件夹失败：${error.message || error}`);
        }
        renderDiscogsPanel();
    }

    function pageButtons(text) {
        return [...document.querySelectorAll('button')].filter(button => textOf(button).replace(/\s+/g, '') === text);
    }

    async function waitUntil(test, timeout = 5000) {
        const started = Date.now();
        while (Date.now() - started < timeout) {
            if (test()) return true;
            await sleep(150);
        }
        return test();
    }

    // 批量上传歌曲 opens the system file dialog through input.click(); that one
    // call is intercepted (no dialog), NetEase's own click handler still runs
    // and remembers which disc the files are for.
    function captureFileInput(trigger) {
        const proto = HTMLInputElement.prototype;
        const original = proto.click;
        let captured = null;
        proto.click = function () {
            if (this.type === 'file' && !captured) { captured = this; return undefined; }
            return original.call(this);
        };
        try { trigger(); } finally { proto.click = original; }
        if (!captured) throw new Error('没有找到网易云的上传框（页面可能改版了），请手动点“批量上传歌曲”');
        return captured;
    }

    async function uploadAlbumToPage(album) {
        if (state.importBusy) return;
        const existingRows = (state.shellSnapshot?.tracks || 0);
        if (existingRows && !isConfirmArmed(`import:${album.key}`)) {
            armConfirm(`import:${album.key}`, () => renderDiscogsPanel());
            album.confirmText = `本页已有 ${existingRows} 首，再点一次追加`;
            renderDiscogsPanel();
            return;
        }
        state.importBusy = true;
        album.status = 'uploading';
        album.progress = 0;
        renderDiscogsPanel();
        try {
            // On a page that has just opened (a 新建上传 hand-over), wait until the
            // default album artist and tags are on the form: rows NetEase creates
            // before that come out without them (seen live on disc 1).
            if (perf.boot.defaultsApplied === undefined) await waitUntil(() => perf.boot.defaultsApplied !== undefined, 8000);
            const settled = perfNow() - (perf.boot.defaultsApplied ?? 0);
            if (settled < 800) await sleep(800 - settled);
            if (album.cover) state.folderCover = album.cover;
            for (let index = 0; index < album.discs.length; index++) {
                let batch = pageButtons('批量上传歌曲');
                if (batch.length <= index) {
                    const add = pageButtons('添加光盘')[0];
                    if (!add) throw new Error('页面上没有“添加光盘”按钮');
                    const before = batch.length;
                    add.click();
                    if (!await waitUntil(() => pageButtons('批量上传歌曲').length > before)) throw new Error('点了“添加光盘”，但没有出现新光盘');
                    batch = pageButtons('批量上传歌曲');
                }
                const input = captureFileInput(() => batch[index].click());
                const dt = new DataTransfer();
                for (const file of album.discs[index].files) dt.items.add(file);
                input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                album.progress = index + 1;
                renderDiscogsPanel();
                await sleep(700);
            }
            album.status = 'done';
            showToast(`已交给网易云：${album.discs.length} 张光盘、${album.trackCount} 首，正在上传`, 'success', 5000);
            setTimeout(() => safeRun('Cover', uploadCoverIfPossible), 1500);
        } catch (error) {
            album.status = 'error';
            album.error = error.message || String(error);
            showToast(album.error);
        } finally {
            state.importBusy = false;
            renderDiscogsPanel();
        }
    }

    function importMarkup() {
        const scan = state.folderScan;
        const tracksOnPage = state.shellSnapshot?.tracks || 0;
        if (!scan) {
            if (tracksOnPage) return '';
            return `<div class="ua-drop" data-role="drop-zone">
                <b>选择专辑文件夹</b>
                <span>也可以拖到面板上。脚本按碟号分好光盘，再交给网易云的“批量上传歌曲”。</span>
                <button class="ua-btn ua-btn-primary" type="button" data-action="pick-folder">选择文件夹</button>
            </div>`;
        }
        if (scan.status === 'scanning') return `<div class="ua-status-line"><span class="ua-spinner"></span><span class="ua-status-text">正在读取 ${scan.count} 个音频文件的标签…</span></div>`;
        if (scan.status === 'waiting') return '<div class="ua-status-line"><span class="ua-spinner"></span><span class="ua-status-text">正在从选文件夹的页面接收文件…</span></div>';
        const cards = scan.albums.map((album, index) => {
            const thumb = album.cover || album.embedded;
            const meta = [album.artist, `${album.trackCount} 首`, album.discs.length > 1 ? `${album.discs.length} 张光盘（${album.discs.map(disc => disc.files.length).join(' + ')}）` : '', album.cover ? '文件夹里有封面' : album.embedded ? '内嵌封面' : '没有封面'].filter(Boolean).join(' · ');
            const notes = [
                album.oversize.length ? `${album.oversize.length} 个文件超过 500MB，网易云不收，不会上传：${album.oversize.map(file => `${file.name}（${formatBytes(file.size)}）`).join('、')}` : '',
                album.untagged ? `${album.untagged} 首没有曲名标签，会用文件名` : ''
            ].filter(Boolean);
            const action = album.status === 'uploading' ? `<button class="ua-btn" type="button" disabled>正在交给第 ${Math.min(album.progress + 1, album.discs.length)} / ${album.discs.length} 张光盘…</button>`
                : album.status === 'done' ? '<span class="ua-import-done">✓ 已交给网易云，正在上传</span>'
                : `<button class="ua-btn ua-btn-primary" type="button" data-action="import-album" data-index="${index}"${state.importBusy ? ' disabled' : ''}>${escapeArtistHtml(album.confirmText || '上传到本页')}</button>`;
            return `<div class="ua-import-card" data-status="${album.status}">
                ${thumb ? `<img src="${escapeArtistHtml(coverThumbUrl({ blob: thumb }))}" alt="">` : '<span class="ua-import-thumb">♪</span>'}
                <div class="ua-import-main"><b title="${escapeArtistHtml(album.key)}">${escapeArtistHtml(album.name)}</b><span>${escapeArtistHtml(meta)}</span>
                ${notes.map(note => `<em>${escapeArtistHtml(note)}</em>`).join('')}
                ${album.error ? `<em data-bad="true">${escapeArtistHtml(album.error)}</em>` : ''}
                <div class="ua-import-actions">${action}</div></div>
            </div>`;
        }).join('');
        return `<div class="ua-sect">本地文件夹<span>${scan.albums.length > 1 ? `${scan.albums.length} 张专辑，一页只传一张` : ''}<button class="ua-src-tool" type="button" data-action="import-clear">清除</button></span></div>${cards}`;
    }


    // =========================================================
    // 新建上传：在任何网易云页面选专辑文件夹 → 读一遍 → 每张专辑开一个新上传页，
    // 文件通过同源的 BroadcastChannel 交给新页（传的是文件引用，不复制），
    // 新页再走上面的“选文件夹上传”流程。
    // =========================================================
    const NEW_DIALOG_ID = 'upload-assistant-new';
    const HANDOFF_CHANNEL = 'upload-assistant-handoff';
    const JOB_WINDOW_PREFIX = 'ua-job-';
    const handoffJobs = new Map();
    let handoffChannel = null;

    function ensureHandoffChannel() {
        if (handoffChannel || typeof BroadcastChannel !== 'function') return handoffChannel;
        handoffChannel = new BroadcastChannel(HANDOFF_CHANNEL);
        handoffChannel.addEventListener('message', event => {
            const message = event.data || {};
            if (message.type === 'need' && handoffJobs.has(message.jobId)) {
                const album = handoffJobs.get(message.jobId);
                handoffChannel.postMessage({
                    type: 'files', jobId: message.jobId,
                    album: { key: album.key, name: album.name, artist: album.artist, untagged: album.untagged, discs: album.discs, cover: album.cover, embedded: album.embedded }
                });
            } else if (message.type === 'got' && handoffJobs.has(message.jobId)) {
                const album = handoffJobs.get(message.jobId);
                handoffJobs.delete(message.jobId);
                album.status = 'handed';
                renderNewUploadDialog();
            } else if (message.type === 'files' && message.jobId === state.handoffJobId) {
                receiveHandoff(message.album);
            }
        });
        return handoffChannel;
    }

    // The new page learns its job from its window name ("ua-job-…").
    function takeHandoffJobName() {
        try {
            const name = String(window.top.name || '');
            if (!name.startsWith(JOB_WINDOW_PREFIX)) return '';
            // From now on this tab goes by its normal name, so the other pages can switch to it.
            window.top.name = `${TAB_WINDOW_PREFIX}${state.tabId}`;
            return name.slice(JOB_WINDOW_PREFIX.length);
        } catch (error) { return ''; }
    }

    function requestHandoff() {
        if (!state.handoffJobId) return;
        const channel = ensureHandoffChannel();
        if (!channel) return;
        state.folderScan = { status: 'waiting', albums: [] };
        const started = Date.now();
        const ask = () => {
            if (!state.handoffJobId || state.handoffReceived) return;
            if (Date.now() - started > 15000) {
                state.folderScan = null;
                showToast('没有收到文件：选文件夹的那个页面可能已经关了，请在这里重新选择文件夹', 'info', 6000);
                renderDiscogsPanel();
                return;
            }
            channel.postMessage({ type: 'need', jobId: state.handoffJobId });
            setTimeout(ask, 1000);
        };
        ask();
        renderDiscogsPanel();
    }

    function receiveHandoff(album) {
        if (state.handoffReceived || !album?.discs?.length) return;
        state.handoffReceived = true;
        ensureHandoffChannel()?.postMessage({ type: 'got', jobId: state.handoffJobId });
        const entry = {
            ...album, oversize: [], status: 'ready',
            trackCount: album.discs.reduce((sum, disc) => sum + disc.files.length, 0)
        };
        state.folderScan = { status: 'ready', albums: [entry] };
        showResearchTab('version');
        // You already chose this album in the other page: start right away,
        // once NetEase's form is ready for uploads.
        waitUntil(() => pageButtons('添加光盘').length || pageButtons('批量上传歌曲').length, 10000)
            .then(() => uploadAlbumToPage(entry));
    }

    function openUploadForAlbum(album) {
        ensureHandoffChannel();
        const jobId = Math.random().toString(36).slice(2, 10);
        handoffJobs.set(jobId, album);
        album.status = 'opening';
        const opened = window.open(`https://music.163.com/#/wiki/add-album?artistId=${VA_ARTIST_ID}`, `${JOB_WINDOW_PREFIX}${jobId}`);
        if (!opened) {
            handoffJobs.delete(jobId);
            album.status = 'ready';
            showToast('浏览器拦截了新标签页，请允许本站弹出窗口', 'info');
        }
        renderNewUploadDialog();
    }

    function ensureNewUploadDialog() {
        let root = document.getElementById(NEW_DIALOG_ID);
        if (root) return root;
        ensureUiStyles();
        root = document.createElement('div');
        root.id = NEW_DIALOG_ID;
        root.hidden = true;
        root.innerHTML = '<div class="ua-new" role="dialog" aria-label="新建上传"><div class="ua-new-head"><b>新建上传</b><button class="ua-icon-btn" type="button" data-action="new-close" aria-label="关闭">✕</button></div><div class="ua-new-body" data-role="new-body"></div></div>';
        document.body.append(root);
        root.addEventListener('pointerdown', event => { if (event.target === root) closeNewUploadDialog(); });
        root.addEventListener('keydown', event => { if (event.key === 'Escape') closeNewUploadDialog(); });
        root.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button || button.disabled) return;
            const action = button.dataset.action;
            if (action === 'new-close') closeNewUploadDialog();
            else if (action === 'new-pick') pickFolderForNew();
            else if (action === 'new-blank') { closeNewUploadDialog(); openUploadPage(); }
            else if (action === 'new-artist') { closeNewUploadDialog(); openPalette('artist'); }
            else if (action === 'new-open') { const album = state.newScan?.albums?.[Number(button.dataset.index)]; if (album) openUploadForAlbum(album); }
            else if (action === 'new-reset') { state.newScan = null; renderNewUploadDialog(); }
        });
        const box = root.querySelector('.ua-new');
        box.addEventListener('dragover', event => { if ([...(event.dataTransfer?.types || [])].includes('Files')) { event.preventDefault(); box.dataset.dragging = 'true'; } });
        box.addEventListener('dragleave', event => { if (!box.contains(event.relatedTarget)) delete box.dataset.dragging; });
        box.addEventListener('drop', event => {
            if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
            event.preventDefault();
            delete box.dataset.dragging;
            collectDroppedFiles(event.dataTransfer).then(scanForNew).catch(error => showToast(`读取失败：${error.message || error}`));
        });
        return root;
    }

    function openNewUploadDialog() {
        const root = ensureNewUploadDialog();
        refreshTheme();
        root.hidden = false;
        renderNewUploadDialog();
    }

    function closeNewUploadDialog() {
        const root = document.getElementById(NEW_DIALOG_ID);
        if (root) root.hidden = true;
    }

    function pickFolderForNew() {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.webkitdirectory = true;
        input.addEventListener('change', () => { if (input.files?.length) scanForNew([...input.files]); });
        input.click();
    }

    async function scanForNew(files) {
        const count = files.filter(isAudio).length;
        if (!count) return showToast('这个文件夹里没有音频文件（MP3、FLAC、WAV、M4A、APE）', 'info');
        state.newScan = { status: 'scanning', count, albums: [] };
        renderNewUploadDialog();
        try { state.newScan = { status: 'ready', albums: await scanAlbumFiles(files) }; }
        catch (error) { state.newScan = null; showToast(`读取文件夹失败：${error.message || error}`); }
        renderNewUploadDialog();
    }

    function renderNewUploadDialog() {
        const body = document.querySelector(`#${NEW_DIALOG_ID} [data-role="new-body"]`);
        if (!body) return;
        const scan = state.newScan;
        let html = '';
        if (!scan) {
            html = `<div class="ua-drop"><b>选择专辑文件夹</b><span>也可以把文件夹拖到这里。选一个装着好几张专辑的上层文件夹，会给每张专辑各开一个上传页。</span>
                <button class="ua-btn ua-btn-primary" type="button" data-action="new-pick">选择文件夹</button></div>
                <div class="ua-new-alt"><button class="ua-btn" type="button" data-action="new-blank">直接打开空白上传页</button><button class="ua-btn" type="button" data-action="new-artist">按艺人打开…</button></div>
                <div class="ua-muted">新上传页先用 Various Artists 作占位 artistId，进页后再换成真正的专辑艺人。</div>`;
        } else if (scan.status === 'scanning') {
            html = `<div class="ua-status-line"><span class="ua-spinner"></span><span class="ua-status-text">正在读取 ${scan.count} 个音频文件的标签…</span></div>`;
        } else {
            html = scan.albums.map((album, index) => {
                const thumb = album.cover || album.embedded;
                const meta = [album.artist, `${album.trackCount} 首`, album.discs.length > 1 ? `${album.discs.length} 张光盘（${album.discs.map(disc => disc.files.length).join(' + ')}）` : '', album.cover ? '文件夹里有封面' : album.embedded ? '内嵌封面' : '没有封面'].filter(Boolean).join(' · ');
                const notes = [
                    album.oversize.length ? `${album.oversize.length} 个文件超过 500MB，不会上传：${album.oversize.map(file => `${file.name}（${formatBytes(file.size)}）`).join('、')}` : '',
                    album.untagged ? `${album.untagged} 首没有曲名标签，会用文件名` : ''
                ].filter(Boolean);
                const action = album.status === 'handed' ? '<span class="ua-import-done">✓ 已交给新上传页</span>'
                    : album.status === 'opening' ? '<button class="ua-btn" type="button" disabled>正在打开上传页…</button>'
                    : `<button class="ua-btn ua-btn-primary" type="button" data-action="new-open" data-index="${index}">开上传页</button>`;
                return `<div class="ua-import-card" data-status="${album.status === 'handed' ? 'done' : album.status}">
                    ${thumb ? `<img src="${escapeArtistHtml(coverThumbUrl({ blob: thumb }))}" alt="">` : '<span class="ua-import-thumb">♪</span>'}
                    <div class="ua-import-main"><b title="${escapeArtistHtml(album.key)}">${escapeArtistHtml(album.name)}</b><span>${escapeArtistHtml(meta)}</span>
                    ${notes.map(note => `<em>${escapeArtistHtml(note)}</em>`).join('')}<div class="ua-import-actions">${action}</div></div></div>`;
            }).join('') + `<div class="ua-new-alt"><button class="ua-btn" type="button" data-action="new-reset">换一个文件夹</button></div>
                <div class="ua-muted">文件交过去之前，别关这个页面。浏览器每次点击只能开一个新标签页，所以每张专辑要点一次。</div>`;
        }
        if (body.__uaHtml !== html) { body.__uaHtml = html; body.innerHTML = html; }
    }

    function pickedFields() {
        const release = state.discogs.selectedId ? state.discogs.releases.get(state.discogs.selectedId) : null;
        if (!release) return { release: null, fields: [] };
        const rows = applyFieldRows(release);
        const picks = applyPicks(release, rows);
        return { release, fields: rows.filter(row => picks[row.field]).map(row => row.field) };
    }

    async function applyPickedFields() {
        const { release, fields } = pickedFields();
        if (!release || !fields.length) return showToast('没有勾选要填入的项', 'info');
        const formFields = fields.filter(field => field !== 'cover');
        const changed = formFields.length ? applyDiscogsToForm(release, { fields: formFields, onlyEmpty: false }) : [];
        if (fields.includes('cover')) {
            try { await applyBandcampCover(release); changed.push('专辑图片'); }
            catch (error) { showToast(error.message || String(error)); }
        }
        state.applyPick.picks = {};
        state.versionApplied = String(state.discogs.selectedId || '');
        showToast(changed.length ? `已填入：${changed.join('、')}` : '页面上已经是这些值', changed.length ? 'success' : 'info');
        renderResearchPanel();
    }

    async function selectDiscogsCandidate(id) {
        state.discogs.selectedId = String(id);
        state.discogs.userPicked = String(id);
        state.discogs.confident = false;
        renderDiscogsPanel();
        try {
            const release = await loadDiscogsRelease(id);
            const candidate = state.discogs.candidates.find(item => item.id === String(id));
            if (String(state.discogs.selectedId) !== String(id)) return;
            if (candidate && !candidate.loaded) Object.assign(candidate, discogsSummaryFromRelease(release), { loaded: true }, scoreDiscogsRelease(release, discogsAlbumContext()));
            renderDiscogsPanel();
            await resolveCircleArtists({ recheck: true }).catch(() => {});
        } catch (error) {
            if (String(state.discogs.selectedId) === String(id)) setDiscogsStatus('error', error.message || String(error));
        }
    }

    // =========================================================
    // 资料核对面板（独立于 Artist ID 面板）：版本（Discogs） / 艺人
    // =========================================================
    const RESEARCH_PANEL_ID = 'upload-assistant-research-panel';
    const RESEARCH_ORB_ID = 'upload-assistant-research-orb';

    function researchMarkup() {
        const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
        return `
            <div class="ua-head" data-role="drag-handle" title="拖动可移动面板，双击恢复停靠">
                <div class="ua-logo ua-logo-ua">UA</div>
                <div class="ua-title">上传助手<span class="ua-ver">${escapeArtistHtml(UA_DISPLAY_VERSION)}</span></div>
                <button class="ua-new-btn" type="button" data-action="new-upload" title="选专辑文件夹新建上传（每张专辑一个新标签页），或直接打开空白上传页。Shift+点击：按艺人打开">＋ 新建上传</button>
                <button class="ua-kbd" type="button" data-action="palette" title="快速操作：搜索资料、跳转到表单项、所有命令">${mac ? '⌘K' : 'Ctrl K'}</button>
                <button class="ua-icon-btn" type="button" data-action="settings" title="设置、艺人库与页面自检" aria-label="设置">⚙</button>
                <button class="ua-icon-btn" type="button" data-action="close" title="收起为悬浮按钮" aria-label="收起面板">—</button>
            </div>
            <div data-role="update"></div>
            <div data-role="banner"></div>
            <div class="ua-album" data-role="album-card"></div>
            <div class="ua-steps" role="tablist">
                ${[['version', '资料'], ['artists', '艺人'], ['check', '检查']].map(([tab, label], index) => `<button class="ua-step" type="button" role="tab" data-action="tab" data-tab="${tab}"><span class="ua-step-num" data-role="num-${tab}">${index + 1}</span>${label}<span class="ua-step-count" data-role="count-${tab}"></span></button>`).join('')}
            </div>
            <div class="ua-body">
                <section class="ua-section" data-section="version">
                    <div data-role="token-card"></div>
                    <form class="ua-search ua-discogs-search" data-role="discogs-form">
                        <input class="ua-input" name="q" type="search" placeholder="艺人 专辑，或粘贴专辑页链接" title="输入“艺人 专辑”，或粘贴 ${LINK_SOURCES_TEXT} 的专辑页链接" aria-label="搜索资料">
                        <button class="ua-icon-btn" type="submit" title="搜索" aria-label="搜索">↵</button>
                    </form>
                    <div data-role="discogs-results"></div>
                </section>
                <section class="ua-section" data-section="artists" hidden>
                    <div data-role="artist-results"></div>
                </section>
                <section class="ua-section" data-section="check" hidden>
                    <div data-role="check-results"></div>
                </section>
            </div>
            <div class="ua-foot" data-role="footer"></div>
        `;
    }

    function applyResearchTab(panel = document.getElementById(RESEARCH_PANEL_ID)) {
        if (!panel) return;
        const tab = ['artists', 'check'].includes(state.researchTab) ? state.researchTab : 'version';
        for (const button of panel.querySelectorAll('.ua-step[data-action="tab"]')) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
        for (const section of panel.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== tab;
    }

    // ---- Placement: docked in the left gutter (the form moves right to make
    // room) when the window is wide enough, otherwise floating over the form.
    function dockContainer() {
        const form = document.getElementById('albumName')?.closest('form') || document.querySelector('.ant-form');
        return form?.closest('[class*="container___"]') || form?.parentElement?.parentElement || null;
    }

    function panelTop() {
        // The upload page sits in a full-window iframe under NetEase's top bar
        // (taller on 发现音乐 pages, which add a red sub-navigation row).
        try {
            const frameTop = window.frameElement ? window.frameElement.getBoundingClientRect().top : 0;
            const bar = window.top !== window ? window.top.document.querySelector('.g-topbar') : null;
            if (bar) return Math.max(12, Math.round(bar.getBoundingClientRect().bottom - frameTop + 9));
            return frameTop < 40 ? 84 : 12;
        } catch (error) { return 84; }
    }

    // NetEase's player bar (in the top window) covers the bottom 53px when
    // locked and slides up over it on hover when not: keep the footer clear.
    function panelBottomGap() {
        try { if (window.top.document.querySelector('.m-playbar')) return 64; } catch (error) { /* ignore */ }
        return 12;
    }

    function panelGeometry() {
        const container = dockContainer();
        const formWidth = container?.offsetWidth || 1100;
        const top = panelTop();
        const bottom = panelBottomGap();
        const room = innerWidth - formWidth - 12 - 20 - 12;
        const saved = state.researchPosition;
        if (!saved && room >= 320) {
            const width = Math.min(392, room);
            return { docked: true, left: 12, top, width, maxHeight: Math.max(320, innerHeight - top - bottom), need: 12 + width + 20 };
        }
        const width = Math.min(360, Math.max(300, innerWidth - 24));
        const left = saved ? Math.max(8, Math.min(saved.left, innerWidth - width - 8)) : 10;
        const floatTop = saved ? Math.max(8, Math.min(saved.top, innerHeight - 160)) : top;
        return { docked: false, left, top: floatTop, width, maxHeight: Math.max(240, innerHeight - floatTop - bottom) };
    }

    function applyPanelGeometry(panel) {
        if (!panel || panel.hidden) return;
        const geo = panelGeometry();
        const set = (key, value) => { if (panel.style[key] !== value) panel.style[key] = value; };
        set('width', `${geo.width}px`);
        set('left', `${geo.left}px`);
        set('top', `${geo.top}px`);
        set('right', 'auto');
        set('height', geo.docked ? `${geo.maxHeight}px` : '');
        set('maxHeight', `${geo.maxHeight}px`);
        panel.dataset.docked = String(geo.docked);
    }

    function applyDock() {
        const container = dockContainer();
        if (!container) return;
        const open = state.researchOpen || state.artistPanelOpen;
        const geo = open ? panelGeometry() : null;
        if (geo?.docked) {
            container.dataset.uaDock = 'true';
            const natural = (innerWidth - container.offsetWidth) / 2;
            const margin = natural >= geo.need ? '' : `${Math.round(geo.need)}px`;
            if (container.style.marginLeft !== margin) container.style.marginLeft = margin;
        } else if (container.dataset.uaDock) {
            delete container.dataset.uaDock;
            container.style.marginLeft = '';
        }
    }

    function researchPanelWidth() { return panelGeometry().width; }

    function applyResearchPosition() {
        applyPanelGeometry(document.getElementById(RESEARCH_PANEL_ID));
        applyDock();
    }

    function syncLauncher() {
        const orb = document.getElementById(RESEARCH_ORB_ID);
        if (orb) orb.hidden = state.researchOpen || state.artistPanelOpen;
        applyDock();
    }

    function setResearchOpen(open, save = true) {
        state.researchOpen = Boolean(open);
        const panel = document.getElementById(RESEARCH_PANEL_ID);
        if (panel) panel.hidden = !state.researchOpen;
        if (state.researchOpen) {
            const orb = document.getElementById(RESEARCH_ORB_ID);
            if (orb) delete orb.dataset.attention;
            applyResearchPosition();
            renderResearchPanel();
        }
        syncLauncher();
        if (save) persistArtistUi();
    }

    // Settings, the artist library and the self-check are a sub-page of the
    // panel: same place and size, with a back button.
    function openSettings(open = true, tab = '') {
        if (open) {
            if (tab) state.panelTab = tab;
            applyPanelTab();
            state.researchOpen = false;
            const research = document.getElementById(RESEARCH_PANEL_ID);
            if (research) research.hidden = true;
            setArtistPanelOpen(true, false);
            if (state.panelTab === 'status') renderHealth();
        } else {
            setArtistPanelOpen(false, false);
            setResearchOpen(true, false);
        }
        persistArtistUi();
    }

    function renderResearchPanel() {
        const panel = document.getElementById(RESEARCH_PANEL_ID);
        if (!panel || panel.hidden) { renderShell(); return; }
        renderDiscogsSettings(panel);
        renderDiscogsPanel();
        renderArtistCheck();
        renderPreSubmitCheck();
    }

    // ---- Album card, step badges, footer, banner, launcher badge, tab title.
    function currentChecks() {
        if (state.checksCache && Date.now() - state.checksAt < 400) return state.checksCache;
        let items = [];
        try { items = collectPreSubmitChecks(); } catch (error) { log('Check', 'Checklist failed', error); }
        state.checksCache = items;
        state.checksAt = Date.now();
        return items;
    }

    function albumSnapshotForShell() {
        const albumName = normalizeText(getAlbumNameInput()?.value || '');
        const artists = selectedArtistLabels(document.getElementById('artistIds'));
        const rows = new Set();
        for (const component of getJaComponents()) for (const row of component?.memoizedProps?.dataSource || []) rows.add(row);
        const tracks = rows.size;
        let date = '';
        try { date = formatDateValue(findAlbumFormInstance()?.getFieldsValue()?.publishTime) || ''; } catch (error) { date = ''; }
        const cover = document.querySelector('[class*="imgContainer___"] img')?.src || '';
        return { albumName, artists, tracks, date, cover };
    }

    // A pick from the artist library needs nothing more unless the check
    // found the works on another page (then the pick is cleared).
    function artistNeedsWork(item) {
        if (item.newName) return false;
        if (!item.chosenId) return true;
        if (item.library && item.library.tier !== 'hint' && item.library.verdict !== 'conflict' && item.chosenId === item.library.id) return false;
        return ['medium', 'low', 'none'].includes(item.confidence);
    }

    function renderShell() {
        if (typeof document === 'undefined' || !document.body) return;
        try {
            const panel = document.getElementById(RESEARCH_PANEL_ID);
            const items = currentChecks();
            const bad = items.filter(item => item.level === 'bad').length;
            const warn = items.filter(item => item.level === 'warn').length;
            const snap = albumSnapshotForShell();
            state.shellSnapshot = { ...snap, bad, warn };
            renderOrbBadge(bad);
            updateTabTitle(snap);
            if (!panel || panel.hidden) return;
            const pill = bad ? ['bad', `还差 ${bad} 项`] : warn ? ['warn', `${warn} 项待核对`] : ['ok', '可以提交'];
            const meta = [snap.artists.join('、') || '未绑定专辑艺人', snap.tracks ? `${snap.tracks} 首` : '还没有曲目', snap.date ? snap.date.slice(0, 4) : ''].filter(Boolean).join(' · ');
            setHtmlIfChanged(panel.querySelector('[data-role="album-card"]'), `
                ${snap.cover ? `<img class="ua-album-cover" src="${escapeArtistHtml(snap.cover)}" alt="">` : '<span class="ua-album-cover">♪</span>'}
                <span class="ua-album-main"><span class="ua-album-name" title="${escapeArtistHtml(snap.albumName)}">${escapeArtistHtml(snap.albumName || '未命名专辑')}</span><span class="ua-album-meta" title="${escapeArtistHtml(meta)}">${escapeArtistHtml(meta)}</span></span>
                <button class="ua-pill" type="button" data-action="tab" data-tab="check" data-state="${pill[0]}" title="打开检查">${pill[1]}</button>`);
            const d = state.discogs;
            const setStep = (key, done, count, countState) => {
                const numEl = panel.querySelector(`[data-role="num-${key}"]`);
                const countEl = panel.querySelector(`[data-role="count-${key}"]`);
                const numText = done ? '✓' : String({ version: 1, artists: 2, check: 3 }[key]);
                if (numEl) {
                    if (numEl.textContent !== numText) numEl.textContent = numText;
                    numEl.dataset.state = done ? 'ok' : '';
                }
                if (countEl) {
                    if (countEl.textContent !== count) countEl.textContent = count;
                    countEl.dataset.state = countState || '';
                }
            };
            const versionDone = d.status === 'ready' && Boolean(d.selectedId) && (d.confident || state.versionApplied === String(d.selectedId));
            setStep('version', versionDone, d.status === 'searching' ? '…' : d.weak && d.status === 'ready' ? '?' : '', 'warn');
            const pending = state.artistCheck.items.filter(artistNeedsWork).length;
            setStep('artists', state.artistCheck.items.length > 0 && !pending, pending ? String(pending) : '', 'warn');
            setStep('check', items.length > 0 && !bad && !warn, bad ? String(bad) : warn ? String(warn) : '', bad ? 'bad' : 'warn');
            setHtmlIfChanged(panel.querySelector('[data-role="footer"]'), footerMarkup(items, bad, warn));
            setHtmlIfChanged(panel.querySelector('[data-role="banner"]'), bannerMarkup());
        } catch (error) {
            log('Shell', 'Render failed', error);
        }
    }

    function footerMarkup(items, bad, warn) {
        const btn = (action, label, { primary = false, disabled = false, title = '' } = {}) =>
            `<button class="ua-btn${primary ? ' ua-btn-primary' : ''}" type="button" data-action="${action}"${disabled ? ' disabled' : ''}${title ? ` title="${escapeArtistHtml(title)}"` : ''}>${escapeArtistHtml(label)}</button>`;
        if (state.researchTab === 'version') {
            const d = state.discogs;
            const ready = d.selectedId && d.releases.get(d.selectedId);
            if (d.status === 'searching' && !ready) return btn('noop', '查询中…', { primary: true, disabled: true });
            if (ready) {
                const { fields } = pickedFields();
                return (d.status === 'searching' ? btn('noop', '还在查其他来源…', { disabled: true }) : btn('discogs-refresh', '重新查询', { title: '所有来源按音频标签重新查询（不用缓存）' }))
                    + btn('apply-picked', fields.length ? `填入所选（${fields.length}）` : '没有要填的项', { primary: true, disabled: !fields.length });
            }
            return btn('discogs-refresh', '按音频标签查询', { primary: true });
        }
        if (state.researchTab === 'artists') {
            const check = state.artistCheck;
            if (check.progress) return btn('noop', '核对中…', { primary: true, disabled: true });
            if (!check.items.length) return btn('artist-reload', '重新列出艺人', { primary: true });
            // Picks from the artist library are not a finished check: their works get compared too.
            const unchecked = check.items.filter(item => !item.newName && (item.status === 'pending' || item.status === 'library')).length;
            const anyChosen = check.items.some(item => item.chosenId || item.newName);
            if (unchecked && !anyChosen) return btn('artist-run', `开始核对 ${unchecked} 位艺人`, { primary: true });
            if (unchecked) {
                return btn('artist-apply-album', '设为专辑艺人', { title: '把选定的专辑艺人填进“专辑艺人”' })
                    + btn('artist-run', check.items.some(item => item.candidates) ? `核对剩下 ${unchecked} 位` : `核对 ${unchecked} 位`, { primary: true, title: '艺人库按名字预选的也会再比作品，对不上时会停下来让你选' })
                    + btn('artist-save', '存入艺人库', { title: '把选定的艺人和 ID 存进艺人库' });
            }
            return btn('artist-apply-album', '设为专辑艺人', { title: '把选定的专辑艺人填进“专辑艺人”' })
                + btn('artist-apply-tracks', '应用到曲目', { primary: true, title: '把选定的艺人写进每首曲目（艺人没选全的曲目不写）' })
                + btn('artist-save', '存入艺人库', { title: '把选定的艺人和 ID 存进艺人库' });
        }
        if (bad || warn) return btn('check-next', bad ? `去处理下一项（还差 ${bad} 项）` : `看下一项（${warn} 项待核对）`, { primary: true });
        return btn('goto-submit', '定位到“提交审核”按钮', { primary: true, title: '只滚动到按钮，不会替你点' });
    }

    function bannerMarkup() {
        if (state.submitted) {
            return `<div class="ua-banner">这张专辑已提交。上传下一张请开新的上传页（在同一页接着传会出错）。
                <div class="ua-flex">${pageArtistId() ? '<button class="ua-btn ua-btn-primary" type="button" data-action="new-upload-same">同一艺人开新页</button>' : ''}<button class="ua-btn" type="button" data-action="new-upload">换个艺人开新页</button></div></div>`;
        }
        if (!pageArtistId()) {
            return `<div class="ua-banner" data-state="warn">这个上传页的地址里没有 artistId，提交审核时会报错。
                <div class="ua-flex"><button class="ua-btn ua-btn-primary" type="button" data-action="fix-artist-id">补上 artistId（用 Various Artists 占位）</button></div></div>`;
        }
        const others = liveOtherTabs();
        const key = currentAlbumKey();
        const dup = key && others.find(tab => tab.albumKey === key);
        if (dup) return `<div class="ua-banner" data-state="warn">另一个上传页也在传“${escapeArtistHtml(dup.album)}”，注意不要重复提交。</div>`;
        if (!others.length) return '';
        const tone = status => /^还差|出错/.test(status) ? 'bad' : /待核对|查询中/.test(status) ? 'warn' : /可提交|已提交/.test(status) ? 'ok' : '';
        return `<div class="ua-others"><span class="ua-others-label">其他上传页</span>${others.map(tab => `<button class="ua-other" type="button" data-action="switch-tab" data-id="${escapeArtistHtml(tab.id)}" title="切换到这个标签页"><b>${escapeArtistHtml(tab.album || '新专辑')}</b><i data-tone="${tone(tab.status)}">${escapeArtistHtml(tab.status)}</i></button>`).join('')}</div>`;
    }

    function renderOrbBadge(bad) {
        const orb = document.getElementById(RESEARCH_ORB_ID);
        if (!orb) return;
        const badge = orb.querySelector('[data-role="orb-badge"]');
        const text = bad ? String(bad) : '';
        if (badge && badge.textContent !== text) badge.textContent = text;
        if (!orb.dataset.health) {
            const title = bad ? `上传助手：还差 ${bad} 项必须处理（拖动可移动位置）` : '打开上传助手，拖动可移动位置';
            if (orb.title !== title) orb.title = title;
        }
    }

    function tabStatusText() {
        if (state.submitted) return '已提交';
        const snap = state.shellSnapshot || {};
        if (state.discogs.status === 'searching') return '查询中';
        if (!snap.tracks) return '待上传';
        if (snap.bad) return `还差${snap.bad}项`;
        if (snap.warn) return `${snap.warn}项待核对`;
        return '可提交';
    }

    // Several upload pages all read "网易云音乐" in the tab strip; name them.
    function updateTabTitle(snap) {
        let doc = document;
        try { doc = window.top.document; } catch (error) { doc = document; }
        if (doc.visibilityState !== 'hidden') state.titleNews = false;
        const title = `${state.titleNews ? '● ' : ''}${tabStatusText()} · ${snap.albumName || '新专辑'} - 补充专辑`;
        if (doc.title !== title) doc.title = title;
    }

    function refreshTheme() {
        const color = getComputedStyle(document.body).backgroundColor || '';
        const match = color.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
        let dark = false;
        if (match && (match[4] === undefined || Number(match[4]) > 0.5)) {
            const [r, g, b] = match.slice(1, 4).map(Number);
            dark = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.4;
        }
        const theme = dark ? 'dark' : 'light';
        if (document.documentElement.dataset.uaTheme !== theme) document.documentElement.dataset.uaTheme = theme;
    }

    function jumpToNextCheck() {
        const open = currentChecks().filter(item => item.level !== 'ok').sort((a, b) => (a.level === 'bad' ? 0 : 1) - (b.level === 'bad' ? 0 : 1));
        if (!open.length) return;
        const item = open[state.checkCursor % open.length];
        state.checkCursor = (state.checkCursor + 1) % open.length;
        jumpToCheckTarget(item.target);
    }

    function findSubmitButton() {
        return [...document.querySelectorAll('button')].find(button => textOf(button).replace(/\s+/g, '') === '提交审核') || null;
    }

    function gotoSubmitButton() {
        const button = findSubmitButton();
        if (!button) return showToast('页面上没有找到“提交审核”按钮', 'info');
        button.scrollIntoView({ behavior: 'smooth', block: 'center' });
        button.classList.add('ua-flash');
        setTimeout(() => button.classList.remove('ua-flash'), 1800);
    }

    // After 提交审核 succeeds the page cannot take a second album.
    // ---- Ground truth for accuracy tests: what you actually bound, recorded
    // locally when NetEase confirms the submission (never sent anywhere).
    const TRUTH_KEY = 'upload-assistant.truth.v1';

    function readTruth() {
        try { return JSON.parse(localStorage.getItem(TRUTH_KEY) || '[]') || []; } catch (error) { return []; }
    }

    function recordGroundTruth() {
        try {
            const snap = readAlbumSnapshot();
            const ctx = discogsAlbumContext();
            const rows = [];
            const seen = new Set();
            for (const component of getJaComponents()) for (const row of component?.memoizedProps?.dataSource || []) if (!seen.has(row)) { seen.add(row); rows.push(row); }
            const person = artist => ({ id: artist?.artistId ?? null, name: normalizeText(artist?.artistName || '') });
            const entry = {
                time: Date.now(), album: snap?.albumName || ctx.album,
                label: normalizeText(document.getElementById('company')?.value || ctx.label || ''),
                albumArtists: (snap?.artists || []).map(person),
                tracks: rows.map(row => ({ title: normalizeText(row.name || row.songName || row.title || ''), artists: (row.artistRepVos || []).map(person) })),
                // What the tags said, to compare with what was bound.
                tags: { album: ctx.album, artist: ctx.artist, label: ctx.label, tracks: ctx.tracks.map(track => ({ title: track.title, artists: track.artists || [] })) },
                release: state.discogs.selectedId || ''
            };
            localStorage.setItem(TRUTH_KEY, JSON.stringify([entry, ...readTruth()].slice(0, 500)));
        } catch (error) { log('Truth', 'Could not record the submitted bindings', error); }
    }

    function watchSubmission() {
        const started = Date.now();
        clearInterval(state.submitWatch);
        state.submitWatch = setInterval(() => {
            const success = document.querySelector('.ant-message-success, .ant-result-success, .ant-modal-confirm-success')
                || [...document.querySelectorAll('.ant-message-notice, .ant-notification-notice, .ant-modal-body')].find(node => /提交成功|已提交/.test(node.textContent || ''));
            if (success) {
                clearInterval(state.submitWatch);
                if (!state.submitted) recordGroundTruth();
                state.submitted = true;
                if (!state.researchOpen && !state.artistPanelOpen) setResearchOpen(true);
                renderShell();
                tabHeartbeat();
            } else if (Date.now() - started > 20000) clearInterval(state.submitWatch);
        }, 400);
    }

    // ---- Several upload pages: a small registry in localStorage.
    const TABS_KEY = 'upload-assistant.tabs.v1';

    function readTabs() {
        try { return JSON.parse(localStorage.getItem(TABS_KEY) || '{}') || {}; } catch (error) { return {}; }
    }

    function pageArtistId() {
        try {
            const own = Number(new URLSearchParams(location.search).get('artistId'));
            if (own > 0) return own;
            if (window.top !== window) return 0;
            const hash = String(location.hash || '');
            const top = Number(new URLSearchParams(hash.split('?')[1] || '').get('artistId'));
            return top > 0 ? top : 0;
        } catch (error) { return 0; }
    }

    function currentAlbumKey() {
        const snap = state.shellSnapshot;
        const name = normalizeForMatch(snap?.albumName || '');
        return name ? `${name}|${snap?.tracks || 0}` : '';
    }

    function tabHeartbeat() {
        if (!state.initialized) return;
        const now = Date.now();
        const snap = state.shellSnapshot || {};
        const record = { album: snap.albumName || '', albumKey: currentAlbumKey(), status: tabStatusText(), artistId: pageArtistId() || 0 };
        const json = JSON.stringify(record);
        // Write only on change (every write wakes all other pages) or to refresh
        // the time stamp used without Web Locks.
        if (json === state.lastBeat && now - (state.lastBeatAt || 0) < 30000) return;
        const tabs = readTabs();
        for (const [id, tab] of Object.entries(tabs)) if (!tab || id === state.tabId || (state.liveTabIds ? !state.liveTabIds.has(id) && now - tab.at > 15000 : now - tab.at > 90000)) delete tabs[id];
        tabs[state.tabId] = { ...record, at: now };
        state.lastBeat = json;
        state.lastBeatAt = now;
        try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)); } catch (error) { /* ignore */ }
    }

    // Each upload page holds a Web Lock for as long as it is open, so a page
    // counts as open exactly while its lock exists, however much the browser
    // slows its timers in the background. Without Web Locks: time stamps.
    const TAB_LOCK_PREFIX = 'upload-assistant-tab-';

    const TAB_WINDOW_PREFIX = 'ua-upload-';

    function nameTabWindow() {
        try {
            const current = String(window.top.name || '');
            if (!current || current.startsWith(TAB_WINDOW_PREFIX)) window.top.name = `${TAB_WINDOW_PREFIX}${state.tabId}`;
        } catch (error) { /* ignore */ }
    }

    // window.open with an existing window's name (and no address) returns that
    // window without reloading it; focus() then switches to its tab.
    function switchToTab(id) {
        if (!liveOtherTabs().some(tab => tab.id === id)) return showToast('这个上传页已经关掉了', 'info');
        try {
            const target = window.open('', `${TAB_WINDOW_PREFIX}${id}`);
            if (target && target.location.href === 'about:blank') { target.close(); return showToast('没能切换过去（那个页面是旧版脚本打开的，刷新它一次就好）', 'info', 5000); }
            target?.focus();
        } catch (error) {
            showToast('没能切换过去', 'info');
        }
    }

    function holdTabLock() {
        const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
        if (!locks?.request) return;
        locks.request(`${TAB_LOCK_PREFIX}${state.tabId}`, () => new Promise(() => {})).catch(() => {});
    }

    async function refreshLiveTabs() {
        const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
        if (!locks?.query) { state.liveTabIds = null; return; }
        try {
            const snapshot = await locks.query();
            state.liveTabIds = new Set((snapshot.held || []).map(lock => String(lock.name || '')).filter(name => name.startsWith(TAB_LOCK_PREFIX)).map(name => name.slice(TAB_LOCK_PREFIX.length)));
        } catch (error) { state.liveTabIds = null; }
    }

    function isTabLive(id, tab, now = Date.now()) {
        return state.liveTabIds ? state.liveTabIds.has(id) : now - (tab?.at || 0) < 90000;
    }

    function liveOtherTabs() {
        const now = Date.now();
        return Object.entries(readTabs()).filter(([id, tab]) => id !== state.tabId && tab && isTabLive(id, tab, now)).map(([id, tab]) => ({ id, ...tab }));
    }

    function dropTabRecord() {
        const tabs = readTabs();
        delete tabs[state.tabId];
        try { localStorage.setItem(TABS_KEY, JSON.stringify(tabs)); } catch (error) { /* ignore */ }
    }

    // The upload page needs an artistId in its address (without one 提交审核
    // fails), but the album artists are set inside the page anyway. So a new
    // page opens straight away with Various Artists as the placeholder ID;
    // the album artist is swapped inside the page.
    const VA_ARTIST_ID = 104700;

    function isVaValue(item) {
        try { return Number(JSON.parse(item?.value).artistId) === VA_ARTIST_ID; } catch (error) { return Number(item?.key) === VA_ARTIST_ID; }
    }

    // Only while 专辑艺人 is still the untouched placeholder, and only from a
    // version you can trust (or the tags when no version is chosen).
    function autoCheckAlbumArtists() {
        if (state.placeholderHandled || pageArtistId() !== VA_ARTIST_ID || state.artistCheck.running) return;
        let current = [];
        try { current = findAlbumFormInstance()?.getFieldsValue()?.artistIds || []; } catch (error) { return; }
        if (!(current.length === 1 && isVaValue(current[0]))) return;
        if (state.discogs.selectedId && !releaseTrusted()) return;
        collectArtistItems();
        state.artistCheck.basisKey = artistBasisKey();
        const keys = state.artistCheck.items.filter(item => item.roles.has('album') && !item.chosenId && item.status !== 'done').map(item => item.key);
        if (!keys.length || keys.length > 3) return;
        runArtistCheck({ keys }).catch(error => log('Artist', 'Album artist check failed', error));
    }

    function fixArtistId(button = null) {
        const snap = state.shellSnapshot || {};
        const dirty = Boolean(snap.tracks || snap.albumName || snap.cover);
        if (dirty) {
            if (!button) return showToast('这一页已经有内容了，补 artistId 会重开页面并清空。确定的话请点面板顶部的按钮', 'info', 5000);
            if (!isConfirmArmed('fix-artist-id')) {
                armConfirm('fix-artist-id', () => { if (button.isConnected) { button.textContent = '补上 artistId（用 Various Artists 占位）'; delete button.dataset.confirm; } });
                button.textContent = '再点一次：会重开页面，当前内容清空';
                button.dataset.confirm = 'true';
                return;
            }
        }
        // NetEase copies artistId into this frame's address when the route
        // loads, and only reloads the frame when the path changes: reload the
        // frame itself and keep the top address in step without a route change.
        try { if (window.top !== window) window.top.history.replaceState(window.top.history.state, '', `#/wiki/add-album?artistId=${VA_ARTIST_ID}`); } catch (error) { /* ignore */ }
        location.href = `${location.pathname}?artistId=${VA_ARTIST_ID}${location.hash || ''}`;
    }

    // Tags name an album artist that is in your artist library: replace the
    // untouched Various Artists placeholder with it (library IDs are ones you
    // confirmed before). Any other value in 专辑艺人 is left alone.
    function autoReplacePlaceholderArtist() {
        if (state.placeholderHandled || pageArtistId() !== VA_ARTIST_ID) return;
        const form = findAlbumFormInstance();
        let current = [];
        try { current = form?.getFieldsValue()?.artistIds || []; } catch (error) { return; }
        if (!Array.isArray(current) || !current.length) return;
        if (current.length !== 1 || !isVaValue(current[0])) { state.placeholderHandled = true; return; }
        if (!activeTags().length) return;
        const ctx = discogsAlbumContext();
        if (isVariousContext(ctx)) return;
        // Either the artist check settled every album artist (high confidence,
        // the artist library, or your own pick), or the tag's album artist is
        // in the artist library.
        const albumItems = state.artistCheck.items.filter(item => item.roles.has('album'));
        let chosen = albumItems.length && albumItems.every(item => chosenArtist(item)) ? albumItems.map(chosenArtist) : null;
        let from = '艺人核对';
        if (!chosen && ctx.artist) {
            const entry = poolArtistFor(ctx.artist);
            if (entry?.artistId) { chosen = [{ artistId: Number(entry.artistId), artistName: entry.artistName }]; from = '艺人库'; }
        }
        if (!chosen?.length) return;
        form.setFieldsValue({ artistIds: chosen.map(artist => ({
            value: artist.artistId === null ? JSON.stringify({ artistName: artist.artistName, artistId: null }) : JSON.stringify({ artistId: Number(artist.artistId), artistName: artist.artistName }),
            label: artist.artistName
        })) });
        state.placeholderHandled = true;
        setTimeout(renderShell, 300);
        showToast(`专辑艺人已按${from}换成 ${chosen.map(artist => artist.artistName).join('、')}（替换开页时占位的 Various Artists）`, 'success', 5000);
        noteActivity(`按${from}把专辑艺人换成 ${chosen.map(artist => artist.artistName).join('、')}`);
    }

    function openUploadPage(artistId = VA_ARTIST_ID) {
        const id = Number(artistId) > 0 ? Number(artistId) : VA_ARTIST_ID;
        const url = `https://music.163.com/#/wiki/add-album?artistId=${id}`;
        closePalette();
        const opened = window.open(url, '_blank');
        if (!opened) return showToast('浏览器拦截了新标签页，请允许本站弹出窗口', 'info');
        try { opened.opener = null; } catch (error) { /* ignore */ }
    }

    // Storage events: other upload pages changed the artist library, the
    // Discogs token or the defaults.
    function bindCrossTabSync() {
        window.addEventListener('storage', event => {
            if (event.storageArea !== localStorage) return;
            if (event.key === ARTIST_POOL_KEY) {
                try { state.artistPool = sanitizeArtistPool(JSON.parse(event.newValue || '{}')); } catch (error) { return; }
                renderArtistPanel();
                renderArtistPopover();
            } else if (event.key === DISCOGS_SETTINGS_KEY) {
                const hadToken = Boolean(state.discogs.token);
                loadDiscogsSettings();
                const settings = document.getElementById(ARTIST_PANEL_ID);
                if (settings) renderDiscogsSettings(settings);
                renderResearchPanel();
                if (!hadToken && state.discogs.token && state.discogs.needsToken) {
                    state.discogs.needsToken = false;
                    runDiscogsLookup({ trigger: 'refresh' }).catch(() => {});
                }
            } else if (event.key === DEFAULTS_KEY) {
                loadDefaults();
                renderDefaultSettings();
            }
        });
        window.addEventListener('pagehide', () => {
            dropTabRecord();
            try { if (/ - 补充专辑$/.test(window.top.document.title)) window.top.document.title = '网易云音乐'; } catch (error) { /* ignore */ }
            if (state.paletteKeyTop) { try { window.top.document.removeEventListener('keydown', state.paletteKeyTop, true); } catch (error) { /* ignore */ } }
        });
    }

    // ---- Inline helpers next to the page's own field labels.
    // 专辑图片 is not an Ant form item: its label is a plain div next to the
    // upload box.
    function coverLabelHost() {
        const input = getCoverInput();
        const item = input?.closest('.ant-form-item, [class*="item___"]');
        const label = item?.querySelector('.ant-form-item-label, [class*="label___"]');
        if (label) return label;
        return [...document.querySelectorAll('[class*="label___"], label')].find(element => element.textContent.trim() === '专辑图片') || null;
    }

    function formItemLabel(id) {
        const label = document.querySelector(`label[for="${id}"]`);
        if (label) return label.closest('.ant-form-item-label') || label.parentElement;
        return document.getElementById(`f-${id}`) || null;
    }

    function renderInlineHints() {
        const wanted = new Map();
        const d = state.discogs;
        const release = d.selectedId && releaseTrusted() ? d.releases.get(d.selectedId) : null;
        if (release) {
            const sourceName = sourceNameOf(release);
            for (const row of applyFieldRows(release)) {
                if (row.same || !row.value) continue;
                const target = { company: 'company', date: 'publishTime', type: 'albumType', source: 'source', cover: 'img' }[row.field];
                const from = row.sourceName || sourceName;
                const text = row.links ? `加入 ${row.value}` : row.field === 'source' ? `加入 ${sourceName} 链接` : row.field === 'cover' ? '用 Bandcamp 封面' : row.value;
                wanted.set(target, { field: row.field, html: `<span>${escapeArtistHtml(from)}：<b>${escapeArtistHtml(text)}</b></span>`, title: `点击用 ${from} 的资料填入${row.current ? `（替换“${row.current}”）` : ''}` });
            }
        }
        const best = bestCoverCandidate();
        const current = coverPreviewSize();
        if (best && (!current ? Boolean(getCoverInput()) : Math.min(current.width, current.height) < COVER_TARGET && Math.min(best.size.width, best.size.height) > Math.min(current.width, current.height))) {
            const count = coverCandidates().length;
            wanted.set('img', { field: 'cover-best', html: `<span>封面候选 ${count} · 最大 <b>${best.size.width}×${best.size.height}</b> 使用</span>`, title: `用${best.entry.source}的封面${Math.min(best.size.width, best.size.height) < COVER_TARGET && state.defaults?.coverUpscale !== false ? '（会放大到 500×500）' : ''}` });
        }
        const offer = state.clipboardOffer;
        if (offer) {
            const taken = claimedLinkKeys();
            const present = new Set(extractReferenceUrls(getSourceInput()?.value || '').map(normalizeReferenceUrl));
            offer.urls = offer.urls.filter(url => !taken.has(normalizeReferenceUrl(url)) && !present.has(normalizeReferenceUrl(url)));
        }
        if (offer && Date.now() - offer.at < 10 * 60000 && offer.urls.length) {
            const short = offer.urls[0].replace(/^https?:\/\/(www\.)?/, '');
            wanted.set('source', { field: 'clipboard', html: `<span>剪贴板：<b>${escapeArtistHtml(short.length > 32 ? `${short.slice(0, 32)}…` : short)}</b> 加入</span>`, title: `剪贴板里的链接没有自动加入（地址里看不出是这张专辑，或者开着别的上传页）。点击加入资料来源：\n${offer.urls.join('\n')}` });
        }
        for (const hint of document.querySelectorAll('.ua-inline-hint')) if (!wanted.has(hint.dataset.target)) hint.remove();
        for (const [target, spec] of wanted) {
            const host = target === 'img' ? coverLabelHost() : formItemLabel(target);
            if (!host) continue;
            let hint = host.querySelector(`.ua-inline-hint[data-target="${target}"]`);
            if (!hint) {
                hint = document.createElement('button');
                hint.type = 'button';
                hint.className = 'ua-inline-hint';
                hint.dataset.target = target;
                hint.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); applyInlineHint(hint.dataset.field); });
                host.append(hint);
            }
            hint.dataset.field = spec.field;
            if (hint.__uaHtml !== spec.html) { hint.__uaHtml = spec.html; hint.innerHTML = spec.html; }
            if (hint.title !== spec.title) hint.title = spec.title;
        }
    }

    function applyInlineHint(field) {
        if (field === 'cover-best') return useCoverCandidate('best');
        if (field === 'clipboard') {
            const input = getSourceInput();
            if (input && state.clipboardOffer?.urls.length) { appendSourceUrls(input, state.clipboardOffer.urls); showToast('已加入资料来源', 'success'); }
            state.clipboardOffer = null;
            renderInlineHints();
            return;
        }
        const release = state.discogs.selectedId ? state.discogs.releases.get(state.discogs.selectedId) : null;
        if (!release) return;
        if (field === 'cover') {
            applyBandcampCover(release).then(() => showToast('已使用 Bandcamp 封面', 'success')).catch(error => showToast(error.message || String(error)));
        } else {
            const changed = applyDiscogsToForm(release, { fields: [field], onlyEmpty: false });
            showToast(changed.length ? `已填入：${changed.join('、')}` : '页面上已经是这个值', changed.length ? 'success' : 'info');
        }
        setTimeout(() => { renderInlineHints(); renderResearchPanel(); }, 300);
    }

    // ---- Command palette (Ctrl+K / ⌘K).
    const PALETTE_ID = 'upload-assistant-palette';

    function ensurePalette() {
        let root = document.getElementById(PALETTE_ID);
        if (root) return root;
        ensureUiStyles();
        root = document.createElement('div');
        root.id = PALETTE_ID;
        root.hidden = true;
        root.innerHTML = '<div class="ua-pal" role="dialog" aria-label="快速操作"><input class="ua-pal-input" type="text" autocomplete="off" spellcheck="false"><div class="ua-pal-list" role="listbox"></div><div class="ua-pal-foot" data-role="pal-foot"></div></div>';
        document.body.append(root);
        const input = root.querySelector('input');
        root.addEventListener('pointerdown', event => { if (event.target === root) closePalette(); });
        input.addEventListener('input', () => { state.palette.index = 0; renderPalette(); });
        input.addEventListener('keydown', event => {
            const p = state.palette;
            if (event.key === 'Escape') { event.preventDefault(); closePalette(); }
            else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const n = p.items.length;
                if (n) { p.index = (p.index + (event.key === 'ArrowDown' ? 1 : n - 1)) % n; renderPalette(false); }
            } else if (event.key === 'Enter') {
                event.preventDefault();
                const item = p.items[p.index];
                if (item && event.shiftKey && item.artistId) window.open(`https://music.163.com/#/artist?id=${item.artistId}`, '_blank');
                else runPaletteItem(item);
            }
        });
        root.addEventListener('click', event => {
            const item = event.target.closest('.ua-pal-item');
            if (item) runPaletteItem(state.palette.items[Number(item.dataset.index)]);
        });
        return root;
    }

    function openPalette(mode = 'commands', query = '') {
        const root = ensurePalette();
        state.palette = { mode, index: 0, items: [], artists: null, artistQuery: '', loading: false };
        root.hidden = false;
        const input = root.querySelector('input');
        input.value = query;
        input.placeholder = mode === 'artist' ? '回车打开新的上传页，或输入艺人名，用这位艺人打开' : '输入命令，或直接输入“艺人 专辑”搜索资料';
        const foot = root.querySelector('[data-role="pal-foot"]');
        foot.innerHTML = mode === 'artist'
            ? '<span>Enter 在新标签页打开上传页</span><span>Shift+Enter 先看歌手页</span><span>Esc 关闭</span>'
            : '<span>↑↓ 选择</span><span>Enter 执行</span><span>Esc 关闭</span>';
        renderPalette();
        setTimeout(() => input.focus(), 0);
    }

    function closePalette() {
        const root = document.getElementById(PALETTE_ID);
        if (root) root.hidden = true;
        clearTimeout(state.palette?.timer);
    }

    function runPaletteItem(item) {
        if (!item) return;
        if (!item.keepOpen) closePalette();
        try { item.run(); } catch (error) { showToast(error.message || String(error)); }
    }

    function showResearchTab(tab) {
        if (!state.researchOpen) setResearchOpen(true);
        state.researchTab = tab;
        persistArtistUi();
        applyResearchTab();
        renderResearchPanel();
    }

    function paletteCommands() {
        const release = state.discogs.selectedId ? state.discogs.releases.get(state.discogs.selectedId) : null;
        const jump = id => () => jumpToCheckTarget(id);
        const artistId = pageArtistId();
        const list = [
            ['资料', '按音频标签重新查询', 'refresh search requery chaxun', () => { showResearchTab('version'); runDiscogsLookup({ trigger: 'refresh' }); }],
            ...SOURCE_DEFS.map(def => ['资料', `只重查 ${SOURCE_TEXT[def.key] || def.label}（其他来源的结果保留）`, `requery only ${def.key} ${def.label.toLowerCase()}`, () => { showResearchTab('version'); runDiscogsLookup({ trigger: 'requery', only: def.key, merge: true }); }]),
            release && ['资料', '填入所选字段', 'apply fill tianru', () => applyPickedFields()],
            release && ['资料', '填入全部空白项', 'apply fill empty', () => {
                const changed = applyDiscogsToForm(release, { onlyEmpty: true });
                showToast(changed.length ? `已填入：${changed.join('、')}` : '没有需要填入的空白项', changed.length ? 'success' : 'info');
            }],
            ['艺人', '开始核对艺人', 'artist check yiren', () => { showResearchTab('artists'); runArtistCheck(); }],
            ['艺人', '把选定的艺人应用到曲目', 'artist apply tracks', () => applyArtistsToTracks()],
            ['艺人', '设为专辑艺人', 'artist album', () => applyArtistsToAlbum()],
            ['曲目', '按标签曲序排列曲目', 'order sort tracks paixu', () => getJaComponents().forEach((component, index) => applyTrackOrder(index))],
            ['上传', '选择文件夹上传到本页', 'folder upload wenjianjia', () => pickFolder()],
            ['上传', '新建上传：选专辑文件夹', 'new upload folder xinjian', () => openNewUploadDialog()],
            ['数据', `导出已提交专辑的艺人绑定（${readTruth().length} 张，用于测试）`, 'export truth ground bindings ceshi', () => downloadArtistData(readTruth(), `upload-assistant-truth-${new Date().toISOString().slice(0, 10)}.json`)],
            ['上传', '新建上传：直接打开空白上传页', 'new upload blank xinjian', () => openUploadPage()],
            ['上传', '新建上传：按艺人打开…', 'new upload artist xinjian', () => openPalette('artist'), true],
            artistId && ['上传', '同一艺人开新的上传页', 'new upload same', () => openUploadPage(artistId)],
            ...[['albumName', '专辑名'], ['albumType', '类型'], ['artistIds', '专辑艺人'], ['company', '发行公司'], ['language', '语种'], ['publishTime', '发行时间'], ['songTags', '曲风'], ['cover', '专辑图片'], ['songs', '曲目'], ['source', '资料来源']]
                .map(([id, label]) => ['跳转', `跳到 ${label}`, `jump goto ${id}`, jump(id)]),
            ['跳转', '定位到“提交审核”按钮', 'submit tijiao', gotoSubmitButton],
            ['面板', '打开 ① 资料', 'tab version ziliao', () => showResearchTab('version')],
            ['面板', '打开 ② 艺人', 'tab artists', () => showResearchTab('artists')],
            ['面板', '打开 ③ 检查', 'tab check jiancha', () => showResearchTab('check')],
            ['面板', '打开艺人库', 'library artist pool yirenku', () => openSettings(true, 'artists')],
            ['面板', '打开设置', 'settings shezhi token', () => openSettings(true, 'settings')],
            ['面板', '页面自检', 'health self check', () => { openSettings(true, 'status'); runSelfCheck(); }],
            ['面板', '收起面板', 'close hide', () => { setArtistPanelOpen(false); setResearchOpen(false); }]
        ];
        return list.filter(Boolean).map(([group, label, keywords, run, keepOpen]) => ({ group, label, keywords, run, keepOpen: Boolean(keepOpen) }));
    }

    function paletteMatch(text, query) {
        const hay = text.toLowerCase();
        const q = query.toLowerCase().replace(/\s+/g, '');
        if (!q || hay.includes(q)) return true;
        let index = 0;
        for (const ch of hay) if (ch === q[index]) index++;
        return index >= q.length;
    }

    function paletteArtistItems(query) {
        const p = state.palette;
        if (!query) return [{ group: '新建上传', label: '直接打开一个新的上传页', hint: 'Various Artists 占位，进页后再换专辑艺人', run: () => openUploadPage() }];
        if (p.artistQuery !== query) {
            p.artistQuery = query;
            p.loading = true;
            p.artists = null;
            clearTimeout(p.timer);
            p.timer = setTimeout(async () => {
                let list = [];
                try { list = await neteaseCandidates(query); } catch (error) { list = []; }
                if (state.palette !== p || p.artistQuery !== query) return;
                p.loading = false;
                p.artists = list;
                renderPalette();
                enrichPaletteArtists(p, query);
            }, 350);
            return [];
        }
        if (p.loading) return [];
        const found = (p.artists || []).map(artist => ({
            group: '在新标签页打开这位艺人的上传页',
            label: artist.name,
            hint: [
                artist.span ? (artist.span.count ? `${artist.span.count} 张 · ${artist.span.from === artist.span.to ? artist.span.from : `${artist.span.from}–${artist.span.to}`} · 最早《${artist.span.oldest}》` : '没有专辑')
                    : artist.albumSize != null ? `${artist.albumSize} 张专辑` : '',
                artist.trans, ...(artist.alias || []).slice(0, 1), `ID ${artist.id}`
            ].filter(Boolean).join(' · '),
            title: artist.span?.count ? `最早：${artist.span.from}《${artist.span.oldest}》\n最新：${artist.span.to}《${artist.span.newest}》` : '',
            avatar: artist.avatar || '',
            artistId: artist.id,
            run: () => openUploadPage(artist.id)
        }));
        return found;
    }

    // Same-name pages look identical in the list: add each one's album count,
    // years and oldest album so you can tell them apart before opening one.
    async function enrichPaletteArtists(p, query) {
        const counts = new Map();
        // "thanatos." and "Thanatos" count as the same name here.
        const keyOf = artist => normalizeForMatch(artist.name) || normalizeArtistName(artist.name);
        for (const artist of p.artists || []) counts.set(keyOf(artist), (counts.get(keyOf(artist)) || 0) + 1);
        const targets = (p.artists || []).filter(artist => counts.get(keyOf(artist)) > 1 && !artist.span).slice(0, 10);
        for (const artist of targets) {
            if (state.palette !== p || p.artistQuery !== query) return;
            const albums = await neteaseAlbums(artist.id).catch(() => null);
            if (!albums) continue;
            const dated = albums.filter(album => album.year);
            artist.span = {
                count: albums.meta?.albumSize ?? albums.length,
                from: dated.length ? dated[dated.length - 1].year : '', to: dated.length ? dated[0].year : '',
                oldest: albums[albums.length - 1]?.name || '', newest: albums[0]?.name || ''
            };
            if (state.palette === p && p.artistQuery === query) renderPalette();
        }
    }

    function renderPalette(rebuild = true) {
        const root = document.getElementById(PALETTE_ID);
        if (!root || root.hidden) return;
        const query = root.querySelector('input').value.trim();
        const p = state.palette;
        if (rebuild) {
            if (p.mode === 'artist') p.items = paletteArtistItems(query);
            else {
                const commands = paletteCommands().filter(item => paletteMatch(`${item.label} ${item.keywords} ${item.group}`, query));
                const search = query ? [{ group: '搜索资料', label: `搜索“${query}”`, hint: SOURCE_DEFS.map(def => SOURCE_TEXT[def.key] || def.label).join(' · '), run: () => { showResearchTab('version'); runDiscogsLookup({ trigger: 'manual', query }); } }] : [];
                p.items = commands.length ? [...commands, ...search] : search;
            }
            p.index = Math.min(p.index, Math.max(0, p.items.length - 1));
        }
        let lastGroup = '';
        const html = p.items.map((item, index) => {
            const head = item.group !== lastGroup ? `<div class="ua-pal-group">${escapeArtistHtml(item.group)}</div>` : '';
            lastGroup = item.group;
            const avatar = item.artistId ? (item.avatar ? `<img src="${escapeArtistHtml(item.avatar)}?param=56y56" alt="" referrerpolicy="no-referrer">` : '<img alt="">') : '';
            return `${head}<button class="ua-pal-item" type="button" data-index="${index}" data-active="${index === p.index}"${item.title ? ` title="${escapeArtistHtml(item.title)}"` : ''}>${avatar}<span>${escapeArtistHtml(item.label)}</span>${item.hint ? `<small>${escapeArtistHtml(item.hint)}</small>` : ''}</button>`;
        }).join('') || `<div class="ua-pal-empty">${escapeArtistHtml(p.mode === 'artist' ? '正在网易云里查找…' : '没有匹配的命令')}</div>`;
        const list = root.querySelector('.ua-pal-list');
        list.innerHTML = html;
        list.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
    }

    function bindPaletteShortcut() {
        const handler = event => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || String(event.key).toLowerCase() !== 'k') return;
            event.preventDefault();
            event.stopPropagation();
            const root = document.getElementById(PALETTE_ID);
            if (root && !root.hidden) closePalette(); else openPalette();
        };
        document.addEventListener('keydown', handler, true);
        try {
            if (window.top !== window) { window.top.document.addEventListener('keydown', handler, true); state.paletteKeyTop = handler; }
        } catch (error) { /* cross-origin top */ }
    }

    // ---- Artist pages: one click from the artist to its upload page.
    function isArtistPage() {
        return /^\/artist\/?$/.test(location.pathname) && Number(new URLSearchParams(location.search).get('id')) > 0;
    }

    // NetEase keeps its top bar in the top window and loads each page into an
    // iframe, so a button there is visible on every page, upload page or not.
    function bootTopBar() {
        if (window.top !== window || state.topBarBooted) return;
        state.topBarBooted = true;
        try { loadArtistPool(); } catch (error) { /* ignore */ }
        const onUploadPage = () => /^#\/wiki\/add-album/.test(location.hash || '');
        const place = () => {
            const bar = document.querySelector('.g-topbar');
            const wrap = bar?.querySelector('.wrap');
            if (!bar || !wrap) return;
            ensureUiStyles();
            refreshTheme();
            let button = document.getElementById('upload-assistant-topbar');
            if (!button) {
                button = document.createElement('button');
                button.id = 'upload-assistant-topbar';
                button.type = 'button';
                button.innerHTML = '<span class="ua-tb-plus">＋</span>上传专辑<span class="ua-tb-count" data-role="tb-count"></span>';
                button.addEventListener('click', event => { if (event.shiftKey) openPalette('artist'); else openNewUploadDialog(); });
                bar.append(button);
            }
            // Beside the avatar, styled like NetEase's own 创作者中心 button; on
            // narrow windows (no room right of the bar) under the top bar.
            const right = wrap.getBoundingClientRect().right;
            const mode = innerWidth - right >= 130 ? 'bar' : 'float';
            if (button.dataset.mode !== mode) button.dataset.mode = mode;
            const left = mode === 'bar' ? `${Math.round(right + 12)}px` : '';
            if (button.style.left !== left) button.style.left = left;
            const open = liveOtherTabs().length;
            const count = button.querySelector('[data-role="tb-count"]');
            const countText = open ? String(open) : '';
            if (count && count.textContent !== countText) count.textContent = countText;
            const title = `上传助手：选专辑文件夹新建上传，或直接打开空白上传页。Shift+点击或 Ctrl+K：按艺人打开${open ? `\n现在开着 ${open} 个上传页` : ''}`;
            if (button.title !== title) button.title = title;
            // The upload page has its own panel with the same entry.
            button.hidden = onUploadPage();
        };
        const tick = () => { refreshLiveTabs(); try { place(); } catch (error) { log('TopBar', 'Placement failed', error); } };
        tick();
        setInterval(tick, 1500);
        window.addEventListener('resize', tick);
        window.addEventListener('hashchange', tick);
        document.addEventListener('keydown', event => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || String(event.key).toLowerCase() !== 'k' || onUploadPage()) return;
            event.preventDefault();
            const root = document.getElementById(PALETTE_ID);
            if (root && !root.hidden) closePalette(); else openPalette('artist');
        }, true);
    }

    function bootArtistPage() {
        const id = Number(new URLSearchParams(location.search).get('id'));
        if (!(id > 0)) return;
        const deadline = Date.now() + 15000;
        const place = () => {
            if (document.getElementById('upload-assistant-artist-upload')) return true;
            const wiki = [...document.querySelectorAll('a')].find(link => /补充或修改艺人资料/.test(link.textContent || ''));
            const host = wiki || document.getElementById('artist-name');
            if (!host) return false;
            const link = document.createElement('a');
            link.id = 'upload-assistant-artist-upload';
            link.href = `https://music.163.com/#/wiki/add-album?artistId=${id}`;
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = '＋ 直接上传专辑';
            link.title = '上传助手：跳过“补充或修改艺人资料 → 补充艺人缺失专辑”，在新标签页直接打开这位艺人的上传页';
            Object.assign(link.style, { display: 'inline-block', marginLeft: '10px', padding: '1px 10px', border: '1px solid #d43c33', borderRadius: '12px', color: '#d43c33', fontSize: '12px', lineHeight: '20px', textDecoration: 'none', whiteSpace: 'nowrap', verticalAlign: 'middle' });
            const row = wiki?.closest('li');
            if (row) {
                const item = document.createElement('li');
                item.className = row.className;
                item.append(link);
                link.style.marginLeft = '0';
                row.insertAdjacentElement('afterend', item);
            } else host.insertAdjacentElement('afterend', link);
            return true;
        };
        if (place()) return;
        const timer = setInterval(() => { if (place() || Date.now() > deadline) clearInterval(timer); }, 500);
    }

    // =========================================================
    // 专辑页：批量替换无损音源。
    // 每首歌在后台打开网易云自己的“补充或修改歌曲资料”页，选“音频错误 → 音质太低”，
    // 用页面自己的上传控件传文件。“提交审核”只在你点了“提交审核（N 首）”之后才逐首点。
    // =========================================================
    const LOSSLESS_ID = 'upload-assistant-lossless';
    const LOSSLESS_SUBMITTED_KEY = 'upload-assistant-lossless-submitted';
    const LOSSLESS_FILE = /\.(?:flac|wav|ape|m4a)$/i;
    const LOSSLESS_REASON = '音质太低';
    const SONG_UPDATE_API = /\/api\/rep\/ugc\/song\/update/;
    // Codes NetEase's own request helper treats as success.
    const SONG_UPDATE_OK = [200, 206, 310, 320, 330];
    const LOSSLESS_LOCKED = ['queued', 'opening', 'uploading', 'submitting', 'done'];
    const lossless = { albumId: 0, albumName: '', rows: [], files: [], fileSeq: 0, fileNote: '', note: '', uploading: false, submitting: false, reading: false, root: null, viewing: null, closeArmed: 0, multiDisc: false, session: 0 };
    // Work started for a dialog that has since been closed must not touch the next one.
    const losslessAlive = row => Boolean(lossless.root) && row.session === lossless.session;

    function isAlbumPage() {
        return /^\/album\/?$/.test(location.pathname) && Number(new URLSearchParams(location.search).get('id')) > 0;
    }

    function songHasLossless(song) { return Boolean(song?.sqMusic || song?.hrMusic); }

    function audioQualityLabel(song) {
        if (song?.hrMusic) return 'Hi-Res';
        if (song?.sqMusic) return '无损';
        const best = [song?.hMusic, song?.mMusic, song?.lMusic].find(item => item?.bitrate);
        return best ? `${Math.round(best.bitrate / 1000)}k` : '未知';
    }

    function khzLabel(rate) { return String(Math.round(rate / 100) / 10); }

    // Format, bit depth, sample rate and length straight from the file header
    // (FLAC STREAMINFO, WAV fmt/data); other formats ask the browser for the length.
    async function losslessFileInfo(file) {
        const ext = (String(file?.name || '').split('.').pop() || '').toLowerCase();
        const info = { ext, format: ext.toUpperCase(), bits: null, rate: null, duration: null, lossless: LOSSLESS_FILE.test(file?.name || '') };
        try {
            if (ext === 'flac') {
                const buffer = await readBlob(file.slice(0, 42));
                const bytes = buffer ? new Uint8Array(buffer) : null;
                if (bytes && bytes.length >= 42 && String.fromCharCode(...bytes.subarray(0, 4)) === 'fLaC' && (bytes[4] & 0x7F) === 0) {
                    const s = 8;
                    const rate = (bytes[s + 10] << 12) | (bytes[s + 11] << 4) | (bytes[s + 12] >> 4);
                    const bits = (((bytes[s + 12] & 1) << 4) | (bytes[s + 13] >> 4)) + 1;
                    const samples = (bytes[s + 13] & 0x0F) * 2 ** 32 + new DataView(buffer).getUint32(s + 14);
                    Object.assign(info, { rate: rate || null, bits, duration: rate && samples ? samples / rate : null });
                }
            } else if (ext === 'wav') {
                const head = await readBlob(file.slice(0, 12));
                const hb = head ? new Uint8Array(head) : null;
                if (hb && hb.length >= 12 && String.fromCharCode(...hb.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...hb.subarray(8, 12)) === 'WAVE') {
                    let offset = 12;
                    let byteRate = 0;
                    for (let count = 0; offset + 8 <= file.size && count < 500; count++) {
                        const chunk = await readBlob(file.slice(offset, offset + 8));
                        if (!chunk || chunk.byteLength < 8) break;
                        const id = String.fromCharCode(...new Uint8Array(chunk, 0, 4));
                        const size = new DataView(chunk).getUint32(4, true);
                        if (id === 'fmt ' && size >= 16) {
                            const fmtBuffer = await readBlob(file.slice(offset + 8, offset + 24));
                            if (fmtBuffer && fmtBuffer.byteLength >= 16) {
                                const fmt = new DataView(fmtBuffer);
                                info.rate = fmt.getUint32(4, true) || null;
                                byteRate = fmt.getUint32(8, true);
                                info.bits = fmt.getUint16(14, true) || null;
                                // PCM, IEEE float and "extensible" are uncompressed; MP3 or ADPCM inside a WAV is not lossless.
                                if (![1, 3, 0xFFFE].includes(fmt.getUint16(0, true))) info.lossless = false;
                            }
                        } else if (id === 'data') {
                            if (byteRate) info.duration = Math.min(size, file.size - offset - 8) / byteRate || null;
                            break;
                        }
                        offset += 8 + size + (size & 1);
                    }
                }
            }
        } catch (error) { log('Lossless', `Could not read ${file?.name}`, error); }
        if (!info.duration && ext !== 'ape') info.duration = await probeAudioDuration(file);
        return info;
    }

    function losslessSpecLabel(info) {
        return `${info.format}${info.bits && info.rate ? ` ${info.bits}/${khzLabel(info.rate)}` : ''}`;
    }

    // songs: { id, name, no, disc, duration (ms) }; files: { key, title, trackNo, discNo, duration (s) }.
    // Track number, title and length each count; a length more than 20 s off
    // rules a pair out. One file per song, strongest pairs first.
    function matchLosslessFiles(songs, files) {
        const multiDisc = new Set(songs.map(song => Number(song.disc) || 1)).size > 1;
        const pairs = [];
        for (const song of songs) {
            const songKey = songMatchKey(song.name);
            const songDisc = Number(song.disc) || 1;
            for (const file of files) {
                let score = 0;
                const why = [];
                if (file.trackNo && Number(file.trackNo) === Number(song.no)) {
                    if (!multiDisc || Number(file.discNo) === songDisc) { score += 3; why.push('曲序'); }
                    else if (!file.discNo) score += 1;
                }
                const fileKey = songMatchKey(file.title);
                if (fileKey && songKey) {
                    if (fileKey === songKey) { score += 3; why.push('曲名'); }
                    else if (Math.min(fileKey.length, songKey.length) >= 4 && (fileKey.includes(songKey) || songKey.includes(fileKey))) { score += 1.5; why.push('曲名相近'); }
                }
                if (file.duration && song.duration) {
                    const diff = Math.abs(file.duration - song.duration / 1000);
                    if (diff <= 2) { score += 2; why.push('时长'); }
                    else if (diff <= 5) score += 1;
                    else if (diff > 20) score -= 4;
                }
                if (score >= 3) pairs.push({ songId: song.id, key: file.key, score, why });
            }
        }
        pairs.sort((a, b) => b.score - a.score);
        const out = new Map();
        const used = new Set();
        for (const pair of pairs) {
            if (out.has(pair.songId) || used.has(pair.key)) continue;
            out.set(pair.songId, pair);
            used.add(pair.key);
        }
        return out;
    }

    // Songs already submitted (review takes up to 7 working days) start unticked.
    function losslessSubmittedMap() {
        try {
            const raw = JSON.parse(localStorage.getItem(LOSSLESS_SUBMITTED_KEY) || '{}');
            const cutoff = Date.now() - 30 * 86400000;
            return Object.fromEntries(Object.entries(raw || {}).filter(([, value]) => Number(value?.at) > cutoff));
        } catch (error) { return {}; }
    }

    function rememberLosslessSubmitted(songId, fileName) {
        const map = losslessSubmittedMap();
        map[songId] = { at: Date.now(), file: fileName || '' };
        try { localStorage.setItem(LOSSLESS_SUBMITTED_KEY, JSON.stringify(map)); } catch (error) { /* storage full */ }
    }

    const losslessAlbumRequests = new Map();

    async function losslessMetadata(path) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4500);
        try {
            const response = await fetch(path, { credentials: 'include', signal: controller.signal });
            if (!response.ok) throw new Error(`网易云 HTTP ${response.status}`);
            const raw = await response.json();
            if (raw?.code !== 200) throw new Error(`网易云返回 ${raw?.code ?? response.status}`);
            return raw;
        } finally {
            clearTimeout(timeout);
        }
    }

    function applyModernAudioQuality(raw, songs) {
        const privileges = new Map((Array.isArray(raw.privileges) ? raw.privileges : []).map(value => [String(value?.id), value]));
        const tracks = new Map();
        for (const list of [raw.album?.songs, raw.songs]) {
            if (!Array.isArray(list)) continue;
            for (const track of list) {
                if (track?.id == null) continue;
                const key = String(track.id);
                if (!tracks.has(key)) tracks.set(key, []);
                tracks.get(key).push(track);
            }
        }
        for (const song of songs) {
            if (song.lossless === true) continue;
            const key = String(song.id);
            const editions = tracks.get(key) || [];
            for (const track of editions) {
                const caps = [track.privilege?.maxBrLevel, privileges.get(key)?.maxBrLevel];
                const hi = Number(track.hr?.br) > 0;
                if (hi || Number(track.sq?.br) > 0 || caps.includes('lossless')) {
                    song.lossless = true;
                    song.quality = hi ? 'Hi-Res' : '无损';
                    if (hi) break;
                } else {
                    const cap = caps.filter(Boolean);
                    // A positive lossy rendition is not a ceiling. Require a
                    // matching ID, an explicit catalog ceiling and explicit null tiers.
                    if (song.lossless !== true && track.sq === null && track.hr === null
                        && Number(track.h?.br || track.m?.br || track.l?.br) > 0
                        && cap.length && cap.every(level => ['standard', 'higher', 'exhigh'].includes(level))) song.lossless = false;
                }
            }
        }
    }

    async function readAlbumSongs(albumId) {
        const raw = await losslessMetadata(`/api/album/${albumId}`);
        const album = raw.album || {};
        const list = album.songs?.length ? album.songs : raw.songs || [];
        const songs = list.map(song => ({
            id: song.id, name: normalizeText(song.name), no: Number(song.no) || 0, disc: Number(song.disc) || 1,
            duration: Number(song.duration || song.dt) || 0, quality: audioQualityLabel(song), lossless: songHasLossless(song) ? true : null
        }));
        const unconfirmed = songs.filter(song => song.lossless === null);
        if (unconfirmed.length) {
            try { applyModernAudioQuality(await losslessMetadata(`/api/v1/album/${albumId}`), unconfirmed); }
            catch (error) { log('Lossless', 'Album quality metadata unavailable', error); }
            const remaining = unconfirmed.filter(song => song.lossless === null);
            const ids = [...new Set(remaining.map(song => String(song.id)).filter(id => /^\d+$/.test(id)))];
            // Batch by ID (not row order), keeping query lengths bounded.
            for (let i = 0; i < ids.length; i += 60) {
                const batch = ids.slice(i, i + 60);
                try {
                    const c = encodeURIComponent(JSON.stringify(batch.map(id => ({ id }))));
                    applyModernAudioQuality(await losslessMetadata(`/api/v3/song/detail?c=${c}`), remaining);
                } catch (error) {
                    log('Lossless', 'Song quality metadata unavailable', error);
                    break;
                }
            }
        }
        return { name: normalizeText(album.name), songs };
    }

    function fetchAlbumSongs(albumId) {
        const key = String(albumId);
        const existing = losslessAlbumRequests.get(key);
        if (existing && existing.until > Date.now()) return existing.promise;
        const entry = { until: Infinity, promise: null };
        entry.promise = readAlbumSongs(albumId).then(value => {
            entry.until = Date.now() + (value.songs.some(song => song.lossless === null) ? 15000 : 90000);
            return value;
        }, error => {
            losslessAlbumRequests.delete(key);
            throw error;
        });
        losslessAlbumRequests.set(key, entry);
        return entry.promise;
    }

    function losslessSummary(songs) {
        const missing = songs.filter(song => song.lossless === false).length;
        const unknown = songs.filter(song => song.lossless === null).length;
        const parts = [];
        if (missing) parts.push(`${missing} 首没有无损`);
        if (unknown) parts.push(`${unknown} 首音质待核对`);
        return parts.join(' · ') || '都已有无损';
    }

    function bootAlbumPage() {
        const albumId = Number(new URLSearchParams(location.search).get('id'));
        if (!(albumId > 0)) return;
        const deadline = Date.now() + 15000;
        const place = () => {
            if (document.getElementById(`${LOSSLESS_ID}-entry`)) return true;
            const wiki = [...document.querySelectorAll('a')].find(link => /补充或修改专辑资料/.test(link.textContent || ''));
            if (!wiki) return false;
            const button = document.createElement('button');
            button.id = `${LOSSLESS_ID}-entry`;
            button.type = 'button';
            button.textContent = '替换无损音源';
            button.title = '上传助手：给这张专辑里还没有无损的歌批量换上无损音源。每首都按“补充或修改歌曲资料 → 音频错误 → 音质太低”上传，“提交审核”由你来点。';
            Object.assign(button.style, {
                display: 'inline-block', margin: '0 0 0 10px', padding: '1px 10px', border: '1px solid #d43c33', borderRadius: '12px',
                background: 'transparent', color: '#d43c33', fontSize: '12px', lineHeight: '20px', cursor: 'pointer', verticalAlign: 'middle'
            });
            button.addEventListener('click', () => openLosslessDialog(albumId));
            wiki.insertAdjacentElement('afterend', button);
            fetchAlbumSongs(albumId).then(({ songs }) => {
                if (songs.length) button.textContent = `替换无损音源 · ${losslessSummary(songs)}`;
            }).catch(() => {});
            return true;
        };
        if (place()) return;
        const timer = setInterval(() => { if (place() || Date.now() > deadline) clearInterval(timer); }, 500);
    }

    function ensureLosslessStyles() {
        if (document.getElementById(`${LOSSLESS_ID}-styles`)) return;
        const R = `#${LOSSLESS_ID}`;
        const FONT = '13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
        const style = document.createElement('style');
        style.id = `${LOSSLESS_ID}-styles`;
        style.textContent = `
            ${R}{--ua-bg:#fff;--ua-soft:#f5f6f8;--ua-hover:#f0f2f5;--ua-border:#e2e4e8;--ua-text:#1f2329;--ua-sub:#596170;--ua-muted:#6b7280;
            --ua-accent:#d43c33;--ua-ok:#1f8f4e;--ua-warn:#b7791f;--ua-bad:#c62828;position:fixed;top:var(--ul-top,0px);right:0;bottom:var(--ul-bottom,0px);left:0;z-index:1300;display:flex;align-items:center;
            justify-content:center;background:rgba(15,23,42,.38);color:var(--ua-text);font:${FONT};font-variant-numeric:tabular-nums;text-wrap:pretty;text-align:left}
            html[data-ua-theme="dark"] ${R}{--ua-bg:#1c1f21;--ua-soft:#24282b;--ua-hover:#2c3134;--ua-border:#363c40;--ua-text:#e4e2de;--ua-sub:#b0b4b8;
            --ua-muted:#8c9399;--ua-accent:#e0473d;--ua-ok:#52c483;--ua-warn:#e2aa45;--ua-bad:#f06b60;background:rgba(0,0,0,.55);color-scheme:dark}
            html[data-ua-theme="dark"] ${R} .ul-link{color:#7fb3e6}
            ${R}[hidden]{display:none}
            ${R} *{box-sizing:border-box;letter-spacing:0}
            ${R} button,${R} select,${R} input{font:inherit;color:inherit}
            ${R} .ul-card{width:min(980px,calc(100vw - 40px));max-height:calc(100% - min(32px,4%));display:flex;flex-direction:column;overflow:auto;
            border-radius:12px;background:var(--ua-bg);box-shadow:0 18px 48px rgba(15,23,42,.28)}
            ${R} .ul-head,${R} .ul-foot{flex-shrink:0}
            ${R} .ul-head{display:flex;align-items:center;gap:8px;padding:14px 12px 6px 16px}
            ${R} .ul-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600}
            ${R} .ul-album{margin-left:8px;color:var(--ua-sub);font-weight:400}
            ${R} .ul-x{flex:none;width:30px;height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);font-size:18px;line-height:1;cursor:pointer}
            ${R} .ul-x:hover{background:var(--ua-hover);color:var(--ua-text)}
            ${R} .ul-intro{max-width:46em;margin:0 16px 10px;color:var(--ua-sub);font-size:12px}
            ${R} .ul-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 16px 10px}
            ${R} .ul-note{color:var(--ua-sub);font-size:12px}
            ${R} .ul-btn{height:30px;padding:0 14px;border:1px solid var(--ua-border);border-radius:15px;background:var(--ua-bg);white-space:nowrap;cursor:pointer}
            ${R} .ul-btn:hover:not(:disabled){border-color:var(--ua-text);color:var(--ua-text)}
            ${R} .ul-btn:disabled{opacity:.45;cursor:default}
            ${R} .ul-primary{border-color:var(--ua-accent);background:var(--ua-accent);color:#fff}
            ${R} .ul-primary:hover:not(:disabled){color:#fff;filter:brightness(.94)}
            ${R} .ul-wrap{flex:1;min-height:0;overflow:auto;margin:0 16px;border:1px solid var(--ua-border);border-radius:8px}
            ${R} table{width:100%;border-collapse:collapse;table-layout:fixed}
            ${R} th{position:sticky;top:0;z-index:1;padding:7px 8px;border-bottom:1px solid var(--ua-border);background:var(--ua-soft);color:var(--ua-sub);font-size:12px;font-weight:500;text-align:left}
            ${R} td{padding:7px 8px;border-bottom:1px solid var(--ua-border);vertical-align:top}
            ${R} tbody tr:last-child td{border-bottom:0}
            ${R} .ul-c-check{width:34px}
            ${R} .ul-c-no{width:46px;color:var(--ua-muted)}
            ${R} .ul-c-name{width:30%}
            ${R} .ul-c-state{width:178px}
            ${R} .ul-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
            ${R} .ul-meta{margin-top:2px;color:var(--ua-muted);font-size:11px}
            ${R} .ul-warn{color:var(--ua-warn)}
            ${R} select{width:100%;height:28px;padding:0 6px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg)}
            ${R} .is-off td:not(.ul-c-check){opacity:.5}
            ${R} .ul-state{display:block;color:var(--ua-sub);font-size:12px;word-break:break-word}
            ${R} .is-ready .ul-state,${R} .is-done .ul-state{color:var(--ua-ok)}
            ${R} .is-done .ul-state{font-weight:600}
            ${R} .is-error .ul-state{color:var(--ua-bad)}
            ${R} .is-uploading .ul-state,${R} .is-submitting .ul-state,${R} .is-opening .ul-state{color:var(--ua-accent)}
            ${R} .ul-link{margin:2px 10px 0 0;padding:0;border:0;background:none;color:#0c73c2;font-size:12px;cursor:pointer}
            ${R} .ul-link:hover{text-decoration:underline}
            ${R} .ul-empty{padding:28px;color:var(--ua-muted);text-align:center}
            ${R} .ul-foot{display:flex;align-items:center;gap:8px;padding:12px 16px 14px}
            ${R} .ul-summary{flex:1;min-width:0;color:var(--ua-sub);font-size:12px}
            ${R}-frames .ul-song-frame{position:fixed;left:-12000px;top:0;width:1200px;height:900px;border:0;background:#fff}
            ${R}-frames .ul-song-frame.is-viewing{left:50%;top:calc(var(--ul-top,0px) + 52px);z-index:1302;width:min(1200px,calc(100vw - 40px));height:calc(100vh - var(--ul-top,0px) - var(--ul-bottom,0px) - 64px);
            transform:translateX(-50%);border-radius:0 0 10px 10px;box-shadow:0 18px 48px rgba(15,23,42,.35)}
            ${R}-viewbar{box-sizing:border-box;position:fixed;left:50%;top:calc(var(--ul-top,0px) + 12px);z-index:1303;display:flex;align-items:center;gap:10px;width:min(1200px,calc(100vw - 40px));height:40px;
            padding:0 10px 0 14px;transform:translateX(-50%);border-radius:10px 10px 0 0;background:#1f2329;color:#fff;font:${FONT}}
            ${R}-viewbar[hidden]{display:none}
            ${R}-viewbar span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            ${R}-viewbar button{flex:none;height:26px;padding:0 12px;border:0;border-radius:13px;background:#fff;color:#1f2329;font:${FONT};cursor:pointer}
        `;
        (document.head || document.documentElement).append(style);
    }

    function losslessInsets(height, frame, viewport, header, player) {
        const clamp = value => Math.max(0, Math.min(height, value));
        const topEdge = Math.max(frame.top, viewport.top);
        const bottomEdge = Math.max(topEdge, Math.min(frame.bottom, viewport.bottom));
        const coverTop = header && header.top <= topEdge + 1 && header.bottom > topEdge ? header.bottom : topEdge;
        const coverBottom = player && player.bottom >= bottomEdge - 1 && player.top < bottomEdge ? player.top : bottomEdge;
        const top = clamp(Math.ceil(Math.min(bottomEdge, coverTop) - frame.top));
        const bottom = Math.min(height - top, clamp(Math.ceil(frame.bottom - Math.max(topEdge, coverBottom))));
        return { top, bottom };
    }

    function updateLosslessInsets() {
        let top = 0;
        let bottom = 0;
        try {
            const shell = window.top;
            const doc = shell.document;
            const vv = shell.visualViewport;
            const viewTop = vv?.offsetTop || 0;
            const viewport = { top: viewTop, bottom: Math.min(shell.innerHeight, viewTop + (vv?.height ?? shell.innerHeight)) };
            const rect = window.frameElement?.getBoundingClientRect();
            const frame = rect ? { top: rect.top + window.frameElement.clientTop, bottom: rect.top + window.frameElement.clientTop + window.innerHeight }
                : { top: 0, bottom: window.innerHeight };
            ({ top, bottom } = losslessInsets(window.innerHeight, frame, viewport,
                doc.querySelector('.g-topbar')?.getBoundingClientRect(),
                doc.querySelector('.m-playbar')?.getBoundingClientRect()));
        } catch (error) { /* top window not reachable */ }
        const style = document.documentElement.style;
        if (style.getPropertyValue('--ul-top') !== `${top}px`) style.setProperty('--ul-top', `${top}px`);
        if (style.getPropertyValue('--ul-bottom') !== `${bottom}px`) style.setProperty('--ul-bottom', `${bottom}px`);
    }

    function watchLosslessInsets() {
        let raf = null;
        const refresh = () => {
            if (raf !== null) return;
            raf = window.requestAnimationFrame(() => {
                raf = null;
                if (lossless.root) updateLosslessInsets();
            });
        };
        const targets = new Set([window, window.visualViewport]);
        let observer;
        try {
            const shell = window.top;
            const doc = shell.document;
            targets.add(shell);
            targets.add(shell.visualViewport);
            if (typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(refresh);
                for (const element of [window.frameElement, doc.querySelector('.g-topbar'), doc.querySelector('.m-playbar')]) {
                    if (element) observer.observe(element);
                }
            }
        } catch (error) { /* top window not reachable */ }
        targets.delete(undefined);
        targets.delete(null);
        for (const target of targets) {
            target.addEventListener('resize', refresh);
            target.addEventListener('scroll', refresh, true);
        }
        return () => {
            if (raf !== null) window.cancelAnimationFrame(raf);
            observer?.disconnect();
            for (const target of targets) {
                target.removeEventListener('resize', refresh);
                target.removeEventListener('scroll', refresh, true);
            }
        };
    }

    async function openLosslessDialog(albumId) {
        if (lossless.root) return;
        updateLosslessInsets();
        ensureLosslessStyles();
        try { refreshTheme(); } catch (error) { /* body not ready */ }
        const root = document.createElement('div');
        root.id = LOSSLESS_ID;
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', '替换无损音源');
        root.innerHTML = `
            <div class="ul-card">
                <div class="ul-head">
                    <div class="ul-title">替换无损音源<span class="ul-album" data-role="album"></span></div>
                    <button type="button" class="ul-x" data-act="close" title="关闭" aria-label="关闭">×</button>
                </div>
                <div class="ul-intro">每首歌都在后台按“补充或修改歌曲资料 → 音频错误 → 音质太低 → 提交正确音频”准备好。“上传”只把文件传进各首的资料页，点“提交审核”之前不会提交任何修改。</div>
                <div class="ul-bar">
                    <button type="button" class="ul-btn" data-act="pick-files">选择文件…</button>
                    <button type="button" class="ul-btn" data-act="pick-folder">选择文件夹…</button>
                    <span class="ul-note" data-role="file-note"></span>
                    <input type="file" multiple hidden data-role="files" accept=".flac,.wav,.ape,.m4a">
                    <input type="file" multiple hidden data-role="folder" webkitdirectory>
                </div>
                <div class="ul-wrap">
                    <table>
                        <thead><tr>
                            <th class="ul-c-check"><input type="checkbox" data-act="check-all" aria-label="全选"></th>
                            <th class="ul-c-no">#</th><th class="ul-c-name">歌曲</th><th class="ul-c-file">无损文件</th><th class="ul-c-state">状态</th>
                        </tr></thead>
                        <tbody data-role="rows"></tbody>
                    </table>
                </div>
                <div class="ul-foot">
                    <span class="ul-summary" data-role="summary"></span>
                    <button type="button" class="ul-btn" data-act="upload">上传</button>
                    <button type="button" class="ul-btn ul-primary" data-act="submit">提交审核</button>
                </div>
            </div>`;
        document.body.append(root);
        Object.assign(lossless, { albumId, albumName: '', rows: [], files: [], fileSeq: 0, fileNote: '', note: '', uploading: false, submitting: false, reading: false, root, viewing: null, closeArmed: 0, session: lossless.session + 1 });
        const session = lossless.session;
        lossless.stopInsets = watchLosslessInsets();
        bindLosslessDialog(root);
        renderLossless('正在读取曲目…');
        try {
            const album = await fetchAlbumSongs(albumId);
            if (lossless.root !== root) return;
            const submitted = losslessSubmittedMap();
            lossless.albumName = album.name;
            lossless.rows = album.songs.map(song => ({
                session, song, checked: song.lossless === false && !submitted[song.id], submittedAt: submitted[song.id]?.at || 0, fileKey: '', match: null,
                manual: false, status: 'idle', progress: '', error: '', uncertain: false, frame: null, updates: [], markup: ''
            }));
            renderLossless(album.songs.length ? '' : '这张专辑没有曲目');
        } catch (error) {
            renderLossless(`读不到曲目：${error.message || error}`);
        }
    }

    function bindLosslessDialog(root) {
        root.addEventListener('click', event => {
            const target = event.target.closest('[data-act]');
            if (!target || target.disabled || target.tagName === 'INPUT' || target.tagName === 'SELECT') return;
            const row = lossless.rows.find(item => String(item.song.id) === target.dataset.id);
            const act = target.dataset.act;
            if (act === 'close') closeLosslessDialog();
            else if (act === 'pick-files') root.querySelector('[data-role="files"]').click();
            else if (act === 'pick-folder') root.querySelector('[data-role="folder"]').click();
            else if (act === 'upload') runLosslessUploads();
            else if (act === 'submit') runLosslessSubmit();
            else if (act === 'view' && row) viewLosslessFrame(row);
            else if (act === 'retry' && row) runLosslessUploads([row]);
        });
        root.addEventListener('change', event => {
            const target = event.target;
            if (target.dataset.role === 'files' || target.dataset.role === 'folder') {
                const files = [...(target.files || [])];
                target.value = '';
                if (files.length) addLosslessFiles(files);
                return;
            }
            if (target.dataset.act === 'check-all') {
                for (const row of lossless.rows) if (!LOSSLESS_LOCKED.includes(row.status)) row.checked = target.checked;
                renderLossless('');
                return;
            }
            const row = lossless.rows.find(item => String(item.song.id) === target.dataset.id);
            if (!row || LOSSLESS_LOCKED.includes(row.status)) return;
            if (target.dataset.act === 'check') {
                row.checked = target.checked;
                renderLossless('');
            } else if (target.dataset.act === 'file') {
                // A different file needs a fresh upload; the prepared page is dropped.
                closeSongFrame(row);
                Object.assign(row, { fileKey: target.value, manual: true, match: null, status: 'idle', error: '', uncertain: false, progress: '' });
                if (row.fileKey) row.checked = true;
                renderLossless('');
            }
        });
    }

    async function addLosslessFiles(list) {
        const audio = list.filter(file => /\.(?:flac|wav|ape|m4a|mp3|aac|ogg|opus|wma)$/i.test(file.name));
        if (!audio.length) { renderLossless('选的文件里没有音频'); return; }
        const session = lossless.session;
        const alive = () => Boolean(lossless.root) && lossless.session === session;
        lossless.reading = true;
        renderLossless(`正在读取 ${audio.length} 个文件…`);
        const entries = [];
        let skipped = 0;
        for (const file of audio) {
            if (!alive()) return;
            if (!LOSSLESS_FILE.test(file.name)) { skipped++; continue; }
            const info = await losslessFileInfo(file);
            if (!alive()) return;
            if (!info.lossless) { skipped++; continue; }
            let tags = null;
            try { tags = await parseTags(file); } catch (error) { tags = null; }
            if (!alive()) return;
            const part = fileNameTitleParts(file.name);
            const tagTitle = tags && tags.parser !== 'filename' ? normalizeText(tags.title) : '';
            entries.push({
                key: `f${++lossless.fileSeq}`, file, name: file.name, title: tagTitle || part.title || part.base,
                trackNo: Number(tags?.trackNo) || part.trackNo || null, discNo: Number(tags?.discNo) || part.discNo || null, info
            });
        }
        const known = new Set(lossless.files.map(entry => `${entry.name}|${entry.file.size}`));
        lossless.files.push(...entries.filter(entry => !known.has(`${entry.name}|${entry.file.size}`)));
        lossless.files.sort((a, b) => ((a.discNo || 1) - (b.discNo || 1)) || ((a.trackNo || 999) - (b.trackNo || 999)) || a.name.localeCompare(b.name));
        lossless.reading = false;
        rematchLossless();
        const matched = lossless.rows.filter(row => row.fileKey).length;
        lossless.fileNote = `${lossless.files.length} 个无损文件，对上 ${matched} 首${skipped ? `；跳过 ${skipped} 个有损文件` : ''}`;
        renderLossless('');
    }

    function rematchLossless() {
        const open = row => !row.manual && !row.uncertain && ['idle', 'error'].includes(row.status);
        const taken = new Set(lossless.rows.filter(row => !open(row)).map(row => row.fileKey).filter(Boolean));
        const files = lossless.files.filter(entry => !taken.has(entry.key))
            .map(entry => ({ key: entry.key, title: entry.title, trackNo: entry.trackNo, discNo: entry.discNo, duration: entry.info.duration }));
        const rows = lossless.rows.filter(open);
        const result = matchLosslessFiles(rows.map(row => row.song), files);
        for (const row of rows) {
            const hit = result.get(row.song.id);
            row.fileKey = hit?.key || '';
            row.match = hit || null;
        }
    }

    function losslessFileLabel(entry) {
        const number = entry.trackNo ? `${lossless.multiDisc && entry.discNo ? `${entry.discNo}-` : ''}${String(entry.trackNo).padStart(2, '0')} ` : '';
        return `${number}${entry.title} · ${losslessSpecLabel(entry.info)}${entry.info.duration ? ` · ${formatSeconds(entry.info.duration)}` : ''}`;
    }

    function losslessDateLabel(at) {
        const date = new Date(at);
        return `${date.getMonth() + 1}月${date.getDate()}日`;
    }

    function losslessRowStatus(row) {
        switch (row.status) {
            case 'queued': return '等待上传';
            case 'opening': return '打开资料页…';
            case 'uploading': return `上传中${row.progress ? ` ${row.progress}` : '…'}`;
            case 'ready': return '已上传，待提交';
            case 'submitting': return '提交中…';
            case 'done': return '✓ 已提交审核';
            case 'error': return `失败：${row.error}`;
            default:
                if (row.submittedAt) return `${losslessDateLabel(row.submittedAt)}提交过`;
                if (!row.checked) return '';
                if (!lossless.files.length) return '待选文件';
                return row.fileKey ? '待上传' : '没有对应文件';
        }
    }

    function losslessRowMarkup(row, index) {
        const song = row.song;
        const id = escapeArtistHtml(song.id);
        const entry = lossless.files.find(item => item.key === row.fileKey);
        const locked = LOSSLESS_LOCKED.includes(row.status);
        const warnings = [];
        if (entry) {
            const diff = entry.info.duration && song.duration ? Math.abs(entry.info.duration - song.duration / 1000) : 0;
            if (diff > 5) warnings.push(`时长差 ${Math.round(diff)} 秒`);
            if (!row.manual && row.match && row.match.score < 5) warnings.push('请核对');
            const twin = lossless.rows.findIndex(other => other !== row && other.fileKey === row.fileKey);
            if (twin >= 0) warnings.push(`和第 ${twin + 1} 行是同一个文件，改好前不上传`);
            if (entry.info.ext === 'm4a') warnings.push('M4A 要是 ALAC 才是无损');
        }
        if (song.lossless && row.checked) warnings.push('这首已有无损');
        if (song.lossless === null && row.checked) warnings.push('无损未确认，请先核对');
        const options = ['<option value="">（不替换）</option>']
            .concat(lossless.files.map(item => `<option value="${escapeArtistHtml(item.key)}"${item.key === row.fileKey ? ' selected' : ''}>${escapeArtistHtml(losslessFileLabel(item))}</option>`)).join('');
        const fileMeta = warnings.length ? `<div class="ul-meta ul-warn">${escapeArtistHtml(warnings.join('；'))}</div>`
            : entry && row.match?.why?.length ? `<div class="ul-meta">按${escapeArtistHtml(row.match.why.join('、'))}对上</div>` : '';
        const actions = [];
        if (row.frame && ['ready', 'error'].includes(row.status)) actions.push(`<button type="button" class="ul-link" data-act="view" data-id="${id}">查看</button>`);
        if (row.status === 'error' && !row.uncertain && row.fileKey) actions.push(`<button type="button" class="ul-link" data-act="retry" data-id="${id}">重新上传</button>`);
        return `<tr data-id="${id}" class="ul-row is-${row.status}${row.checked ? '' : ' is-off'}">`
            + `<td class="ul-c-check"><input type="checkbox" data-act="check" data-id="${id}"${row.checked ? ' checked' : ''}${locked ? ' disabled' : ''} aria-label="替换这首"></td>`
            + `<td class="ul-c-no">${lossless.multiDisc ? `${song.disc}-` : ''}${song.no || index + 1}</td>`
            + `<td class="ul-c-name"><div class="ul-name" title="${escapeArtistHtml(song.name)}">${escapeArtistHtml(song.name)}</div><div class="ul-meta">${formatSeconds(song.duration / 1000)} · 现在 ${escapeArtistHtml(song.quality)}${song.lossless === null ? ' · 无损待核对' : ''}</div></td>`
            + `<td class="ul-c-file"><select data-act="file" data-id="${id}"${locked || !lossless.files.length ? ' disabled' : ''} aria-label="对应的无损文件">${options}</select>${fileMeta}</td>`
            + `<td class="ul-c-state"><span class="ul-state" title="${escapeArtistHtml(losslessRowStatus(row))}">${escapeArtistHtml(losslessRowStatus(row))}</span>${actions.join('')}</td>`
            + '</tr>';
    }

    function losslessSharedFile(row) {
        return Boolean(row.fileKey) && lossless.rows.some(other => other !== row && other.fileKey === row.fileKey && other.status !== 'done');
    }

    function losslessUploadQueue() {
        return lossless.rows.filter(row => row.checked && row.fileKey && !row.uncertain && !losslessSharedFile(row) && ['idle', 'error'].includes(row.status));
    }

    function renderLossless(note) {
        const root = lossless.root;
        if (!root) return;
        if (note !== undefined) lossless.note = note;
        lossless.multiDisc = new Set(lossless.rows.map(row => row.song.disc)).size > 1;
        root.querySelector('[data-role="album"]').textContent = lossless.albumName;
        const body = root.querySelector('[data-role="rows"]');
        if (!lossless.rows.length) {
            body.innerHTML = `<tr><td colspan="5" class="ul-empty">${escapeArtistHtml(lossless.note || '')}</td></tr>`;
        } else if (body.children.length !== lossless.rows.length || !body.firstElementChild?.dataset.id) {
            body.innerHTML = lossless.rows.map((row, index) => (row.markup = losslessRowMarkup(row, index))).join('');
        } else {
            // Only rows that changed are redrawn, so an open file menu elsewhere stays open.
            lossless.rows.forEach((row, index) => {
                const markup = losslessRowMarkup(row, index);
                if (markup !== row.markup) { row.markup = markup; body.children[index].outerHTML = markup; }
            });
        }
        const all = root.querySelector('[data-act="check-all"]');
        const free = lossless.rows.filter(row => !LOSSLESS_LOCKED.includes(row.status));
        all.checked = free.length > 0 && free.every(row => row.checked);
        all.indeterminate = !all.checked && free.some(row => row.checked);
        all.disabled = !free.length;
        root.querySelector('[data-role="file-note"]').textContent = lossless.fileNote || '支持 FLAC、WAV、APE 和 M4A（ALAC），按曲序、曲名和时长自动对应';
        const busy = lossless.uploading || lossless.submitting;
        const toUpload = losslessUploadQueue().length;
        const toSubmit = lossless.rows.filter(row => row.checked && row.status === 'ready').length;
        const upload = root.querySelector('[data-act="upload"]');
        upload.textContent = lossless.uploading ? '上传中…' : `上传${toUpload ? ` ${toUpload} 首` : ''}`;
        upload.disabled = busy || lossless.reading || !toUpload;
        const submit = root.querySelector('[data-act="submit"]');
        submit.textContent = lossless.submitting ? '提交中…' : `提交审核${toSubmit ? `（${toSubmit} 首）` : ''}`;
        submit.disabled = busy || !toSubmit;
        submit.title = toSubmit ? `逐首点这 ${toSubmit} 首资料页上的“提交审核”` : '先上传，再提交';
        for (const button of root.querySelectorAll('[data-act="pick-files"], [data-act="pick-folder"]')) button.disabled = lossless.reading;
        const count = status => lossless.rows.filter(row => row.status === status).length;
        const parts = [`${lossless.rows.length} 首，${losslessSummary(lossless.rows.map(row => row.song))}`];
        if (count('ready')) parts.push(`${count('ready')} 首待提交`);
        if (count('done')) parts.push(`${count('done')} 首已提交`);
        if (count('error')) parts.push(`${count('error')} 首失败`);
        root.querySelector('[data-role="summary"]').textContent = lossless.note || (lossless.rows.length ? parts.join(' · ') : '');
    }

    function setLosslessStatus(row, status) {
        row.status = status;
        renderLossless();
    }

    function losslessWait(test, timeoutMs, message, row = null) {
        return new Promise((resolve, reject) => {
            const started = Date.now();
            const tick = () => {
                let value = null;
                try { value = test(); } catch (error) { value = null; }
                if (value) resolve(value);
                else if (row ? !losslessAlive(row) : !lossless.root) reject(new Error('已关闭'));
                else if (Date.now() - started >= timeoutMs) reject(new Error(message));
                else setTimeout(tick, 250);
            };
            tick();
        });
    }

    const compactText = element => String(element?.textContent || '').replace(/\s+/g, '');

    function audioState(box) {
        const radio = [...(box?.querySelectorAll('input[type="radio"]') || [])].find(input => /音频错误/.test(input.closest('label')?.textContent || ''));
        const reason = normalizeText(box?.querySelector('.ant-select-selection-item')?.textContent);
        const button = [...(box?.querySelectorAll('button') || [])].find(item => /提交正确音频|重新上传|%$/.test(compactText(item)));
        return { radio, wrong: Boolean(radio?.checked), reason, text: compactText(button) };
    }

    function frameMessages(doc, selector) {
        return [...(doc?.querySelectorAll(selector) || [])].map(element => normalizeText(element.textContent)).filter(Boolean);
    }

    function losslessFrameHost() {
        let host = document.getElementById(`${LOSSLESS_ID}-frames`);
        if (!host) {
            host = document.createElement('div');
            host.id = `${LOSSLESS_ID}-frames`;
            document.body.append(host);
        }
        return host;
    }

    // NetEase's own song edit page, loaded off-screen in this page; only its
    // controls are used. The page is moved on screen for 查看, never re-parented
    // (that would reload it and lose the upload).
    async function openSongFrame(row) {
        closeSongFrame(row);
        const frame = document.createElement('iframe');
        frame.className = 'ul-song-frame';
        frame.title = `${row.song.name} · 歌曲资料页`;
        frame.tabIndex = -1;
        frame.src = `/wiki/song?songId=${encodeURIComponent(row.song.id)}&type=1`;
        losslessFrameHost().append(frame);
        row.frame = frame;
        row.updates = [];
        await losslessWait(() => {
            const doc = frame.contentDocument;
            return doc?.getElementById('audio') && normalizeText(doc.getElementById('songName')?.value);
        }, 30000, '歌曲资料页没有打开（可能需要先登录）', row);
        watchSongFrameNetwork(row);
        await sleep(500);
        return frame;
    }

    function closeSongFrame(row) {
        if (!row.frame) return;
        if (lossless.viewing === row) hideLosslessFrame(false);
        try { row.frame.contentWindow.onbeforeunload = null; } catch (error) { /* already gone */ }
        row.frame.remove();
        row.frame = null;
    }

    // Records what NetEase answers to "提交审核" in that page, including a
    // submit you make yourself while looking at it.
    function watchSongFrameNetwork(row) {
        const win = row.frame?.contentWindow;
        if (!win || win.__uaLosslessWatch) return;
        win.__uaLosslessWatch = true;
        const record = (status, body) => {
            let code = null;
            let message = '';
            try {
                const raw = JSON.parse(body);
                code = raw?.code ?? null;
                message = normalizeText(raw?.message || raw?.msg);
            } catch (error) { /* not JSON */ }
            // Responses that arrive while we submit are ours; any other one was
            // sent from the page itself (for example through "查看").
            row.updates.push({ status, code, message, mine: row.status === 'submitting' });
            if (losslessAlive(row) && row.status !== 'submitting' && SONG_UPDATE_OK.includes(Number(code))) markLosslessSubmitted(row, false);
        };
        const originalFetch = win.fetch;
        if (typeof originalFetch === 'function') {
            win.fetch = function (...args) {
                const url = String(args[0]?.url || args[0] || '');
                const promise = originalFetch.apply(this, args);
                if (SONG_UPDATE_API.test(url)) {
                    row.updatePending = (row.updatePending || 0) + 1;
                    const settle = () => { row.updatePending = Math.max(0, (row.updatePending || 0) - 1); };
                    promise.then(response => response.clone().text().then(body => { settle(); record(response.status, body); }, () => { settle(); record(response.status, ''); }), () => { settle(); record(0, ''); });
                }
                return promise;
            };
        }
        const proto = win.XMLHttpRequest?.prototype;
        if (proto) {
            const open = proto.open;
            const send = proto.send;
            proto.open = function (method, url, ...rest) {
                this.__uaLosslessUrl = String(url || '');
                this.__uaLosslessChunk = String(method || '').toUpperCase() === 'POST' && isNosChunkUrl(this.__uaLosslessUrl);
                return open.call(this, method, url, ...rest);
            };
            proto.send = function (...args) {
                // A chunk of the audio file that the server took: the upload is
                // still moving, whatever percentage the button shows.
                if (this.__uaLosslessChunk) this.addEventListener('load', () => { if (this.status >= 200 && this.status < 300) row.chunkAt = Date.now(); });
                if (SONG_UPDATE_API.test(this.__uaLosslessUrl || '')) {
                    row.updatePending = (row.updatePending || 0) + 1;
                    this.addEventListener('loadend', () => { row.updatePending = Math.max(0, (row.updatePending || 0) - 1); record(this.status, this.responseText); });
                }
                return send.apply(this, args);
            };
        }
    }

    function markLosslessSubmitted(row, closeFrame = true) {
        const entry = lossless.files.find(item => item.key === row.fileKey);
        rememberLosslessSubmitted(row.song.id, entry?.name);
        row.submittedAt = Date.now();
        row.error = '';
        row.uncertain = false;
        if (closeFrame) closeSongFrame(row);
        setLosslessStatus(row, 'done');
    }

    async function chooseAudioReason(row, box) {
        if (audioState(box).reason === LOSSLESS_REASON) return;
        const win = row.frame.contentWindow;
        const doc = row.frame.contentDocument;
        const selector = box.querySelector('.ant-select-selector');
        if (!selector) throw new Error('资料页上找不到“错误类型”');
        selector.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, view: win }));
        const option = await losslessWait(() => [...doc.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')]
            .find(item => normalizeText(item.textContent) === LOSSLESS_REASON), 4000, `选不到“${LOSSLESS_REASON}”`, row);
        for (const type of ['mousedown', 'click']) option.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win }));
        await losslessWait(() => audioState(box).reason === LOSSLESS_REASON, 3000, `没能选上“${LOSSLESS_REASON}”`, row);
    }

    // Polls NetEase's upload button: "37%" while uploading, "重新上传" once the
    // file is in. Fails on a NetEase error, on "提交正确音频" after progress
    // (the upload was dropped), when the dialog closes, and after the deadline,
    // also when the page keeps showing a percentage that never moves on.
    // NetEase's percentage can stay at 22 % for a whole upload that is going
    // fine (its SDK computes chunk progress from an offset in the server's
    // reply, which is not always there), so a chunk that lands or a new
    // percentage moves the deadline to at least `idle` after it.
    async function waitLosslessUpload({ read, newError, alive, before, deadline, onProgress = () => {}, activity = () => 0, idle = 90000, now = () => Date.now(), wait = sleep }) {
        let sawProgress = false;
        let lastText = '';
        let changedAt = 0;
        for (;;) {
            await wait(400);
            if (!alive()) throw new Error('已关闭');
            const text = read();
            const error = newError();
            if (error) throw new Error(error);
            if (/%$/.test(text)) {
                sawProgress = true;
                if (text !== lastText) { lastText = text; changedAt = now(); }
                onProgress(text);
            } else if (text === '重新上传' && (before !== '重新上传' || sawProgress)) return;
            else if (sawProgress && text === '提交正确音频') throw new Error('上传没有成功');
            const lastActive = Math.max(changedAt, Number(activity()) || 0);
            if (now() > Math.max(deadline, lastActive ? lastActive + idle : 0)) throw new Error('上传超时');
        }
    }

    async function prepareLosslessRow(row) {
        const entry = lossless.files.find(item => item.key === row.fileKey);
        if (!entry || !losslessAlive(row)) return;
        Object.assign(row, { error: '', progress: '', uncertain: false, chunkAt: 0 });
        setLosslessStatus(row, 'opening');
        try {
            await openSongFrame(row);
            const win = row.frame.contentWindow;
            const doc = row.frame.contentDocument;
            const box = doc.getElementById('audio');
            const radio = audioState(box).radio;
            if (!radio) throw new Error('资料页上找不到“音频错误”');
            if (!radio.checked) radio.click();
            await losslessWait(() => audioState(box).wrong, 3000, '没能选上“音频错误”', row);
            await chooseAudioReason(row, box);
            const input = box.querySelector('input[type="file"]');
            if (!input) throw new Error('资料页上找不到上传按钮');
            const before = audioState(box).text;
            const errorsBefore = new Set(frameMessages(doc, '.ant-message-error, .ant-notification-notice-message'));
            const file = new win.File([entry.file], entry.file.name, { type: entry.file.type || '', lastModified: entry.file.lastModified });
            const transfer = new win.DataTransfer();
            transfer.items.add(file);
            input.files = transfer.files;
            input.dispatchEvent(new win.Event('change', { bubbles: true }));
            setLosslessStatus(row, 'uploading');
            await waitLosslessUpload({
                read: () => audioState(box).text,
                newError: () => frameMessages(doc, '.ant-message-error, .ant-notification-notice-message').find(message => !errorsBefore.has(message)),
                alive: () => losslessAlive(row) && Boolean(row.frame),
                before,
                deadline: Date.now() + 120000 + entry.file.size / 1048576 * 3000,
                activity: () => row.chunkAt || 0,
                onProgress: text => { if (row.progress !== text) { row.progress = text; renderLossless(); } }
            });
            const state = audioState(box);
            if (!state.wrong || state.reason !== LOSSLESS_REASON) throw new Error('“音频错误 / 音质太低”被重置了');
            row.progress = '';
            setLosslessStatus(row, 'ready');
        } catch (error) {
            if (!losslessAlive(row)) { closeSongFrame(row); return; }
            row.error = error.message || String(error);
            setLosslessStatus(row, 'error');
        }
    }

    async function runLosslessUploads(rows = null) {
        if (lossless.uploading || lossless.submitting) return;
        const queue = (rows || losslessUploadQueue()).filter(row => row.fileKey && !losslessSharedFile(row));
        if (!queue.length) return;
        const session = lossless.session;
        lossless.uploading = true;
        for (const row of queue) { row.status = 'queued'; row.error = ''; }
        renderLossless('');
        let next = 0;
        // Two songs at a time: the upload bandwidth is the limit anyway.
        const worker = async () => { while (lossless.root && lossless.session === session && next < queue.length) await prepareLosslessRow(queue[next++]); };
        await Promise.all([worker(), worker()]);
        if (lossless.session !== session) return;
        lossless.uploading = false;
        renderLossless();
    }

    // Whether this page must not be submitted (again): a submission we did
    // not make (through "查看"), one still on its way, one that went through,
    // or one whose result is unknown. Only a clear refusal of our own attempt
    // ("操作频繁") leaves the way open for the one retry.
    function losslessResubmitBlocked(row) {
        if (row.updatePending || row.attemptUnknown) return true;
        return (row.updates || []).some(update => !update.mine || update.code === null || SONG_UPDATE_OK.includes(Number(update.code)));
    }

    async function submitLosslessRow(row) {
        if (!losslessAlive(row)) return;
        row.error = '';
        row.retryable = false;
        row.uncertain = false;
        const win = row.frame?.contentWindow;
        const doc = row.frame?.contentDocument;
        const fail = (message, uncertain = false) => Object.assign(new Error(message), { uncertain });
        try {
            if (!doc || !/^\/wiki\/song\/?$/.test(win.location.pathname)) throw fail('资料页已经不在了，请重新上传');
            if (losslessResubmitBlocked(row)) throw fail('这一页已经提交过一次（可能是在“查看”里点的），请点“查看”确认', true);
            const state = audioState(doc.getElementById('audio'));
            if (!state.wrong || state.reason !== LOSSLESS_REASON || state.text !== '重新上传') throw fail('这一页不再是“音质太低 + 已上传文件”，请重新上传');
            const submit = [...doc.querySelectorAll('button')].find(button => compactText(button) === '提交审核');
            if (!submit) throw fail('资料页上找不到“提交审核”');
            if (submit.disabled) throw fail('“提交审核”按钮是灰的');
            setLosslessStatus(row, 'submitting');
            const errorsBefore = new Set(frameMessages(doc, '.ant-message-error, .ant-notification-notice-message'));
            const invalidBefore = new Set(frameMessages(doc, '.ant-form-item-explain-error'));
            const before = row.updates.length;
            const attemptUpdates = () => row.updates.slice(before);
            submit.click();
            let outcome;
            try {
                outcome = await losslessWait(() => {
                    if (frameMessages(doc, '.ant-modal-title, .ant-modal-confirm-title').some(text => /提交成功/.test(text))) return { ok: true };
                    const update = attemptUpdates().at(-1);
                    if (update && SONG_UPDATE_OK.includes(Number(update.code))) return { ok: true };
                    const toast = frameMessages(doc, '.ant-message-error, .ant-notification-notice-message').find(text => !errorsBefore.has(text));
                    if (toast) return { ok: false, message: toast };
                    if (update && update.code !== null) return { ok: false, message: update.message || `网易云返回 ${update.code}` };
                    const invalid = frameMessages(doc, '.ant-form-item-explain-error').filter(text => !invalidBefore.has(text));
                    if (invalid.length) return { ok: false, message: invalid.join('；') };
                    if (!/^\/wiki\/song\/?$/.test(win.location.pathname)) return { ok: false, message: '资料页跳走了（可能需要重新登录），请到“我的贡献”确认有没有提交', uncertain: true };
                    return null;
                }, 30000, 'timeout', row);
            } catch (error) {
                if (error.message !== 'timeout') throw error;
                outcome = { ok: false, message: '30 秒没等到结果，不确定有没有提交成功，请点“查看”确认', uncertain: true };
            }
            if (!outcome.ok) {
                // A toast can appear before its response. Wait for this
                // attempt's in-flight request, then examine only new replies.
                if (!outcome.uncertain && row.updatePending) await losslessWait(() => !row.updatePending, 3000, 'pending', row).catch(() => {});
                if (!losslessAlive(row)) return;
                const update = attemptUpdates().at(-1);
                if (update?.mine && SONG_UPDATE_OK.includes(Number(update.code))) {
                    markLosslessSubmitted(row);
                    return;
                }
                const refused = update?.mine && update.code != null;
                const rateLimited = /频繁/.test(update?.message || outcome.message);
                const uncertain = Boolean(outcome.uncertain || row.updatePending || (update && !refused) || (rateLimited && !refused));
                if (uncertain) row.attemptUnknown = true;
                row.retryable = Boolean(!uncertain && refused && rateLimited);
                throw fail(outcome.message, uncertain);
            }
            markLosslessSubmitted(row);
        } catch (error) {
            if (!losslessAlive(row)) { closeSongFrame(row); return; }
            row.error = error.message || String(error);
            row.uncertain = Boolean(error.uncertain);
            setLosslessStatus(row, 'error');
        }
    }

    async function runLosslessSubmit() {
        if (lossless.uploading || lossless.submitting) return;
        const queue = lossless.rows.filter(row => row.checked && row.status === 'ready');
        if (!queue.length) return;
        const session = lossless.session;
        lossless.submitting = true;
        renderLossless('');
        for (let index = 0; index < queue.length && lossless.root && lossless.session === session; index++) {
            const row = queue[index];
            if (index) await sleep(1500);
            if (!losslessAlive(row)) break;
            await submitLosslessRow(row);
            // "操作频繁": wait half a minute, then try that song once more.
            if (row.status === 'error' && row.retryable && row.frame && losslessAlive(row)) {
                row.error = '操作频繁，30 秒后再试一次';
                renderLossless();
                await sleep(30000);
                if (!losslessAlive(row) || !row.frame) break;
                await submitLosslessRow(row);
            }
        }
        if (lossless.session !== session) return;
        lossless.submitting = false;
        renderLossless();
    }

    function viewLosslessFrame(row) {
        if (!row.frame) return;
        hideLosslessFrame(false);
        updateLosslessInsets();
        lossless.viewing = row;
        row.frame.classList.add('is-viewing');
        row.frame.tabIndex = 0;
        let bar = document.getElementById(`${LOSSLESS_ID}-viewbar`);
        if (!bar) {
            bar = document.createElement('div');
            bar.id = `${LOSSLESS_ID}-viewbar`;
            bar.innerHTML = '<span data-role="text"></span><button type="button">收起</button>';
            bar.querySelector('button').addEventListener('click', () => hideLosslessFrame());
            document.body.append(bar);
        }
        bar.querySelector('[data-role="text"]').textContent = row.status === 'ready'
            ? `《${row.song.name}》：助手已选好“音频错误 → 音质太低”并上传了文件，还没有提交`
            : `《${row.song.name}》的资料页`;
        bar.hidden = false;
    }

    function hideLosslessFrame(rerender = true) {
        const row = lossless.viewing;
        lossless.viewing = null;
        const bar = document.getElementById(`${LOSSLESS_ID}-viewbar`);
        if (bar) bar.hidden = true;
        if (!row?.frame) return;
        row.frame.classList.remove('is-viewing');
        row.frame.tabIndex = -1;
        // Submitted by hand while looking at it: nothing left to keep.
        if (row.status === 'done') closeSongFrame(row);
        if (rerender) renderLossless();
    }

    function closeLosslessDialog() {
        const pending = lossless.rows.filter(row => row.status === 'ready').length;
        const busy = lossless.uploading || lossless.submitting;
        if ((pending || busy) && Date.now() > lossless.closeArmed) {
            lossless.closeArmed = Date.now() + 4000;
            renderLossless(busy ? '正在上传或提交。再点一次 × 会停下并关闭' : `还有 ${pending} 首已上传、没提交。再点一次 × 就放弃它们（不会提交）`);
            return;
        }
        hideLosslessFrame(false);
        for (const row of lossless.rows) closeSongFrame(row);
        lossless.stopInsets?.();
        lossless.stopInsets = null;
        lossless.root?.remove();
        lossless.root = null;
        document.getElementById(`${LOSSLESS_ID}-frames`)?.remove();
        document.getElementById(`${LOSSLESS_ID}-viewbar`)?.remove();
    }

    // =========================================================
    // 提交前检查：必填项、建议项、与资料库的不一致、曲目上传/艺人状态。
    // 只做提示和跳转，“提交审核”始终由你手动点击。
    // =========================================================
    function collectPreSubmitChecks() {
        const form = findAlbumFormInstance();
        let values = {};
        try { values = form?.getFieldsValue() || {}; } catch (error) { values = {}; }
        const filled = value => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && normalizeText(typeof value === 'object' ? JSON.stringify(value) : value) !== '' && normalizeText(String(value)) !== '{}';
        const company = normalizeText(document.getElementById('company')?.value ?? values.company);
        const albumName = normalizeText(document.getElementById('albumName')?.value ?? values.albumName);
        const coverInput = getCoverInput();
        const hasCover = Boolean(values.img?.nosKey || values.img?.url || values.img?.picUrl || coverInput?.files?.length);
        const rows = [];
        for (const component of getJaComponents()) {
            const dataSource = component?.memoizedProps?.dataSource;
            if (Array.isArray(dataSource)) rows.push(...dataSource);
        }
        const uniqueRows = [...new Set(rows)];
        const failed = uniqueRows.filter(row => row?.uploadTask?.status === 'error').length;
        const uploading = uniqueRows.filter(row => row?.uploadTask && !['success', 'error'].includes(row.uploadTask.status)).length;
        const noTitle = uniqueRows.filter(row => !normalizeText(row?.songName)).length;
        const noArtist = uniqueRows.filter(row => !Array.isArray(row?.artistRepVos) || !row.artistRepVos.length).length;
        const items = [];
        const add = (level, label, detail, target, fix = null) => items.push({ level, label, detail, target, fix });
        // Required fields follow the form's own * markers (they differ between
        // page versions); the listed defaults apply when no label is found.
        const required = (id, fallback) => {
            const custom = document.getElementById(`f-${id}`);
            if (custom) return /required/i.test(custom.className);
            const label = document.querySelector(`label[for="${id}"]`);
            return label ? label.classList.contains('ant-form-item-required') : fallback;
        };
        const field = (id, label, ok, value, fallbackRequired, emptyText = '尚未填写') => {
            const must = required(id, fallbackRequired);
            add(ok ? 'ok' : must ? 'bad' : 'warn', label, ok ? value : `${must ? '必填，' : ''}${emptyText}`, id);
        };
        if (!pageArtistId()) add('bad', '页面地址', '地址里没有 artistId，提交审核会报错。可以在面板顶部一键补上（用 Various Artists 占位）', 'fix-artist-id');
        const albumSuggestion = albumName ? albumNameSuggestion(albumName) : '';
        if (albumSuggestion) {
            add('warn', '专辑名', `“${albumName}”可能带有目录号、格式或光盘标记，建议改为“${albumSuggestion}”`, 'albumName',
                { action: 'fix-album-name', label: '改为建议', value: albumSuggestion });
        } else field('albumName', '专辑名', Boolean(albumName), albumName, true);
        field('albumType', '类型', Boolean(values.albumType), values.albumType, true, '尚未选择');
        const artists = Array.isArray(values.artistIds) ? values.artistIds : [];
        field('artistIds', '专辑艺人', artists.length > 0, artists.map(item => typeof item?.label === 'string' ? item.label : '').filter(Boolean).join('、') || `${artists.length} 位`, false, '尚未绑定');
        if (pageArtistId() === VA_ARTIST_ID) {
            let compilation = false;
            try { compilation = isVariousContext(discogsAlbumContext()); } catch (error) { compilation = false; }
            const vaInAlbum = artists.some(isVaValue);
            const vaRows = uniqueRows.filter(row => (row?.artistRepVos || []).some(artist => Number(artist?.artistId) === VA_ARTIST_ID)).length;
            const circle = verifiedCircleArtist(artists);
            if (circle && vaInAlbum) add('warn', '专辑艺人', `所选资料版本把厂牌“${circle.name}”列为专辑艺人。网易云同名歌手页（${circle.id}）上有这个厂牌目录里的 ${circle.proof.length} 张专辑（${circle.proof.slice(0, 2).join('、')}），核对后可替换 Various Artists。`, 'artists-tab',
                { action: 'use-circle-artist', label: '换成厂牌', value: String(circle.id) });
            else if (!compilation && vaInAlbum) add('warn', '专辑艺人', '还是开页时占位的 Various Artists。不是合辑的话，请在“艺人”里换成真正的艺人', 'artists-tab');
            else if (!compilation && vaRows) add('warn', '曲目艺人', `${vaRows} 首曲目的艺人还是占位的 Various Artists`, 'artists-tab');
        }
        field('company', '发行公司', Boolean(company), company, true);
        field('language', '语种', filled(values.language), [].concat(values.language || []).join('、'), true, '尚未选择');
        const date = formatDateValue(values.publishTime);
        const placeholderDate = date && date === state.autoPublishTime && !state.autoPublishFull && /-01-01$/.test(date);
        const release = selectedDiscogsRelease();
        const source = sourceNameOf(release);
        const fields = release ? effectiveFieldValues(release) : {};
        if (date && placeholderDate) {
            add('warn', '发行时间', fields.date && fields.date !== date
                ? `${date} 是按年份定位的，${fields.from?.date || source} 写的是 ${fields.date}`
                : `${date}（按年份定位到 1 月 1 日，请核实具体日期）`, 'publishTime');
        }
        else field('publishTime', '发行时间', Boolean(date), date, false);
        const genres = Array.isArray(values.songTags) ? values.songTags : [];
        field('songTags', '曲风', genres.length > 0, genres.map(genre => genre?.name || genre?.label).filter(Boolean).join('、'), false, '尚未选择');
        const coverRequired = required('img', false);
        const coverSize = hasCover ? coverPreviewSize() : null;
        const bestCover = coverSize ? bestCoverCandidate() : null;
        const bigger = bestCover && Math.min(bestCover.size.width, bestCover.size.height) > Math.min(coverSize.width, coverSize.height)
            ? `，封面候选里有 ${bestCover.entry.source} 的 ${bestCover.size.width}×${bestCover.size.height}` : '';
        // NetEase's cropper rejects crops under 320×320 (the "850*600" text on
        // the page is meant for article images); 500×500 is a sensible target.
        if (coverSize && Math.min(coverSize.width, coverSize.height) < 320) {
            add('bad', '专辑图片', `当前 ${coverSize.width}×${coverSize.height}，网易云要求至少 320×320${bigger}`, 'cover', { action: 'fix-cover', label: '换成放大后的', value: '' });
        } else if (coverSize && Math.min(coverSize.width, coverSize.height) < 500) {
            add('warn', '专辑图片', `当前 ${coverSize.width}×${coverSize.height}，可以上传，但建议 500×500 以上${bigger}`, 'cover', { action: 'fix-cover', label: '放大到 500', value: '' });
        } else if (!hasCover && coverCandidates().length) {
            add(coverRequired ? 'bad' : 'warn', '专辑图片', `${coverRequired ? '必填，' : ''}尚未选择，资料里有 ${coverCandidates().length} 张候选`, 'cover', { action: 'fix-cover', label: '用最大的', value: '' });
        } else add(hasCover ? 'ok' : coverRequired ? 'bad' : 'warn', '专辑图片', hasCover ? (coverSize ? `已选择（${coverSize.width}×${coverSize.height}）` : '已选择') : `${coverRequired ? '必填，' : ''}尚未选择`, 'cover');
        // Tracks.
        if (!uniqueRows.length) add('bad', '曲目', '还没有添加曲目', 'songs');
        else {
            if (failed) add('bad', '曲目上传', `${failed} 首上传失败，请删掉后重新上传`, 'songs');
            if (uploading) add('warn', '曲目上传', `${uploading} 首还在上传`, 'songs');
            if (!failed && !uploading) add('ok', '曲目上传', `${uniqueRows.length} 首都已上传`, 'songs');
            if (noTitle) add('bad', '曲名', `${noTitle} 首没有曲名`, 'songs');
            const withExtension = uniqueRows.filter(row => /\.(mp3|flac|wav|m4a|ape)$/i.test(normalizeText(row?.songName))).length;
            if (withExtension) add('bad', '曲名', `${withExtension} 首曲名带着文件扩展名（如 .mp3）`, 'songs');
            for (const extra of collectTrackChecks()) add(...extra);
            add(noArtist ? 'warn' : 'ok', '曲目艺人', noArtist ? `${noArtist} 首没有绑定艺人` : '每首都已绑定艺人', noArtist ? 'artists-tab' : 'songs');
            const language = [].concat(values.language || []);
            if (language.includes('纯音乐')) {
                const featTracks = uniqueRows.filter(row => /\b(?:feat(?:uring)?\b|ft\.)/i.test(`${row?.songName || ''} ${(row?.artistRepVos || []).map(artist => artist.artistName).join(' ')}`)).length;
                if (featTracks) add('warn', '语种', `${featTracks} 首带 feat.（可能有人声），语种却是“纯音乐”`, 'language');
            }
        }
        // Only a result about this album counts; one from before the album name
        // or tracks changed is pointed out instead of quoted.
        const existingFresh = existingFreshness();
        const existingSame = existingFresh && existingFresh !== 'stale' ? (state.neteaseExisting.results || []).find(item => item.kind === 'same') : null;
        if (existingSame) add('warn', '网易云上可能已有这张', `《${existingSame.name}》· ${existingSame.artist}${existingSame.size ? ` · ${existingSame.size} 首` : ''}，提交前确认不是重复上传`, 'version-tab');
        else if (existingFresh === 'stale' && state.neteaseExisting.status === 'done') add('warn', '网易云查重', '专辑名或曲目在查重之后改过，之前的结果不再适用，可以在“资料”里重新检查', 'version-tab');
        // Against the selected Discogs / Bandcamp release.
        if (release) {
            if (fields.company && company && normalizeText(fields.company) !== company) add('warn', `发行公司与 ${source} 不同`, `${source}：${fields.company}`, 'version-tab');
            if (fields.date && date && fields.date !== date && !placeholderDate) add('warn', `发行时间与 ${source} 不同`, `${source}：${fields.date}`, 'version-tab');
            const remote = discogsTracks(release);
            // Compare with the titles in the track table (in table order), not
            // the tags: adopted titles and manual edits count.
            const pageTitles = getJaComponents().flatMap(component => (Array.isArray(component?.memoizedProps?.dataSource) ? component.memoizedProps.dataSource : []).map(row => row?.songName));
            if (pageTitles.length && remote.length !== pageTitles.length) add('warn', `曲目数与 ${source} 不同`, `${source} ${remote.length} 首，页面上 ${pageTitles.length} 首`, 'version-tab');
            else if (pageTitles.length) {
                const titleDiffs = remote.filter((track, index) => normalizeForMatch(track.title) !== normalizeForMatch(pageTitles[index])).length;
                if (titleDiffs) add('warn', `曲名与 ${source} 不同`, `${titleDiffs} 首`, 'version-tab');
            }
        }
        // A field with a warning does not also show as done.
        return items.filter(item => item.level !== 'ok' || !items.some(other => other.label === item.label && other.level !== 'ok'));
    }

    function coverPreviewSize() {
        const img = document.querySelector('[class*="imgContainer___"] img');
        return img?.complete && img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null;
    }

    // The minimum NetEase states under 专辑图片 ("图文分辨率需在850*600以上").
    function coverRequirement() {
        if (state.coverRequirement || Date.now() - (state.coverRequirementAt || 0) < 30000) return state.coverRequirement || null;
        state.coverRequirementAt = Date.now();
        const node = [...document.querySelectorAll('div, span, p')].find(element => !element.children.length && /分辨率.{0,4}\d{3,4}\s*[*×xX]\s*\d{3,4}/.test(element.textContent || ''));
        const match = node?.textContent.match(/(\d{3,4})\s*[*×xX]\s*(\d{3,4})/);
        state.coverRequirement = match ? { width: Number(match[1]), height: Number(match[2]) } : null;
        return state.coverRequirement;
    }

    // Per-table checks: order, disc placement, duplicates, file-name titles.
    function collectTrackChecks() {
        const out = [];
        const components = getJaComponents().filter(component => Array.isArray(component?.memoizedProps?.dataSource));
        const assignments = assignTagsToTracks(components);
        components.forEach((component, index) => {
            const rows = component.memoizedProps.dataSource;
            if (trackOrderIndices(rows, assignments)) {
                const label = components.length > 1 ? `Disc ${String(index + 1).padStart(2, '0')} 的曲目顺序` : '曲目顺序';
                out.push(['warn', label, '和标签里的曲序不一致', 'songs', { action: 'fix-track-order', label: '按曲序排列', value: String(index) }]);
            }
        });
        const allRows = components.flatMap(component => component.memoizedProps.dataSource);
        const tagged = allRows.map((row, position) => ({ row, position, tags: assignments.get(row)?.tags || null, key: assignments.get(row)?.key || '' }));
        // Discs: with several disc numbers in the tags, disc N belongs in the
        // N-th table. A single disc of a box set (tagged "6/9") is fine alone.
        const discs = [...new Set(tagged.map(item => Number(item.tags?.discNo) || 0).filter(Boolean))].sort((a, b) => a - b);
        if (discs.length > 1) {
            if (components.length < discs.length) out.push(['warn', '光盘', `标签里有 ${discs.length} 张光盘，页面上只有 ${components.length} 张。需要的话，点“添加光盘”分开上传`, 'songs']);
            else {
                const misplaced = [];
                components.forEach((component, index) => {
                    for (const row of component.memoizedProps.dataSource) {
                        const disc = Number(assignments.get(row)?.tags?.discNo) || 0;
                        if (disc && discs.indexOf(disc) !== index) misplaced.push(`“${normalizeText(row.songName)}”（标签 Disc ${disc}，现在在 Disc ${String(index + 1).padStart(2, '0')}）`);
                    }
                });
                if (misplaced.length) out.push(['warn', '光盘', `${misplaced.length} 首放错了光盘，例如 ${misplaced[0]}`, 'songs']);
            }
        }
        // The same file picked twice.
        const seen = new Map();
        let duplicates = 0;
        for (const item of tagged) {
            const fingerprint = item.key.replace(/::\d+$/, '');
            if (!fingerprint) continue;
            if (seen.has(fingerprint)) duplicates++;
            else seen.set(fingerprint, item);
        }
        if (duplicates) out.push(['warn', '重复曲目', `${duplicates} 首是同一个文件重复上传`, 'songs']);
        const fromFileName = tagged.filter(item => item.tags?.titleFromFileName).length;
        if (fromFileName) {
            let fronts = { count: 0, distinct: 0 };
            try { fronts = fileNameFronts(discogsAlbumContext().tracks); } catch (error) { /* ignore */ }
            const dashed = fronts.count >= 3 && fronts.distinct >= 2
                ? `。其中 ${fronts.count} 首像“艺人 - 曲名”，请对照曲目表删掉前半段（脚本不会把前半段当成艺人）` : '，请核对';
            out.push(['warn', '曲名', `${fromFileName} 首没有标签曲名，用的是文件名${dashed}`, 'songs']);
        }
        return out;
    }

    function renderPreSubmitCheck() {
        const panel = document.getElementById(RESEARCH_PANEL_ID);
        if (!panel) return;
        const items = currentChecks();
        const root = panel.querySelector('[data-role="check-results"]');
        if (root && state.researchTab === 'check' && !panel.hidden) {
            const by = level => items.filter(item => item.level === level);
            const bad = by('bad');
            const warn = by('warn');
            const ok = by('ok');
            const icon = { ok: '✓', warn: '!', bad: '✕' };
            const row = item => `
                <div class="ua-check-row">
                    <button class="ua-check-item" type="button" data-action="check-jump" data-target="${item.target}" data-level="${item.level}">
                        <span class="ua-check-icon">${icon[item.level]}</span>
                        <span class="ua-check-main"><b>${escapeArtistHtml(item.label)}</b><span>${escapeArtistHtml(item.detail)}</span></span>
                    </button>
                    ${item.fix ? `<button class="ua-mini ua-check-fix" type="button" data-action="${item.fix.action}" data-value="${escapeArtistHtml(item.fix.value)}">${escapeArtistHtml(item.fix.label)}</button>` : ''}
                </div>`;
            setHtmlIfChanged(root, `
                <div class="ua-meter-head"><span><b>${ok.length}</b> / ${items.length} 项已完成</span><span>${bad.length ? `${bad.length} 项必须处理` : warn.length ? `${warn.length} 项建议核对` : '可以提交了'}</span></div>
                <div class="ua-meter"><i style="width:${Math.round((ok.length / Math.max(1, items.length)) * 100)}%"></i></div>
                ${bad.length ? `<div class="ua-group-head" data-level="bad">必须处理 · ${bad.length}</div><div class="ua-checklist">${bad.map(row).join('')}</div>` : ''}
                ${warn.length ? `<div class="ua-group-head" data-level="warn">建议核对 · ${warn.length}</div><div class="ua-checklist">${warn.map(row).join('')}</div>` : ''}
                ${ok.length ? `<details class="ua-more"${bad.length || warn.length ? '' : ' open'}><summary>已完成 ${ok.length} 项</summary><div class="ua-checklist">${ok.map(row).join('')}</div></details>` : ''}
                ${activityMarkup()}
                <div class="ua-muted ua-check-note">点条目跳到页面上的位置。最后的“提交审核”请你自己点。</div>
            `);
        }
        renderShell();
    }

    function jumpToCheckTarget(target) {
        if (target === 'new-upload') return openPalette('artist');
        if (target === 'fix-artist-id') return fixArtistId();
        if (target === 'version-tab' || target === 'artists-tab') {
            state.researchTab = target === 'version-tab' ? 'version' : 'artists';
            persistArtistUi();
            applyResearchTab();
            renderResearchPanel();
            return;
        }
        let element = target === 'cover' ? getCoverInput()?.closest('.ant-form-item, [class*="imgContainer___"]') || getCoverInput()
            : target === 'songs' ? document.querySelector(SITE.songsRoot)
            : document.getElementById(target);
        if (!element) return showToast('页面上没有找到这一项', 'info');
        const box = element.closest?.('.ant-form-item') || element;
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        box.classList.add('ua-flash');
        setTimeout(() => box.classList.remove('ua-flash'), 1600);
        if (target !== 'songs' && target !== 'cover' && typeof element.focus === 'function') setTimeout(() => element.focus({ preventScroll: true }), 400);
    }

    function bindDraggable(handle, target, { onMove, onEnd, onReset }) {
        let drag = null;
        handle.addEventListener('pointerdown', event => {
            // The handle itself may be a button (the orb); ignore only nested controls.
            const control = event.target.closest('button,a,input');
            if (event.button !== 0 || (control && control !== handle)) return;
            const rect = target.getBoundingClientRect();
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
            handle.setPointerCapture?.(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (!drag || drag.id !== event.pointerId) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
            if (drag.moved) onMove({ left: drag.left + dx, top: drag.top + dy });
        });
        const end = event => {
            if (!drag || drag.id !== event.pointerId) return;
            const moved = drag.moved;
            drag = null;
            handle.releasePointerCapture?.(event.pointerId);
            onEnd(moved);
        };
        handle.addEventListener('pointerup', end);
        handle.addEventListener('pointercancel', end);
        if (onReset) handle.addEventListener('dblclick', event => { if (!event.target.closest('button')) onReset(); });
    }

    function ensureResearchPanel() {
        if (document.getElementById(RESEARCH_PANEL_ID)) return;
        ensureUiStyles();
        const panel = document.createElement('aside');
        panel.id = RESEARCH_PANEL_ID;
        panel.className = 'ua-research';
        panel.setAttribute('aria-label', '资料核对');
        panel.innerHTML = researchMarkup();
        panel.hidden = !state.researchOpen;
        panel.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button || !panel.contains(button) || button.disabled) return;
            const action = button.dataset.action;
            if (action === 'close') setResearchOpen(false);
            else if (action === 'settings') openSettings(true, 'settings');
            else if (action === 'palette') openPalette();
            else if (action === 'new-upload') { if (event.shiftKey) openPalette('artist'); else openNewUploadDialog(); }
            else if (action === 'fix-artist-id') fixArtistId(button);
            else if (action === 'update-dismiss') dismissUpdate();
            else if (action === 'new-upload-same') { if (pageArtistId()) openUploadPage(pageArtistId()); else openPalette('artist'); }
            else if (action === 'apply-picked') applyPickedFields();
            else if (action === 'pick-folder') pickFolder();
            else if (action === 'import-album') { const album = state.folderScan?.albums?.[Number(button.dataset.index)]; if (album) uploadAlbumToPage(album); }
            else if (action === 'import-clear') { state.folderScan = null; renderDiscogsPanel(); }
            else if (action === 'switch-tab') switchToTab(button.dataset.id);
            else if (action === 'use-cover') useCoverCandidate(button.dataset.key);
            else if (action === 'fix-cover') useCoverCandidate('best');
            else if (action === 'existing-recheck') checkNeteaseExisting({ force: true });
            else if (action === 'merge-view') {
                state.discogs.view = button.dataset.view === 'sources' ? 'sources' : 'merged';
                state.mergePick.open = '';
                persistDiscogsSettings();
                renderDiscogsPanel();
                renderInlineHints();
            } else if (action === 'merge-open') {
                state.mergePick.open = state.mergePick.open === button.dataset.field ? '' : button.dataset.field;
                renderDiscogsPanel();
            } else if (action === 'merge-choose') {
                state.mergePick.choice[button.dataset.field] = button.dataset.id;
                state.applyPick.picks[button.dataset.field] = true;
                renderDiscogsPanel();
                renderInlineHints();
            } else if (action === 'merge-link') {
                const group = computeMergeGroup();
                const link = group ? mergedLinks(group).find(item => item.id === button.dataset.id) : null;
                if (link) {
                    state.mergePick.links[link.id] = !link.on;
                    if (!link.on) state.applyPick.picks.source = true;
                }
                renderDiscogsPanel();
                renderInlineHints();
            }
            else if (action === 'confirm-release') { state.discogs.userPicked = String(state.discogs.selectedId || ''); state.applyPick.picks = {}; renderDiscogsPanel(); renderInlineHints(); autoCheckAlbumArtists(); }
            else if (action === 'check-next') jumpToNextCheck();
            else if (action === 'goto-submit') gotoSubmitButton();
            else if (action === 'focus-token') {
                const input = panel.querySelector('[data-role="token-form"] input');
                if (input) input.focus(); else openSettings(true, 'settings');
            }
            else if (action === 'artist-filter') {
                state.artistCheck.onlyPending = button.dataset.filter === 'pending';
                persistArtistUi();
                renderArtistCheck();
            }
            else if (action === 'tab') {
                if (state.researchTab !== button.dataset.tab) { const body = panel.querySelector('.ua-body'); if (body) body.scrollTop = 0; }
                state.researchTab = button.dataset.tab;
                persistArtistUi();
                applyResearchTab(panel);
                if (state.researchTab === 'artists' && state.artistCheck.basisKey !== artistBasisKey()) collectArtistItems();
                renderResearchPanel();
            } else if (action === 'discogs-select') selectDiscogsCandidate(button.dataset.id);
            else if (action === 'discogs-refresh') runDiscogsLookup({ trigger: 'refresh' });
            else if (action === 'source-requery') {
                const key = button.dataset.filter;
                runDiscogsLookup({ trigger: 'requery', only: ['touhoudb', 'utaitedb'].includes(key) ? 'vocadb' : key, merge: true });
            }
            else if (action === 'discogs-filter') { state.discogs.sourceFilter = state.discogs.sourceFilter === button.dataset.filter ? 'all' : button.dataset.filter; renderDiscogsPanel(); }
            else if (action === 'sources-expand') { state.discogs.showAllSources = !state.discogs.showAllSources; renderDiscogsPanel(); }
            else if (action === 'use-circle-artist') useCircleArtist(button.dataset.value);
            else if (action === 'check-jump') jumpToCheckTarget(button.dataset.target);
            else if (action === 'fix-track-order') { applyTrackOrder(button.dataset.value); setTimeout(renderPreSubmitCheck, 300); }
            else if (action === 'fix-album-name') {
                const input = getAlbumNameInput();
                if (input) { setNativeValue(input, button.dataset.value); showToast(`专辑名已改为“${button.dataset.value}”`, 'success'); setTimeout(renderPreSubmitCheck, 300); }
            }
            else if (action === 'add-genre') addSuggestedGenre(button.dataset.id);
            else if (action === 'adopt-title') adoptReleaseTitles(button.dataset.index);
            else if (action === 'bandcamp-search') {
                const query = panel.querySelector('[data-role="discogs-form"]')?.elements.q.value.trim() || '';
                runDiscogsLookup({ trigger: 'manual', query: parseDiscogsRef(query) ? '' : query, bandcampOnly: !parseBandcampRef(query) });
            } else if (action === 'discogs-apply' && button.dataset.field === 'cover') {
                const release = state.discogs.releases.get(state.discogs.selectedId);
                button.disabled = true;
                applyBandcampCover(release)
                    .then(() => showToast('已使用 Bandcamp 封面', 'success'))
                    .catch(error => showToast(error.message || String(error)))
                    .finally(() => { button.disabled = false; });
            } else if (action === 'discogs-apply' || action === 'discogs-apply-empty') {
                const release = state.discogs.releases.get(state.discogs.selectedId);
                if (!release) return;
                const changed = action === 'discogs-apply'
                    ? applyDiscogsToForm(release, { fields: [button.dataset.field], onlyEmpty: false })
                    : applyDiscogsToForm(release, { onlyEmpty: true });
                showToast(changed.length ? `已填入：${changed.join('、')}` : '没有需要填入的空白项', changed.length ? 'success' : 'info');
            } else if (action === 'artist-run') runArtistCheck();
            else if (action === 'artist-reload') { state.artistCheck.items = []; collectArtistItems(); state.artistCheck.basisKey = artistBasisKey(); renderArtistCheck(); }
            else if (action === 'artist-toggle') {
                const key = button.dataset.key;
                if (state.artistCheck.expanded.has(key)) state.artistCheck.expanded.delete(key); else state.artistCheck.expanded.add(key);
                renderArtistCheck();
            } else if (action === 'artist-choose') chooseArtistCandidate(button.dataset.key, button.dataset.id);
            else if (action === 'artist-new') toggleNewArtist(button.dataset.key, button.closest('.ua-ac-body')?.querySelector('input[name="name"]')?.value || '');
            else if (action === 'artist-tracks') compareArtistTracks(button.dataset.key);
            else if (action === 'artist-feedback' || action === 'artist-feedback-close') {
                state.artistCheck.feedbackKey = action === 'artist-feedback' ? button.dataset.key : '';
                renderArtistCheck();
            } else if (action === 'artist-feedback-github' || action === 'artist-feedback-copy') {
                const item = state.artistCheck.items.find(entry => entry.key === button.dataset.key);
                if (!item) return;
                if (action === 'artist-feedback-github') window.open(artistFeedbackUrl(item), '_blank', 'noopener');
                else copyFeedbackText(artistFeedbackText(item)).then(ok => showToast(ok ? '已复制反馈内容，可以直接发给作者' : '复制失败，请手动选中上面的文字复制', ok ? 'success' : 'warn'));
            }
            else if (action === 'artist-apply-album') applyArtistsToAlbum();
            else if (action === 'artist-apply-tracks') applyArtistsToTracks();
            else if (action === 'artist-save') saveCheckedArtistsToLibrary();
        });
        panel.addEventListener('toggle', event => { if (event.target.classList?.contains('ua-activity-box')) state.activityOpen = event.target.open; }, true);
        panel.addEventListener('change', event => {
            if (event.target.matches?.('[data-role="apply-pick"]')) {
                state.applyPick.picks[event.target.dataset.field] = event.target.checked;
                renderDiscogsPanel();
                return;
            }
            if (event.target.matches?.('[data-role="artist-only-pending"]')) {
                state.artistCheck.onlyPending = event.target.checked;
                persistArtistUi();
                renderArtistCheck();
            }
        });
        panel.addEventListener('dragover', event => {
            if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
            event.preventDefault();
            panel.dataset.dragging = 'true';
        });
        panel.addEventListener('dragleave', event => { if (!panel.contains(event.relatedTarget)) delete panel.dataset.dragging; });
        panel.addEventListener('drop', event => {
            if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
            event.preventDefault();
            delete panel.dataset.dragging;
            collectDroppedFiles(event.dataTransfer).then(files => importFolderFiles(files)).catch(error => showToast(`读取失败：${error.message || error}`));
        });
        panel.addEventListener('submit', event => {
            event.preventDefault();
            const form = event.target;
            if (form.matches('[data-role="discogs-form"]')) {
                const query = form.elements.q.value.trim();
                if (query) runDiscogsLookup({ trigger: 'manual', query });
            } else if (form.matches('[data-role="token-form"]')) {
                saveDiscogsToken(form.elements.token.value);
            } else if (form.matches('[data-role="artist-search"]')) {
                manualArtistSearch(form.dataset.key, form.elements.name.value);
            }
        });
        bindDraggable(panel.querySelector('[data-role="drag-handle"]'), panel, {
            onMove: position => { state.researchPosition = position; applyResearchPosition(); },
            onEnd: moved => { if (moved) persistArtistUi(); },
            onReset: () => { state.researchPosition = null; applyResearchPosition(); persistArtistUi(); }
        });
        document.body.append(panel);
        applyResearchTab(panel);
        ensureResearchOrb();
        setResearchOpen(state.researchOpen, false);
        window.addEventListener('resize', applyResearchPosition);
        // Keep the checklist (and the 检查 tab dot) current while you edit the form.
        bindCrossTabSync();
        bindPaletteShortcut();
        refreshTheme();
        // Keep the checklist, the launcher badge, the tab title and the other
        // pages' view of this one current while you edit the form.
        holdTabLock();
        nameTabWindow();
        refreshLiveTabs();
        setInterval(() => perfTime('tick', () => {
            state.tickCount = (state.tickCount || 0) + 1;
            // The theme only changes when you toggle a dark-mode extension.
            if (state.tickCount % 4 === 1) { try { refreshTheme(); } catch (error) { /* ignore */ } }
            const open = document.getElementById(RESEARCH_PANEL_ID);
            if (open && !open.hidden) {
                applyResearchPosition();
                try { perfTime('checks', renderPreSubmitCheck); } catch (error) { log('Check', 'Checklist render failed', error); }
            } else {
                if (state.artistPanelOpen) applyArtistPanelPosition(); else applyDock();
                perfTime('shell', renderShell);
            }
            try { perfTime('inlineHints', renderInlineHints); } catch (error) { log('Shell', 'Inline hints failed', error); }
            // The cover pool shows the page's current cover size, which changes
            // when NetEase finishes uploading an image.
            if (open && !open.hidden && state.researchTab === 'version') { try { perfTime('dataTab', renderDiscogsPanel); } catch (error) { /* ignore */ } }
            try { autoReplacePlaceholderArtist(); } catch (error) { log('Artist', 'Placeholder swap failed', error); }
            refreshLiveTabs();
            try { tabHeartbeat(); } catch (error) { log('Tabs', 'Heartbeat failed', error); }
        }), 2500);
    }

    function ensureResearchOrb() {
        if (document.getElementById(RESEARCH_ORB_ID)) return;
        const orb = document.createElement('button');
        orb.id = RESEARCH_ORB_ID;
        orb.type = 'button';
        orb.innerHTML = 'UA<span class="ua-orb-badge" data-role="orb-badge"></span>';
        orb.title = '打开上传助手，拖动可移动位置';
        orb.setAttribute('aria-label', '打开上传助手');
        document.body.append(orb);
        const place = () => {
            const saved = state.researchOrbPosition;
            orb.style.left = `${saved ? Math.max(8, Math.min(saved.left, innerWidth - 52)) : 18}px`;
            orb.style.top = `${saved ? Math.max(8, Math.min(saved.top, innerHeight - 52)) : 132}px`;
            orb.style.right = 'auto';
        };
        place();
        bindDraggable(orb, orb, {
            onMove: position => { state.researchOrbPosition = position; place(); },
            onEnd: moved => { if (moved) persistArtistUi(); else setResearchOpen(true); }
        });
        orb.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setResearchOpen(true); } });
        window.addEventListener('resize', place);
    }

    function artistBasisKey(ctx = discogsAlbumContext(), release = selectedDiscogsRelease()) {
        if (release && release.source !== 'apple') {
            const ids = artist => [normalizeArtistName(artist.name), artist.id || '', artist.mbid || '', artist.anv || ''];
            return JSON.stringify(['release', release.id, (release.artists || []).map(ids),
                discogsTracks(release).map(track => [normalizeForMatch(track.title), track.artistRefs.map(ids)])]);
        }
        return JSON.stringify(['tags', normalizeArtistName(ctx.artist),
            ctx.tracks.map(track => JSON.stringify([track.key || '', trackCreditNames(track).map(normalizeArtistName).sort()])).sort()]);
    }

    // =========================================================
    // 艺人核对：Discogs/标签中的艺人 → 网易云候选 → 作品重合证据 → 绑定
    // =========================================================
    // NetEase throttles search ("操作频繁", code 405) per account; the limit is
    // shared with the user's own searching, so space searches out and back off.
    function neteaseGet(path, { retries = 2 } = {}) {
        const isSearch = path.startsWith('/api/search/');
        const run = async () => {
            for (let attempt = 0; ; attempt++) {
                await crossTabSlot(isSearch ? 'netease-search' : 'netease', isSearch ? { perMinute: 40, spacing: 900 } : { perMinute: 150, spacing: 250 });
                state.artistCheck.lastNeteaseAt = Date.now();
                const response = await fetch(path, { credentials: 'include' });
                if (!response.ok) throw new Error(`网易云接口返回 HTTP ${response.status}`);
                const data = await response.json();
                const throttled = data?.code === 405 || /操作频繁/.test(String(data?.msg || data?.message || ''));
                if (!throttled) return data;
                if (attempt >= retries) throw new Error('网易云提示“操作频繁”，请过一会儿再核对这一项');
                await sleep(5000 * (attempt + 1));
            }
        };
        const result = state.artistCheck.neteaseQueue.then(run, run);
        state.artistCheck.neteaseQueue = result.catch(() => {});
        return result;
    }

    async function cached(map, key, load) {
        if (map.has(key)) return map.get(key);
        const value = await load();
        if (!value?.partial) map.set(key, value);
        return value;
    }

    const WAVE_NOTE = /album|\bep\b|single|edition|ver(?:sion|\.)|\bmix\b|remaster|deluxe|anniversary|collection|\bbest\b|\bworks?\b|\bost\b|soundtrack|アルバム|盤|集|記念/i;
    function titleKeys(title) {
        const keys = new Set();
        for (const part of String(title || '').split(/\s+=\s+/)) {
            const cleaned = cleanAlbumTitle(part);
            const wave = part.match(/^(.*?\S)\s*[~～〜]\s*([^~～〜]+?)\s*[~～〜]?\s*$/);
            const head = wave && WAVE_NOTE.test(wave[2]) && !/vol\.?|part|disc|第/i.test(wave[2]) ? wave[1] : '';
            for (const value of [part, cleaned.cleaned, cleaned.bare, head]) {
                const key = normalizeForMatch(value);
                if (key.length >= 2) keys.add(key);
            }
        }
        return [...keys];
    }

    function selectedDiscogsRelease() {
        return state.discogs.status === 'ready' && state.discogs.selectedId ? state.discogs.releases.get(state.discogs.selectedId) : null;
    }

    function poolEntriesNamed(key) {
        return state.artistPool.artists.filter(entry => entry.artistId !== null &&
            (entry.normalizedName === key || (entry.normalizedAliases || []).includes(key)));
    }

    // The library entry a name stands for: exactly one, and the name is not
    // marked as shared by several artists.
    function poolArtistFor(name) {
        const entries = poolEntriesNamed(normalizeArtistName(name));
        const ids = [...new Set(entries.map(entry => entry.artistId))];
        return ids.length === 1 && !entries.some(entry => entry.namesake) ? entries[0] : null;
    }

    function refList(entry, kind) {
        return entry?.refs?.[kind] || [];
    }

    // How the artist library answers for a credited artist:
    //   'id'   the credit's Discogs / MusicBrainz id is stored on one entry: certain;
    //   'name' one entry has the name and nothing says otherwise: a pick the check verifies;
    //   'hint' an entry has the name but it is marked as shared, its stored id belongs
    //          to someone else, or several entries share it: shown, never picked.
    function poolMatchForItem(item) {
        const withId = state.artistPool.artists.filter(entry => entry.artistId !== null);
        const discogs = item.discogsId ? String(item.discogsId) : '';
        const mbid = item.mbid || '';
        if (discogs || mbid) {
            const byRef = withId.filter(entry => (discogs && refList(entry, 'discogs').includes(discogs)) || (mbid && refList(entry, 'mb').includes(mbid)));
            const ids = [...new Set(byRef.map(entry => entry.artistId))];
            if (ids.length === 1) return { tier: 'id', entry: byRef[0], via: discogs && refList(byRef[0], 'discogs').includes(discogs) ? 'Discogs' : 'MusicBrainz' };
        }
        const keys = new Set([item.name, ...(item.aliases || [])].map(normalizeArtistName));
        const byName = withId.filter(entry => keys.has(entry.normalizedName) || (entry.normalizedAliases || []).some(alias => keys.has(alias)));
        if (!byName.length) return null;
        const elsewhere = entry => Boolean((discogs && refList(entry, 'discogs').length && !refList(entry, 'discogs').includes(discogs))
            || (mbid && refList(entry, 'mb').length && !refList(entry, 'mb').includes(mbid)));
        const fits = byName.filter(entry => !elsewhere(entry));
        const ids = [...new Set(fits.map(entry => entry.artistId))];
        if (ids.length === 1) return item.sharedCreditName || fits.some(entry => entry.namesake) ? { tier: 'hint', reason: 'namesake', entry: fits[0] } : { tier: 'name', entry: fits[0] };
        if (ids.length > 1) return { tier: 'hint', reason: 'several', entry: fits[0], count: ids.length };
        return { tier: 'hint', reason: 'refs', entry: byName[0] };
    }

    // After the check, a name-only library pick stays when its page holds the
    // artist's works, or when no page does. When another page holds more of
    // them, the pick is cleared and you choose.
    function settleLibraryChoice(item) {
        const lib = item.library;
        if (!lib || lib.tier !== 'name' || item.chosenId !== lib.id || item.manualChosen) return '';
        const evidence = candidate => (candidate?.albumOverlap?.length || 0) + (candidate?.trackOverlap?.length || 0);
        const mine = (item.candidates || []).find(candidate => candidate.id === lib.id);
        const rival = (item.candidates || []).filter(candidate => candidate.id !== lib.id).sort((a, b) => evidence(b) - evidence(a))[0];
        const have = evidence(mine);
        const other = evidence(rival);
        const unresolved = item.duplicatePages || item.worksUnconfirmed || item.discogsFailed
            || item.artistSearchPartial || item.libraryCoveragePartial || (have > 0 && have === other);
        if (unresolved) {
            lib.verdict = 'review';
            item.chosenId = null;
            item.chosenName = '';
            item.autoChosen = false;
            if (item.confidence === 'high') item.confidence = 'medium';
            item.note = [item.note, '艺人库的同名记录仅供参考，本次还不能确认，请自己选。'].filter(Boolean).join(' ');
        } else if (have >= 1 && have > other) {
            lib.verdict = 'confirmed';
            item.confidence = 'high';
        } else if (other >= 1 && other > have) {
            lib.verdict = 'conflict';
            item.chosenId = null;
            item.chosenName = '';
            if (item.confidence === 'high') item.confidence = 'medium';
            item.note = [item.note, have
                ? `艺人库里存的 ${lib.name}（ID ${lib.id}）作品重合 ${have}，${rival.name}（ID ${rival.id}）重合 ${other}。可能是同名的另一位，请自己选。`
                : `艺人库里存的 ${lib.name}（ID ${lib.id}）和这位艺人的作品对不上，对上的是 ${rival.name}（ID ${rival.id}）。可能是同名的另一位，请自己选。`].filter(Boolean).join(' ');
        } else lib.verdict = 'kept';
        return lib.verdict;
    }

    // Ids that identify the artist behind this credit: the album's own credit,
    // a MusicBrainz link, or Discogs works that matched the chosen page.
    function itemIdentityRefs(item) {
        const refs = { discogs: [], mb: [] };
        const chosen = (item.candidates || []).find(candidate => candidate.id === item.chosenId);
        const proven = Boolean(chosen && ((chosen.albumOverlap?.length || 0) + (chosen.trackOverlap?.length || 0)));
        if (item.discogsId && (String(item.key).startsWith('d:') || item.identityVia || (proven && /Discogs/.test(item.worksSource || '')))) refs.discogs.push(String(item.discogsId));
        const mbid = item.mbid || item.mb?.mbid || '';
        if (mbid) refs.mb.push(mbid);
        return refs;
    }

    function addArtistRefs(entry, refs) {
        let changed = false;
        for (const kind of ['discogs', 'mb']) {
            const have = refList(entry, kind);
            const fresh = (refs?.[kind] || []).filter(value => value && !have.includes(value));
            if (!fresh.length) continue;
            entry.refs = { discogs: refList(entry, 'discogs'), mb: refList(entry, 'mb'), [kind]: [...have, ...fresh].slice(-8) };
            changed = true;
        }
        return changed;
    }

    function cleanArtistRefs(raw) {
        const discogs = [...new Set((Array.isArray(raw?.discogs) ? raw.discogs : []).map(String).filter(value => /^\d{1,10}$/.test(value)))].slice(-8);
        const mb = [...new Set((Array.isArray(raw?.mb) ? raw.mb : []).map(String).filter(value => /^[0-9a-f-]{36}$/i.test(value)))].slice(-8);
        return discogs.length || mb.length ? { discogs, mb } : null;
    }

    // What a check teaches the library: a confirmed pick gains this album's
    // Discogs / MusicBrainz ids, so next time it matches by id; a name that
    // several NetEase pages share is marked, so it is never filled by name alone.
    function learnFromLibraryCheck(item) {
        const lib = item.library;
        if (!lib?.id) return;
        const entry = state.artistPool.artists.find(candidate => candidate.artistId === lib.id);
        if (!entry) return;
        let changed = false;
        if (lib.verdict === 'confirmed') changed = addArtistRefs(entry, itemIdentityRefs(item)) || changed;
        if (item.hasNamesakes && !entry.namesake) { entry.namesake = true; changed = true; }
        if (!changed) return;
        entry.updatedAt = Date.now();
        persistArtistPool();
    }

    function libraryNote(item) {
        const lib = item.library;
        if (!lib || item.newName) return '';
        if (lib.tier === 'hint') {
            if (lib.reason === 'namesake') return `艺人库里有 ${lib.name}（ID ${lib.id}），但这个名字有同名歌手，所以没有自动选。`;
            if (lib.reason === 'refs') return `艺人库里的 ${lib.name}（ID ${lib.id}）记的 Discogs / MusicBrainz 编号和这张专辑的署名不同，应该是同名的另一位，所以没有自动选。`;
            return `艺人库里有 ${lib.count} 位叫这个名字的艺人，所以没有自动选。`;
        }
        // Cleared by the check, or picked again by you: nothing to add.
        if (item.chosenId !== lib.id || lib.verdict === 'conflict') return '';
        if (lib.tier === 'id') return `${lib.via} 编号和艺人库里记的一致，不用再核对。`;
        if (lib.verdict === 'confirmed') return '艺人库按名字选的，作品也对上了。';
        if (lib.verdict === 'kept') return '艺人库按名字选的。没找到能比对的作品，先按你以前的选择。';
        return '艺人库按名字预选的。核对时会再比作品，对不上会停下来让你选。';
    }

    // Build the list of artists to verify, from the selected Discogs release
    // (album + per-track credits) or, without one, from the audio tags.
    function collectArtistItems(components) {
        const release = selectedDiscogsRelease();
        const ctx = discogsAlbumContext(components);
        const items = new Map();
        const add = (key, clean, { discogsId = null, mbid = '', anv = '', role, track = null, fileKey = '', sharedCreditName = false }) => {
            let item = items.get(key);
            if (!item) {
                const previous = state.artistCheck.items.find(old => old.key === key && !(discogsId && old.discogsId && String(discogsId) !== String(old.discogsId)) && !(mbid && old.mbid && mbid !== old.mbid));
                item = previous ? { ...previous, aliases: new Set(previous.aliases || []), roles: new Set(), tracks: [], fileKeys: new Set(), sharedCreditName: false } : {
                    key, name: clean, discogsId, aliases: new Set(), roles: new Set(), tracks: [], fileKeys: new Set(), status: 'pending',
                    candidates: null, chosenId: null, chosenName: '', confidence: '', note: ''
                };
                items.set(key, item);
            }
            if (anv && normalizeArtistName(anv) !== normalizeArtistName(clean)) item.aliases.add(cleanDiscogsName(anv));
            if (mbid && !item.mbid) item.mbid = mbid;
            if (fileKey) item.fileKeys.add(fileKey);
            if (sharedCreditName) item.sharedCreditName = true;
            item.roles.add(role);
            if (track !== null && !item.tracks.includes(track)) item.tracks.push(track);
        };
        // Credits first, keys after: one name may stand for two people (two
        // MusicBrainz ids), and a "(feat. B)" in a title may be B's own credit
        // on that track.
        const credits = [];
        const credit = (name, options) => {
            const clean = cleanDiscogsName(name);
            if (!clean || VA_NAME.test(clean)) return;
            credits.push({ track: null, ...options, clean, norm: normalizeArtistName(clean) });
        };
        // Apple Music joins track artists into one string ("A & B"): the tags say more.
        if (release && release.source !== 'apple') {
            const bandcamp = release.source === 'bandcamp';
            const discogsIds = !release.source || release.source === 'discogs';
            for (const artist of release.artists || []) credit(artist.name, { discogsId: discogsIds ? artist.id : null, mbid: artist.mbid, anv: artist.anv, role: 'album' });
            discogsTracks(release).forEach((track, index) => {
                for (const artist of track.artistRefs) {
                    // Bandcamp credits are free text ("A And B"); split them into people.
                    if (bandcamp) for (const name of splitBandcampCredit(artist.name)) credit(name, { role: 'track', track: index });
                    else credit(artist.name, { discogsId: discogsIds ? artist.id : null, mbid: artist.mbid, anv: artist.anv, role: 'track', track: index });
                }
                for (const name of titleFeaturedNames(track.title)) credit(name, { role: 'track', track: index, fromTitle: true });
            });
            state.artistCheck.basis = 'discogs';
            state.artistCheck.trackCount = discogsTracks(release).length;
        } else {
            for (const name of splitFeatCredit(ctx.artist)) credit(name, { role: 'album' });
            ctx.tracks.forEach((track, index) => { for (const name of trackCreditNames(track)) credit(name, { role: 'track', track: index, fileKey: track.key }); });
            state.artistCheck.basis = 'tags';
            state.artistCheck.trackCount = ctx.tracks.length;
        }
        // The source identities each name stands for on this album.
        const identities = new Map();
        for (const entry of credits) {
            const id = entry.discogsId ? `d:${entry.discogsId}` : entry.mbid ? `m:${entry.mbid}` : '';
            if (!id) continue;
            if (!identities.has(entry.norm)) identities.set(entry.norm, new Set());
            identities.get(entry.norm).add(id);
        }
        // Names each track already credits (with the name variations shown there).
        const creditedOn = new Map();
        for (const entry of credits) {
            if (entry.fromTitle || entry.track === null) continue;
            if (!creditedOn.has(entry.track)) creditedOn.set(entry.track, new Set());
            creditedOn.get(entry.track).add(entry.norm);
            if (entry.anv) creditedOn.get(entry.track).add(normalizeArtistName(cleanDiscogsName(entry.anv)));
        }
        // Explicit source identity survives a release switch. An id-less
        // credit may join a single identified person, but not two namesakes.
        const keyFor = entry => {
            if (entry.discogsId) return `d:${entry.discogsId}`;
            if (entry.mbid) return `m:${entry.mbid}`;
            const ids = identities.get(entry.norm);
            return ids?.size === 1 ? [...ids][0] : `n:${entry.norm}`;
        };
        for (const entry of credits) {
            if (entry.fromTitle) {
                const named = creditedOn.get(entry.track);
                const pieces = entry.clean.split(CREDIT_LIST_SEP).map(normalizeArtistName).filter(Boolean);
                if (named && (named.has(entry.norm) || (pieces.length && pieces.every(piece => named.has(piece))))) continue;
            }
            add(keyFor(entry), entry.clean, { ...entry, sharedCreditName: (identities.get(entry.norm)?.size || 0) > 1 });
        }
        state.artistCheck.localCount = ctx.tracks.length;
        const list = [...items.values()];
        for (const item of list) {
            if (item.sharedCreditName && item.library?.tier === 'name') {
                if (item.chosenId === item.library.id && !item.manualChosen) {
                    item.chosenId = null;
                    item.chosenName = '';
                    item.autoChosen = false;
                    item.status = 'pending';
                    item.confidence = '';
                }
                item.library = { ...item.library, tier: 'hint', reason: 'namesake' };
            }
            // Once per item: a pick you cleared, or one the check refuted, stays cleared.
            if (item.libraryTried || item.chosenId || item.newName) continue;
            item.libraryTried = true;
            const match = poolMatchForItem(item);
            if (!match) continue;
            const entry = match.entry;
            item.library = { tier: match.tier, id: entry.artistId, name: canonicalArtistName(entry.artistId) || entry.artistName, via: match.via || '', reason: match.reason || '', count: match.count || 0 };
            if (match.tier === 'hint') continue;
            item.chosenId = entry.artistId;
            item.chosenName = item.library.name;
            if (match.tier === 'id') { item.status = 'done'; item.confidence = 'high'; }
            else if (item.status === 'pending') item.status = 'library';
        }
        state.artistCheck.items = list;
        state.artistCheck.basisKey = artistBasisKey(ctx, release);
        return list;
    }

    // "Mike Cooper And John Butcher" → two people; "Mike Cooper And Friends"
    // stays whole (a one-word part is usually part of a group name).
    function splitBandcampCredit(name) {
        const text = normalizeText(name);
        const parts = text.split(/\s+(?:&|and|And|AND|with|With|feat\.?|ft\.?|vs\.?|x|×)\s+|\s*,\s*/).map(part => part.trim()).filter(Boolean);
        if (parts.length < 2 || parts.some(part => part.split(/\s+/).length < 2 && !/[^\x00-\x7f]/.test(part))) return [text];
        return parts;
    }

    // Discogs numbers same-name artists ("Thanatos (5)"). One exact name is
    // that artist. With several, take the one whose releases include this
    // album (its title or its label); if none or more than one fits, give up
    // rather than compare against someone else's works.
    async function discogsArtistIdByName(name, item = null) {
        const ids = await cached(state.artistCheck.cache.discogsArtistSearch, normalizeArtistName(name), async () => {
            const result = await discogsRequest(`/database/search?${new URLSearchParams({ type: 'artist', q: name, per_page: '10' })}`);
            return (result?.results || []).filter(entry => normalizeArtistName(cleanDiscogsName(entry.title)) === normalizeArtistName(name)).map(entry => String(entry.id));
        });
        if (!ids.length) return null;
        const ctx = discogsAlbumContext();
        const albumKeys = new Set(titleKeys(ctx.album));
        const labelKey = normalizeForMatch(ctx.label || '');
        const touchesAlbum = works => works.some(work => titleKeys(work.title).some(key => albumKeys.has(key)) || (labelKey && work.labelKey === labelKey));
        if (ids.length === 1) {
            // One artist of that name is still only a name: they are the one
            // credited here when their works hold this album or its label.
            // Otherwise their works are compared but cannot make "高" alone.
            if (!state.discogs.strictNames) return ids[0];
            const touched = albumKeys.size || labelKey ? await discogsWorksAround(ids[0]).then(touchesAlbum).catch(() => false) : false;
            if (item) item.discogsNameOnly = !touched;
            return ids[0];
        }
        if (!albumKeys.size && !labelKey) { if (item) item.discogsAmbiguous = ids.length; return null; }
        const picked = await cached(state.artistCheck.cache.discogsArtistByName, `${normalizeArtistName(name)}|${[...albumKeys].join(',')}|${labelKey}`, async () => {
            const fits = [];
            let failed = false;
            for (const id of ids.slice(0, 4)) {
                const works = await discogsWorksAround(id).catch(() => { failed = true; return []; });
                if (touchesAlbum(works)) fits.push(id);
            }
            // Keep the existing bounded sample. Names outside these four
            // were not read, which is not a failed work-list request.
            return { id: !failed && fits.length === 1 ? fits[0] : null, failed, partial: failed };
        });
        if (item) {
            if (picked.id) item.discogsPicked = ids.length;
            else if (picked.failed) item.discogsFailed = true;
            else item.discogsAmbiguous = ids.length;
        }
        return picked.id;
    }

    async function discogsWorksPage(discogsId, page, order = 'desc') {
        return cached(state.artistCheck.cache.discogsWorks, `${discogsId}:${order}:${page}`, async () => {
            const result = await discogsRequest(`/artists/${encodeURIComponent(discogsId)}/releases?per_page=100&page=${page}&sort=year&sort_order=${order}`);
            return {
                pages: Number(result?.pagination?.pages) || 1,
                works: (result?.releases || []).map(entry => ({
                    uid: `${entry.type}:${entry.id}`,
                    id: String(entry.type === 'master' ? (entry.main_release || entry.id) : entry.id), type: entry.type, title: normalizeText(entry.title),
                    year: entry.year || '', role: entry.role || '', main: /^main$/i.test(entry.role || ''), artist: cleanDiscogsName(entry.artist),
                    labelKey: normalizeForMatch(entry.label || ''), track: normalizeText(entry.trackinfo || '')
                }))
            };
        });
    }

    // Newest first. The first page alone (more: false), or up to three pages
    // plus the oldest page when there are more: older albums are often the
    // ones NetEase has.
    async function discogsWorks(discogsId, { more = true } = {}) {
        const id = String(discogsId);
        const first = await discogsWorksPage(id, 1);
        const works = [...first.works];
        const newestPages = more ? Math.min(3, first.pages) : 1;
        for (let page = 2; page <= newestPages; page++) {
            const next = await discogsWorksPage(id, page).catch(() => null);
            if (!next?.works.length) break;
            works.push(...next.works);
        }
        if (more && first.pages > newestPages) {
            const oldest = await discogsWorksPage(id, 1, 'asc').catch(() => null);
            if (oldest) works.push(...oldest.works);
        }
        const seen = new Set();
        return works.filter(work => !seen.has(work.uid) && seen.add(work.uid));
    }

    // To tell same-name artists apart: their first two pages (Discogs sorts
    // by role before year, so there is no cheap "oldest page").
    async function discogsWorksAround(discogsId) {
        const first = await discogsWorksPage(String(discogsId), 1);
        const works = [...first.works];
        if (first.pages > 1) works.push(...(await discogsWorksPage(String(discogsId), 2)).works);
        return works;
    }

    async function neteaseCandidates(name) {
        return cached(state.artistCheck.cache.neteaseSearch, normalizeArtistName(name), async () => {
            const keyword = encodeURIComponent(name);
            // The wiki artist search (the one this page uses) also matches
            // aliases and is not throttled; the general search is only a
            // fallback because its limit is shared with the user's own searches.
            const errors = [];
            const wiki = await neteaseGet(`/api/rep/ugc/artist/search?keyword=${keyword}&limit=20`).catch(error => { errors.push(error); return null; });
            const search = wiki?.data?.list?.length ? null
                : await neteaseGet(`/api/search/get?s=${keyword}&type=100&limit=10`, { retries: 0 }).catch(error => { errors.push(error); return null; });
            // Do not cache "nothing found" when the lookups themselves failed.
            if (errors.length && !(wiki?.data?.list?.length || search?.result?.artists?.length)) {
                if (!wiki) throw errors[0];
                // The wiki search worked but found nothing and the fallback was
                // throttled: report it and keep it out of the cache.
                const empty = [];
                empty.partial = true;
                return empty;
            }
            const byId = new Map();
            for (const item of wiki?.data?.list || []) {
                const id = Number(item.artistId);
                if (id > 0) byId.set(id, { id, name: normalizeText(item.artistName), avatar: item.artistAvatarPicUrl || '', trans: '', alias: [], albumSize: null });
            }
            for (const item of search?.result?.artists || []) {
                const id = Number(item.id);
                if (!(id > 0)) continue;
                const existing = byId.get(id) || { id, name: normalizeText(item.name), avatar: '', alias: [] };
                byId.set(id, {
                    ...existing, name: existing.name || normalizeText(item.name), avatar: existing.avatar || item.picUrl || item.img1v1Url || '',
                    trans: normalizeText(item.trans || (item.transNames || [])[0] || ''), alias: [...new Set([...(existing.alias || []), ...(item.alias || [])].map(normalizeText).filter(Boolean))],
                    albumSize: item.albumSize ?? null
                });
            }
            return [...byId.values()];
        });
    }

    async function neteaseAlbums(artistId) {
        return cached(state.artistCheck.cache.neteaseAlbums, artistId, async () => {
            // Newest first, 200 per page: a page flooded with new albums pushes
            // the older ones (often the ones that match) past the first page.
            let result = null;
            const albums = [];
            for (let offset = 0; offset < 600; offset += 200) {
                const page = await neteaseGet(`/api/artist/albums/${artistId}?offset=${offset}&limit=200`);
                result ||= page;
                const list = page?.hotAlbums || [];
                albums.push(...list.map(album => ({
                    id: album.id, size: Number(album.size) || 0, publishTime: album.publishTime || 0,
                    name: normalizeText(album.name), year: album.publishTime ? new Date(album.publishTime).getFullYear() : '', main: Number(album.artist?.id) === Number(artistId),
                    company: normalizeText(album.company || ''), artists: [...new Set([album.artist?.name, ...(album.artists || []).map(entry => entry.name)].map(normalizeText).filter(Boolean))]
                })));
                if (!page?.more || !list.length) break;
            }
            // The response also carries the artist's aliases and translated name.
            albums.meta = {
                trans: normalizeText(result?.artist?.trans || ''),
                alias: (result?.artist?.alias || []).map(normalizeText).filter(Boolean),
                albumSize: result?.artist?.albumSize ?? null
            };
            return albums;
        });
    }

    // =========================================================
    // 网易云上是否已有这张专辑（只提醒，不拦截）。顺序和你手动查的一样：先搜
    // 专辑名；再翻专辑艺人的网易云页；都没找到时用一两首曲名搜歌。候选专辑
    // 读出曲目，和本地曲目（没有文件时用选中的资料版本）逐首比。网易云上的
    // 写法常和资料不同，所以以曲目对不对得上为主，专辑名只用来找候选。
    // =========================================================
    const EXISTING_LABELS = { same: '很可能已有', version: '可能是不同版本', maybe: '同名同曲目数', namesake: '同名但曲目对不上' };
    const EXISTING_RANK = { same: 0, version: 1, maybe: 2, namesake: 3 };

    function existingReference() {
        const ctx = discogsAlbumContext();
        const identity = { release: selectedDiscogsRelease()?.id || '', labels: circleNames(), artists: existingArtistIds() };
        if (ctx.tracks.length) return { ctx, identity, tracks: ctx.tracks.map(track => ({ title: track.title, duration: track.duration, fromFileName: track.fromFileName })) };
        const release = selectedDiscogsRelease();
        const tracks = release ? discogsTracks(release).map(track => ({ title: track.title, duration: track.duration })) : [];
        return { ctx: { ...ctx, album: ctx.album || normalizeText(release?.title || ''), artist: ctx.artist || (release ? discogsSummaryFromRelease(release).artist : '') }, identity, tracks };
    }

    // NetEase stores the release day as a China-time timestamp.
    const neteaseDay = time => (time ? new Date(Number(time) + 8 * 3600000).toISOString().slice(0, 10) : '');

    async function neteaseAlbumSongs(albumId) {
        state.artistCheck.cache.neteaseAlbumSongs ||= new Map();
        return cached(state.artistCheck.cache.neteaseAlbumSongs, String(albumId), async () => {
            const data = await neteaseGet(`/api/album/${encodeURIComponent(albumId)}`);
            const songs = (data?.songs || data?.album?.songs || []).map(song => ({ name: normalizeText(song.name), duration: (Number(song.duration || song.dt) || 0) / 1000 }));
            songs.albumArtist = normalizeText((data?.album?.artists || []).map(item => item?.name).filter(Boolean).join(' / ') || data?.album?.artist?.name || '');
            return songs;
        });
    }

    // Same titles in any order, or the same lengths at the same positions
    // (titles there are often translated or retyped).
    function compareExistingTracks(mine, theirs) {
        const positionsByName = new Map();
        for (const [i, track] of mine.entries()) {
            for (const key of new Set(titleMatchKeys(track))) {
                if (!key) continue;
                if (!positionsByName.has(key)) positionsByName.set(key, []);
                positionsByName.get(key).push(i);
            }
        }
        const matched = new Map();
        const find = (song, seen) => {
            for (const i of positionsByName.get(normalizeForMatch(song.name)) || []) {
                if (seen.has(i)) continue;
                seen.add(i);
                if (!matched.has(i) || find(matched.get(i), seen)) { matched.set(i, song); return true; }
            }
            return false;
        };
        const titles = theirs.filter(song => find(song, new Set())).length;
        const times = theirs.filter((song, index) => mine[index]?.duration && song.duration && Math.abs(mine[index].duration - song.duration) <= 3).length;
        return { titles, times, best: Math.max(titles, times) };
    }

    function existingKind(entry, ref) {
        const count = ref.tracks.length;
        if (!count) return entry.titleScore === 2 ? (entry.size ? 'maybe' : 'namesake') : '';
        const ratio = (entry.match?.best || 0) / count;
        // A remaster / deluxe / anniversary mark on only one side, or a clearly
        // different track count, is another version, not a duplicate.
        const versionMark = VERSION_MARK.test(entry.name) !== VERSION_MARK.test(ref.ctx.album);
        const countDiffers = entry.size && Math.abs(entry.size - count) > (count <= 3 ? 0 : Math.max(1, Math.round(count * 0.2)));
        if (ratio >= 0.6) return versionMark || countDiffers ? 'version' : 'same';
        if (ratio >= 0.3) return 'version';
        return entry.titleScore === 2 ? 'namesake' : '';
    }

    function existingArtistIds() {
        return [...new Set([...(state.artistCheck.items || []).filter(item => item.roles?.has('album') && item.chosenId).map(item => Number(item.chosenId)),
            Number(pageArtistId())].filter(id => id > 0 && id !== VA_ARTIST_ID))];
    }

    function existingKey(ref) {
        if (!ref.ctx.album && (ref.tracks.length < 3 || ref.tracks.filter(track => track.duration).length < 3)) return '';
        return JSON.stringify([normalizeForMatch(ref.ctx.album), normalizeArtistName(ref.ctx.artist || ''),
            ref.identity || {}, ref.tracks.map(track => [titleMatchKeys(track), Number(track.duration) || 0])]);
    }

    // What a result is about: the album and its tracks. The identity part
    // (selected version, label and artist pages) only decides where to search.
    function existingContentKey(ref) {
        return existingKey({ ...ref, identity: {} });
    }

    // 'current': checked as things are now. 'version': same album and tracks,
    // but another version, label or album artist since; what was found still
    // holds, a recheck searches those pages too. 'stale': the album name or the
    // tracks changed, so the result is about something else.
    function existingFreshness(e = state.neteaseExisting) {
        if (!e?.key) return '';
        const ref = existingReference();
        if (e.key === existingKey(ref)) return 'current';
        return e.contentKey && e.contentKey === existingContentKey(ref) ? 'version' : 'stale';
    }

    // A label's (or doujin circle's) album is often filed under the label's
    // NetEase artist page instead of Various Artists (streaming deliveries land
    // on VA and get moved later). Exact-name label results help search,
    // but a release's label alone isn't evidence of an album artist credit.
    const CIRCLE_SKIP = /^(?:not on label|no label|self[- ]?released|independent|none|n\/a|unknown|自主制作盤?|個人制作|自主発売)$/i;

    function circleNames() {
        const names = [];
        try { const ctx = discogsAlbumContext(); if (ctx.label) names.push(ctx.label); } catch (error) { /* ignore */ }
        let release = null;
        try { release = selectedDiscogsRelease(); } catch (error) { release = null; }
        for (const label of release?.labels || []) names.push(cleanDiscogsName(typeof label === 'string' ? label : label?.name || ''));
        return [...new Set(names.map(name => normalizeText(name)).filter(name => name && !CIRCLE_SKIP.test(name)))].slice(0, 2);
    }

    async function resolveCircleArtists({ recheck = false } = {}) {
        const names = circleNames();
        const key = names.join('|');
        const c = state.circleArtists ||= { key: null, list: [], pending: null, incomplete: false };
        // "重新检查" also asks the label catalog again.
        if (recheck && state.circleProof) state.circleProof.key = '';
        if (c.key === key && (c.pending || !recheck || !c.incomplete)) return c.pending || c.list;
        c.key = key;
        c.list = [];
        let incomplete = false;
        const pending = (async () => {
            const list = [];
            for (const name of names) {
                let candidates;
                try { candidates = await neteaseCandidates(name); } catch (error) { incomplete = true; continue; }
                if (candidates?.partial) { incomplete = true; continue; }
                const exact = (candidates || []).filter(item => normalizeArtistName(item.name) === normalizeArtistName(name));
                if (exact.length === 1 && Number(exact[0].id) > 0 && Number(exact[0].id) !== VA_ARTIST_ID) list.push({ id: Number(exact[0].id), name: exact[0].name, label: name });
            }
            return list;
        })();
        c.pending = pending;
        const list = await pending;
        if (c.pending !== pending) return [];
        Object.assign(c, { list, pending: null, incomplete });
        if (recheck && list.length) {
            const e = state.neteaseExisting;
            if (e?.status === 'done' && !e.results.some(item => item.kind === 'same') && !list.every(item => (e.circleIds || []).includes(item.id))) checkNeteaseExisting({ force: true }).catch(() => {});
        }
        try { renderDiscogsPanel(); renderPreSubmitCheck(); } catch (error) { /* ignore */ }
        return list;
    }

    function creditedCircleArtist(current, release = selectedDiscogsRelease()) {
        if (state.placeholderHandled || !Array.isArray(current) || current.length !== 1 || !isVaValue(current[0])) return null;
        if (!release || !releaseTrusted(release.id) || release.artists?.length !== 1) return null;
        const credit = release.artists[0];
        const key = name => normalizeArtistName(cleanDiscogsName(name));
        const credits = new Set([credit?.name, credit?.anv].map(key).filter(name => name && !VA_NAME.test(name)));
        const labels = new Set((release.labels || []).map(label => key(typeof label === 'string' ? label : label?.name)).filter(Boolean));
        const tagged = normalizeText(discogsAlbumContext().label);
        if (tagged && !CIRCLE_SKIP.test(tagged) && !labels.has(key(tagged))) return null;
        const resolved = state.circleArtists;
        if (resolved?.key !== circleNames().join('|')) return null;
        const eligible = (resolved?.list || []).filter(item => item.id > 0 && item.id !== VA_ARTIST_ID
            && normalizeArtistName(item.name) === normalizeArtistName(item.label) && credits.has(key(item.label)) && labels.has(key(item.label)));
        return new Set(eligible.map(item => item.id)).size === 1 ? eligible[0] : null;
    }

    // Proof that the NetEase page is the label's: two different releases of
    // the label's own catalog filed there. Same title, and the catalog's main
    // artist among the album's artists (Bandcamp lists titles only, so there
    // the album must be filed under the page itself). A same-name page alone
    // (Room40 → a rapper's page) proves nothing.
    function circleCatalogMatches(catalog, albums, currentKeys = new Set()) {
        // One to one: editions of one release ("X", "X (Deluxe Edition)") are one
        // release, and one NetEase album proves one release only.
        const matched = [];
        const usedAlbums = new Set();
        const usedKeys = new Set();
        for (const work of catalog || []) {
            const keys = titleKeys(work.title).filter(key => !currentKeys.has(key));
            if (!keys.length || keys.some(key => usedKeys.has(key))) continue;
            const artistKey = VA_NAME.test(normalizeText(work.artist || '')) ? '' : normalizeArtistName(work.artist || '');
            const album = (albums || []).find(entry => !usedAlbums.has(entry) && titleKeys(entry.name).some(key => keys.includes(key))
                && (artistKey ? (entry.artists || []).some(name => normalizeArtistName(name) === artistKey) : entry.main));
            if (!album) continue;
            usedAlbums.add(album);
            for (const key of [...keys, ...titleKeys(album.name)]) usedKeys.add(key);
            matched.push(album.name);
        }
        return matched;
    }

    function bandcampLabelRoot(release, labelName) {
        try {
            const root = new URL(release.uri).origin;
            const account = root.replace(/^https:\/\//, '').replace(/\.bandcamp\.com$/i, '');
            return BANDCAMP_ROOT.test(root) && normalizeForMatch(account) === normalizeForMatch(labelName) ? root : '';
        } catch (error) { return ''; }
    }

    // The label's own catalog, from the selected release's source: Discogs
    // label releases, MusicBrainz label releases, or the label's Bandcamp account.
    async function labelCatalog(release, labelName) {
        const key = name => normalizeArtistName(cleanDiscogsName(name || ''));
        const label = (release?.labels || []).find(entry => key(typeof entry === 'string' ? entry : entry?.name) === key(labelName));
        const source = release?.source || 'discogs';
        const id = source === 'discogs' ? label?.id : source === 'musicbrainz' ? label?.mbid : source === 'bandcamp' ? bandcampLabelRoot(release, labelName) : '';
        if (!id) return [];
        const cache = state.labelCatalogs ||= new Map();
        const cacheKey = `${source}:${id}`;
        if (cache.has(cacheKey)) return cache.get(cacheKey);
        let list = [];
        if (source === 'discogs' && state.discogs.token) {
            const data = await discogsRequest(`/labels/${encodeURIComponent(id)}/releases?per_page=100&page=1`);
            list = (data?.releases || []).map(entry => ({ title: normalizeText(entry.title), artist: cleanDiscogsName(entry.artist || '') }));
        } else if (source === 'musicbrainz') {
            const data = await mbRequest(`release?label=${encodeURIComponent(id)}&limit=100&inc=artist-credits`);
            list = (data?.releases || []).map(entry => ({ title: normalizeText(entry.title), artist: mbCredit(entry['artist-credit']).map(part => part.name + part.joinphrase).join('') }));
        } else if (source === 'bandcamp') {
            list = (await bandcampWorksAt(id)).map(work => ({ title: work.title, artist: '' }));
        }
        cache.set(cacheKey, list);
        return list;
    }

    // The label suggestion shows only once that proof is in (checked once per
    // release and label; "重新检查" asks again). Until then, and without it, no button.
    function verifiedCircleArtist(current) {
        const circle = creditedCircleArtist(current);
        if (!circle) return null;
        const release = selectedDiscogsRelease();
        const key = `${circleNames().join('|')}#${release?.id || ''}#${circle.id}`;
        const proof = state.circleProof ||= { key: '', status: 'idle', matches: [] };
        if (proof.key !== key) {
            Object.assign(proof, { key, status: 'checking', matches: [] });
            (async () => {
                const catalog = await labelCatalog(release, circle.label);
                const albums = catalog.length ? await neteaseAlbums(circle.id) : [];
                return circleCatalogMatches(catalog, albums, new Set(titleKeys(discogsAlbumContext().album)));
            })().then(matches => {
                if (proof.key !== key) return;
                Object.assign(proof, { status: matches.length >= 2 ? 'ok' : 'no', matches });
                try { renderPreSubmitCheck(); } catch (error) { /* ignore */ }
            }, error => {
                if (proof.key !== key) return;
                Object.assign(proof, { status: 'failed', matches: [] });
                log('Circle', 'Label catalog check failed', error);
            });
        }
        return proof.status === 'ok' ? { ...circle, proof: proof.matches } : null;
    }

    function useCircleArtist(value) {
        const form = findAlbumFormInstance();
        let current = [];
        try { current = form?.getFieldsValue()?.artistIds || []; } catch (error) { current = []; }
        const circle = verifiedCircleArtist(current);
        if (pageArtistId() !== VA_ARTIST_ID || !circle || String(circle.id) !== String(value)) {
            renderPreSubmitCheck();
            return showToast('厂牌艺人建议已失效，请重新核对当前资料版本', 'info');
        }
        const kept = current.filter(item => !isVaValue(item));
        const has = kept.some(item => { try { return Number(JSON.parse(item.value).artistId) === circle.id; } catch { return false; } });
        if (!has) kept.push({ value: JSON.stringify({ artistId: circle.id, artistName: circle.name }), label: circle.name });
        form.setFieldsValue({ artistIds: kept });
        state.placeholderHandled = true;
        state.canonicalArtistNames.set(circle.id, circle.name);
        showToast(`专辑艺人已换成“${circle.name}”${current.some(isVaValue) ? '，并删掉了占位的 Various Artists' : ''}`, 'success');
        setTimeout(() => { try { renderPreSubmitCheck(); } catch (error) { /* ignore */ } }, 300);
    }

    async function checkNeteaseExisting({ force = false } = {}) {
        const e = state.neteaseExisting ||= { key: '', status: 'idle', results: [], steps: [], runId: 0, refCount: 0, error: '' };
        const ref = existingReference();
        const key = existingKey(ref);
        if (!key || (!force && e.key === key && ['checking', 'done'].includes(e.status))) return e;
        const runId = ++e.runId;
        const contentKey = existingContentKey(ref);
        Object.assign(e, { key, contentKey, status: 'checking', results: [], namesakes: 0, steps: [], skipped: '', refCount: ref.tracks.length, error: '' });
        const current = () => {
            if (runId !== e.runId) return false;
            if (contentKey === existingContentKey(existingReference())) return true;
            if (e.status === 'checking') e.status = 'idle';
            return false;
        };
        const render = () => { if (!current()) return; try { renderDiscogsPanel(); } catch (error) { /* ignore */ } };
        render();
        try {
            const { ctx, tracks } = ref;
            const title = cleanAlbumTitle(ctx.album);
            const artist = VA_NAME.test(normalizeText(ctx.artist)) ? '' : normalizeText(ctx.artist);
            const pool = new Map();
            const add = (album, via, fallbackArtist = '') => {
                if (!album?.id) return;
                const id = String(album.id);
                const entry = pool.get(id) || {
                    id, name: normalizeText(album.name), size: Number(album.size) || 0, date: neteaseDay(album.publishTime), via: new Set(),
                    artist: normalizeText(album.artist?.name || (album.artists || []).map(item => item?.name || item).filter(Boolean)[0] || fallbackArtist)
                };
                entry.via.add(via);
                entry.titleScore = Math.max(entry.titleScore || 0, albumCloseness(entry.name, ctx));
                pool.set(id, entry);
            };
            const found = () => [...pool.values()].some(entry => entry.titleScore > 0);
            const searchAlbums = async text => {
                const data = await neteaseGet(`/api/search/get?s=${encodeURIComponent(text)}&type=10&limit=20&offset=0`);
                for (const album of data?.result?.albums || []) add(album, '专辑搜索');
            };
            // 1. The album name (then with the artist when nothing fits).
            if (ctx.album) {
                await searchAlbums(title.bare || ctx.album);
                if (!current()) return e;
                e.steps.push('搜专辑名');
            }
            if (!current()) return e;
            const later = async (label, run) => {
                if (!current() || e.skipped) return;
                try { await run(); } catch (error) { if (current()) e.skipped = `${label}时网易云提示${/频繁/.test(error.message || '') ? '操作频繁' : '出错'}，后面的步骤没查`; }
            };
            if (!found() && artist && ctx.album) await later('搜“艺人 + 专辑名”', async () => { await searchAlbums(`${artist} ${title.bare || ctx.album}`); if (current()) e.steps.push('搜“艺人 + 专辑名”'); });
            // Doujin albums are often filed under the circle's / label's page.
            const circles = await resolveCircleArtists({ recheck: force }).catch(() => []);
            if (!current()) return e;
            e.circleIds = circles.map(item => item.id);
            if (!found() && ctx.album && circles.length) await later('搜“厂牌 + 专辑名”', async () => { await searchAlbums(`${circles[0].name} ${title.bare || ctx.album}`); if (current()) e.steps.push('搜“厂牌 + 专辑名”'); });
            if (!current()) return e;
            // 2. The album artist's NetEase page (a chosen artist that is not
            //    the Various Artists placeholder), and the circle's page.
            const circleIds = new Set(e.circleIds);
            const artistIds = [...new Set([
                ...(state.artistCheck.items || []).filter(item => item.roles?.has('album') && item.chosenId).map(item => Number(item.chosenId)),
                Number(pageArtistId()),
                ...circleIds
            ].filter(id => id > 0 && id !== VA_ARTIST_ID))].slice(0, 3);
            for (const artistId of artistIds) {
                const label = circleIds.has(artistId) ? '翻厂牌页' : '翻艺人页';
                await later(label, async () => {
                    const albums = await neteaseAlbums(artistId);
                    for (const album of albums) if (albumCloseness(album.name, ctx) > 0) add(album, circleIds.has(artistId) ? '厂牌页' : '艺人页');
                    if (current()) e.steps.push(`${label}（${artistId}）`);
                });
                if (!current()) return e;
            }
            // 3. One or two distinctive track titles, when nothing fits yet.
            if (!found() && tracks.length) {
                const generic = /^(?:intro|outro|interlude|instrumental|inst\.?|off vocal|bonus track|track ?\d+)$/i;
                // Without an album name this is the only step: try three.
                const picks = [...new Map(tracks.map(track => [normalizeText(track.title), track])).values()]
                    .filter(track => normalizeForMatch(track.title).length >= 4 && !generic.test(normalizeText(track.title)))
                    .sort((a, b) => normalizeText(b.title).length - normalizeText(a.title).length).slice(0, ctx.album ? 2 : 3);
                await later('搜曲名', async () => {
                    for (const track of picks) {
                        const text = normalizeText(track.title);
                        const data = await neteaseGet(`/api/search/get?s=${encodeURIComponent(text)}&type=1&limit=20&offset=0`);
                        const wanted = new Set(titleMatchKeys(track));
                        for (const song of data?.result?.songs || []) {
                            if (wanted.has(normalizeForMatch(song.name))) add(song.album, '曲名搜索', (song.artists || [])[0]?.name || '');
                        }
                    }
                    if (current() && picks.length) e.steps.push(`搜曲名（${picks.length} 首）`);
                });
                if (!current()) return e;
            }
            // Read the tracks of the most likely candidates and compare.
            const shortlist = [...pool.values()].filter(entry => entry.titleScore > 0 || entry.via.has('曲名搜索'))
                .sort((a, b) => b.titleScore - a.titleScore || b.via.size - a.via.size).slice(0, 4);
            for (const entry of shortlist) {
                if (!tracks.length) break;
                const songs = e.skipped ? null : await neteaseAlbumSongs(entry.id).catch(() => null);
                if (!current()) return e;
                if (!songs) continue;
                entry.size = songs.length || entry.size;
                if (songs.albumArtist) entry.artist = songs.albumArtist;
                entry.match = compareExistingTracks(tracks, songs);
            }
            for (const entry of shortlist) entry.kind = existingKind(entry, ref);
            // Same-name albums with other tracks are only counted.
            e.namesakes = shortlist.filter(entry => entry.kind === 'namesake').length;
            e.results = shortlist.filter(entry => entry.kind && entry.kind !== 'namesake')
                .sort((a, b) => EXISTING_RANK[a.kind] - EXISTING_RANK[b.kind] || (b.match?.best || 0) - (a.match?.best || 0)).slice(0, 4);
            e.status = 'done';
        } catch (error) {
            if (!current()) return e;
            e.status = 'error';
            e.error = error.message || String(error);
        }
        render();
        return e;
    }

    function existingMarkup() {
        const e = state.neteaseExisting;
        const fresh = existingFreshness(e);
        if (!fresh || e.status === 'idle' || (fresh === 'stale' && e.status !== 'done')) return '';
        const has = kind => e.results.some(item => item.kind === kind);
        const tone = e.status === 'checking' ? '' : e.status === 'error' || fresh === 'stale' ? 'warn' : has('same') ? 'bad' : has('version') || has('maybe') ? 'warn' : 'ok';
        const head = e.status === 'checking' ? '<span class="ua-spinner"></span>正在查网易云上是否已有这张…'
            : fresh === 'stale' ? '专辑名或曲目改过了，下面是改之前的查重结果，请重新检查'
            : e.status === 'error' ? `查网易云时出错：${escapeArtistHtml(e.error)}`
            : has('same') ? '网易云上很可能已经有这张专辑'
            : has('version') || has('maybe') ? '网易云上有相近的专辑，可能是不同版本'
            : '网易云上没有找到这张';
        const rows = e.results.map(item => `<a class="ua-exist" data-kind="${item.kind}" href="https://music.163.com/#/album?id=${encodeURIComponent(item.id)}" target="_blank" rel="noopener noreferrer"><b>${EXISTING_LABELS[item.kind]}</b><span class="ua-exist-name">《${escapeArtistHtml(item.name)}》</span><span class="ua-exist-meta">${escapeArtistHtml([item.artist, item.size ? `${item.size} 首` : '', item.date, item.match && e.refCount ? `曲目对上 ${item.match.best}/${e.refCount}` : '', `来自${[...item.via].join('、')}`].filter(Boolean).join(' · '))}</span></a>`).join('');
        const notes = e.status === 'done' ? [
            fresh === 'version' ? '查完后换过资料版本或专辑艺人，结果仍然适用；重新检查会连新的厂牌、艺人页一起找' : '',
            e.namesakes ? `另有 ${e.namesakes} 张同名专辑，曲目对不上` : '',
            e.steps.length ? `查了：${e.steps.join(' → ')}` : '',
            e.skipped,
            '只是提醒，不同版本可以照常上传'
        ].filter(Boolean).join('。') : '';
        const steps = notes ? `<div class="ua-exist-steps">${escapeArtistHtml(notes)}。</div>` : '';
        return `<div class="ua-exist-box" data-state="${tone}"><div class="ua-exist-head"><span>${head}</span>${e.status === 'checking' ? '' : '<button class="ua-src-tool" type="button" data-action="existing-recheck" title="重新查网易云">↻ 重新检查</button>'}</div>${rows}${steps}</div>`;
    }

    // Up to 500 songs, 100 a page. A page that fails after the first keeps
    // what was read for this check, marked partial so it is not cached as the
    // whole list: the next check reads it again.
    async function readArtistSongPages(getPage) {
        const songs = [];
        try {
            for (let offset = 0; offset < 500; offset += 100) {
                const page = await getPage(offset);
                const list = page?.songs;
                if ((page?.code != null && Number(page.code) !== 200) || !Array.isArray(list)
                    || list.some(song => !normalizeText(song?.name)) || (page.more && !list.length)) {
                    throw new Error('网易云艺人曲目返回不完整');
                }
                songs.push(...list.map(song => normalizeText(song.name)));
                if (!page.more) break;
                if (offset === 400) songs.sampled = true;
            }
        } catch (error) {
            if (!songs.length) throw error;
            songs.partial = true;
        }
        return songs;
    }

    async function neteaseSongs(artistId) {
        return cached(state.artistCheck.cache.neteaseSongs, artistId, async () => {
            const songs = await readArtistSongPages(offset => neteaseGet(`/api/v1/artist/songs?id=${artistId}&offset=${offset}&limit=100&order=time`));
            if (songs.length) return songs;
            // Older endpoint: the 50 most popular songs.
            const detail = await neteaseGet(`/api/v1/artist/${artistId}`);
            const hot = (detail?.hotSongs || []).map(song => normalizeText(song.name));
            hot.sampled = true;
            return hot;
        });
    }

    // A year gap is only pointed out when both sides are compilations or guest
    // spots (where a common title can sit on two unrelated releases); the
    // artist's own album on either side, or a title that names a version, is
    // taken as a reissue. Either way the match still counts in full.
    // The works came from the first of several same-name Bandcamp pages, so
    // they only prove "that Bandcamp page = this NetEase page". Look for a tie
    // between that NetEase page and this album: another album of theirs with
    // the same label/circle, or with one of this album's other artists.
    // This album's own track by this artist (same distinctive title) already
    // on the NetEase page: that page is tied to this album, not just to a
    // same-name catalogue. Generic titles ("Intro", "Untitled") never count.
    async function albumTrackTie(item, candidate) {
        if (!candidate?.id) return '';
        const ctx = discogsAlbumContext();
        const own = new Set([item.name, ...(item.aliases || [])].map(normalizeArtistName).filter(Boolean));
        const credited = ctx.tracks.filter(track => (track.artists || []).some(name => own.has(normalizeArtistName(name))));
        const tracks = credited.length ? credited : own.has(normalizeArtistName(ctx.artist || '')) ? ctx.tracks : [];
        const keys = new Map(tracks.map(track => [distinctiveTrackKey(track.title), track.title]).filter(([key]) => key));
        if (!keys.size) return '';
        const songs = await neteaseSongs(candidate.id).catch(() => []);
        const hit = songs.find(song => keys.has(songMatchKey(song)));
        if (!hit) return '';
        // The song itself is a matching track, like any other.
        addTrackEvidence(candidate, [hit], key => (keys.has(key) ? key : ''));
        return `网易云 ${candidate.id} 上已经有这张专辑里的《${keys.get(songMatchKey(hit))}》`;
    }

    function albumTieOnNetease(item, albums) {
        const ctx = discogsAlbumContext();
        const release = selectedDiscogsRelease();
        const own = new Set([item.name, ...item.aliases].map(normalizeArtistName));
        const key = value => normalizeForMatch(value || '');
        // The artist's own name is no tie: self-released albums carry it as the label.
        const ownKeys = new Set([item.name, ...item.aliases].map(key));
        const labels = new Set([ctx.label, ...(release?.labels || []).map(label => cleanDiscogsName(label.name)), VA_NAME.test(normalizeText(ctx.artist)) ? '' : ctx.artist]
            .map(key).filter(value => value.length >= 3 && !ownKeys.has(value)));
        const others = new Map();
        for (const other of state.artistCheck.items) {
            if (other === item) continue;
            for (const name of [other.name, ...other.aliases]) {
                const normalized = normalizeArtistName(name);
                if (normalized && !own.has(normalized) && key(name).length >= 3 && !VA_NAME.test(name)) others.set(normalized, name);
            }
        }
        const current = new Set(titleKeys(ctx.album));
        for (const album of albums || []) {
            if (titleKeys(album.name).some(value => current.has(value))) continue;
            if (album.company && labels.has(key(album.company))) return `网易云页面上的《${album.name}》也是 ${album.company} 发行的`;
            for (const name of album.artists || []) {
                const normalized = normalizeArtistName(name);
                if (own.has(normalized)) continue;
                if (labels.has(key(name))) return `网易云页面上的《${album.name}》署名里有 ${name}`;
                if (ownKeys.has(key(name))) continue;
                if (others.has(normalized)) return `网易云页面上的《${album.name}》里也有这张专辑的 ${others.get(normalized)}`;
            }
        }
        return '';
    }

    const VERSION_MARK = /remaster|re-?issue|re-?release|deluxe|anniversary|edition|expanded|re-?recorded|redux|復刻|复刻|重制|重製|周年|再発|再發|リマスター|新装|新裝/i;

    function overlapYearFits(work, album) {
        if (!work.year || !album.year) return true;
        if (Math.abs(Number(work.year) - Number(album.year)) <= 1) return true;
        if (work.main || album.main) return true;
        return VERSION_MARK.test(album.name) || VERSION_MARK.test(work.title);
    }

    // A missing middle name can explain a candidate, not prove a person.
    function shortArtistNameMatch(a, b) {
        const tokens = value => normalizeText(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/);
        const [short, long] = [tokens(a), tokens(b)].sort((x, y) => x.length - y.length);
        const person = /^[a-z][a-z'’\-]+$/;
        const group = /^(?:and|band|choir|ensemble|friends|group|orchestra|quartet|quintet|trio)$/;
        return short.length === 2 && long.length === 3 && long.every(word => person.test(word) && !group.test(word))
            && short[0].length >= 3 && short[1].length >= 3 && short[0] === long[0] && short[1] === long[2];
    }

    function nameMatchKind(candidate, item) {
        const names = [item.name, ...item.aliases].map(normalizeArtistName);
        if (names.includes(normalizeArtistName(candidate.name))) return 'exact';
        const others = [candidate.trans, ...(candidate.alias || [])].map(normalizeArtistName).filter(Boolean);
        if (others.some(other => names.includes(other))) return 'alias';
        const trusted = new Set([item.mb?.name, ...(item.mb?.verifiedAliases || []), item.fullNameVia].map(normalizeArtistName).filter(Boolean));
        if ([normalizeArtistName(candidate.name), ...others].some(name => trusted.has(name))) return 'alias';
        if ([item.name, ...item.aliases].some(name => shortArtistNameMatch(name, candidate.name))) return 'short';
        const compact = names.map(normalizeForMatch);
        const candidateKey = normalizeForMatch(candidate.name);
        if (candidateKey && compact.some(name => name && (candidateKey.includes(name) || name.includes(candidateKey)))) return 'partial';
        return '';
    }

    function scoreArtistCandidates(item) {
        for (const candidate of item.candidates || []) {
            const kind = nameMatchKind(candidate, item);
            let score = kind === 'exact' ? 30 : kind === 'alias' ? 25 : kind === 'short' ? 16 : kind === 'partial' ? 8 : 0;
            score += Math.min(5, candidate.albumOverlap?.length || 0) * 12;
            score += Math.min(5, candidate.albumOverlapWeak?.length || 0) * 4;
            score += Math.min(5, candidate.trackOverlap?.length || 0) * 6;
            candidate.nameMatch = kind;
            candidate.score = score;
        }
        // A same-title compilation/guest spot years apart counts as half.
        const evidence = candidate => (candidate?.albumOverlap?.length || 0) + (candidate?.trackOverlap?.length || 0) + 0.5 * (candidate?.albumOverlapWeak?.length || 0);
        item.candidates.sort((a, b) => b.score - a.score || evidence(b) - evidence(a) || (b.albumSize || 0) - (a.albumSize || 0));
        const [top, second] = item.candidates;
        // A partial name ("A & B" for "A") is never auto-bound: it may be a
        // collaboration page. One unique exact/alias name match is "medium".
        const fullName = candidate => candidate?.nameMatch === 'exact' || candidate?.nameMatch === 'alias';
        const uniqueFullName = fullName(top) && item.candidates.filter(fullName).length === 1;
        const uniqueShortName = top?.nameMatch === 'short' && item.candidates.filter(candidate => fullName(candidate) || candidate.nameMatch === 'short').length === 1;
        const checkedNoOverlap = top?.trackEvidenceChecked && top.albumCount > 0 && evidence(top) === 0;
        // Two same-name pages that both hold this artist's works: NetEase has
        // duplicate pages; the user decides which one to bind.
        const rivalPage = item.candidates.slice(1).find(candidate => fullName(candidate) && evidence(candidate) >= 2);
        item.duplicatePages = Boolean(top && fullName(top) && evidence(top) >= 2 && rivalPage);
        if (!top) item.confidence = 'none';
        else if (fullName(top) && evidence(top) >= 2 && evidence(top) > evidence(second) && !item.duplicatePages) item.confidence = 'high';
        else if (top.nameMatch && (evidence(top) >= 1 || (!checkedNoOverlap && (uniqueFullName || uniqueShortName)))) item.confidence = 'medium';
        // Found by the search under another name (an alias NetEase doesn't
        // list) yet holding this artist's works: worth a look, never automatic.
        else if (evidence(top) >= 2) item.confidence = 'medium';
        else item.confidence = 'low';
        // The works came from the first of several same-name Bandcamp pages:
        // they may be a namesake's, so the match needs your eye.
        // The same for one unconfirmed namesake on the VocaDB family, Deezer or Apple Music.
        if (item.worksUnconfirmed && (item.worksUnconfirmed === 'name' || /Bandcamp|VocaDB|TouhouDB|UtaiteDB|Deezer|Apple Music/.test(item.worksSource || '')) && item.confidence === 'high') item.confidence = 'medium';
        // The tie to this album was found on one NetEase page: it vouches for that page only.
        if (item.tieId && top?.id !== item.tieId && item.confidence === 'high') item.confidence = 'medium';
        // An automatic pick lasts only while the evidence still makes it one.
        // Your own picks and the artist library's are never undone here.
        if (item.autoChosen && item.chosenId && (item.confidence !== 'high' || item.chosenId !== top?.id)) {
            item.chosenId = null;
            item.chosenName = '';
            item.autoChosen = false;
        }
        if (item.confidence === 'high' && !item.chosenId) {
            item.chosenId = top.id;
            item.chosenName = top.name;
            item.autoChosen = true;
        }
    }

    // MusicBrainz links a credited artist to their pages elsewhere (Discogs,
    // Bandcamp, VGMdb…). Used only when MusicBrainz credits this artist on this
    // very album (the selected MusicBrainz release, or one the lookup found);
    // many artists have no MusicBrainz entry or no links, so it only adds.
    function mbCreditFor(item) {
        if (item.mbid) return item.mbid;
        if (item.sharedCreditName) return '';
        const ctx = discogsAlbumContext();
        const names = new Set([item.name, ...(item.aliases || [])].map(normalizeArtistName));
        const group = computeMergeGroup();
        if (!group) return '';
        const selectedTracks = discogsTracks(group.primary);
        const refs = selectedTracks.length ? selectedTracks : tagOrderTracks(ctx.tracks);
        const key = track => normalizeForMatch(track?.title);
        const isAlbum = item.roles?.has('album');
        const trackIds = item.roles?.has('track') ? item.tracks || [] : [];
        const ids = new Set();
        const collect = credits => {
            for (const artist of credits || []) if (artist.mbid && [artist.name, artist.anv].some(name => names.has(normalizeArtistName(name)))) ids.add(artist.mbid);
        };
        for (const { release } of group.members) {
            if (release.source !== 'musicbrainz') continue;
            const remote = discogsTracks(release);
            // A group is a useful shortlist, but equal counts alone cannot bind a person's identity.
            const hits = (track, index) => key(track) && !genericTrackTitle(key(track))
                && remote.filter(r => key(r) === key(track)).length === 1
                && refs.filter(r => key(r) === key(track)).length === 1
                && (!track.duration || !remote[index]?.duration || Math.abs(track.duration - remote[index].duration) <= 5);
            if (release !== group.primary && !refs.some((track, index) => key(track) === key(remote[index]) && hits(track, index))) continue;
            if (isAlbum) collect(release.artists);
            for (const i of trackIds) {
                const j = remote.findIndex(track => key(track) === key(refs[i]));
                if (j >= 0 && hits(refs[i], j)) collect(remote[j].artistRefs);
            }
        }
        return ids.size === 1 ? [...ids][0] : '';
    }

    async function mbArtistLinks(mbid) {
        return cached(state.artistCheck.cache.mbArtist, mbid, async () => {
            const data = await mbRequest(`artist/${encodeURIComponent(mbid)}?inc=url-rels+aliases`);
            const urls = (data?.relations || []).map(rel => rel.url?.resource).filter(Boolean);
            return {
                mbid, name: normalizeText(data?.name || ''),
                discogs: [...new Set(urls.map(url => url.match(/discogs\.com\/(?:[a-z]{2}\/)?artist\/(\d+)/i)?.[1]).filter(Boolean))],
                bandcamp: [...new Set(urls.map(url => url.match(/^https?:\/\/([a-z0-9-]+)\.bandcamp\.com/i)?.[1]).filter(Boolean).map(sub => `https://${sub.toLowerCase()}.bandcamp.com`))],
                verifiedAliases: [...new Set((data?.aliases || []).filter(alias => !/search hint/i.test(alias.type || '')).map(alias => normalizeText(alias.name)).filter(Boolean))],
                aliases: [...new Set([data?.name, ...(data?.aliases || []).map(alias => alias.name)].map(normalizeText).filter(Boolean))]
            };
        });
    }

    // Every recording MusicBrainz credits to the artist, guest spots included
    // (one request): titles for the track comparison.
    async function mbArtistRecordings(mbid) {
        return cached(state.artistCheck.cache.mbRecordings, mbid, async () => {
            const data = await mbRequest(`recording?artist=${encodeURIComponent(mbid)}&limit=100`);
            return [...new Set((data?.recordings || []).map(recording => normalizeText(recording.title)).filter(Boolean))];
        });
    }

    async function mbArtistWorks(mbid) {
        return cached(state.artistCheck.cache.mbWorks, mbid, async () => {
            const data = await mbRequest(`release-group?artist=${encodeURIComponent(mbid)}&limit=100`);
            return (data?.['release-groups'] || []).map(group => ({
                uid: `mb:${group.id}`, title: normalizeText(group.title), year: Number(String(group['first-release-date'] || '').slice(0, 4)) || '', main: true, source: 'MusicBrainz'
            }));
        });
    }

    // The sources the artist check can take works from, as set up now.
    function artistWorkSourcesText() {
        const bridge = crossFetchAvailable();
        return [state.discogs.token ? 'Discogs' : '', state.discogs.bandcamp && bridge ? 'Bandcamp' : '', state.discogs.musicbrainz !== false ? 'MusicBrainz' : '',
            state.discogs.vocadb !== false && bridge ? 'VocaDB 系' : '', state.discogs.deezer !== false && bridge ? 'Deezer' : '', state.discogs.apple !== false ? 'Apple Music' : ''].filter(Boolean).join('、') || '已开启的资料来源';
    }

    // Works from the VocaDB family, Deezer and Apple Music, for an artist the
    // other sources do not know. A source counts with exactly one artist of
    // that exact name, or with the one (of up to three) whose works include
    // this album; the first case is marked unconfirmed.
    async function moreArtistWorks(item, isCancelled = () => false) {
        const albumKeys = new Set(titleKeys(discogsAlbumContext().album));
        const hasThisAlbum = works => works.some(work => titleKeys(work.title).some(key => albumKeys.has(key)));
        const target = normalizeArtistName(item.name);
        const pick = async (label, people, worksOf) => {
            const same = people.filter(person => (person.names || [person.name]).some(name => normalizeArtistName(name) === target)).slice(0, 3);
            const lists = [];
            for (const person of same) {
                if (isCancelled()) return null;
                const works = await worksOf(person).catch(() => []);
                if (works.length) lists.push(works.map(work => ({ ...work, source: label })));
            }
            const withAlbum = lists.filter(hasThisAlbum);
            // A streaming page (Apple Music, Deezer) that holds this album vouches
            // for that album only: streaming services file namesakes on one page.
            // The VocaDB family is curated per person.
            if (withAlbum.length === 1) return { source: label, works: withAlbum[0], unconfirmed: state.discogs.strictNames && /Apple Music|Deezer/.test(label) ? 'page' : false };
            if (same.length === 1 && lists.length === 1) return { source: label, works: lists[0], unconfirmed: true };
            return null;
        };
        const year = text => Number(String(text || '').slice(0, 4)) || '';
        const attempts = [];
        if (state.discogs.vocadb !== false && crossFetchAvailable()) {
            const chosenSite = selectedDiscogsRelease()?.vocadb?.site;
            const sites = Object.keys(VOCA_SITES).sort((a, b) => Number(b === chosenSite) - Number(a === chosenSite));
            for (const site of sites) attempts.push(async () => {
                const found = await vocaRequest(site, `/artists?query=${encodeURIComponent(item.name)}&maxResults=10&nameMatchMode=Exact&lang=Default&fields=Names`);
                const people = (found?.items || []).map(entry => ({ id: entry.id, name: entry.name, names: [entry.name, ...(entry.names || []).map(name => name.value)] }));
                return pick(VOCA_SITES[site].name, people, async person => {
                    const data = await vocaRequest(site, `/albums?artistId[]=${person.id}&maxResults=100&lang=Default`);
                    return (data?.items || []).map(album => ({ uid: `vd:${site}:${album.id}`, title: normalizeText(album.name || album.defaultName), year: album.releaseDate?.year || '', main: true }));
                });
            });
        }
        if (state.discogs.deezer !== false && crossFetchAvailable()) attempts.push(async () => {
            const found = await deezerRequest(`/search/artist?q=${encodeURIComponent(item.name)}&limit=10`);
            const people = (found?.data || []).map(entry => ({ id: entry.id, name: entry.name }));
            return pick('Deezer', people, async person => {
                const data = await deezerRequest(`/artist/${person.id}/albums?limit=100`);
                return (data?.data || []).map(album => ({ uid: `dz:${album.id}`, title: normalizeText(album.title), year: year(album.release_date), main: true }));
            });
        });
        if (state.discogs.apple !== false) attempts.push(async () => {
            const store = appleStores(discogsAlbumContext())[0] || 'us';
            const found = await appleRequest(`https://itunes.apple.com/search?term=${encodeURIComponent(item.name)}&entity=musicArtist&country=${store}&limit=10`);
            const people = (found?.results || []).map(entry => ({ id: entry.artistId, name: entry.artistName }));
            return pick('Apple Music', people, async person => {
                const data = await appleRequest(`https://itunes.apple.com/lookup?id=${person.id}&entity=album&limit=200&country=${store}`);
                return (data?.results || []).filter(entry => entry.wrapperType === 'collection').map(album => ({ uid: `am:${album.collectionId}`, title: normalizeText(album.collectionName), year: year(album.releaseDate), main: true }));
            });
        });
        for (const attempt of attempts) {
            if (isCancelled()) return null;
            const result = await attempt().catch(error => { log('Artist', `Extra works failed for ${item.name}`, error); return null; });
            if (result?.works.length) return result;
        }
        return null;
    }

    // A short credit ("Josep Galiana") and the one NetEase page that fits it
    // is the full form ("Josep Lluís Galiana", a missing middle name): the
    // NetEase search found it, nothing else fits, so it is the page to check.
    function uniqueFullFormCandidate(item) {
        const fitting = (item.candidates || []).filter(candidate => ['exact', 'alias', 'short'].includes(candidate.nameMatch));
        return fitting.length === 1 && fitting[0].nameMatch === 'short' ? fitting[0] : null;
    }

    // Works under that full name, for a short credit that found none: Discogs
    // (same rules as any name: one artist of that name, or the one several
    // share whose works hold this album or label), then Bandcamp (exactly one
    // band page of that name).
    async function fullNameWorks(item, fullName, isCancelled = () => false) {
        const discogsId = state.discogs.token ? await discogsArtistIdByName(fullName, item).catch(() => null) : null;
        if (discogsId && !isCancelled()) {
            const works = await discogsWorks(discogsId, { more: false }).catch(() => []);
            if (works.length) return { source: 'Discogs', works, discogsId };
        }
        if (state.discogs.bandcamp && crossFetchAvailable() && !isCancelled()) {
            const bands = await bandcampSearch(fullName, 'b').catch(() => []);
            const same = bands.filter(entry => !entry.isLabel && normalizeArtistName(entry.name) === normalizeArtistName(fullName) && BANDCAMP_ROOT.test(entry.root || ''));
            if (same.length === 1) {
                const works = (await bandcampWorksAt(same[0].root).catch(() => [])).map(work => ({ ...work, source: 'Bandcamp' }));
                if (works.length) return { source: 'Bandcamp', works };
            }
        }
        return null;
    }

    async function resolveArtistItem(item, isCancelled) {
        item.status = 'running';
        try {
            item.mb = null;
            const mbid = state.discogs.musicbrainz !== false ? mbCreditFor(item) : '';
            if (mbid) item.mb = await mbArtistLinks(mbid).catch(() => null);
            const found = await neteaseCandidates(item.name);
            item.artistSearchPartial = Boolean(found.partial);
            item.libraryCoveragePartial = false;
            item.note = found.partial ? '网易云艺人搜索没有结果，综合搜索又被限流了。稍后可以用下方的“换个名字搜索”再试。' : '';
            const candidates = found.map(candidate => ({ ...candidate }));
            // MusicBrainz aliases in another script ("Kilo" ↔ "キロ") find pages
            // NetEase lists under that name.
            const script = text => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text) ? 'cjk' : 'latin';
            const known = new Set([item.name, ...item.aliases].map(normalizeArtistName));
            const mbSearch = [item.mb?.name, ...(item.mb?.verifiedAliases || [])].filter(Boolean);
            const mbAliases = [...new Set([...mbSearch, ...(item.mb?.aliases || [])])]
                .filter(alias => !known.has(normalizeArtistName(alias)) && (mbSearch.includes(alias) || script(alias) !== script(item.name))).slice(0, 2);
            for (const alias of [...item.aliases, ...mbAliases]) {
                for (const extra of await neteaseCandidates(alias).catch(() => [])) if (!candidates.some(candidate => candidate.id === extra.id)) candidates.push({ ...extra });
            }
            // The artist library's page is weighed even when the search misses it.
            const lib = item.library || null;
            if (lib && !candidates.some(candidate => candidate.id === lib.id)) candidates.push({ id: lib.id, name: lib.name, avatar: '', trans: '', alias: [], albumSize: null });
            const searchOrder = candidates.slice();
            item.candidates = candidates;
            scoreArtistCandidates(item);
            if (isCancelled()) return;
            item.worksSource = '';
            item.discogsAmbiguous = 0;
            item.discogsPicked = 0;
            item.discogsFailed = false;
            item.bandcampAmbiguous = 0;
            item.worksUnconfirmed = false;
            item.identityVia = '';
            item.bandcampVia = '';
            item.bandcampRoot = '';
            item.bandcampAlternatives = [];
            item.fullNameVia = '';
            item.discogsNameOnly = false;
            item.tieId = 0;
            // A Discogs page an earlier run found (by name, by the full name, or
            // through MusicBrainz) is looked up again: kept as it was, a recheck
            // would skip the name-only test. Pages from the release's own credits stay.
            if (item.discogsIdDerived) { item.discogsId = null; item.discogsIdDerived = false; }
            // A common name has many same-name pages and NetEase lists them in no
            // useful order (new, nearly empty pages often come first): compare
            // the albums of every same-name page, a couple of near names
            // ("thanatos." for "Thanatos"), and the first few results whatever
            // their name (the search also matches aliases: "八木美知依" for
            // "Michiyo Yagi"; their aliases arrive with the album list).
            // NetEase and Discogs have separate rate limits, so the album lists
            // load while the works are being read: the first few right away, the
            // rest once there are works to compare with.
            const fullName = candidate => candidate.nameMatch === 'exact' || candidate.nameMatch === 'alias';
            const sameName = item.candidates.filter(fullName);
            const nearName = item.candidates.filter(candidate => candidate.nameMatch && !fullName(candidate));
            const wanted = [...new Set([...(lib ? [lib] : []), ...searchOrder.slice(0, 4), ...sameName.slice(0, 16), ...nearName.slice(0, Math.max(2, 4 - sameName.length))].map(entry => entry.id))];
            const albumLoads = new Map();
            const getAlbums = id => neteaseAlbums(id).catch(() => Object.assign([], { partial: true }));
            const loadAlbums = ids => { for (const id of ids) if (!albumLoads.has(id)) albumLoads.set(id, getAlbums(id)); };
            loadAlbums(searchOrder.slice(0, 4).map(entry => entry.id));
            let works = [];
            // MusicBrainz credits this artist on this album and links one Discogs page.
            if (!item.discogsId && item.mb?.discogs.length === 1) { item.discogsId = item.mb.discogs[0]; item.identityVia = 'MusicBrainz'; item.discogsIdDerived = true; }
            // No NetEase page to compare with: the works would prove nothing.
            const discogsId = !item.candidates.length ? null : item.discogsId || await discogsArtistIdByName(item.name, item).catch(() => null);
            if (discogsId) {
                if (!item.discogsId) item.discogsIdDerived = true;
                item.discogsId = discogsId;
                works = await discogsWorks(discogsId, { more: false }).catch(() => []);
                if (works.length) { item.worksSource = 'Discogs'; loadAlbums(wanted); }
                if (works.length && item.discogsNameOnly && !item.identityVia) item.worksUnconfirmed = 'name';
            }
            if (!works.length && item.discogsAmbiguous) item.note = `Discogs 上有 ${item.discogsAmbiguous} 位同名的“${item.name}”，标题和厂牌都没能对上其中哪一位，所以没用 Discogs 的作品对照。`;
            if (!works.length && item.discogsFailed) item.note = `Discogs 上有好几位同名的“${item.name}”，作品没读出来，分不出是哪位。可以稍后重新核对。`;
            const canBandcamp = state.discogs.bandcamp && crossFetchAvailable();
            // Discogs knows nothing about this artist: try their Bandcamp page.
            if (!works.length && canBandcamp && item.candidates.length) {
                works = await bandcampArtistWorks(item).catch(error => { log('Bandcamp', `Artist works failed for ${item.name}`, error); return []; });
                if (works.length) item.worksSource = 'Bandcamp';
            }
            if (isCancelled()) return;
            // MusicBrainz credits this artist on this very album, so its works
            // are the right person's; same-name Bandcamp pages without this album
            // may be namesakes ("yuno"): use MusicBrainz instead.
            if (works.length && item.worksUnconfirmed && item.worksSource === 'Bandcamp' && item.mb && item.candidates.length) {
                const confirmed = await mbArtistWorks(item.mb.mbid).catch(() => []);
                if (confirmed.length) {
                    works = confirmed;
                    item.worksSource = 'MusicBrainz';
                    item.worksUnconfirmed = 0;
                    item.bandcampAlternatives = [];
                }
            }
            if (isCancelled()) return;
            // Neither Discogs nor Bandcamp has works, but MusicBrainz knows this artist.
            if (!works.length && item.mb && item.candidates.length && !isCancelled()) {
                works = await mbArtistWorks(item.mb.mbid).catch(() => []);
                if (works.length) item.worksSource = 'MusicBrainz';
            }
            // Still nothing: the VocaDB family (doujin / Vocaloid), Deezer, Apple Music.
            if (!works.length && item.candidates.length && !isCancelled()) {
                const extra = await moreArtistWorks(item, isCancelled).catch(() => null);
                if (extra?.works.length) {
                    works = extra.works;
                    item.worksSource = extra.source;
                    if (extra.unconfirmed) item.worksUnconfirmed = extra.unconfirmed === 'page' ? 'page' : true;
                }
            }
            if (isCancelled()) return;
            // Nothing under the short credit, and the NetEase search found
            // exactly one page under its full form: read the works under the
            // full name. They count like any works: two albums on that page
            // make it "高", with the usual same-name guards.
            if (!works.length && !isCancelled()) {
                const full = uniqueFullFormCandidate(item);
                const found = full ? await fullNameWorks(item, full.name, isCancelled).catch(() => null) : null;
                if (found?.works.length) {
                    works = found.works;
                    item.worksSource = found.source;
                    item.fullNameVia = full.name;
                    if (found.discogsId) { item.discogsId = found.discogsId; item.discogsIdDerived = true; }
                    // Found by the full name alone: it must touch this album too.
                    const albumKeys = new Set(titleKeys(discogsAlbumContext().album));
                    if (state.discogs.strictNames && (found.source === 'Discogs' ? item.discogsNameOnly : !works.some(work => titleKeys(work.title).some(key => albumKeys.has(key))))) item.worksUnconfirmed = 'name';
                }
            }
            if (isCancelled()) return;
            if (works.length) loadAlbums(wanted);
            const currentAlbum = new Set(titleKeys(discogsAlbumContext().album));
            const toCheck = (works.length ? wanted : searchOrder.slice(0, 4).map(entry => entry.id))
                .map(id => item.candidates.find(candidate => candidate.id === id)).filter(Boolean);
            const albumsOf = new Map();
            item.libraryCoveragePartial = item.candidates.some(candidate => fullName(candidate) && !toCheck.includes(candidate));
            for (const candidate of toCheck) {
                if (isCancelled()) return;
                const albums = await (albumLoads.get(candidate.id) || getAlbums(candidate.id));
                if (albums.partial && (fullName(candidate) || candidate.id === lib?.id)) item.libraryCoveragePartial = true;
                albumsOf.set(candidate.id, albums);
                if (albums.meta) {
                    candidate.trans ||= albums.meta.trans;
                    candidate.alias = [...new Set([...(candidate.alias || []), ...albums.meta.alias])];
                    candidate.albumSize ??= albums.meta.albumSize;
                }
                candidate.albumCount = albums.length;
                candidate.hasCurrentAlbum = albums.some(album => titleKeys(album.name).some(key => currentAlbum.has(key)));
            }
            const sourceOfWork = work => work.source || (item.worksSource.includes('Discogs') ? 'Discogs' : item.worksSource) || 'Discogs';
            // Work titles may have edition suffixes and equivalent written forms. Use
            // one group per work on each side, then match the groups one to one.
            const titleGroups = (records, title) => {
                const groupByKey = new Map();
                const groups = new Set();
                for (const record of records) {
                    const keys = titleKeys(title(record)).filter(key => !currentAlbum.has(key));
                    if (!keys.length) continue;
                    const existing = [...new Set(keys.map(key => groupByKey.get(key)).filter(Boolean))];
                    const group = existing.shift() || { keys: new Set(), records: [] };
                    groups.add(group);
                    for (const other of existing) {
                        for (const key of other.keys) { group.keys.add(key); groupByKey.set(key, group); }
                        group.records.push(...other.records);
                        groups.delete(other);
                    }
                    for (const key of keys) { group.keys.add(key); groupByKey.set(key, group); }
                    group.records.push(record);
                }
                return { groups, groupByKey };
            };
            const groupedWorks = new WeakMap();
            const overlapWith = (candidate, list) => {
                if (!groupedWorks.has(list)) groupedWorks.set(list, titleGroups(list, work => work.title).groupByKey);
                const workByKey = groupedWorks.get(list);
                const { groups: albumGroups } = titleGroups(albumsOf.get(candidate.id) || [], album => album.name);
                const assigned = new Map();
                const assign = (album, seen) => {
                    for (const work of album.matches) {
                        if (seen.has(work)) continue;
                        seen.add(work);
                        if (!assigned.has(work) || assign(assigned.get(work), seen)) {
                            assigned.set(work, album);
                            return true;
                        }
                    }
                    return false;
                };
                for (const group of albumGroups) {
                    group.matches = [...new Set([...group.keys].map(key => workByKey.get(key)).filter(Boolean))];
                    assign(group, new Set());
                }
                const strong = [];
                const gap = [];
                for (const [work, group] of assigned) {
                    const album = group.records.find(album => work.records.some(entry => overlapYearFits(entry, album))) || group.records[0];
                    strong.push(album.name);
                    if (!work.records.some(entry => overlapYearFits(entry, album))) {
                        gap.push(`${album.name}（网易云 ${album.year} · ${sourceOfWork(work.records[0])} ${work.records.map(entry => entry.year).filter(Boolean)[0] || '?'}）`);
                    }
                }
                return { strong, gap };
            };
            const compare = () => {
                for (const candidate of toCheck) {
                    const result = overlapWith(candidate, works);
                    candidate.albumOverlap = result.strong;
                    candidate.albumYearGap = result.gap;
                    candidate.albumOverlapWeak = [];
                }
                scoreArtistCandidates(item);
            };
            compare();
            const bestEvidence = () => Math.max(0, ...toCheck.map(candidate => (candidate.albumOverlap?.length || 0) + 0.5 * (candidate.albumOverlapWeak?.length || 0)));
            // Only the newest 100 Discogs entries so far: read further back only
            // when they prove little (the matching albums are often older).
            if (item.worksSource === 'Discogs' && bestEvidence() < 2 && !isCancelled()) {
                const first = await discogsWorksPage(String(item.discogsId), 1).catch(() => null);
                if (first?.pages > 1) {
                    works = await discogsWorks(item.discogsId).catch(() => works);
                    compare();
                }
            }
            // Artists known from compilations: Discogs names their track on each
            // one, and those names are among the songs of the right NetEase page.
            // One song list per same-name page, no extra Discogs requests.
            if (item.worksSource.includes('Discogs') && bestEvidence() < 2 && !isCancelled()) {
                const trackNames = discogsTrackInfoKeys(works);
                if (trackNames.length) {
                    const named = toCheck.filter(candidate => candidate.nameMatch === 'exact' || candidate.nameMatch === 'alias').slice(0, 4);
                    for (const candidate of named) {
                        if (isCancelled()) return;
                        const songs = await neteaseSongs(candidate.id).catch(() => []);
                        candidate.songCount = songs.length;
                        // A few appearance titles are no full check: "nothing in
                        // common" (and the drop to 低) waits for the track comparison,
                        // which reads the works' whole track lists.
                        addTrackEvidence(candidate, songs, key => trackNames.find(entry => (entry.prefix ? key.startsWith(entry.key) : key === entry.key))?.key || '');
                    }
                    scoreArtistCandidates(item);
                }
            }
            // We picked one of several same-name Discogs artists and their works
            // prove little: before this change Bandcamp was asked in that case,
            // so ask it too and compare both.
            if ((item.discogsPicked || item.identityVia) && bestEvidence() < 2 && canBandcamp && !isCancelled()) {
                const extra = await bandcampArtistWorks(item).catch(() => []);
                if (extra.length) {
                    works = [...works, ...extra.map(work => ({ ...work, source: 'Bandcamp' }))];
                    item.worksSource = 'Discogs + Bandcamp';
                    compare();
                }
            }
            item.workCount = works.length;
            item.tie = '';
            item.tieId = 0;
            const bandcampPages = item.worksUnconfirmed && item.worksSource.includes('Bandcamp') ? [{ root: item.bandcampRoot, works: item.worksSource === 'Bandcamp' ? works : works.filter(work => work.source === 'Bandcamp') }] : [];
            if (bandcampPages.length && item.bandcampAlternatives.length && !isCancelled()) {
                // Several same-name Bandcamp pages and none has this album: compare
                // each (up to three), and keep for every NetEase page the Bandcamp
                // page that matches it best.
                for (const root of item.bandcampAlternatives) {
                    const list = await bandcampWorksAt(root).catch(() => []);
                    if (list.length) bandcampPages.push({ root, works: list.map(work => ({ ...work, source: 'Bandcamp' })) });
                }
                if (bandcampPages.length > 1) {
                    for (const candidate of toCheck) {
                        const best = bandcampPages.map(page => ({ page, ...overlapWith(candidate, page.works) })).sort((a, b) => b.strong.length - a.strong.length)[0];
                        if (best.strong.length > (candidate.albumOverlap?.length || 0)) { candidate.albumOverlap = best.strong; candidate.albumYearGap = best.gap; }
                        candidate.via = best.strong.length ? best.page.root : '';
                    }
                    scoreArtistCandidates(item);
                }
            }
            if (bandcampPages.length && toCheck.some(candidate => candidate.albumOverlap?.length >= 2)) {
                // Which of the matching NetEase pages also has a tie to this album
                // (same label/circle, one of this album's other artists, or this
                // album's own track already on that page)?
                const tied = [];
                for (const candidate of toCheck.filter(candidate => candidate.albumOverlap?.length >= 2)) {
                    if (isCancelled()) break;
                    const tie = albumTieOnNetease(item, albumsOf.get(candidate.id)) || await albumTrackTie(item, candidate);
                    if (tie) tied.push({ candidate, tie });
                }
                const host = root => root ? root.replace(/^https:\/\//, '') : '';
                if (tied.length === 1) {
                    const [{ candidate, tie }] = tied;
                    item.tie = tie;
                    item.tieId = candidate.id;
                    // Matches that came from another (namesake's) Bandcamp page are
                    // shown but no longer count against the confirmed one.
                    for (const other of toCheck) {
                        if (other === candidate || !other.albumOverlap?.length || (other.via || item.bandcampRoot) === (candidate.via || item.bandcampRoot)) continue;
                        other.namesakeOverlap = other.albumOverlap;
                        other.albumOverlap = [];
                    }
                    item.note = [item.note, `Bandcamp 上${item.worksUnconfirmed > 1 ? `有 ${item.worksUnconfirmed} 个同名艺人页` : '只找到一个同名艺人页，作品里没有这张专辑'}。${host(candidate.via || item.bandcampRoot)} 的作品对上了网易云 ${candidate.id}，而且${tie}，所以认定是同一位。`].filter(Boolean).join(' ');
                    item.worksUnconfirmed = 0;
                    scoreArtistCandidates(item);
                } else {
                    item.note = [item.note, `Bandcamp ${item.worksUnconfirmed > 1 ? `有 ${item.worksUnconfirmed} 个同名艺人页，作品里都没有这张专辑` : '上只找到一个同名艺人页，作品里没有这张专辑'}${bandcampPages.length > 1 ? `（比了 ${bandcampPages.length} 个，候选旁注明了对上的页面）` : ''}。${tied.length > 1 ? '好几个网易云页面都和这张专辑有关联' : '网易云页面上也没有同厂牌、同艺人的作品'}，没法确认，请自己选。`].filter(Boolean).join(' ');
                }
            }
            if (item.worksUnconfirmed === 'page' || item.worksUnconfirmed === 'name') {
                scoreArtistCandidates(item);
                const top = item.candidates[0];
                // Same label or another artist of this album needs two matching
                // works; this album's own track already on that page needs one.
                const tie = (top?.albumOverlap?.length >= 2 ? albumTieOnNetease(item, albumsOf.get(top.id)) : '')
                    || (top?.albumOverlap?.length && !isCancelled() ? await albumTrackTie(item, top) : '');
                const kind = item.worksUnconfirmed;
                const who = item.fullNameVia ? `按全名查到的 ${item.worksSource}“${item.fullNameVia}”` : `${item.worksSource} 上唯一同名的“${item.name}”`;
                if (tie) {
                    item.tie = tie;
                    item.tieId = top.id;
                    item.worksUnconfirmed = 0;
                    item.note = [item.note, kind === 'page'
                        ? `作品来自 ${item.worksSource} 上的同名艺人页，网易云 ${top.id} 上的作品对得上，而且${tie}，所以认定是同一位。`
                        : `${who}作品里没有这张专辑，但网易云 ${top.id} 上的作品对得上，而且${tie}，所以认定是同一位。`].filter(Boolean).join(' ');
                } else if (top?.albumOverlap?.length >= 2) {
                    item.note = [item.note, kind === 'page'
                        ? `作品来自 ${item.worksSource} 上的同名艺人页。那一页有这张专辑，但流媒体常把同名的人放在同一页，页上其他作品不能证明是同一位，请自己核对。`
                        : `${who}和网易云 ${top.id} 对得上（${top.albumOverlap.length} 张），但他的作品里没有这张专辑，也没有同厂牌的，没法确认就是本专辑署名的这位，请自己核对。`].filter(Boolean).join(' ');
                }
            }
            scoreArtistCandidates(item);
            item.hasNamesakes = item.candidates.filter(candidate => candidate.nameMatch === 'exact').length >= 2;
            const kept = item.candidates.slice(0, 6);
            const libCandidate = lib && item.candidates.find(candidate => candidate.id === lib.id);
            if (libCandidate && !kept.includes(libCandidate)) kept.push(libCandidate);
            settleLibraryChoice(item);
            item.candidates = kept;
            learnFromLibraryCheck(item);
            item.status = 'done';
        } catch (error) {
            item.status = 'error';
            item.note = error.message || String(error);
        }
    }

    async function runArtistCheck({ keys = null } = {}) {
        if (!state.artistCheck.items.length || !keys) collectArtistItems();
        const token = ++state.artistCheck.runId;
        const targets = state.artistCheck.items.filter(item => (keys ? keys.includes(item.key) : item.status !== 'done'));
        state.artistCheck.running = true;
        for (let index = 0; index < targets.length; index++) {
            if (token !== state.artistCheck.runId) return;
            state.artistCheck.progress = { done: index, total: targets.length, label: targets[index].name };
            renderArtistCheck();
            await resolveArtistItem(targets[index], () => token !== state.artistCheck.runId);
        }
        // "中" with a Discogs page or a MusicBrainz credit: compare tracks right away (it often makes
        // the match certain; you no longer need to press 比对曲目).
        // Those whose best candidate already has some evidence first (one more
        // proof makes them certain); at most six, to spare the quotas.
        const lead = item => (item.candidates?.[0]?.albumOverlap?.length || 0) + (item.candidates?.[0]?.trackOverlap?.length || 0);
        const toCompare = state.discogs.autoCompareTracks === false ? [] : autoCompareTargets(targets)
            .sort((a, b) => lead(b) - lead(a)).slice(0, 6);
        for (let index = 0; index < toCompare.length; index++) {
            if (token !== state.artistCheck.runId) return;
            state.artistCheck.progress = { done: index, total: toCompare.length, label: `${toCompare[index].name} 的曲目` };
            renderArtistCheck();
            const before = toCompare[index].confidence;
            await compareArtistTracks(toCompare[index].key, { auto: true, isCancelled: () => token !== state.artistCheck.runId });
            if (before !== toCompare[index].confidence) noteActivity(`比对曲目后，${toCompare[index].name} 的可信度从中变为${{ high: '高', low: '低', none: '未找到' }[toCompare[index].confidence] || toCompare[index].confidence}`);
        }
        state.artistCheck.progress = null;
        state.artistCheck.running = false;
        renderArtistCheck();
    }

    // Titles too common to tell artists apart ("Intro", "Track 1", "Home").
    const GENERIC_TRACK_TITLE = /^(?:intro(?:duction)?|outro|interlude|untitled|instrumental|inst\.?|off ?vocal|karaoke|bonus(?: track)?|prologue|epilogue|opening|ending|reprise|skit|demo|remix|edit|live|track ?\d+|\d+|序曲|间奏|間奏|尾声|伴奏)$/i;
    function distinctiveTrackKey(title) {
        const bare = normalizeText(title).replace(/\s*[([（【][^)\]）】]*[)\]）】]\s*/g, ' ').trim();
        if (!bare || GENERIC_TRACK_TITLE.test(bare)) return '';
        const key = normalizeForMatch(title);
        const cjk = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(key);
        return (cjk ? key.length >= 2 : key.length >= 5) ? key : '';
    }

    // NetEase song names sometimes keep the file extension ("X.flac").
    function songMatchKey(name) {
        return normalizeForMatch(String(name || '').replace(/\.(?:mp3|flac|wav|m4a|ape)$/i, ''));
    }

    // Track names Discogs gives for the artist's appearances. Long ones are cut
    // ("The Sky Was A Purple V..."): those match by their beginning.
    function discogsTrackInfoKeys(works) {
        const out = new Map();
        for (const work of works || []) {
            if (!work.track) continue;
            const cut = /(?:\.\.\.|…)$/.test(work.track);
            const text = work.track.replace(/(?:\.\.\.|…)$/, '').trim();
            const key = cut ? normalizeForMatch(text) : distinctiveTrackKey(text);
            if (key && (!cut || key.length >= 8) && !out.has(key)) out.set(key, { key, prefix: cut, title: work.track });
        }
        return [...out.values()];
    }

    // NetEase may list one song twice ("X" and "X.flac"), and a cut Discogs
    // title can match several songs: each reference work, and each song,
    // counts once. The matched NetEase titles are kept for display.
    function addTrackEvidence(candidate, songs, referenceOf) {
        const refs = new Set(candidate.trackRefs || []);
        const seen = new Set(candidate.trackSongKeys || []);
        const shown = [...(candidate.trackOverlap || [])];
        for (const song of songs) {
            const songKey = songMatchKey(song);
            const ref = songKey ? referenceOf(songKey) : '';
            if (!ref || refs.has(ref) || seen.has(songKey)) continue;
            refs.add(ref);
            seen.add(songKey);
            shown.push(song);
        }
        candidate.trackRefs = [...refs];
        candidate.trackSongKeys = [...seen];
        candidate.trackOverlap = shown;
    }

    function trackTitleHit(songKey, list) {
        return Boolean(songKey) && list.some(entry => (entry.prefix ? songKey.startsWith(entry.key) : songKey === entry.key));
    }

    // Slower evidence: compare track titles of the artist's Discogs releases
    // with each candidate's NetEase songs. auto: run after the check for a
    // "medium" artist (fewer releases and candidates, to spare the quota).
    // Who gets the automatic track comparison after a check: "中", and a "低"
    // whose best candidate is the full form of a short credit (a missing
    // middle name): one more proof may settle it either way. Both need a
    // source identity (a Discogs page or a MusicBrainz credit) to compare with.
    function autoCompareTargets(items) {
        return items.filter(item => item.status === 'done' && (item.confidence === 'medium' || (item.confidence === 'low' && item.candidates?.[0]?.nameMatch === 'short'))
            && (item.discogsId || item.mb?.mbid) && !item.trackCompared && !item.newName && item.candidates?.length);
    }

    // Track titles from this album say nothing about a NetEase page: the album
    // is being uploaded now. "No song in common" counts only when there were
    // other titles to look for.
    function currentAlbumTrackKeys() {
        try { return new Set(discogsAlbumContext().tracks.map(track => distinctiveTrackKey(track.title)).filter(Boolean)); } catch (error) { return new Set(); }
    }

    function referenceTitleCount(keys, cutNames = []) {
        const own = currentAlbumTrackKeys();
        return [...keys].filter(key => key && !own.has(key)).length + cutNames.filter(entry => !own.has(entry.key)).length;
    }

    async function compareArtistTracks(key, { auto = false, isCancelled = () => false } = {}) {
        const item = state.artistCheck.items.find(entry => entry.key === key);
        if (!item?.candidates?.length) return;
        item.trackProgress = { done: 0, total: 1 };
        renderArtistCheck();
        try {
            const discogsId = item.discogsId || (state.discogs.token ? await discogsArtistIdByName(item.name).catch(() => null) : null);
            const works = discogsId ? await discogsWorks(discogsId, { more: !auto }) : [];
            const picks = [...works.filter(work => /main/i.test(work.role)), ...works.filter(work => !/main/i.test(work.role))].slice(0, auto ? 5 : 8);
            const titles = new Map();
            // Titles from whole track lists (Discogs releases, MusicBrainz
            // recordings). Only these make "nothing in common" a finding: the few
            // appearance titles a Discogs list names are no check on their own.
            const fullTitles = new Set();
            const named = item.candidates.filter(candidate => candidate.nameMatch === 'exact' || candidate.nameMatch === 'alias');
            const candidates = auto ? (named.length ? named : item.candidates).slice(0, 3) : item.candidates.slice(0, 6);
            const total = picks.length + candidates.length;
            let done = 0;
            for (const work of picks) {
                if (isCancelled()) break;
                const release = await loadDiscogsRelease(work.id).catch(() => null);
                done++;
                item.trackProgress = { done, total };
                renderArtistCheck();
                if (!release) continue;
                const byArtist = (release.artists || []).some(artist => String(artist.id) === String(discogsId));
                for (const track of discogsTracks(release)) {
                    if (byArtist || track.artistRefs.some(artist => String(artist.id) === String(discogsId))) {
                        const k = distinctiveTrackKey(track.title);
                        if (k && !titles.has(k)) titles.set(k, track.title);
                        if (k) fullTitles.add(k);
                    }
                }
            }
            const cutNames = [];
            for (const entry of discogsTrackInfoKeys(works)) {
                if (entry.prefix) cutNames.push(entry);
                else if (!titles.has(entry.key)) titles.set(entry.key, entry.title);
            }
            // MusicBrainz credits this artist on this album: its recordings too.
            if (item.mb?.mbid && !isCancelled()) {
                for (const title of await mbArtistRecordings(item.mb.mbid).catch(() => [])) {
                    const k = distinctiveTrackKey(title);
                    if (k && !titles.has(k)) titles.set(k, title);
                    if (k) fullTitles.add(k);
                }
            }
            for (const candidate of candidates) {
                if (isCancelled() || (auto && !titles.size && !cutNames.length)) break;
                const songs = await neteaseSongs(candidate.id).catch(() => []);
                done++;
                item.trackProgress = { done, total };
                candidate.songCount = songs.length;
                if (songs.length && !songs.partial && !songs.sampled && referenceTitleCount(fullTitles)) candidate.trackEvidenceChecked = true;
                else delete candidate.trackEvidenceChecked;
                addTrackEvidence(candidate, songs, key => (titles.has(key) ? key : cutNames.find(entry => key.startsWith(entry.key))?.key || ''));
                renderArtistCheck();
            }
            item.trackCompared = true;
            scoreArtistCandidates(item);
        } catch (error) {
            item.note = error.message || String(error);
        }
        item.trackProgress = null;
        renderArtistCheck();
    }

    function chooseArtistCandidate(key, id) {
        const item = state.artistCheck.items.find(entry => entry.key === key);
        if (!item) return;
        item.autoChosen = false;
        item.manualChosen = item.chosenId !== Number(id);
        if (item.chosenId === Number(id)) { item.chosenId = null; item.chosenName = ''; }
        else {
            item.newName = '';
            const candidate = item.candidates?.find(entry => entry.id === Number(id));
            item.chosenId = Number(id);
            item.chosenName = candidate?.name || item.chosenName;
        }
        renderArtistCheck();
    }

    // Same as NetEase's own "无匹配结果，点击直接添加": the artist is submitted
    // by name and created during review. Clicking again undoes it.
    function toggleNewArtist(key, name) {
        const item = state.artistCheck.items.find(entry => entry.key === key);
        if (!item) return;
        const text = normalizeText(name) || item.name;
        if (item.newName && (!normalizeText(name) || item.newName === text)) item.newName = '';
        else {
            item.newName = text;
            item.chosenId = null;
            item.chosenName = '';
            item.autoChosen = false;
        }
        renderArtistCheck();
    }

    async function manualArtistSearch(key, name) {
        const item = state.artistCheck.items.find(entry => entry.key === key);
        const text = normalizeText(name);
        if (!item || !text) return;
        item.aliases.add(text);
        item.status = 'pending';
        await runArtistCheck({ keys: [key] });
    }

    function chosenArtist(item) {
        if (item.newName) return { artistName: item.newName, artistId: null };
        if (!item.chosenId) return null;
        const official = canonicalArtistName(item.chosenId) || item.chosenName || item.candidates?.find(candidate => candidate.id === item.chosenId)?.name;
        return official ? { artistId: item.chosenId, artistName: official } : null;
    }

    function applyArtistsToAlbum() {
        const form = findAlbumFormInstance();
        if (!form) return showToast('没有找到网易云专辑表单，请刷新页面后再试', 'error');
        const chosen = state.artistCheck.items.filter(item => item.roles.has('album')).map(chosenArtist).filter(Boolean);
        if (!chosen.length) return showToast('还没有为专辑艺人选择网易云艺人', 'error');
        let current = [];
        try { current = form.getFieldsValue()?.artistIds || []; } catch (error) { /* ignore */ }
        const dropPlaceholder = pageArtistId() === VA_ARTIST_ID && current.some(isVaValue) && !chosen.some(artist => Number(artist.artistId) === VA_ARTIST_ID);
        if (dropPlaceholder) current = current.filter(item => !isVaValue(item));
        const existing = new Set(current.map(item => { try { return trackArtistKey(JSON.parse(item.value)); } catch { return ''; } }));
        const additions = chosen.filter(artist => !existing.has(trackArtistKey(artist))).map(artist => ({
            value: artist.artistId === null ? JSON.stringify({ artistName: artist.artistName, artistId: null }) : JSON.stringify({ artistId: artist.artistId, artistName: artist.artistName }),
            label: artist.artistName
        }));
        if (!additions.length && !dropPlaceholder) return showToast('这些艺人已经在专辑艺人中', 'info');
        form.setFieldsValue({ artistIds: [...current, ...additions] });
        state.placeholderHandled = true;
        for (const artist of chosen) if (artist.artistId !== null) state.canonicalArtistNames.set(artist.artistId, artist.artistName);
        showToast(`已加入专辑艺人：${additions.map(item => item.label).join('、') || '（已有）'}${dropPlaceholder ? '，并删掉了占位的 Various Artists' : ''}`, 'success');
    }

    // Writes per-track artists straight into the track table (same mechanism
    // as the automatic track artist fill), so VA albums need no edit dialogs.
    function applyArtistsToTracks(components = getJaComponents()) {
        const ctx = discogsAlbumContext(components);
        if (state.artistCheck.basisKey && state.artistCheck.basisKey !== artistBasisKey(ctx)) collectArtistItems(components);
        // A track with two artists gets two separate artist entries. If one of
        // them is still undecided the track is left alone, not half-filled.
        // A track without its own artist credit (most single-artist releases on
        // Discogs / Bandcamp, or a file without an artist tag) belongs to the
        // album artists; a "(feat. B)" guest is added on top of them.
        const release = state.artistCheck.basis === 'discogs' ? selectedDiscogsRelease() : null;
        const remoteTracks = release ? discogsTracks(release) : null;
        // The artist list numbers tracks as the release does. Each local file
        // is first matched to its release track, so a missing or extra track no
        // longer shifts the rest; a file without a counterpart is left alone.
        if (state.artistCheck.basis === 'discogs' && !release) return showToast('列出艺人时用的资料版本不在了，请在“艺人”里点“重新列出”', 'error', 5000);
        const map = remoteTracks ? alignReleaseTracks(remoteTracks, ctx.tracks) : null;
        const releaseIndexOf = new Map();
        if (map) map.pairs.forEach((localIndex, index) => { if (localIndex >= 0 && !map.weak.has(index)) releaseIndexOf.set(localIndex, index); });
        const albumItems = state.artistCheck.items.filter(item => item.roles.has('album'));
        const pending = [];
        const unpaired = [];
        const perTrack = ctx.tracks.map((track, localIndex) => {
            const index = map ? releaseIndexOf.get(localIndex) : localIndex;
            if (index === undefined) { unpaired.push(localIndex); return null; }
            let onTrack = state.artistCheck.items.filter(item => map ? item.tracks.includes(index) : item.fileKeys?.has(track.key));
            const ownCredit = remoteTracks ? (remoteTracks[index]?.artistRefs?.length || 0) > 0 : onTrack.length > 0;
            if (!ownCredit) onTrack = [...new Set([...albumItems, ...onTrack])];
            const artists = onTrack.map(chosenArtist);
            if (!onTrack.length || artists.some(artist => !artist)) {
                pending.push({ index: localIndex, names: onTrack.filter(item => !chosenArtist(item)).map(item => item.name) });
                return null;
            }
            return [...new Map(artists.map(artist => [trackArtistKey(artist), artist])).values()];
        });
        const indexByKey = new Map(ctx.tracks.map((track, index) => [track.key, index]));
        const assignments = assignTagsToTracks(components);
        let updated = 0;
        let unresolved = 0;
        for (const component of components) {
            const { dataSource, onChange } = component.memoizedProps || {};
            if (!Array.isArray(dataSource) || typeof onChange !== 'function') continue;
            let changed = false;
            const next = dataSource.map(row => {
                const entry = assignments.get(row);
                const index = entry ? indexByKey.get(entry.key) : undefined;
                if (index === undefined) return row;
                const artists = perTrack[index];
                if (!artists) { unresolved++; return row; }
                if (sameTrackArtists(row.artistRepVos, artists)) return row;
                entry.artistHandled = true;
                changed = true;
                updated++;
                return { ...row, artistRepVos: artists };
            });
            if (changed) onChange(next);
        }
        // Name the tracks and the artists that still need a choice.
        const names = [...new Set(pending.flatMap(entry => entry.names))];
        const numbers = pending.map(entry => entry.index + 1);
        const which = numbers.length ? `第 ${numbers.length > 6 ? `${numbers.slice(0, 5).join('、')}… 等 ${numbers.length}` : numbers.join('、')} 首` : '';
        const why = names.length ? `${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 位` : ''}还没在“艺人”里选定` : '没有可用的艺人';
        const strays = unpaired.length ? `${unpaired.length} 首在${sourceNameOf(release)}里没有可靠对应，没有改` : '';
        const rest = [pending.length ? `${which}没写入：${why}` : '', strays].filter(Boolean).join('；');
        showToast(updated ? `已写入 ${updated} 首曲目的艺人${rest ? `；${rest}` : ''}` : rest || '曲目艺人已经和选定的一致，不用再写', updated ? 'success' : 'info', 6000);
    }

    function saveCheckedArtistsToLibrary() {
        let saved = 0;
        let added = 0;
        for (const item of state.artistCheck.items) {
            const artist = chosenArtist(item);
            if (!artist) continue;
            if (artist.artistId === null) { added++; continue; }
            rememberArtist(artist.artistName, artist.artistId);
            const entry = state.artistPool.artists.find(candidate => candidate.artistId === artist.artistId);
            if (entry) {
                entry.aliases = normalizeArtistAliases([...(entry.aliases || []), item.name, ...item.aliases], entry.artistName);
                entry.normalizedAliases = entry.aliases.map(normalizeArtistName);
                addArtistRefs(entry, itemIdentityRefs(item));
                if (item.hasNamesakes) entry.namesake = true;
                entry.updatedAt = Date.now();
            }
            saved++;
        }
        persistArtistPool();
        const addedNote = added ? `。直接添加的 ${added} 位还没有艺人 ID，审核通过后再存` : '';
        showToast(saved ? `已存入艺人库 ${saved} 位（原来的写法已存为别名）${addedNote}` : added ? `直接添加的 ${added} 位还没有艺人 ID，审核通过后再存` : '还没有选定任何艺人', saved ? 'success' : 'info', addedNote ? 5000 : 3200);
    }

    // kind 'album' adds sites the script cannot query itself (Album of the Year
    // answers scripts with a bot check; VGMdb has no API): you open them.
    function externalSearchLinks(name, kind = 'artist') {
        const q = encodeURIComponent(name);
        const links = kind === 'album' ? [
            ['RYM', `https://rateyourmusic.com/search?searchterm=${q}&searchtype=l`],
            ['Album of the Year', `https://www.albumoftheyear.org/search/?q=${q}`],
            ['VGMdb', `https://vgmdb.net/search?q=${q}`],
            ['MusicBrainz', `https://musicbrainz.org/search?query=${q}&type=release`],
            ['Bandcamp', `https://bandcamp.com/search?q=${q}&item_type=a`],
            ['Discogs', `https://www.discogs.com/search/?q=${q}&type=release`],
            // Rips people uploaded themselves (full albums, tracklists in the description).
            ['YouTube', `https://www.youtube.com/results?search_query=${q}`]
        ] : [
            ['RYM', `https://rateyourmusic.com/search?searchterm=${q}&searchtype=a`],
            ['MusicBrainz', `https://musicbrainz.org/search?query=${q}&type=artist`],
            ['Bandcamp', `https://bandcamp.com/search?q=${q}&item_type=b`],
            ['Discogs', `https://www.discogs.com/search/?q=${q}&type=artist`]
        ];
        return links.map(([label, url]) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`).join(' · ');
    }

    // Rows can be dragged after the artists were listed; the credits follow the
    // files (see applyArtistsToTracks), so the row numbers shown do too.
    function artistTrackIndices(item) {
        if (item.fileKeys?.size) {
            let tracks = [];
            try { tracks = discogsAlbumContext().tracks; } catch (error) { /* no rows yet */ }
            const rows = tracks.map((track, index) => (item.fileKeys.has(track.key) ? index : -1)).filter(index => index >= 0);
            if (rows.length) return rows;
        }
        return [...item.tracks];
    }

    function artistTracksLabel(item) {
        const indices = artistTrackIndices(item);
        if (!indices.length) return '';
        if (indices.length > 1 && indices.length === state.artistCheck.trackCount) return `全部 ${indices.length} 首`;
        const sorted = indices.sort((a, b) => a - b).map(index => index + 1);
        return sorted.length > 6 ? `第 ${sorted.slice(0, 5).join('、')}… 等 ${sorted.length} 首` : `第 ${sorted.join('、')} 首`;
    }

    // ---- Artist-match feedback. Nothing is sent by the script: the user reads
    // the text, then opens a prefilled GitHub issue or copies it to send by hand.
    // UnavailableEternity/ncm-upload-assistant is replaced with "owner/name" when the release is built.
    const FEEDBACK_REPO = 'UnavailableEternity/ncm-upload-assistant';
    const feedbackRepoReady = () => /^[\w.-]+\/[\w.-]+$/.test(FEEDBACK_REPO);

    // ---- Update reminder. At most every 12 hours (an hour after a failed
    // try), one tab asks GitHub for the latest release's version number: a
    // plain request without cookies that carries nothing from the page. A
    // newer version shows one line in the panel until that version is
    // dismissed or installed. Tampermonkey's own update check is separate.
    const UPDATE_KEY = 'upload-assistant.update.v1';
    const UPDATE_INTERVAL = 12 * 3600 * 1000;
    const UPDATE_RETRY = 3600 * 1000;

    function compareVersions(a, b) {
        const parse = value => String(value || '').trim().replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map(part => Number.parseInt(part, 10) || 0);
        const x = parse(a);
        const y = parse(b);
        for (let index = 0; index < 3; index++) {
            if ((x[index] || 0) !== (y[index] || 0)) return (x[index] || 0) > (y[index] || 0) ? 1 : -1;
        }
        return 0;
    }

    function readUpdateState() {
        try {
            const raw = JSON.parse(localStorage.getItem(UPDATE_KEY) || '{}');
            return raw && typeof raw === 'object' ? raw : {};
        } catch (error) { return {}; }
    }

    function writeUpdateState(patch) {
        const next = { ...readUpdateState(), ...patch };
        try { localStorage.setItem(UPDATE_KEY, JSON.stringify(next)); } catch (error) { /* ignore */ }
        return next;
    }

    const updateCheckEnabled = () => !UA_REVIEW_BUILD && state.defaults?.updateCheck !== false && feedbackRepoReady();
    const updateInstallUrl = () => `https://github.com/${FEEDBACK_REPO}/releases/latest/download/Upload-Assistant.user.js`;

    function releaseFromGithub(raw) {
        const version = String(raw?.tag_name || '').trim().replace(/^v/i, '');
        if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) return null;
        const page = String(raw?.html_url || '');
        return { version, url: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\//.test(page) ? page : `https://github.com/${FEEDBACK_REPO}/releases/latest` };
    }

    // force: the "现在检查" button (ignores the interval and the switch).
    async function checkForUpdate({ force = false, fetchImpl = (...args) => fetch(...args), now = Date.now() } = {}) {
        if (UA_REVIEW_BUILD || !feedbackRepoReady() || (!force && !updateCheckEnabled())) return null;
        const saved = readUpdateState();
        const wait = saved.failed ? UPDATE_RETRY : UPDATE_INTERVAL;
        const last = Number(saved.checkedAt) || 0;
        if (!force && last && now - last < wait) return saved;
        // Claimed first, so other tabs that open meanwhile don't ask too.
        writeUpdateState({ checkedAt: now, failed: true });
        try {
            const response = await fetchImpl(`https://api.github.com/repos/${FEEDBACK_REPO}/releases/latest`, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' } });
            // 404: no release published yet, which is not worth asking every hour.
            if (response.status === 404) return writeUpdateState({ checkedAt: now, failed: false, latest: '', url: '' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const release = releaseFromGithub(await response.json());
            if (!release) throw new Error('no version number in the release');
            const next = writeUpdateState({ checkedAt: now, failed: false, latest: release.version, url: release.url });
            renderUpdateNotice();
            return next;
        } catch (error) {
            log('Update', 'Check failed', error);
            if (force) throw error;
            return readUpdateState();
        }
    }

    function pendingUpdate(saved = readUpdateState()) {
        if (UA_REVIEW_BUILD) return null;
        if ((!updateCheckEnabled() && state.manualUpdateVersion !== saved.latest) || !saved.latest || compareVersions(saved.latest, UA_VERSION) <= 0) return null;
        if (saved.dismissed && compareVersions(saved.dismissed, saved.latest) >= 0) return null;
        return { version: saved.latest, url: saved.url || `https://github.com/${FEEDBACK_REPO}/releases/latest` };
    }

    function updateNoticeMarkup() {
        const update = pendingUpdate();
        if (!update) return '';
        return `<div class="ua-update" role="status"><span>有新版本 <b>${escapeArtistHtml(update.version)}</b></span>`
            + `<a href="${escapeArtistHtml(updateInstallUrl())}" target="_blank" rel="noopener" title="打开安装页，在 Tampermonkey 里点“更新”">更新</a>`
            + `<a href="${escapeArtistHtml(update.url)}" target="_blank" rel="noopener" title="在 GitHub 上看这一版改了什么">更新说明</a>`
            + `<button class="ua-icon-btn" type="button" data-action="update-dismiss" title="这个版本不再提醒" aria-label="这个版本不再提醒">✕</button></div>`;
    }

    function renderUpdateNotice() {
        const slot = document.getElementById(RESEARCH_PANEL_ID)?.querySelector('[data-role="update"]');
        if (slot) setHtmlIfChanged(slot, updateNoticeMarkup());
    }

    function dismissUpdate() {
        const saved = readUpdateState();
        state.manualUpdateVersion = '';
        if (saved.latest) writeUpdateState({ dismissed: saved.latest });
        renderUpdateNotice();
    }

    async function checkForUpdateNow(button) {
        if (UA_REVIEW_BUILD) return showToast('本地试用包不检查正式版更新', 'info');
        if (button) { button.disabled = true; button.textContent = '检查中…'; }
        try {
            const saved = await checkForUpdate({ force: true });
            const latest = saved?.latest;
            if (latest && compareVersions(latest, UA_VERSION) > 0) {
                // Asked for by hand: show it again even if it was dismissed.
                state.manualUpdateVersion = latest;
                writeUpdateState({ dismissed: '' });
                renderUpdateNotice();
                showToast(`有新版本 ${latest}，面板顶部可以更新`, 'success', 5000);
            } else {
                state.manualUpdateVersion = '';
                renderUpdateNotice();
                showToast(`已经是最新版本（${UA_VERSION}）`, 'success');
            }
        } catch (error) {
            showToast('没能连上 GitHub，稍后再试', 'error');
        } finally {
            if (button?.isConnected) { button.disabled = false; button.textContent = '现在检查'; }
        }
    }

    function scheduleUpdateCheck() {
        if (UA_REVIEW_BUILD) return;
        renderUpdateNotice();
        if (state.updateCheckScheduled) return;
        state.updateCheckScheduled = true;
        // Another tab may check or dismiss: follow it.
        window.addEventListener('storage', event => { if (event.key === UPDATE_KEY) renderUpdateNotice(); });
        // After the page has settled; nothing else waits on this.
        setTimeout(() => { checkForUpdate().catch(() => {}); }, 8000);
    }
    const CONFIDENCE_TEXT = { high: '高', medium: '中', low: '低', none: '未找到' };

    function artistFeedbackText(item) {
        const release = selectedDiscogsRelease();
        let context = {};
        try { context = discogsAlbumContext() || {}; } catch (error) { context = {}; }
        const albumName = normalizeText(document.getElementById('albumName')?.value) || normalizeText(context.album) || '（未填）';
        const candidates = (item.candidates || []).slice(0, 5).map((candidate, index) => {
            const evidence = [
                candidate.albumOverlap?.length ? `专辑重合 ${candidate.albumOverlap.length}` : '',
                candidate.trackOverlap?.length ? `曲目重合 ${candidate.trackOverlap.length}` : '',
                candidate.nameMatch === 'exact' ? '名称一致' : candidate.nameMatch === 'alias' ? '别名一致' : ''
            ].filter(Boolean).join('，');
            return `   ${index + 1}. ${candidate.name}（https://music.163.com/#/artist?id=${candidate.id}）${evidence ? ` ${evidence}` : ''}`;
        });
        return [
            '### 艺人匹配反馈',
            `- 艺人（标签/资料里的写法）：${item.name}${item.aliases.size ? `（也写作 ${[...item.aliases].join(' / ')}）` : ''}`,
            `- 专辑：${albumName}`,
            release ? `- 资料来源：${sourceNameOf(release)} ${release.uri || ''}`.trim() : '- 资料来源：（没有选中资料）',
            `- 脚本给的可信度：${CONFIDENCE_TEXT[item.confidence] || '—'}${item.worksSource ? `（作品来自 ${item.worksSource}）` : ''}`,
            `- 候选：${candidates.length ? '' : '没有'}`,
            ...candidates,
            '- 正确的网易云歌手页（知道的话请填）：',
            '- 备注：',
            '',
            `<sub>Upload Assistant ${UA_VERSION}</sub>`
        ].join('\n');
    }

    function artistFeedbackUrl(item) {
        const title = `艺人匹配：${item.name}`;
        const body = artistFeedbackText(item);
        return `https://github.com/${FEEDBACK_REPO}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    }

    async function copyFeedbackText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (error) {
            const area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.cssText = 'position:fixed;left:-9999px;top:0';
            document.body.append(area);
            area.select();
            let ok = false;
            try { ok = document.execCommand('copy'); } catch (copyError) { ok = false; }
            area.remove();
            return ok;
        }
    }

    function artistFeedbackMarkup(item) {
        if (item.status !== 'done' || item.newName || item.confidence === 'high') return '';
        const key = escapeArtistHtml(item.key);
        if (state.artistCheck.feedbackKey !== item.key) {
            return `<button class="ua-ac-link" type="button" data-action="artist-feedback" data-key="${key}">候选里都不对？反馈给作者</button>`;
        }
        return `
            <div class="ua-ac-feedback">
                <div class="ua-muted">只会带上下面这些公开信息，你看过后自己发送：</div>
                <pre>${escapeArtistHtml(artistFeedbackText(item))}</pre>
                <div class="ua-flex">
                    ${feedbackRepoReady() ? `<button class="ua-mini" type="button" data-action="artist-feedback-github" data-key="${key}">去 GitHub 提交</button>` : ''}
                    <button class="ua-mini" type="button" data-action="artist-feedback-copy" data-key="${key}">复制</button>
                    <button class="ua-mini" type="button" data-action="artist-feedback-close" data-key="${key}">收起</button>
                </div>
            </div>`;
    }

    function artistItemMarkup(item) {
        const open = state.artistCheck.expanded.has(item.key);
        const chips = { high: ['高', 'ok'], medium: ['中', 'warn'], low: ['低', 'bad'], none: ['未找到', 'bad'] };
        const fromLibrary = item.library && item.library.tier !== 'hint' && item.library.verdict !== 'conflict' && item.chosenId === item.library.id;
        const libraryChip = fromLibrary && (item.library.tier === 'id' || item.library.verdict === 'confirmed') ? ['艺人库', 'ok'] : ['艺人库', ''];
        const [chipText, chipState] = item.newName ? ['直接添加', 'ok'] : item.status === 'running' ? ['核对中', ''] : item.status === 'error' ? ['出错', 'bad']
            : fromLibrary ? libraryChip : chips[item.confidence] || ['待核对', ''];
        const roles = [item.roles.has('album') ? '专辑艺人' : '', artistTracksLabel(item)].filter(Boolean).join(' · ');
        const chosen = chosenArtist(item);
        // Like the "无匹配结果，点击直接添加" row in NetEase's own artist search.
        const canAdd = item.newName || (item.status === 'done' && (!item.candidates?.length || ['medium', 'low', 'none'].includes(item.confidence)));
        const addRow = canAdd ? `
            <button class="ua-ac-new" type="button" data-action="artist-new" data-key="${escapeArtistHtml(item.key)}" data-on="${Boolean(item.newName)}" title="网易云上没有这位艺人时，按名字新建（审核时创建）。下方搜索框里有字时用框里的名字。">${item.newName
                ? `将直接添加为新艺人“${escapeArtistHtml(item.newName)}” · <u>取消</u>`
                : item.confidence === 'medium' && item.candidates?.length ? `都不是？<u>直接添加“${escapeArtistHtml(item.name)}”</u>`
                : `网易云上没有这位艺人？<u>直接添加“${escapeArtistHtml(item.name)}”</u>`}</button>` : '';
        const lowHint = !item.newName && ['low', 'none'].includes(item.confidence) ? `
            <div class="ua-ac-hint" title="查过：${escapeArtistHtml(artistWorkSourcesText())}">资料来源里证据不够，可以到这些网站查：<br>${externalSearchLinks(item.name)}</div>` : '';
        // "中" asks for your check: the same sites, without the warning.
        const mediumHint = !item.newName && item.status === 'done' && item.confidence === 'medium' ? `
            <div class="ua-ac-links">自己核对：${externalSearchLinks(item.name)}</div>` : '';
        // Where the works compared with come from, when a credit led there.
        const viaParts = [item.identityVia ? 'Discogs' : '', item.bandcampVia ? 'Bandcamp' : ''].filter(Boolean);
        const worksVia = item.fullNameVia ? ` · 署名是简写，按网易云候选的全名“${escapeArtistHtml(item.fullNameVia)}”查到`
            : item.mb && viaParts.length ? ` · ${viaParts.join('、')} 页面按本专辑在 MusicBrainz 的署名找到`
            : item.mb && item.worksSource === 'MusicBrainz' ? ' · 按本专辑在 MusicBrainz 的署名找到' : '';
        const candidates = (item.candidates || []).map(candidate => {
            const isChosen = item.chosenId === candidate.id;
            const names = [candidate.trans, ...(candidate.alias || [])].filter(Boolean).slice(0, 3).join(' / ');
            const compared = (item.workCount || 0) > 0;
            const nothing = compared && candidate.albumCount > 0 && !candidate.albumOverlap?.length && !candidate.trackOverlap?.length && !candidate.albumOverlapWeak?.length;
            const evidence = [
                candidate.albumOverlap?.length ? `专辑重合 ${candidate.albumOverlap.length}：${candidate.albumOverlap.slice(0, 4).join('、')}`
                    : nothing ? `页面上找不到这位艺人的作品：${item.worksSource} 的 ${item.workCount} 张作品${candidate.trackEvidenceChecked ? `、页面上的 ${candidate.songCount} 首歌` : ''}都对不上`
                    : candidate.albumCount === 0 ? '网易云上没有专辑' : candidate.albumCount !== undefined ? (compared ? `专辑无重合（网易云 ${candidate.albumCount} 张）` : `网易云 ${candidate.albumCount} 张专辑（没有可比的作品）`) : '',
                candidate.via && item.bandcampAlternatives?.length ? `（作品来自 Bandcamp：${candidate.via.replace(/^https:\/\//, '')}）` : '',
                candidate.namesakeOverlap?.length ? `另一个同名 Bandcamp 页面的作品对上了 ${candidate.namesakeOverlap.length} 张（${candidate.namesakeOverlap.slice(0, 2).join('、')}），应该是同名的另一位` : '',
                candidate.albumYearGap?.length ? `其中 ${candidate.albumYearGap.length} 张两边年份差得远（可能是再版，也可能只是同名）：${candidate.albumYearGap.slice(0, 3).join('、')}` : '',
                candidate.trackOverlap?.length ? `曲目重合 ${candidate.trackOverlap.length}：${candidate.trackOverlap.slice(0, 4).join('、')}` : !nothing && candidate.trackEvidenceChecked ? `曲目无重合（网易云 ${candidate.songCount} 首）` : '',
                candidate.hasCurrentAlbum ? '网易云上已有同名专辑' : ''
            ].filter(Boolean);
            return `
                <div class="ua-ac-cand" data-chosen="${isChosen}">
                    ${candidate.avatar ? `<img src="${escapeArtistHtml(candidate.avatar)}?param=60y60" alt="" referrerpolicy="no-referrer" loading="lazy">` : '<span class="ua-thumb-empty">?</span>'}
                    <div class="ua-candidate-main">
                        <a class="ua-candidate-title" href="https://music.163.com/#/artist?id=${candidate.id}" target="_blank" rel="noopener noreferrer">${escapeArtistHtml(candidate.name)} ↗</a>
                        <span class="ua-candidate-meta">ID ${candidate.id}${names ? ` · ${escapeArtistHtml(names)}` : ''}${candidate.nameMatch === 'exact' ? ' · 名称一致' : item.fullNameVia && normalizeArtistName(candidate.name) === normalizeArtistName(item.fullNameVia) ? ' · 署名省略了中间名（按全名查到作品）' : candidate.nameMatch === 'alias' ? ' · 别名/译名一致' : candidate.nameMatch === 'short' ? ' · 署名可能省略中间名' : ''}</span>
                        ${evidence.map(text => `<span class="ua-ac-evidence" data-tone="${/^(?:专辑重合|曲目重合|网易云上已有同名专辑)/.test(text) ? 'good' : 'neutral'}">${escapeArtistHtml(text)}</span>`).join('')}
                    </div>
                    <button class="ua-mini" type="button" data-action="artist-choose" data-key="${escapeArtistHtml(item.key)}" data-id="${candidate.id}"${isChosen ? ' data-confirm="true"' : ''}>${isChosen ? '已选' : '选择'}</button>
                </div>`;
        }).join('');
        const progress = item.trackProgress ? `<div class="ua-progress"><i style="width:${Math.round((item.trackProgress.done / Math.max(1, item.trackProgress.total)) * 100)}%"></i></div>` : '';
        return `
            <div class="ua-ac-item" data-state="${chipState}">
                <button class="ua-ac-head" type="button" data-action="artist-toggle" data-key="${escapeArtistHtml(item.key)}" aria-expanded="${open}" title="${escapeArtistHtml([item.name, ...item.aliases].join(' / '))}${roles ? ` · ${escapeArtistHtml(roles)}` : ''}">
                    <span class="ua-ac-name">${escapeArtistHtml(item.name)}${item.aliases.size ? ` <span class="ua-muted">(${escapeArtistHtml([...item.aliases].join(' / '))})</span>` : ''}</span>
                    <span class="ua-ac-meta">${chosen ? `→ <b>${escapeArtistHtml(chosen.artistName)}</b>` : escapeArtistHtml(item.roles.has('album') ? '专辑艺人' : artistTracksLabel(item))}</span>
                    <span class="ua-ac-chip" data-state="${chipState}">${chipText}</span>
                </button>
                ${open ? `
                <div class="ua-ac-body">
                    <div class="ua-muted ua-ac-roles">${escapeArtistHtml(roles)}${item.newName ? '' : chosen ? ` · 已选 ${escapeArtistHtml(chosen.artistName)}（ID ${chosen.artistId}）` : ''}${item.worksSource ? ` · 作品来自 ${item.worksSource}（${item.workCount} 张）${worksVia}` : item.status === 'done' ? ` · <span title="查过：${escapeArtistHtml(artistWorkSourcesText())}">没找到作品</span>` : ''}</div>
                    ${item.note ? `<div class="ua-ac-hint">${escapeArtistHtml(item.note)}</div>` : ''}
                    ${libraryNote(item) ? `<div class="ua-ac-hint">${escapeArtistHtml(libraryNote(item))}</div>` : ''}
                    ${item.duplicatePages ? '<div class="ua-ac-hint">好几个同名网易云页面都有这位艺人的作品，可能是重复页，请自己选。</div>' : ''}
                    ${item.candidates ? (candidates || '<div class="ua-empty">网易云上没有找到候选艺人</div>') : (item.library?.tier === 'id' && item.chosenId === item.library.id ? '' : '<div class="ua-muted">开始核对后显示候选</div>')}
                    ${addRow}
                    ${lowHint}${mediumHint}
                    ${artistFeedbackMarkup(item)}
                    ${progress}
                    <div class="ua-flex ua-ac-tools">
                        <button class="ua-mini" type="button" data-action="artist-tracks" data-key="${escapeArtistHtml(item.key)}"${!item.candidates?.length || item.trackProgress ? ' disabled' : ''}>${item.trackCompared ? '重新比对曲目' : '比对曲目'}</button>
                        <form class="ua-flex" data-role="artist-search" data-key="${escapeArtistHtml(item.key)}" style="flex:1">
                            <input class="ua-input" name="name" placeholder="换个名字搜索" style="flex:1;height:26px;font-size:12px">
                        </form>
                    </div>
                </div>` : ''}
            </div>`;
    }

    function renderArtistCheck() {
        const panel = document.getElementById(RESEARCH_PANEL_ID);
        const root = panel?.querySelector('[data-role="artist-results"]');
        if (!root || state.researchTab !== 'artists' || panel.hidden) { renderShell(); return; }
        if (!state.artistCheck.items.length || state.artistCheck.basisKey !== artistBasisKey()) {
            collectArtistItems();
            state.artistCheck.basisKey = artistBasisKey();
        }
        const check = state.artistCheck;
        const release = selectedDiscogsRelease();
        const basisSource = sourceNameOf(release);
        const basis = check.basis === 'discogs' && release ? `来自${activeMergeGroup(release) ? '主版本' : ''} ${basisSource}：${discogsSummaryFromRelease(release).title}（${check.items.length} 位）` : `来自音频标签（${check.items.length} 位）`;
        const pendingCount = check.items.filter(artistNeedsWork).length;
        const shown = check.onlyPending ? check.items.filter(artistNeedsWork) : check.items;
        const progress = check.progress ? `<div class="ua-status-line"><span class="ua-spinner"></span>正在核对 ${escapeArtistHtml(check.progress.label)}（${check.progress.done + 1} / ${check.progress.total}）</div><div class="ua-progress"><i style="width:${Math.round((check.progress.done / Math.max(1, check.progress.total)) * 100)}%"></i></div>` : '';
        const countNote = check.basis === 'discogs' && check.localCount && check.trackCount !== check.localCount ? `<div class="ua-ac-hint">${basisSource} ${check.trackCount} 首、本地 ${check.localCount} 首，“应用到曲目”只写入两边对得上的曲目。</div>` : '';
        const chosenCount = check.items.filter(item => item.chosenId || item.newName).length;
        setHtmlIfChanged(root, `
            ${check.items.length ? `<div class="ua-seg" role="group" aria-label="筛选艺人">
                <button type="button" data-action="artist-filter" data-filter="pending" aria-pressed="${check.onlyPending}">待处理 ${pendingCount}</button>
                <button type="button" data-action="artist-filter" data-filter="all" aria-pressed="${!check.onlyPending}">全部 ${check.items.length}</button>
            </div>` : ''}
            <div class="ua-ac-top">
                <span class="ua-muted">${escapeArtistHtml(basis)} · 已选 ${chosenCount}</span>
                <button class="ua-src-tool" type="button" data-action="artist-reload" title="按当前选中的版本 / 音频标签重新列出艺人">↻ 重新列出</button>
            </div>
            ${progress}${countNote}
            ${check.items.length ? (shown.map(artistItemMarkup).join('') || '<div class="ua-empty">需要处理的艺人都已选定</div>') : '<div class="ua-empty">还没有可核对的艺人。上传带标签的音频，或在“资料”里选定一个版本后再来。</div>'}
        `);
        renderShell();
    }

    // =========================================================
    // Artist ID 对应池（移植自 Netease Album Helper）
    // =========================================================
    const ARTIST_POOL_KEY = 'upload-assistant.artist-pool.v1';
    const ARTIST_UI_KEY = 'upload-assistant.artist-ui.v1';
    const ARTIST_INPUT_SELECTOR = '#artistIds, #artistRepVos';
    const ARTIST_POPOVER_ID = 'upload-assistant-artist-popover';
    const DEFAULT_GROUP_ID = 'default';

    function normalizeArtistName(value) {
        return normalizeText(value).toLocaleLowerCase();
    }

    function normalizeArtistAliases(values, artistName = '') {
        const source = Array.isArray(values) ? values : String(values || '').split(/\r?\n|[;；]+/);
        const primary = normalizeArtistName(artistName);
        const aliases = [];
        const seen = new Set([primary]);
        for (const value of source) {
            const alias = normalizeText(value);
            const normalized = normalizeArtistName(alias);
            if (!alias || seen.has(normalized)) continue;
            seen.add(normalized);
            aliases.push(alias);
        }
        return aliases;
    }

    function makeArtistEntry(artistName, artistId, updatedAt = Date.now(), aliases = []) {
        const name = normalizeText(artistName);
        const id = artistId === null || artistId === undefined || artistId === '' ? null : Number(artistId);
        if (!name || (id !== null && (!Number.isFinite(id) || id <= 0))) return null;
        const cleanAliases = normalizeArtistAliases(aliases, name);
        return {
            artistName: name,
            artistId: id,
            aliases: cleanAliases,
            normalizedName: normalizeArtistName(name),
            normalizedAliases: cleanAliases.map(normalizeArtistName),
            updatedAt: Number(updatedAt) || Date.now()
        };
    }

    function artistKey(entry) {
        return entry.artistId === null ? `name:${entry.normalizedName}` : `id:${entry.artistId}`;
    }

    function makeGroup(groupId, name, createdAt = Date.now()) {
        const cleanName = normalizeText(name);
        if (!cleanName) return null;
        const cleanId = String(groupId || '').trim() || `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        return { id: cleanId, name: cleanName, createdAt: Number(createdAt) || Date.now() };
    }

    function defaultGroup() {
        return makeGroup(DEFAULT_GROUP_ID, '未分组', 1);
    }

    function sanitizeArtistPool(raw) {
        const groupMap = new Map([[DEFAULT_GROUP_ID, defaultGroup()]]);
        for (const item of Array.isArray(raw?.groups) ? raw.groups : []) {
            const group = makeGroup(item?.id, item?.name, item?.createdAt);
            if (group && group.id !== DEFAULT_GROUP_ID) groupMap.set(group.id, group);
        }
        const unique = new Map();
        for (const item of Array.isArray(raw?.artists) ? raw.artists : []) {
            const entry = makeArtistEntry(item?.artistName, item?.artistId, item?.updatedAt, item?.aliases);
            if (!entry) continue;
            const refs = cleanArtistRefs(item?.refs);
            if (refs) entry.refs = refs;
            if (item?.namesake === true) entry.namesake = true;
            entry.groupId = groupMap.has(item?.groupId) ? item.groupId : DEFAULT_GROUP_ID;
            const old = unique.get(artistKey(entry));
            if (!old || entry.updatedAt >= old.updatedAt) unique.set(artistKey(entry), entry);
        }
        return {
            version: 2,
            groups: [...groupMap.values()],
            artists: [...unique.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.artistName.localeCompare(b.artistName))
        };
    }

    function loadArtistPool() {
        try { state.artistPool = sanitizeArtistPool(JSON.parse(localStorage.getItem(ARTIST_POOL_KEY) || '{}')); }
        catch (error) { state.artistPool = sanitizeArtistPool({}); log('Artist', 'Artist pool read failed', error); }
        try {
            const ui = JSON.parse(localStorage.getItem(ARTIST_UI_KEY) || '{}');
            state.artistPanelOpen = false; // the settings sub-page always starts closed
            state.artistOrbPosition = ui.orbPosition || null;
            state.artistPanelPosition = ui.panelPosition && Number.isFinite(ui.panelPosition.left) ? ui.panelPosition : null;
            state.panelTab = ['artists', 'settings', 'status'].includes(ui.panelTab) ? ui.panelTab : 'artists';
            state.popoverScope = ui.popoverScope === 'all' ? 'all' : 'group';
            state.researchOpen = typeof ui.shellOpen === 'boolean' ? ui.shellOpen : true;
            state.researchTab = ['artists', 'check'].includes(ui.researchTab) ? ui.researchTab : 'version';
            state.researchPosition = ui.panelPosition3 && Number.isFinite(ui.panelPosition3.left) ? ui.panelPosition3 : null;
            state.researchOrbPosition = ui.researchOrbPosition && Number.isFinite(ui.researchOrbPosition.left) ? ui.researchOrbPosition : null;
            state.artistCheck.onlyPending = ui.artistOnlyPending === true;
            state.activeGroupId = state.artistPool.groups.some(group => group.id === ui.activeGroupId)
                ? ui.activeGroupId : DEFAULT_GROUP_ID;
        } catch (error) { log('Artist', 'Artist UI state read failed', error); }
    }

    function rememberArtist(artistName, artistId) {
        const entry = makeArtistEntry(artistName, artistId);
        if (!entry) return;
        entry.groupId = state.artistPool.groups.some(group => group.id === state.activeGroupId)
            ? state.activeGroupId : DEFAULT_GROUP_ID;
        const key = artistKey(entry);
        const index = state.artistPool.artists.findIndex(item => artistKey(item) === key);
        if (index >= 0) {
            const previous = state.artistPool.artists[index];
            if (previous.artistName === entry.artistName) return;
            entry.groupId = previous.groupId;
            if (previous.refs) entry.refs = previous.refs;
            if (previous.namesake) entry.namesake = true;
            entry.aliases = normalizeArtistAliases(previous.aliases, entry.artistName);
            entry.normalizedAliases = entry.aliases.map(normalizeArtistName);
            state.artistPool.artists[index] = entry;
        } else state.artistPool.artists.push(entry);
        state.artistPool = sanitizeArtistPool(state.artistPool);
        try { localStorage.setItem(ARTIST_POOL_KEY, JSON.stringify(state.artistPool)); }
        catch (error) { log('Artist', 'Artist pool save failed', error); }
        renderArtistPopover();
        renderArtistPanel();
    }

    function parseArtistOption(value) {
        const text = String(value || '').trim();
        const start = text.indexOf('{');
        if (start < 0) return null;
        try {
            const parsed = JSON.parse(text.slice(start));
            return makeArtistEntry(parsed.artistName, parsed.artistId);
        } catch (error) { return null; }
    }

    function receiveArtistPayload(url, payload) {
        if (!url.includes('/artist/search')) return;
        const list = Array.isArray(payload?.data?.list) ? payload.data.list : [];
        state.latestArtistResults = list.map(item => makeArtistEntry(item.artistName, item.artistId)).filter(Boolean);
        for (const artist of state.latestArtistResults) {
            if (artist.artistId === null) continue;
            state.canonicalArtistNames.set(artist.artistId, artist.artistName);
            const existing = state.artistPool.artists.find(entry => entry.artistId === artist.artistId);
            if (existing && existing.artistName !== artist.artistName) {
                existing.aliases = normalizeArtistAliases([...(existing.aliases || []), existing.artistName], artist.artistName);
                existing.artistName = artist.artistName;
                existing.normalizedName = artist.normalizedName;
                existing.normalizedAliases = existing.aliases.map(normalizeArtistName);
                existing.updatedAt = Date.now();
                persistArtistPool();
            }
        }
        const activeId = state.canonicalLookupActive?.artistId;
        if (activeId && state.canonicalArtistNames.has(activeId)) finishCanonicalArtistLookup(true);
        renderArtistPopover();
    }

    function receiveTagPayload(url, payload) {
        if (!url.includes('/tag/list')) return;
        const list = Array.isArray(payload?.data) ? payload.data :
            (Array.isArray(payload?.data?.list) ? payload.data.list : []);
        updateGenreCatalog(list, '网易云标签 API');
    }

    function receiveNetworkPayload(url, payload) {
        receiveArtistPayload(url, payload);
        receiveTagPayload(url, payload);
    }

    function installArtistNetworkBridge() {
        const originalFetch = window.fetch;
        if (typeof originalFetch === 'function' && !originalFetch.__uaaArtistPatched) {
            const patchedFetch = function (...args) {
                const url = String(args[0]?.url || args[0] || '');
                return originalFetch.apply(this, args).then(response => {
                    if (/\/api\/rep\/ugc\/(?:artist\/(?:search|get)|tag\/list)/.test(url)) {
                        response.clone().json().then(raw => receiveNetworkPayload(url, raw?.response || raw)).catch(() => {});
                    }
                    return response;
                });
            };
            patchedFetch.__uaaArtistPatched = true;
            window.fetch = patchedFetch;
        }
        const Xhr = window.XMLHttpRequest;
        if (!Xhr?.prototype || Xhr.prototype.__uaaArtistPatched) return;
        const originalOpen = Xhr.prototype.open;
        Xhr.prototype.open = function (method, url, ...rest) {
            const requestUrl = String(url || '');
            if (/\/api\/rep\/ugc\/(?:artist\/(?:search|get)|tag\/list)/.test(requestUrl)) {
                this.addEventListener('load', () => {
                    try {
                        const raw = JSON.parse(this.responseText);
                        receiveNetworkPayload(requestUrl, raw?.response || raw);
                    } catch (error) {}
                }, { once: true });
            }
            return originalOpen.call(this, method, url, ...rest);
        };
        Xhr.prototype.__uaaArtistPatched = true;
    }

    function selectedArtistLabels(input) {
        const select = input?.closest('.ant-select');
        return select ? [...select.querySelectorAll('.ant-select-selection-item, .ant-select-selection-selected-value, .ant-select-selection__choice__content')].map(textOf).filter(Boolean) : [];
    }

    function rememberArtistSelection(input, artist) {
        if (!(input instanceof HTMLInputElement) || !artist) return;
        let keys = state.selectedArtistKeys.get(input);
        if (!keys) { keys = new Map(); state.selectedArtistKeys.set(input, keys); }
        keys.set(artistKey(artist), normalizeArtistName(artist.artistName));
        rememberArtist(artist.artistName, artist.artistId);
    }

    // Picks remembered for a field, minus the ones since removed in NetEase's
    // own field (only names can be read there: a name still shown keeps every
    // pick of that name).
    function liveArtistKeys(input) {
        const keys = state.selectedArtistKeys.get(input);
        if (!keys) return null;
        const shown = new Set(selectedArtistLabels(input).map(normalizeArtistName));
        for (const [key, name] of keys) if (!shown.has(name)) keys.delete(key);
        return keys;
    }

    function activeArtistInput(fallback = false) {
        const active = document.activeElement;
        if (active instanceof HTMLInputElement && active.matches(ARTIST_INPUT_SELECTOR)) return active;
        const expanded = [...document.querySelectorAll(ARTIST_INPUT_SELECTOR)].find(input => input.getAttribute('aria-expanded') === 'true' && isVisible(input));
        if (expanded) return expanded;
        if (state.activeArtistInput && document.contains(state.activeArtistInput) && isVisible(state.activeArtistInput)) return state.activeArtistInput;
        return fallback ? [...document.querySelectorAll(ARTIST_INPUT_SELECTOR)].find(isVisible) || null : null;
    }

    function artistOptions(input) {
        const visible = [...document.querySelectorAll('.ant-select-dropdown')].filter(isVisible)
            .flatMap(dropdown => [...dropdown.querySelectorAll('.ant-select-item-option')].filter(isVisible));
        const listboxId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
        const native = listboxId ? [...(document.getElementById(listboxId)?.querySelectorAll('[role="option"]') || [])] : [];
        return { visible, native };
    }

    function artistForVisibleOption(input, option) {
        const { visible, native } = artistOptions(input);
        const index = visible.indexOf(option);
        return index < 0 ? null : parseArtistOption(native[index]?.textContent || '');
    }

    function learnSelectedArtistOptions() {
        for (const input of document.querySelectorAll(ARTIST_INPUT_SELECTOR)) {
            const listboxId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
            const labels = new Set(selectedArtistLabels(input).map(normalizeArtistName));
            const listbox = listboxId ? document.getElementById(listboxId) : null;
            for (const option of listbox?.querySelectorAll('[role="option"][aria-selected="true"]') || []) {
                const artist = parseArtistOption(option.textContent || '');
                if (artist && labels.has(artist.normalizedName)) rememberArtistSelection(input, artist);
            }
        }
    }

    function handleArtistOptionPointerDown(event) {
        const option = event.target instanceof Element ? event.target.closest('.ant-select-item-option') : null;
        const input = activeArtistInput();
        if (!option || !input || state.pendingArtistFill) return;
        const label = normalizeArtistName(textOf(option));
        const exact = state.latestArtistResults.filter(item => item.normalizedName === label);
        const artist = artistForVisibleOption(input, option) || (exact.length === 1 ? exact[0] : null);
        if (!artist) return;
        const before = selectedArtistLabels(input).map(normalizeArtistName).filter(name => name === artist.normalizedName).length;
        const started = Date.now();
        const timer = setInterval(() => {
            const after = selectedArtistLabels(input).map(normalizeArtistName).filter(name => name === artist.normalizedName).length;
            if (after > before) { clearInterval(timer); rememberArtistSelection(input, artist); }
            else if (Date.now() - started > 2500) clearInterval(timer);
        }, 80);
    }

    function findArtistOption(input, artist) {
        const { visible, native } = artistOptions(input);
        for (let i = 0; i < visible.length; i++) {
            if (parseArtistOption(native[i]?.textContent || '')?.artistId === artist.artistId) return visible[i];
        }
        const matches = visible.filter(option => normalizeArtistName(textOf(option)) === artist.normalizedName);
        return matches.length === 1 ? matches[0] : null;
    }

    function waitForArtist(test, timeout = 8000) {
        return new Promise((resolve, reject) => {
            const started = Date.now();
            const timer = setInterval(() => {
                const value = test();
                if (value) { clearInterval(timer); resolve(value); }
                else if (Date.now() - started >= timeout) { clearInterval(timer); reject(new Error('Artist selection timed out')); }
            }, 100);
        });
    }

    function clickArtistElement(element) {
        element?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        element?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        element?.click();
    }

    async function fillArtist(artist) {
        const input = activeArtistInput(true);
        const expectedName = canonicalArtistName(artist.artistId) || artist.artistName;
        const selectedKeys = liveArtistKeys(input);
        if (!input || state.pendingArtistFill || selectedKeys?.has(artistKey(artist)) ||
            selectedArtistLabels(input).map(normalizeArtistName).includes(normalizeArtistName(expectedName))) return;
        state.pendingArtistFill = artist;
        try {
            clickArtistElement(input.closest('.ant-select') || input);
            await new Promise(resolve => setTimeout(resolve, 80));
            input.focus();
            setNativeValue(input, artist.artistId === null ? artist.artistName : String(artist.artistId));
            const option = await waitForArtist(() => findArtistOption(input, artist));
            clickArtistElement(option);
            const officialName = canonicalArtistName(artist.artistId) || artist.artistName;
            await waitForArtist(() => selectedArtistLabels(input).map(normalizeArtistName).includes(normalizeArtistName(officialName)), 2500);
            rememberArtistSelection(input, { ...artist, artistName: officialName });
            hideArtistPopover();
            // Close NetEase's search-result dropdown that the fill flow opened.
            input.blur();
        } catch (error) { log('Artist', `Could not select ${artist.artistName} (${artist.artistId})`, error); }
        finally { state.pendingArtistFill = null; }
    }

    function escapeArtistHtml(value) {
        return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
    }


    const ARTIST_PANEL_ID = 'upload-assistant-artist-panel';
    const ARTIST_ORB_ID = 'upload-assistant-artist-orb';

    function artistTargetLabel() {
        const input = activeArtistInput();
        if (input?.id === 'artistRepVos') return '曲目艺人';
        if (input?.id === 'artistIds') return '专辑艺人';
        return '请先聚焦艺人输入框';
    }

    function persistArtistPool() {
        state.artistPool = sanitizeArtistPool(state.artistPool);
        try { localStorage.setItem(ARTIST_POOL_KEY, JSON.stringify(state.artistPool)); }
        catch (error) { log('Artist', 'Artist pool save failed', error); }
        renderArtistPanel();
        renderArtistPopover();
    }

    function persistArtistUi() {
        try {
            localStorage.setItem(ARTIST_UI_KEY, JSON.stringify({
                open: state.artistPanelOpen,
                activeGroupId: state.activeGroupId,
                orbPosition: state.artistOrbPosition,
                panelPosition: state.artistPanelPosition,
                panelTab: state.panelTab,
                popoverScope: state.popoverScope,
                researchOpen: state.researchOpen,
                shellOpen: state.researchOpen,
                researchTab: state.researchTab,
                panelPosition3: state.researchPosition,
                researchOrbPosition: state.researchOrbPosition,
                artistOnlyPending: state.artistCheck.onlyPending
            }));
        } catch (error) { log('Artist', 'Artist UI state save failed', error); }
    }

    function activeGroup() {
        return state.artistPool.groups.find(group => group.id === state.activeGroupId) || state.artistPool.groups[0];
    }

    function groupArtists(groupId = state.activeGroupId) {
        return state.artistPool.artists.filter(entry => entry.groupId === groupId);
    }

    function createArtistGroup(name) {
        const cleanName = normalizeText(name);
        if (!cleanName) return null;
        const existing = state.artistPool.groups.find(group => normalizeArtistName(group.name) === normalizeArtistName(cleanName));
        if (existing) {
            state.activeGroupId = existing.id;
            persistArtistUi();
            renderArtistPanel();
            return existing;
        }
        const group = makeGroup('', cleanName);
        state.artistPool.groups.push(group);
        state.activeGroupId = group.id;
        persistArtistPool();
        persistArtistUi();
        return group;
    }

    function renameArtistGroup(groupId, name) {
        const group = state.artistPool.groups.find(item => item.id === groupId);
        const cleanName = normalizeText(name);
        if (!group || group.id === DEFAULT_GROUP_ID || !cleanName) return false;
        if (state.artistPool.groups.some(item => item.id !== groupId && normalizeArtistName(item.name) === normalizeArtistName(cleanName))) {
            showToast('已经存在同名分组', 'error');
            return false;
        }
        group.name = cleanName;
        persistArtistPool();
        return true;
    }

    function deleteArtistGroup(groupId) {
        if (groupId === DEFAULT_GROUP_ID) return false;
        state.artistPool.groups = state.artistPool.groups.filter(group => group.id !== groupId);
        for (const entry of state.artistPool.artists) {
            if (entry.groupId === groupId) entry.groupId = DEFAULT_GROUP_ID;
        }
        state.activeGroupId = DEFAULT_GROUP_ID;
        persistArtistPool();
        persistArtistUi();
        return true;
    }

    function moveArtistToGroup(key, groupId) {
        const entry = state.artistPool.artists.find(item => artistKey(item) === key);
        if (!entry || !state.artistPool.groups.some(group => group.id === groupId)) return;
        entry.groupId = groupId;
        entry.updatedAt = Date.now();
        persistArtistPool();
    }

    function deleteArtist(key) {
        state.artistPool.artists = state.artistPool.artists.filter(entry => artistKey(entry) !== key);
        persistArtistPool();
    }

    // Aliases are edited inline in the artist list (no blocking prompt()).
    function editArtistAliases(key) {
        if (!state.artistPool.artists.some(item => artistKey(item) === key)) return;
        state.aliasEditingKey = state.aliasEditingKey === key ? null : key;
        renderArtistPanel();
    }

    function saveArtistAliases(key, value, namesake) {
        const entry = state.artistPool.artists.find(item => artistKey(item) === key);
        state.aliasEditingKey = null;
        if (!entry) return renderArtistPanel();
        entry.aliases = normalizeArtistAliases(value, entry.artistName);
        entry.normalizedAliases = entry.aliases.map(normalizeArtistName);
        if (namesake === true) entry.namesake = true;
        else if (namesake === false) delete entry.namesake;
        entry.updatedAt = Date.now();
        persistArtistPool();
        showToast(entry.aliases.length ? `已保存 ${entry.artistName} 的 ${entry.aliases.length} 个别名` : `已清除 ${entry.artistName} 的别名`, 'success');
    }

    function downloadArtistData(data, fileName) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function exportArtistPool(scope = 'all') {
        if (scope === 'current') {
            const group = activeGroup();
            const data = { version: 2, groups: [group], artists: groupArtists(group.id) };
            const safeName = group.name.replace(/[\\/:*?"<>|]+/g, '-');
            downloadArtistData(data, `artist-group-${safeName}.json`);
            return;
        }
        downloadArtistData(state.artistPool, 'upload-assistant-artist-groups.json');
    }

    async function importArtistPool(file) {
        if (!file) return;
        try {
            const imported = sanitizeArtistPool(JSON.parse(await file.text()));
            const groupRemap = new Map([[DEFAULT_GROUP_ID, DEFAULT_GROUP_ID]]);
            for (const incoming of imported.groups) {
                if (incoming.id === DEFAULT_GROUP_ID) continue;
                let destination = state.artistPool.groups.find(group =>
                    normalizeArtistName(group.name) === normalizeArtistName(incoming.name));
                if (!destination) {
                    destination = makeGroup(
                        state.artistPool.groups.some(group => group.id === incoming.id) ? '' : incoming.id,
                        incoming.name,
                        incoming.createdAt
                    );
                    state.artistPool.groups.push(destination);
                }
                groupRemap.set(incoming.id, destination.id);
            }
            for (const entry of imported.artists) {
                const index = state.artistPool.artists.findIndex(item => artistKey(item) === artistKey(entry));
                if (index >= 0) {
                    if (entry.updatedAt >= state.artistPool.artists[index].updatedAt) {
                        state.artistPool.artists[index].artistName = entry.artistName;
                        state.artistPool.artists[index].normalizedName = entry.normalizedName;
                        state.artistPool.artists[index].aliases = entry.aliases;
                        state.artistPool.artists[index].normalizedAliases = entry.normalizedAliases;
                        state.artistPool.artists[index].updatedAt = entry.updatedAt;
                    }
                    addArtistRefs(state.artistPool.artists[index], entry.refs || {});
                    if (entry.namesake) state.artistPool.artists[index].namesake = true;
                } else {
                    entry.groupId = groupRemap.get(entry.groupId) || DEFAULT_GROUP_ID;
                    state.artistPool.artists.push(entry);
                }
            }
            persistArtistPool();
            showToast(`已导入 ${imported.artists.length} 位艺人、${imported.groups.length - 1} 个分组`, 'success');
        } catch (error) {
            showToast('艺人库导入失败：JSON 格式不正确', 'error', 5000);
            log('Artist', 'Import failed', error);
        }
    }

    // =========================================================
    // 界面：浮动面板（艺人库 / 自动填充 / 状态）、悬浮按钮、快捷选择
    // 颜色全部走 CSS 变量，原生浅色页面和 Dark Reader 下都能正常显示。
    // =========================================================
    function uiStyles() {
        // :is() keeps id-level specificity for both panels / both orbs.
        const P = `:is(#${ARTIST_PANEL_ID},#${RESEARCH_PANEL_ID})`;
        const POP = `#${ARTIST_POPOVER_ID}`;
        const ORB = `:is(#${ARTIST_ORB_ID},#${RESEARCH_ORB_ID})`;
        const PAL = `:is(#${PALETTE_ID},#${NEW_DIALOG_ID})`;
        const DARK = 'html[data-ua-theme="dark"]';
        return `
            ${P},${POP},${ORB},${PAL}{--ua-bg:#fff;--ua-soft:#f5f6f8;--ua-hover:#f0f2f5;--ua-border:#e2e4e8;--ua-text:#1f2329;--ua-sub:#596170;
            --ua-muted:#6b7280;--ua-accent:#d43c33;--ua-accent-soft:#fdeeed;--ua-brand:#d43c33;--ua-select:#1f2329;--ua-select-soft:rgba(31,35,41,.07);--ua-bad-soft:#fdecea;--ua-ok:#1f8f4e;--ua-warn:#b7791f;--ua-bad:#c62828;--ua-ok-soft:#e8f5ee;--ua-warn-soft:#fdf6e7;--ua-bad-line:#f3c2bd;--ua-ok-line:#bfe3cc;--ua-switch-off:#c9cdd4;--ua-shadow:0 12px 32px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.08);
            --ua-font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
            ${P}{position:fixed;top:80px;right:12px;z-index:1110;width:296px;display:flex;flex-direction:column;max-height:calc(100vh - 96px);
            overflow:hidden;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-bg);color:var(--ua-text);font:var(--ua-font);font-variant-numeric:tabular-nums;text-wrap:pretty;
            box-shadow:var(--ua-shadow)}
            ${P}[hidden],${POP}[hidden],${ORB}[hidden]{display:none}
            ${P} *,${POP} *{box-sizing:border-box;letter-spacing:0}
            ${P} button,${P} input,${P} select,${P} textarea,${POP} button,${POP} input{font:inherit;color:inherit}
            ${P} .ua-head{display:flex;align-items:center;gap:8px;padding:10px 8px 8px 12px;cursor:grab;user-select:none;touch-action:none}
            ${P} .ua-head:active{cursor:grabbing}
            ${P} .ua-logo{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:6px;background:var(--ua-brand);color:#fff;font-size:11px;font-weight:700}
            ${P} .ua-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600}
            ${P} .ua-ver{margin-left:6px;color:var(--ua-muted);font-size:11px;font-weight:400}
            ${P} .ua-icon-btn,${POP} .ua-icon-btn{flex:none;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:14px;line-height:1}
            ${P} .ua-icon-btn:hover,${POP} .ua-icon-btn:hover{background:var(--ua-hover);color:var(--ua-text)}
            ${P} .ua-target{display:flex;align-items:center;gap:8px;margin:0 12px 8px;padding:6px 10px;border-radius:6px;background:var(--ua-soft);color:var(--ua-sub);font-size:12px}
            ${P} .ua-target::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--ua-muted)}
            ${P} .ua-target[data-active="true"]{background:var(--ua-select-soft);color:var(--ua-select);font-weight:500}
            ${P} .ua-target[data-active="true"]::before{background:var(--ua-select)}
            ${P} .ua-tabs{display:flex;gap:2px;margin:0 12px;padding:4px;border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-tab{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${P} .ua-tab[aria-selected="true"]{background:var(--ua-bg);color:var(--ua-text);font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.14)}
            ${P} .ua-dot{width:6px;height:6px;border-radius:50%;background:var(--ua-muted)}
            ${P} .ua-dot[data-state="ok"]{background:var(--ua-ok)}
            ${P} .ua-dot[data-state="bad"]{background:var(--ua-bad)}
            ${P} .ua-body{flex:1;min-height:0;overflow:auto;padding:10px 12px 12px}
            ${P} .ua-section[hidden]{display:none}
            ${P} .ua-flex{display:flex;align-items:center;gap:6px}
            ${P} .ua-input,${P} .ua-select,${P} .ua-textarea,${POP} .ua-input{min-width:0;height:32px;padding:0 10px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);outline:none}
            ${P} .ua-select{padding:0 6px;cursor:pointer}
            ${P} .ua-textarea{display:block;width:100%;height:auto;min-height:66px;padding:6px 10px;resize:vertical}
            ${P} .ua-input:focus,${P} .ua-select:focus,${P} .ua-textarea:focus,${POP} .ua-input:focus{border-color:var(--ua-select);box-shadow:0 0 0 3px var(--ua-select-soft)}
            ${P} .ua-btn{height:30px;padding:0 12px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);cursor:pointer;white-space:nowrap}
            ${P} .ua-btn:hover{border-color:var(--ua-select);color:var(--ua-select)}
            ${P} .ua-btn-primary{border-color:var(--ua-accent);background:var(--ua-accent);color:#fff!important}
            ${P} .ua-btn-primary:hover{filter:brightness(1.07)}
            ${P} .ua-btn-ghost{border-color:transparent;background:transparent;color:var(--ua-sub)}
            ${P} [data-confirm="true"]{border-color:var(--ua-bad)!important;background:var(--ua-bad)!important;color:#fff!important}
            ${P} .ua-menu{margin-top:6px;padding:4px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);box-shadow:0 6px 16px rgba(15,23,42,.1)}
            ${P} .ua-menu[hidden],${P} .ua-inline-form[hidden],${P} .ua-add[hidden]{display:none}
            ${P} .ua-menu button{display:block;width:100%;padding:6px 10px;border:0;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
            ${P} .ua-menu button:hover{background:var(--ua-hover)}
            ${P} .ua-menu .ua-danger{color:var(--ua-bad)}
            ${P} .ua-menu hr{margin:4px 2px;border:0;border-top:1px solid var(--ua-border)}
            ${P} .ua-inline-form{display:flex;gap:6px;margin-top:6px}
            ${P} .ua-search{position:relative;margin:10px 0 6px}
            ${P} .ua-search .ua-input{width:100%;padding-left:30px;padding-right:62px}
            ${P} .ua-search::before{content:"⌕";position:absolute;top:50%;left:10px;transform:translateY(-54%);color:var(--ua-muted);font-size:16px}
            ${P} .ua-count{position:absolute;top:50%;right:10px;transform:translateY(-50%);color:var(--ua-muted);font-size:12px;pointer-events:none}
            ${P} .ua-list{display:flex;flex-direction:column;gap:1px}
            ${P} .ua-item{border-radius:6px}
            ${P} .ua-item:hover,${P} .ua-item:focus-within,${P} .ua-item[data-editing="true"]{background:var(--ua-hover)}
            ${P} .ua-item-main{position:relative}
            ${P} .ua-fill{display:block;width:100%;padding:8px 8px;border:0;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
            ${P} .ua-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
            ${P} .ua-meta{display:flex;align-items:center;gap:6px;margin-top:1px;overflow:hidden;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-id{flex:none;padding:0 6px;border-radius:6px;background:var(--ua-soft);color:var(--ua-sub);font-variant-numeric:tabular-nums}
            ${P} .ua-item:hover .ua-id{background:var(--ua-bg)}
            ${P} .ua-id[data-missing="true"]{color:var(--ua-warn)}
            ${P} .ua-alias-text{overflow:hidden;text-overflow:ellipsis}
            ${P} .ua-actions{position:absolute;top:50%;right:6px;display:none;align-items:center;gap:4px;padding-left:18px;transform:translateY(-50%);
            background:linear-gradient(to right,transparent,var(--ua-hover) 16px)}
            ${P} .ua-item:hover .ua-actions,${P} .ua-item:focus-within .ua-actions,${P} .ua-item[data-editing="true"] .ua-actions{display:flex}
            ${P} .ua-mini{height:26px;padding:0 8px;white-space:nowrap;flex-shrink:0;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);cursor:pointer;font-size:12px}
            ${P} .ua-mini:hover{border-color:var(--ua-select);color:var(--ua-select)}
            ${P} .ua-actions .ua-select{width:78px;height:26px;padding:0 4px;font-size:12px}
            ${P} .ua-editor{padding:0 8px 8px}
            ${P} .ua-editor .ua-flex{justify-content:flex-end;margin-top:6px}
            ${P} .ua-empty{padding:26px 8px;color:var(--ua-muted);text-align:center}
            ${P} .ua-add-toggle{width:100%;margin-top:8px;border-style:dashed;color:var(--ua-sub)}
            ${P} .ua-add{display:grid;grid-template-columns:minmax(0,1fr) 92px auto;gap:6px;margin-top:8px}
            ${P} .ua-group-title{margin:16px 0 6px;color:var(--ua-muted);font-size:12px;font-weight:600}
            ${P} .ua-group-title:first-child{margin-top:2px}
            ${P} .ua-sub-title{margin:8px 0 2px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-pool-tag{flex:none;margin-left:6px;padding:0 6px;border-radius:999px;background:var(--ua-warn-soft);color:var(--ua-warn);font-size:11px;line-height:18px}
            ${P} .ua-group-title span{font-weight:400}
            ${P} .ua-switch{display:flex;align-items:flex-start;gap:10px;padding:6px 2px;cursor:pointer}
            ${P} .ua-switch input{position:relative;flex:none;width:30px;height:18px;margin:1px 0 0;border-radius:6px;background:var(--ua-switch-off);cursor:pointer;appearance:none;-webkit-appearance:none;transition:background .15s}
            ${P} .ua-switch input::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}
            ${P} .ua-switch input:checked{background:var(--ua-ok)}
            ${P} .ua-switch input:checked::after{transform:translateX(12px)}
            ${P} .ua-switch input:focus-visible{outline:2px solid var(--ua-select);outline-offset:2px}
            ${P} .ua-switch span{flex:1}
            ${P} .ua-hint{margin:-2px 0 4px 42px;color:var(--ua-muted);font-size:12px}
            ${P} .ua-field-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
            ${P} .ua-field label{display:block;margin-bottom:4px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-field .ua-select{width:100%}
            ${P} .ua-chips{display:flex;flex-wrap:wrap;gap:6px}
            ${P} .ua-chip{position:relative}
            ${P} .ua-chip input{position:absolute;opacity:0;pointer-events:none}
            ${P} .ua-chip span{display:inline-block;padding:4px 10px;border:1px solid var(--ua-border);border-radius:999px;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${P} .ua-chip span:hover{border-color:var(--ua-select)}
            ${P} .ua-chip input:checked+span{border-color:var(--ua-select);background:var(--ua-select-soft);color:var(--ua-select)}
            ${P} .ua-chip input:focus-visible+span{outline:2px solid var(--ua-select);outline-offset:1px}
            ${P} .ua-sticky{position:sticky;bottom:-12px;margin:14px -12px -12px;padding:10px 12px;border-top:1px solid var(--ua-border);background:var(--ua-bg)}
            ${P} .ua-sticky .ua-btn{width:100%}
            ${P} .ua-stats{display:grid;grid-template-columns:1fr 1fr;gap:6px}
            ${P} .ua-stat{min-width:0;padding:8px 10px;border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-stat b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
            ${P} .ua-stat small{color:var(--ua-muted);font-size:12px}
            ${P} .ua-stat-wide{grid-column:1/-1}
            ${P} .ua-check{display:flex;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px dashed var(--ua-border)}
            ${P} .ua-check i{flex:none;display:grid;place-items:center;width:16px;height:16px;border-radius:50%;background:var(--ua-ok);color:#fff;font-size:11px;font-style:normal}
            ${P} .ua-check[data-state="bad"] i{background:var(--ua-bad)}
            ${P} .ua-check[data-state="warn"] i{background:var(--ua-warn)}
            ${P} .ua-check span{flex:1;min-width:0}
            ${P} .ua-check small{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-full{width:100%;margin-top:10px}
            ${P} .ua-dot[data-state="warn"]{background:var(--ua-warn)}
            ${P} .ua-dot[data-state=""],${P} .ua-dot:not([data-state]){display:none}
            ${P} .ua-tab .ua-dot[data-role="health-dot"]:not([data-state]){display:inline-block}
            ${P} .ua-muted{color:var(--ua-muted);font-size:12px}
            ${P} .ua-discogs-search{display:flex;gap:4px;margin:2px 0 6px}
            ${P} .ua-discogs-search .ua-input{flex:1;padding-right:10px}
            ${P} .ua-discogs-search::before{display:none}
            ${P} .ua-discogs-search .ua-input{padding-left:10px}
            ${P} .ua-discogs-tools{justify-content:space-between;margin-bottom:8px;gap:6px;flex-wrap:wrap}
            ${P} .ua-badge-bc{background:rgba(29,160,195,.18);color:#5cc6e0}
            ${P} .ua-badge-musicbrainz{background:rgba(186,71,143,.16);color:#c25a98}
            ${P} .ua-badge-apple{background:rgba(250,45,72,.14);color:#e23b57}
            ${P} .ua-badge-deezer{background:rgba(162,56,255,.14);color:#9b3cf0}
            ${P} .ua-badge-vocadb{background:rgba(57,197,187,.16);color:#1f9e94}
            ${P} .ua-badge-bad{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-status-text{flex:1;min-width:0}
            ${P} .ua-status-meta{display:block;margin-top:2px;font-size:11px;opacity:.75}
            ${P} .ua-conf{flex:none;padding:0 8px;border-radius:999px;font-size:11px;line-height:18px;font-weight:600;background:var(--ua-bg)}
            ${P} .ua-conf[data-state="ok"]{color:var(--ua-ok)}
            ${P} .ua-conf[data-state="warn"]{color:var(--ua-warn)}
            ${P} .ua-conf[data-state="bad"]{color:var(--ua-bad)}
            ${P} .ua-hint-compact{font-size:12px;line-height:1.55;margin-bottom:8px}
            ${P} .ua-checks{display:inline-flex;flex-wrap:wrap;gap:4px;margin-right:2px}
            ${P} .ua-checks i{font-style:normal;padding:0 6px;border-radius:6px;font-size:11px;background:var(--ua-soft);color:var(--ua-muted)}
            ${P} .ua-checks i[data-ok="true"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-checks i[data-diff="true"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-src-note{align-self:center;margin-left:auto;padding:0 2px;font-size:11px;color:var(--ua-muted);white-space:nowrap}
            ${P} .ua-src-note + .ua-src-tool{margin-left:0}
            ${P} .ua-activity{display:flex;flex-direction:column;gap:4px;padding:6px 2px 2px;font-size:12px;line-height:1.5;color:var(--ua-sub)}
            ${P} .ua-activity div{display:flex;gap:8px}
            ${P} .ua-activity time{flex:none;color:var(--ua-muted);font-variant-numeric:tabular-nums}
            ${P} .ua-seg{display:flex;gap:2px;margin:0 0 8px;padding:2px;border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-seg button{flex:1;height:28px;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);font-size:12px;cursor:pointer}
            ${P} .ua-seg button[aria-pressed="true"]{background:var(--ua-bg);color:var(--ua-text);font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.14)}
            ${P} .ua-track-summary{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:2px 0 6px;padding:6px 8px;border-radius:6px;font-size:12px;background:var(--ua-soft);color:var(--ua-sub)}
            ${P} .ua-track-summary[data-state="ok"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-track-summary[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-track .ua-adopt{flex:none;align-self:center;padding:0 6px;height:20px;font-size:11px}
            ${P} .ua-ok-fold{margin-top:4px}
            ${P} .ua-genre-chips{display:flex;flex-wrap:wrap;gap:4px}
            ${P} .ua-checklist{display:flex;flex-direction:column;gap:4px}
            ${P} .ua-check-row{display:flex;align-items:stretch;gap:4px}
            ${P} .ua-check-row .ua-check-item{flex:1;min-width:0}
            ${P} .ua-check-fix{align-self:center}
            ${P} .ua-check-item{display:flex;align-items:flex-start;gap:8px;width:100%;padding:6px 8px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);text-align:left;cursor:pointer;font:inherit;color:inherit}
            ${P} .ua-check-item:hover{background:var(--ua-hover)}
            ${P} .ua-check-icon{flex:none;width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-check-item[data-level="warn"] .ua-check-icon{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-check-item[data-level="bad"] .ua-check-icon{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-check-item[data-level="bad"]{border-color:var(--ua-bad-line)}
            ${P} .ua-check-main{display:flex;flex-direction:column;min-width:0}
            ${P} .ua-check-main b{font-weight:600;font-size:12px}
            ${P} .ua-check-main span{color:var(--ua-muted);font-size:12px;overflow-wrap:anywhere}
            ${P} .ua-check-note{margin-top:8px;font-size:12px}
            .ua-flash{outline:2px solid #d43c33 !important;outline-offset:4px;border-radius:6px;transition:outline-color .3s}
            ${P} .ua-chip-on{display:inline-block;padding:0 8px;border-radius:6px;font-size:12px;line-height:22px;background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-bc-text{white-space:pre-wrap;font-size:12px;line-height:1.5;color:var(--ua-muted, #9aa3ad);margin-top:6px;max-height:180px;overflow:auto}
            ${P} .ua-status-line{display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:8px 10px;border-radius:6px;background:var(--ua-soft);color:var(--ua-sub);font-size:12px}
            ${P} .ua-status-line[data-state="ok"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-status-line[data-state="bad"]{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-spinner{flex:none;width:12px;height:12px;border:2px solid var(--ua-border);border-top-color:var(--ua-select);border-radius:50%;animation:ua-spin .8s linear infinite}
            @keyframes ua-spin{to{transform:rotate(360deg)}}
            ${P} .ua-candidate{display:flex;gap:10px;width:100%;margin-bottom:4px;padding:8px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);text-align:left;cursor:pointer}
            ${P} .ua-candidate:hover{border-color:var(--ua-select)}
            ${P} .ua-candidate[aria-pressed="true"]{border-color:var(--ua-select);background:var(--ua-select-soft)}
            ${P} .ua-candidate img,${P} .ua-thumb-empty,${P} .ua-release img{flex:none;width:46px;height:46px;border-radius:6px;object-fit:cover;background:var(--ua-soft)}
            ${P} .ua-thumb-empty{display:grid;place-items:center;color:var(--ua-muted)}
            ${P} .ua-candidate-main,${P} .ua-release-main{flex:1;min-width:0}
            ${P} .ua-candidate-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
            ${P} .ua-candidate-meta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
            ${P} .ua-badge{display:inline-block;padding:0 6px;border-radius:6px;background:var(--ua-soft);color:var(--ua-sub);font-size:11px;font-weight:400;vertical-align:1px}
            ${P} .ua-badge-strong{background:var(--ua-ok);color:#fff}
            ${P} .ua-release{display:flex;gap:10px;padding:8px;border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-release img{width:64px;height:64px}
            ${P} .ua-release-title{display:block;margin-bottom:2px;color:var(--ua-text);font-weight:600;text-decoration:none;overflow-wrap:anywhere}
            ${P} .ua-release-title:hover{color:var(--ua-select)}
            ${P} .ua-field-row{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px dashed var(--ua-border)}
            ${P} .ua-field-label{flex:none;width:56px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-field-values{flex:1;min-width:0}
            ${P} .ua-field-new{overflow-wrap:anywhere;font-weight:500}
            ${P} .ua-field-cur{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-ok-mark{flex:none;color:var(--ua-ok);font-size:12px}
            ${P} .ua-tracks{display:flex;flex-direction:column}
            ${P} .ua-track{display:flex;align-items:flex-start;gap:8px;padding:6px 2px;border-bottom:1px solid var(--ua-soft);font-size:12px}
            ${P} .ua-track-pos{flex:none;width:28px;color:var(--ua-muted);font-variant-numeric:tabular-nums}
            ${P} .ua-track-main{flex:1;min-width:0}
            ${P} .ua-track-title{display:block;overflow-wrap:anywhere}
            ${P} .ua-track-artist,${P} .ua-track-local{display:block;color:var(--ua-muted);font-size:12px;overflow-wrap:anywhere}
            ${P} .ua-track[data-state="diff"] .ua-track-local,${P} .ua-track[data-state="missing"] .ua-track-local,${P} .ua-track[data-state="extra"] .ua-track-local{color:var(--ua-warn)}
            ${P} .ua-track[data-state="diff"]{background:linear-gradient(to right,var(--ua-warn-soft),transparent 60%)}
            ${P} .ua-track-time{flex:none;color:var(--ua-muted);font-variant-numeric:tabular-nums}
            ${P} .ua-track-time b{color:var(--ua-warn);font-weight:500}
            ${P} .ua-hint-block{margin-top:6px;color:var(--ua-warn);font-size:12px}
            ${P} .ua-more{margin-top:12px}
            ${P} .ua-more>summary{margin-bottom:6px;color:var(--ua-sub);cursor:pointer;font-size:12px}
            #${RESEARCH_PANEL_ID}{width:320px}
            #${RESEARCH_PANEL_ID} .ua-head{padding-bottom:10px}
            ${P} .ua-logo-research{background:#2f6db5}
            ${P} .ua-progress{height:4px;margin:-4px 0 8px;overflow:hidden;border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-progress i{display:block;height:100%;border-radius:6px;background:var(--ua-select);transition:width .25s ease}
            ${P} .ua-status-line[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-ac-new{display:block;width:100%;margin:6px 0;padding:8px 10px;border:1px dashed var(--ua-border);border-radius:6px;background:transparent;color:var(--ua-sub);font:inherit;font-size:12px;text-align:left;cursor:pointer}
            ${P} .ua-ac-new:hover{background:var(--ua-hover)}
            ${P} .ua-ac-new u{color:var(--ua-select);text-decoration:none}
            ${P} .ua-ac-new[data-on="true"]{border-style:solid;border-color:var(--ua-ok);color:var(--ua-ok)}
            ${P} .ua-ac-links{margin:4px 0 8px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-ac-hint{margin:6px 0 8px;padding:8px 10px;border-radius:6px;background:var(--ua-warn-soft);color:var(--ua-warn);font-size:12px}
            ${P} .ua-ac-link{display:block;margin:2px 0 6px;padding:0;border:0;background:none;color:var(--ua-sub);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer}
            ${P} .ua-ac-link:hover{color:var(--ua-select)}
            ${P} .ua-ac-feedback{margin:6px 0 8px;padding:8px 10px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-soft)}
            ${P} .ua-ac-feedback pre{max-height:180px;margin:6px 0 8px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ua-text)}
            ${P} .ua-ac-hint a{color:inherit;font-weight:600}
            ${P} .ua-ac-item{margin-bottom:6px;border:1px solid var(--ua-border);border-radius:6px;overflow:hidden}
            ${P} .ua-ac-item[data-state="ok"]{border-color:var(--ua-ok-line)}
            ${P} .ua-ac-item[data-state="bad"]{border-color:var(--ua-bad-line)}
            ${P} .ua-ac-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto) auto;align-items:center;gap:8px;width:100%;padding:6px 10px;border:0;background:var(--ua-bg);text-align:left;cursor:pointer}
            ${P} .ua-ac-top{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-bottom:6px}
            ${P} .ua-ac-filter{display:inline-flex;align-items:center;gap:4px;color:var(--ua-sub);font-size:12px;cursor:pointer;white-space:nowrap}
            ${P} .ua-ac-roles{margin-bottom:6px;font-size:12px}
            ${P} .ua-ac-head:hover{background:var(--ua-hover)}
            ${P} .ua-ac-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
            ${P} .ua-ac-chip{align-self:start;padding:0 8px;border-radius:999px;background:var(--ua-soft);color:var(--ua-sub);font-size:11px;line-height:18px}
            ${P} .ua-ac-chip[data-state="ok"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-ac-chip[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-ac-chip[data-state="bad"]{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-ac-meta{max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-ac-meta b{color:var(--ua-text);font-weight:500}
            ${P} .ua-ac-body{padding:4px 10px 10px;border-top:1px solid var(--ua-border);background:var(--ua-soft)}
            ${P} .ua-ac-cand{display:flex;align-items:flex-start;gap:8px;margin-top:6px;padding:8px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg)}
            ${P} .ua-ac-cand[data-chosen="true"]{border-color:var(--ua-ok);box-shadow:0 0 0 2px var(--ua-ok-soft)}
            ${P} .ua-ac-cand img,${P} .ua-ac-cand .ua-thumb-empty{flex:none;width:36px;height:36px;border-radius:50%;object-fit:cover;background:var(--ua-soft)}
            ${P} .ua-ac-cand a.ua-candidate-title{color:var(--ua-text);text-decoration:none}
            ${P} .ua-ac-cand a.ua-candidate-title:hover{color:var(--ua-select)}
            ${P} .ua-ac-evidence{display:block;margin-top:2px;color:var(--ua-ok);font-size:12px;overflow-wrap:anywhere}
            ${P} .ua-ac-evidence[data-tone="neutral"]{color:var(--ua-muted)}
            ${P} .ua-ac-tools{margin-top:8px}
            ${P} .ua-ac-actions{display:flex;gap:6px}
            ${P} .ua-ac-actions .ua-btn{flex:1;width:auto;padding:0 6px}
            ${P} .ua-mini[disabled]{opacity:.5;cursor:not-allowed}
            ${ORB}{position:fixed;top:88px;right:18px;z-index:1115;display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:10px;
            background:var(--ua-brand);color:#fff;box-shadow:0 6px 18px rgba(15,23,42,.28);cursor:grab;font:700 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;touch-action:none;user-select:none}
            ${ORB}:hover{filter:brightness(1.07)}
            ${ORB}:active{cursor:grabbing}
            ${ORB}::after{content:"";position:absolute;top:-3px;right:-3px;display:none;width:10px;height:10px;border:2px solid #fff;border-radius:50%;background:var(--ua-bad)}
            ${ORB}[data-health="bad"]::after{display:block}
            ${ORB}::before{content:"";position:absolute;bottom:-3px;right:-3px;display:none;width:10px;height:10px;border:2px solid #fff;border-radius:50%;background:#2f7de1}
            ${ORB}[data-attention="true"]::before{display:block}
            #${RESEARCH_ORB_ID}{background:#2f6db5}
            .uaa-artist-field-wrap{position:relative;padding-right:40px}
            .uaa-artist-field-wrap>.ant-select{width:100%!important}
            .uaa-artist-quick-trigger{position:absolute;top:0;right:0;width:34px;height:32px;padding:0;border:1px solid #d9d9d9;border-radius:6px;background:#fff;color:#8f959e;cursor:pointer;
            font:600 11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:0;transition:border-color .15s,color .15s}
            .uaa-artist-quick-trigger:hover,.uaa-artist-quick-trigger[aria-expanded="true"]{border-color:#d43c33;background:#fdeeed;color:#d43c33}
            ${POP}{position:fixed;z-index:1050;display:flex;flex-direction:column;width:300px;max-height:min(400px,calc(100vh - 20px));overflow:hidden;
            border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-bg);color:var(--ua-text);font:var(--ua-font);box-shadow:0 12px 28px rgba(15,23,42,.18)}
            ${POP} .uaa-pop-head{display:flex;align-items:center;gap:6px;padding:8px 6px 6px 12px}
            ${POP} .uaa-pop-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
            ${POP} .uaa-pop-scope{display:flex;padding:2px;border-radius:6px;background:var(--ua-soft)}
            ${POP} .uaa-pop-scope button{height:22px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${POP} .uaa-pop-scope button[aria-pressed="true"]{background:var(--ua-bg);color:var(--ua-text);font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.14)}
            ${POP} .uaa-pop-search{display:block;width:calc(100% - 20px);margin:0 10px 6px}
            ${POP} .uaa-pop-list{flex:1;min-height:0;overflow:auto;padding:0 6px 6px}
            ${POP} .uaa-pop-item{display:flex;align-items:center;gap:8px;width:100%;padding:8px 8px;border:0;border-radius:6px;background:transparent;text-align:left;cursor:pointer}
            ${POP} .uaa-pop-item:hover,${POP} .uaa-pop-item[data-active="true"]{background:var(--ua-hover)}
            ${POP} .uaa-pop-check{flex:none;width:12px;color:var(--ua-ok);font-weight:700;visibility:hidden}
            ${POP} .uaa-pop-item[data-selected="true"] .uaa-pop-check{visibility:visible}
            ${POP} .uaa-pop-main{flex:1;min-width:0}
            ${POP} .uaa-pop-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            ${POP} .uaa-pop-sub{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${POP} .uaa-pop-id{flex:none;color:var(--ua-muted);font-size:12px;font-variant-numeric:tabular-nums}
            ${POP} .uaa-pop-empty{padding:22px 10px;color:var(--ua-muted);text-align:center}
            ${POP} .uaa-pop-foot{padding:6px 12px;border-top:1px solid var(--ua-border);color:var(--ua-muted);font-size:11px}
            ${DARK} :is(${P},${POP},${ORB},${PAL}){--ua-bg:#1c1f21;--ua-soft:#24282b;--ua-hover:#2c3134;--ua-border:#363c40;--ua-text:#e4e2de;--ua-sub:#b0b4b8;
            --ua-muted:#8c9399;--ua-accent:#e0473d;--ua-accent-soft:rgba(224,71,61,.16);--ua-brand:#e0473d;--ua-select:#ecebe8;--ua-select-soft:rgba(236,235,232,.10);--ua-bad-soft:rgba(240,107,96,.16);--ua-ok:#52c483;--ua-warn:#e2aa45;--ua-bad:#f06b60;
            --ua-ok-soft:rgba(82,196,131,.14);--ua-warn-soft:rgba(226,170,69,.14);--ua-bad-line:rgba(240,107,96,.42);--ua-ok-line:rgba(82,196,131,.38);--ua-switch-off:#4a5055;
            --ua-shadow:0 18px 44px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.35);color-scheme:dark}
            ${DARK} .uaa-artist-quick-trigger{border-color:#3b4042;background:#1c1f21;color:#8d939a}
            #${RESEARCH_PANEL_ID}{width:372px}
            ${P}[data-docked="true"]{border-radius:10px}
            ${P} .ua-head{padding:10px 6px 8px 12px}
            ${P} .ua-logo-ua{background:linear-gradient(135deg,#e0473d,#a92b23);font-size:11px}
            ${P} .ua-back{margin-left:-4px}
            ${P} .ua-new-btn{flex:none;height:26px;padding:0 10px;border:1px solid var(--ua-border);border-radius:6px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px;white-space:nowrap}
            ${P} .ua-new-btn:hover{border-color:var(--ua-select);color:var(--ua-select)}
            ${P} .ua-kbd{flex:none;height:26px;padding:0 8px;border:1px solid var(--ua-border);border-radius:6px;background:transparent;color:var(--ua-muted);cursor:pointer;font:600 11px/1 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:nowrap}
            ${P} .ua-kbd:hover{border-color:var(--ua-sub);color:var(--ua-text)}
            ${P} .ua-album{display:flex;align-items:center;gap:10px;margin:0 12px 10px;padding:8px;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-soft)}
            ${P} .ua-album-cover{flex:none;display:grid;place-items:center;width:44px;height:44px;border-radius:6px;object-fit:cover;background:var(--ua-hover);color:var(--ua-muted);font-size:18px}
            ${P} .ua-album-main{flex:1;min-width:0}
            ${P} .ua-album-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600}
            ${P} .ua-album-meta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ua-muted);font-size:12px}
            ${P} .ua-pill{flex:none;height:24px;padding:0 10px;border:0;border-radius:999px;background:var(--ua-hover);color:var(--ua-sub);cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap}
            ${P} .ua-pill[data-state="bad"]{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-pill[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-pill[data-state="ok"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-steps{flex:none;display:flex;margin:0 12px;border-bottom:1px solid var(--ua-border)}
            ${P} .ua-step{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:36px;margin-bottom:-1px;padding:0 4px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${P} .ua-step:hover{color:var(--ua-text)}
            ${P} .ua-step[aria-selected="true"]{border-bottom-color:var(--ua-select);color:var(--ua-text);font-weight:600}
            ${P} .ua-step-num{display:grid;place-items:center;width:17px;height:17px;border-radius:50%;background:var(--ua-hover);color:var(--ua-sub);font-size:11px;font-weight:600}
            ${P} .ua-step[aria-selected="true"] .ua-step-num{background:var(--ua-select);color:var(--ua-bg)}
            ${P} .ua-step-num[data-state="ok"],${P} .ua-step[aria-selected="true"] .ua-step-num[data-state="ok"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-step-count{min-width:16px;padding:0 6px;border-radius:999px;background:var(--ua-hover);color:var(--ua-sub);font-size:11px;font-weight:600;line-height:16px;text-align:center}
            ${P} .ua-step-count:empty{display:none}
            ${P} .ua-step-count[data-state="bad"]{background:var(--ua-bad-soft);color:var(--ua-bad)}
            ${P} .ua-step-count[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-body .ua-target{margin:0 0 8px}
            ${P} .ua-foot{flex:none;display:flex;gap:6px;padding:10px 12px;border-top:1px solid var(--ua-border);background:var(--ua-bg)}
            ${P} .ua-foot:empty{display:none}
            ${P} .ua-foot .ua-btn{flex:1 1 auto;min-width:0;height:34px;padding:0 8px;overflow:hidden;text-overflow:ellipsis}
            ${P} .ua-foot .ua-btn-primary{flex-grow:1.6}
            ${P} .ua-btn[disabled]{opacity:.45;cursor:not-allowed}
            ${P} .ua-btn-primary[disabled]{border-color:var(--ua-border);background:var(--ua-hover);color:var(--ua-muted)!important;opacity:1}
            ${P} .ua-sources{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 10px}
            ${P} .ua-src{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border:1px solid var(--ua-border);border-radius:999px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${P} .ua-src:hover{border-color:var(--ua-sub)}
            ${P} .ua-src[aria-pressed="true"]{border-color:var(--ua-select);background:var(--ua-select-soft);color:var(--ua-text)}
            ${P} .ua-src i{width:6px;height:6px;border-radius:50%;background:var(--ua-muted)}
            ${P} .ua-src i[data-state="ok"]{background:var(--ua-ok)}
            ${P} .ua-src i[data-state="warn"]{background:var(--ua-warn)}
            ${P} .ua-src i[data-state="bad"]{background:var(--ua-bad)}
            ${P} .ua-src i[data-state="busy"]{width:9px;height:9px;border:1.5px solid var(--ua-border);border-top-color:var(--ua-select);background:transparent;animation:ua-spin .8s linear infinite}
            ${P} .ua-src b{color:var(--ua-text);font-weight:600}
            ${P} .ua-src-tool{margin-left:auto;height:24px;padding:0 6px;border:0;background:transparent;color:var(--ua-muted);cursor:pointer;font-size:12px;white-space:nowrap}
            ${P} .ua-src-tool:hover{color:var(--ua-text)}
            ${P} .ua-token{margin:0 0 10px;padding:10px;border:1px solid var(--ua-warn);border-radius:10px;background:var(--ua-warn-soft)}
            ${P} .ua-token b{display:block;margin-bottom:4px;color:var(--ua-text);font-size:12px}
            ${P} .ua-token p{margin:0 0 8px;color:var(--ua-sub);font-size:12px;line-height:1.55}
            ${P} .ua-token form{display:flex;gap:6px}
            ${P} .ua-token .ua-input{flex:1}
            ${P} .ua-token a{display:inline-block;margin-top:6px;color:var(--ua-select);font-size:12px;text-decoration:none}
            ${P} .ua-sect{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:14px 0 6px;color:var(--ua-muted);font-size:12px;font-weight:600}
            ${P} .ua-sect span{font-weight:400}
            ${P} .ua-apply{border:1px solid var(--ua-border);border-radius:10px;overflow:hidden}
            ${P} .ua-apply-row{display:flex;align-items:flex-start;gap:10px;padding:8px 10px;border-top:1px solid var(--ua-border);cursor:pointer}
            ${P} .ua-apply-row:first-child{border-top:0}
            ${P} .ua-apply-row:hover{background:var(--ua-hover)}
            ${P} .ua-apply-row[data-same="true"],${P} .ua-apply-row[data-empty="true"]{cursor:default}
            ${P} .ua-apply-row input{flex:none;width:15px;height:15px;margin:2px 0 0;accent-color:var(--ua-select);cursor:pointer}
            ${P} .ua-apply-mark{flex:none;width:15px;color:var(--ua-ok);font-size:12px;line-height:20px;text-align:center}
            ${P} .ua-apply-row[data-empty="true"] .ua-apply-mark{color:var(--ua-muted)}
            ${P} .ua-apply-label{flex:none;width:56px;color:var(--ua-sub);font-size:12px;line-height:20px}
            ${P} .ua-apply-val{flex:1;min-width:0}
            ${P} .ua-apply-new{display:block;font-weight:500;overflow-wrap:anywhere}
            ${P} .ua-apply-cur{display:block;overflow:hidden;color:var(--ua-muted);font-size:12px;text-overflow:ellipsis;white-space:nowrap}
            ${P} .ua-apply-cur s{text-decoration-color:var(--ua-bad);text-decoration-thickness:1.5px}
            ${P} .ua-apply-row[data-conflict="true"] .ua-apply-cur{color:var(--ua-warn)}
            ${P} .ua-exist-box{margin:0 0 10px;padding:8px 10px;border:1px solid var(--ua-border);border-radius:10px;font-size:12px}
            ${P} .ua-exist-box[data-state="bad"]{border-color:var(--ua-bad-line);background:rgba(198,40,40,.06)}
            ${P} .ua-exist-box[data-state="warn"]{border-color:var(--ua-warn);background:var(--ua-warn-soft)}
            ${P} .ua-exist-box[data-state="ok"] .ua-exist-head{color:var(--ua-ok)}
            ${P} .ua-exist-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600}
            ${P} .ua-exist{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px;margin-top:6px;color:var(--ua-text);text-decoration:none}
            ${P} .ua-exist:hover .ua-exist-name{text-decoration:underline}
            ${P} .ua-exist b{flex:none;padding:0 6px;border-radius:999px;font-size:11px;line-height:18px;font-weight:600;background:var(--ua-soft);color:var(--ua-sub)}
            ${P} .ua-exist[data-kind="same"] b{background:rgba(198,40,40,.12);color:var(--ua-bad)}
            ${P} .ua-exist[data-kind="version"] b,${P} .ua-exist[data-kind="maybe"] b{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-exist-name{font-weight:600;overflow-wrap:anywhere}
            ${P} .ua-exist-meta{flex-basis:100%;color:var(--ua-muted);font-size:12px}
            ${P} .ua-exist-steps{margin-top:6px;color:var(--ua-muted);font-size:11px}
            ${P} .ua-agree{flex:none;align-self:center;padding:0 8px;border:0;border-radius:999px;font-size:11px;line-height:18px;white-space:nowrap;cursor:pointer;background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-agree[data-ok="false"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-agree[aria-expanded="true"]{box-shadow:inset 0 0 0 1px currentColor}
            ${P} .ua-merge-alts{display:flex;flex-direction:column;gap:2px;padding:4px 10px 8px 34px;background:var(--ua-soft)}
            ${P} .ua-merge-alt{display:flex;align-items:baseline;gap:8px;padding:4px 6px;border:0;border-radius:6px;background:transparent;color:var(--ua-text);font-size:12px;text-align:left;cursor:pointer}
            ${P} .ua-merge-alt:hover{background:var(--ua-hover)}
            ${P} .ua-merge-alt[aria-pressed="true"]{background:var(--ua-bg)}
            ${P} .ua-merge-alt:disabled{cursor:default;color:var(--ua-muted)}
            ${P} .ua-merge-alt>span:first-child{flex:none;width:84px;color:var(--ua-sub)}
            ${P} .ua-merge-alt>span:nth-child(2){flex:1;min-width:0;overflow-wrap:anywhere}
            ${P} .ua-merge-alt>b{flex:none;width:12px;color:var(--ua-ok);font-weight:600;text-align:center}
            ${P} .ua-merge-note{padding:2px 6px 0;color:var(--ua-muted);font-size:11px}
            ${P} .ua-view-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 0 8px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-viewseg{display:inline-flex;flex:none;border:1px solid var(--ua-border);border-radius:6px;overflow:hidden}
            ${P} .ua-viewseg button{height:28px;padding:0 12px;border:0;background:transparent;color:var(--ua-sub);font-size:12px;cursor:pointer}
            ${P} .ua-viewseg button[aria-pressed="true"]{background:var(--ua-hover);color:var(--ua-text);font-weight:600}
            ${P} .ua-merge-badge{display:inline-block;margin-top:4px;padding:0 8px;border-radius:999px;font-size:11px;line-height:18px;background:var(--ua-bg);color:var(--ua-sub)}
            ${P} .ua-merge-badge[data-ok="true"]{background:var(--ua-ok-soft);color:var(--ua-ok)}
            ${P} .ua-versions{display:flex;flex-wrap:wrap;gap:6px}
            ${P} .ua-version{max-width:100%;padding:4px 8px;border:1px solid var(--ua-border);border-radius:6px;background:transparent;color:var(--ua-sub);font-size:12px;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            ${P} .ua-version b{color:var(--ua-text);font-weight:600}
            ${P} .ua-version[aria-pressed="true"]{border-color:var(--ua-select);background:var(--ua-select-soft)}
            ${P} .ua-diff{display:flex;flex-direction:column;gap:1px;margin:4px 0;padding:6px 8px;border-radius:6px;background:var(--ua-soft);font-size:12px}
            ${P} .ua-diff span{color:var(--ua-sub);overflow-wrap:anywhere}
            ${P} .ua-attr{display:inline-block;margin-top:4px;color:var(--ua-muted);font-size:11px;text-decoration:underline;text-underline-offset:2px}
            ${P} .ua-attr:hover{color:var(--ua-text)}
            ${P} .ua-covers{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
            ${P} .ua-cover{position:relative;aspect-ratio:1;padding:0;overflow:hidden;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-soft);cursor:pointer}
            ${P} .ua-cover:hover{border-color:var(--ua-select)}
            ${P} .ua-cover img{display:block;width:100%;height:100%;object-fit:cover}
            ${P} .ua-cover span{position:absolute;top:4px;left:4px;padding:0 6px;border-radius:6px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;line-height:16px}
            ${P} .ua-cover b{position:absolute;right:4px;bottom:4px;padding:0 6px;border-radius:6px;background:rgba(0,0,0,.7);color:#fff;font-size:11px;font-weight:600;line-height:16px}
            ${P} .ua-cover[data-small="true"] b{background:rgba(198,40,40,.9)}
            ${P} .ua-cover-note{margin-top:6px}
            ${P}[data-dragging="true"]{outline:2px dashed var(--ua-select);outline-offset:-6px}
            ${P} .ua-drop{display:flex;flex-direction:column;align-items:center;gap:6px;margin:6px 0 12px;padding:18px 14px;border:1.5px dashed var(--ua-border);border-radius:10px;text-align:center}
            ${P} .ua-drop b{font-size:13px}
            ${P} .ua-drop span{color:var(--ua-muted);font-size:12px;line-height:1.55}
            ${P} .ua-drop .ua-btn{margin-top:4px}
            ${P} .ua-import-card{display:flex;gap:10px;margin-bottom:8px;padding:10px;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-soft)}
            ${P} .ua-import-card[data-status="done"]{border-color:var(--ua-ok-line)}
            ${P} .ua-import-card img,${P} .ua-import-thumb{flex:none;display:grid;place-items:center;width:52px;height:52px;border-radius:6px;object-fit:cover;background:var(--ua-hover);color:var(--ua-muted)}
            ${P} .ua-import-main{flex:1;min-width:0}
            ${P} .ua-import-main b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            ${P} .ua-import-main span{display:block;color:var(--ua-muted);font-size:12px}
            ${P} .ua-import-main em{display:block;margin-top:4px;color:var(--ua-warn);font-size:12px;font-style:normal;overflow-wrap:anywhere}
            ${P} .ua-import-main em[data-bad="true"]{color:var(--ua-bad)}
            ${P} .ua-import-actions{margin-top:8px}
            ${P} .ua-import-actions .ua-btn{width:100%}
            ${P} .ua-import-done{color:var(--ua-ok);font-size:12px}
            ${P} .ua-release .ua-confirm{flex:none;align-self:center;border-color:var(--ua-select);color:var(--ua-select)}
            ${P} .ua-meter-head{display:flex;justify-content:space-between;gap:8px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-meter-head b{color:var(--ua-text)}
            ${P} .ua-meter{height:6px;margin:6px 0 10px;overflow:hidden;border-radius:6px;background:var(--ua-hover)}
            ${P} .ua-meter i{display:block;height:100%;border-radius:6px;background:var(--ua-ok);transition:width .3s ease}
            ${P} .ua-group-head{margin:12px 0 6px;font-size:12px;font-weight:600}
            ${P} .ua-group-head[data-level="bad"]{color:var(--ua-bad)}
            ${P} .ua-group-head[data-level="warn"]{color:var(--ua-warn)}
            ${P} .ua-update{display:flex;align-items:center;gap:10px;margin:-2px 12px 8px;padding:4px 4px 4px 10px;border:1px solid var(--ua-border);border-radius:8px;color:var(--ua-sub);font-size:12px}
            ${P} .ua-update span{flex:1;min-width:0}
            ${P} .ua-update b{color:var(--ua-text);font-weight:600}
            ${P} .ua-update a{color:var(--ua-accent);font-weight:500;text-decoration:none}
            ${P} .ua-update a:hover{text-decoration:underline}
            ${P} .ua-update .ua-icon-btn{width:22px;height:22px;font-size:11px}
            ${P} .ua-banner{margin:0 12px 10px;padding:10px 10px;border-radius:10px;background:var(--ua-ok-soft);color:var(--ua-ok);font-size:12px;line-height:1.55}
            ${P} .ua-banner[data-state="warn"]{background:var(--ua-warn-soft);color:var(--ua-warn)}
            ${P} .ua-banner .ua-flex{margin-top:8px}
            ${P} .ua-others{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin:-2px 12px 8px;color:var(--ua-muted);font-size:12px}
            ${P} .ua-others-label{margin-right:2px}
            ${P} .ua-other{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:22px;padding:0 8px;border:1px solid var(--ua-border);border-radius:999px;background:transparent;color:var(--ua-sub);cursor:pointer;font-size:12px}
            ${P} .ua-other:hover{border-color:var(--ua-select);color:var(--ua-text)}
            ${P} .ua-other b{max-width:120px;overflow:hidden;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
            ${P} .ua-other i{font-style:normal;color:var(--ua-muted)}
            ${P} .ua-other i[data-tone="bad"]{color:var(--ua-bad)}
            ${P} .ua-other i[data-tone="warn"]{color:var(--ua-warn)}
            ${P} .ua-other i[data-tone="ok"]{color:var(--ua-ok)}
            #${RESEARCH_ORB_ID}{background:linear-gradient(135deg,#e0473d,#a92b23);font-size:12px;letter-spacing:.02em}
            #${RESEARCH_ORB_ID} .ua-orb-badge{position:absolute;top:-6px;left:-6px;min-width:18px;height:18px;padding:0 4px;border:2px solid var(--ua-bg);border-radius:999px;background:#f0a020;color:#1b1b1b;font-size:11px;font-weight:700;line-height:14px}
            #${RESEARCH_ORB_ID} .ua-orb-badge:empty{display:none}
            ${PAL}{position:fixed;inset:0;z-index:1300;display:flex;align-items:flex-start;justify-content:center;padding-top:14vh;background:rgba(0,0,0,.38);font:var(--ua-font);font-variant-numeric:tabular-nums}
            ${PAL}[hidden]{display:none}
            ${PAL} *{box-sizing:border-box;letter-spacing:0}
            ${PAL} .ua-pal{display:flex;flex-direction:column;width:min(560px,calc(100vw - 32px));max-height:66vh;overflow:hidden;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-bg);color:var(--ua-text);box-shadow:var(--ua-shadow)}
            ${PAL} .ua-pal-input{width:100%;height:48px;padding:0 16px;border:0;border-bottom:1px solid var(--ua-border);background:transparent;color:inherit;font:inherit;font-size:14px;outline:none}
            ${PAL} .ua-pal-list{flex:1;min-height:0;overflow:auto;padding:6px}
            ${PAL} .ua-pal-group{padding:8px 10px 4px;color:var(--ua-muted);font-size:11px;font-weight:600}
            ${PAL} .ua-pal-item{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
            ${PAL} .ua-pal-item[data-active="true"]{background:var(--ua-hover)}
            ${PAL} .ua-pal-item span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            ${PAL} .ua-pal-item small{flex:none;max-width:55%;overflow:hidden;color:var(--ua-muted);font-size:12px;text-overflow:ellipsis;white-space:nowrap}
            ${PAL} .ua-pal-item img{flex:none;width:28px;height:28px;border-radius:50%;object-fit:cover;background:var(--ua-soft)}
            ${PAL} .ua-pal-empty{padding:24px;color:var(--ua-muted);text-align:center}
            ${PAL} .ua-pal-foot{display:flex;gap:14px;padding:8px 14px;border-top:1px solid var(--ua-border);color:var(--ua-muted);font-size:11px}
            #${NEW_DIALOG_ID} .ua-new{display:flex;flex-direction:column;width:min(460px,calc(100vw - 32px));max-height:76vh;overflow:hidden;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-bg);color:var(--ua-text);box-shadow:var(--ua-shadow)}
            #${NEW_DIALOG_ID} .ua-new[data-dragging="true"]{outline:2px dashed var(--ua-select);outline-offset:-6px}
            #${NEW_DIALOG_ID} .ua-new-head{display:flex;align-items:center;justify-content:space-between;padding:10px 8px 10px 16px;border-bottom:1px solid var(--ua-border)}
            #${NEW_DIALOG_ID} .ua-new-head b{font-size:14px}
            #${NEW_DIALOG_ID} .ua-new-body{flex:1;min-height:0;overflow:auto;padding:12px 16px 16px}
            #${NEW_DIALOG_ID} .ua-icon-btn{display:grid;place-items:center;width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:var(--ua-sub);cursor:pointer}
            #${NEW_DIALOG_ID} .ua-icon-btn:hover{background:var(--ua-hover);color:var(--ua-text)}
            #${NEW_DIALOG_ID} .ua-btn{height:32px;padding:0 12px;border:1px solid var(--ua-border);border-radius:6px;background:var(--ua-bg);color:var(--ua-text);cursor:pointer;font:inherit;white-space:nowrap}
            #${NEW_DIALOG_ID} .ua-btn:hover{border-color:var(--ua-select);color:var(--ua-select)}
            #${NEW_DIALOG_ID} .ua-btn-primary{border-color:var(--ua-accent);background:var(--ua-accent);color:#fff!important}
            #${NEW_DIALOG_ID} .ua-btn[disabled]{opacity:.5;cursor:default}
            #${NEW_DIALOG_ID} .ua-btn-primary[disabled]{border-color:var(--ua-border);background:var(--ua-hover);color:var(--ua-muted)!important;opacity:1}
            #${NEW_DIALOG_ID} .ua-drop{display:flex;flex-direction:column;align-items:center;gap:6px;padding:22px 14px;border:1.5px dashed var(--ua-border);border-radius:10px;text-align:center}
            #${NEW_DIALOG_ID} .ua-drop b{font-size:14px}
            #${NEW_DIALOG_ID} .ua-drop span,#${NEW_DIALOG_ID} .ua-muted{color:var(--ua-muted);font-size:12px;line-height:1.55}
            #${NEW_DIALOG_ID} .ua-new-alt{display:flex;gap:8px;margin:12px 0 8px}
            #${NEW_DIALOG_ID} .ua-new-alt .ua-btn{flex:1}
            #${NEW_DIALOG_ID} .ua-import-card{display:flex;gap:10px;margin-bottom:8px;padding:10px;border:1px solid var(--ua-border);border-radius:10px;background:var(--ua-soft)}
            #${NEW_DIALOG_ID} .ua-import-card[data-status="done"]{border-color:var(--ua-ok-line)}
            #${NEW_DIALOG_ID} .ua-import-card img,#${NEW_DIALOG_ID} .ua-import-thumb{flex:none;display:grid;place-items:center;width:56px;height:56px;border-radius:6px;object-fit:cover;background:var(--ua-hover);color:var(--ua-muted)}
            #${NEW_DIALOG_ID} .ua-import-main{flex:1;min-width:0}
            #${NEW_DIALOG_ID} .ua-import-main b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
            #${NEW_DIALOG_ID} .ua-import-main span{display:block;color:var(--ua-muted);font-size:12px}
            #${NEW_DIALOG_ID} .ua-import-main em{display:block;margin-top:4px;color:var(--ua-warn);font-size:12px;font-style:normal}
            #${NEW_DIALOG_ID} .ua-import-actions{margin-top:8px}
            #${NEW_DIALOG_ID} .ua-import-actions .ua-btn{width:100%}
            #${NEW_DIALOG_ID} .ua-import-done{color:var(--ua-ok);font-size:12px}
            #${NEW_DIALOG_ID} .ua-status-line{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:6px;background:var(--ua-soft);color:var(--ua-sub);font-size:12px}
            #${NEW_DIALOG_ID} .ua-spinner{width:12px;height:12px;border:2px solid var(--ua-border);border-top-color:var(--ua-select);border-radius:50%;animation:ua-spin .8s linear infinite}
            .ua-inline-hint{display:inline-flex;align-items:center;max-width:280px;height:22px;margin-left:8px;padding:0 10px;border:1px dashed rgba(224,71,61,.55);border-radius:999px;background:rgba(224,71,61,.07);color:#e0473d;cursor:pointer;font:12px/20px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;vertical-align:middle;white-space:nowrap}
            .ua-inline-hint span{overflow:hidden;text-overflow:ellipsis}
            .ua-inline-hint b{font-weight:600}
            .ua-inline-hint:hover{border-style:solid;background:rgba(224,71,61,.14)}
            [data-ua-dock]{transition:margin-left .2s ease}
            #upload-assistant-topbar{position:absolute;top:19px;z-index:1001;display:inline-flex;align-items:center;gap:4px;box-sizing:border-box;height:32px;padding:0 16px 0 12px;border:1px solid #c20c0c;border-radius:20px;background:rgba(194,12,12,.16);color:#fff;cursor:pointer;font:12px/30px Arial,Helvetica,"PingFang SC","Microsoft YaHei",sans-serif;white-space:nowrap;transition:background .15s}
            #upload-assistant-topbar:hover{background:#c20c0c}
            #upload-assistant-topbar .ua-tb-plus{font-size:14px;line-height:1}
            #upload-assistant-topbar .ua-tb-count{min-width:16px;height:16px;margin-left:4px;padding:0 4px;border-radius:6px;background:#fff;color:#c20c0c;font-size:11px;font-weight:700;line-height:16px;text-align:center}
            #upload-assistant-topbar .ua-tb-count:empty{display:none}
            #upload-assistant-topbar[data-mode="float"]{position:fixed;top:84px;right:14px;left:auto;box-shadow:0 6px 18px rgba(0,0,0,.3)}
            #upload-assistant-topbar[hidden]{display:none}
        `;
    }

    function ensureUiStyles() {
        if (document.getElementById('upload-assistant-styles')) return;
        const style = document.createElement('style');
        style.id = 'upload-assistant-styles';
        style.textContent = uiStyles();
        (document.head || document.documentElement).append(style);
        try { refreshTheme(); } catch (error) { /* body not ready */ }
    }

    function panelMarkup() {
        return `
            <div class="ua-head" data-role="drag-handle" title="拖动可移动面板，双击恢复停靠">
                <button class="ua-icon-btn ua-back" type="button" data-action="back" title="返回上传助手" aria-label="返回">←</button>
                <div class="ua-title">设置<span class="ua-ver">上传助手 ${escapeArtistHtml(UA_DISPLAY_VERSION)}</span></div>
                <button class="ua-icon-btn" type="button" data-action="close" title="收起为悬浮按钮" aria-label="收起面板">—</button>
            </div>
            <div class="ua-steps" role="tablist">
                <button class="ua-step" type="button" role="tab" data-action="tab" data-tab="settings">常规</button>
                <button class="ua-step" type="button" role="tab" data-action="tab" data-tab="artists">艺人库</button>
                <button class="ua-step" type="button" role="tab" data-action="tab" data-tab="status">页面自检<span class="ua-dot" data-role="health-dot"></span></button>
            </div>
            <div class="ua-body">
                <section class="ua-section" data-section="artists">
                    <div class="ua-target" data-role="target"></div>
                    <div class="ua-flex">
                        <select class="ua-select" data-role="group-select" title="当前分组" style="flex:1"></select>
                        <button class="ua-icon-btn" type="button" data-action="group-menu" title="分组与数据" aria-label="分组与数据">⋯</button>
                    </div>
                    <div class="ua-menu" data-role="group-menu" hidden>
                        <button type="button" data-action="group-new">新建分组</button>
                        <button type="button" data-action="group-rename">重命名当前分组</button>
                        <button type="button" class="ua-danger" data-action="group-delete" data-label="删除当前分组">删除当前分组</button>
                        <hr>
                        <button type="button" data-action="export-current">导出本组</button>
                        <button type="button" data-action="export-all">导出全部</button>
                        <button type="button" data-action="import">导入 JSON…</button>
                        <hr>
                        <button type="button" class="ua-danger" data-action="clear-group" data-label="清空当前分组">清空当前分组</button>
                    </div>
                    <form class="ua-inline-form" data-role="group-form" hidden>
                        <input class="ua-input" name="groupName" required placeholder="分组名称" style="flex:1">
                        <button class="ua-btn ua-btn-primary" type="submit">确定</button>
                        <button class="ua-btn ua-btn-ghost" type="button" data-action="group-form-cancel">取消</button>
                    </form>
                    <div class="ua-search">
                        <input class="ua-input" type="search" data-role="filter" placeholder="搜索艺人名、别名或 ID">
                        <span class="ua-count" data-role="count"></span>
                    </div>
                    <div class="ua-list" data-role="list"></div>
                    <button class="ua-btn ua-add-toggle" type="button" data-action="add-toggle">＋ 添加艺人</button>
                    <form class="ua-add" data-role="add-form" hidden>
                        <input class="ua-input" name="artistName" required placeholder="艺人名">
                        <input class="ua-input" name="artistId" type="number" min="1" required placeholder="艺人 ID">
                        <button class="ua-btn ua-btn-primary" type="submit">添加</button>
                    </form>
                    <input type="file" accept="application/json,.json" data-role="import-file" hidden>
                </section>
                <section class="ua-section" data-section="settings" hidden>
                    <div data-role="default-settings"></div>
                    <div class="ua-group-title">资料查询</div>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="autoSearch"><span>读到标签后自动查询资料</span></label>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="autoFill"><span>高可信时自动填入空白项</span></label>
                    <div class="ua-sub-title">一起查的来源（Discogs 填了 token 就查）</div>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="bandcamp"><span>Bandcamp</span></label>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="musicbrainz"><span>MusicBrainz（含 Cover Art Archive 封面）</span></label>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="apple"><span>Apple Music</span></label>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="deezer"><span>Deezer</span></label>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="vocadb"><span>VocaDB / TouhouDB / UtaiteDB</span></label>
                    <div class="ua-hint">满足任一条就算高可信：标签里有 Discogs ID，资料来源里有 Discogs 或 Bandcamp 链接，或者只有一个版本的曲目数和时长都吻合（没有时长就看曲名）。多个来源时按合并后的值填，只填空白项，填完可以撤销。</div>
                    <div class="ua-group-title">艺人核对</div>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="autoCompareTracks"><span>核对后自动比对曲目</span></label>
                    <div class="ua-hint">只比可信度为“中”、并且有 Discogs 页面或 MusicBrainz 记录的艺人，每张专辑最多 6 位。这样能多绑定一些艺人，每位多花几秒。关掉后，可以在艺人卡片上手动点“比对曲目”。</div>
                    <label class="ua-switch"><input type="checkbox" data-discogs-setting="strictNames"><span>只凭同名找到的资料不给高可信</span></label>
                    <div class="ua-hint">默认关闭。打开后，Discogs 上唯一同名的艺人、Bandcamp 上唯一同名的页面、流媒体上的同名艺人页，要能和这张专辑联系起来（作品里有这张专辑或同厂牌的；或网易云页面上有同厂牌、有这张专辑其他艺人的作品，或已有这张专辑的曲目），才给“高”，否则最多给“中”，留给你确认。更不容易绑错同名的人，但合辑里要手动确认的艺人会多不少。</div>
                    <div class="ua-group-title">Discogs token</div>
                    <div class="ua-field" style="margin-top:8px">
                        <label>个人 token（Discogs 从 2026 年 12 月 1 日起要求登录才能查，不填就不查 Discogs）</label>
                        <input class="ua-input" type="password" data-role="discogs-token" placeholder="在 Discogs 设置 → Developers 生成" autocomplete="off" style="width:100%">
                    </div>
                    <div class="ua-hint" style="margin-left:0">额度所有上传页共用（Discogs 限 60 次/分钟，脚本按 50 次排队）。含 Discogs 结果的查询缓存 6 小时，其余 14 天。本脚本与 Discogs 无关联，也未获 Discogs 认可或赞助。</div>
                </section>
                <section class="ua-section" data-section="status" hidden>
                    <div class="ua-group-title">当前专辑</div>
                    <div data-role="status-summary"></div>
                    <div class="ua-group-title">页面兼容性 <span data-role="health-summary"></span></div>
                    <div data-role="health-list"></div>
                    <button class="ua-btn ua-full" type="button" data-action="self-check">重新自检</button>
                </section>
            </div>
        `;
    }

    // Two-click confirmation instead of blocking confirm() dialogs.
    function armConfirm(id, onReset) {
        clearTimeout(state.confirmTimer);
        state.confirmArm = { id, until: Date.now() + 3000 };
        state.confirmTimer = setTimeout(() => {
            state.confirmArm = null;
            onReset?.();
        }, 3000);
    }

    function isConfirmArmed(id) {
        return state.confirmArm?.id === id && Date.now() < state.confirmArm.until;
    }

    function resetMenuConfirm(panel) {
        for (const button of panel.querySelectorAll('.ua-menu [data-label]')) {
            button.textContent = button.dataset.label;
            delete button.dataset.confirm;
        }
    }

    function confirmMenuAction(panel, button, id, run) {
        if (isConfirmArmed(id)) {
            state.confirmArm = null;
            resetMenuConfirm(panel);
            panel.querySelector('[data-role="group-menu"]').hidden = true;
            run();
            return;
        }
        resetMenuConfirm(panel);
        armConfirm(id, () => resetMenuConfirm(panel));
        button.dataset.confirm = 'true';
        button.textContent = '再次点击确认';
    }

    function openGroupForm(panel, mode, value = '') {
        const form = panel.querySelector('[data-role="group-form"]');
        form.dataset.mode = mode;
        form.hidden = false;
        panel.querySelector('[data-role="group-menu"]').hidden = true;
        const input = form.elements.groupName;
        input.value = value;
        input.placeholder = mode === 'rename' ? '新的分组名称' : '新分组名称';
        setTimeout(() => { input.focus(); input.select(); }, 0);
    }

    function applyPanelTab(panel = document.getElementById(ARTIST_PANEL_ID)) {
        if (!panel) return;
        const tab = ['artists', 'settings', 'status'].includes(state.panelTab) ? state.panelTab : 'artists';
        for (const button of panel.querySelectorAll('[data-action="tab"]')) button.setAttribute('aria-selected', String(button.dataset.tab === tab));
        for (const section of panel.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== tab;
    }

    function applyArtistPanelPosition() {
        applyPanelGeometry(document.getElementById(ARTIST_PANEL_ID));
        applyDock();
    }

    function bindPanelDrag(panel) {
        const handle = panel.querySelector('[data-role="drag-handle"]');
        let drag = null;
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.target.closest('button')) return;
            const rect = panel.getBoundingClientRect();
            drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
            handle.setPointerCapture?.(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (!drag || drag.id !== event.pointerId) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
            if (!drag.moved) return;
            state.researchPosition = { left: drag.left + dx, top: drag.top + dy };
            applyArtistPanelPosition();
        });
        const end = event => {
            if (!drag || drag.id !== event.pointerId) return;
            const moved = drag.moved;
            drag = null;
            handle.releasePointerCapture?.(event.pointerId);
            if (moved) persistArtistUi();
        };
        handle.addEventListener('pointerup', end);
        handle.addEventListener('pointercancel', end);
        handle.addEventListener('dblclick', event => {
            if (event.target.closest('button')) return;
            state.researchPosition = null;
            applyArtistPanelPosition();
            persistArtistUi();
        });
    }

    function ensureArtistPanel() {
        if (document.getElementById(ARTIST_PANEL_ID)) return;
        ensureUiStyles();
        const panel = document.createElement('aside');
        panel.id = ARTIST_PANEL_ID;
        panel.setAttribute('aria-label', 'Upload Assistant');
        panel.innerHTML = panelMarkup();
        panel.hidden = !state.artistPanelOpen;

        panel.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button || !panel.contains(button)) return;
            const action = button.dataset.action;
            const key = button.dataset.artistKey;
            const menu = panel.querySelector('[data-role="group-menu"]');
            if (action !== 'group-menu' && !button.closest('.ua-menu')) menu.hidden = true;
            if (action === 'close') {
                setArtistPanelOpen(false);
                setResearchOpen(false);
            } else if (action === 'back') {
                openSettings(false);
            } else if (action === 'tab') {
                state.panelTab = button.dataset.tab;
                persistArtistUi();
                applyPanelTab(panel);
                if (state.panelTab === 'status') renderArtistPanel();
            } else if (action === 'fill') {
                const artist = state.artistPool.artists.find(item => artistKey(item) === key);
                if (artist) fillArtist(artist);
            } else if (action === 'delete') {
                if (isConfirmArmed(`artist:${key}`)) {
                    state.confirmArm = null;
                    deleteArtist(key);
                } else {
                    armConfirm(`artist:${key}`, renderArtistPanel);
                    renderArtistPanel();
                }
            } else if (action === 'aliases') {
                editArtistAliases(key);
            } else if (action === 'alias-save') {
                const input = panel.querySelector('[data-role="alias-input"]');
                saveArtistAliases(key, input ? input.value : '', panel.querySelector('[data-role="namesake-input"]')?.checked);
            } else if (action === 'alias-cancel') {
                state.aliasEditingKey = null;
                renderArtistPanel();
            } else if (action === 'group-menu') {
                menu.hidden = !menu.hidden;
                resetMenuConfirm(panel);
            } else if (action === 'group-new') {
                openGroupForm(panel, 'create');
            } else if (action === 'group-rename') {
                const group = activeGroup();
                if (group.id === DEFAULT_GROUP_ID) showToast('“未分组”不能重命名', 'error');
                else openGroupForm(panel, 'rename', group.name);
            } else if (action === 'group-delete') {
                const group = activeGroup();
                if (group.id === DEFAULT_GROUP_ID) showToast('“未分组”不能删除', 'error');
                else confirmMenuAction(panel, button, `group-delete:${group.id}`, () => {
                    deleteArtistGroup(group.id);
                    showToast(`已删除分组“${group.name}”，其中艺人已移入“未分组”`, 'success');
                });
            } else if (action === 'clear-group') {
                const group = activeGroup();
                confirmMenuAction(panel, button, `clear-group:${group.id}`, () => {
                    state.artistPool.artists = state.artistPool.artists.filter(entry => entry.groupId !== group.id);
                    persistArtistPool();
                    showToast(`已清空分组“${group.name}”`, 'success');
                });
            } else if (action === 'export-current') {
                exportArtistPool('current');
            } else if (action === 'export-all') {
                exportArtistPool('all');
            } else if (action === 'import') {
                panel.querySelector('[data-role="import-file"]').click();
            } else if (action === 'group-form-cancel') {
                panel.querySelector('[data-role="group-form"]').hidden = true;
            } else if (action === 'add-toggle') {
                const form = panel.querySelector('[data-role="add-form"]');
                form.hidden = !form.hidden;
                if (!form.hidden) setTimeout(() => form.elements.artistName.focus(), 0);
            } else if (action === 'update-check-now') {
                checkForUpdateNow(button);
            } else if (action === 'apply-defaults') {
                if (!applyConfiguredDefaults(true)) showToast('没有找到网易云专辑表单，请刷新页面后再试', 'error');
                else showToast('默认设置已应用到页面', 'success');
            } else if (action === 'self-check') {
                const report = runSelfCheck();
                const failed = report.checks.filter(check => !check.ok && check.required);
                showToast(failed.length ? `兼容性自检：${failed.length} 项异常` : '兼容性自检通过', failed.length ? 'error' : 'success', 4000);
            }
        });
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape' && state.aliasEditingKey && event.target.matches?.('[data-role="alias-input"]')) {
                state.aliasEditingKey = null;
                renderArtistPanel();
            } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target.matches?.('[data-role="alias-input"]')) {
                saveArtistAliases(state.aliasEditingKey, event.target.value);
            }
        });
        panel.querySelector('[data-role="group-select"]').addEventListener('change', event => {
            state.activeGroupId = event.target.value;
            state.artistFilter = '';
            panel.querySelector('[data-role="filter"]').value = '';
            persistArtistUi();
            renderArtistPanel();
            renderArtistPopover();
        });
        panel.addEventListener('change', event => {
            const select = event.target.closest('[data-action="move"]');
            if (select) moveArtistToGroup(select.dataset.artistKey, select.value);
            const setting = event.target.dataset.setting;
            if (setting === 'autoFillTrackArtists') {
                state.defaults.autoFillTrackArtists = event.target.checked;
                persistDefaults();
                if (event.target.checked) resetPatchPolling(10000);
            } else if (setting === 'autoLocateReleaseDate') {
                state.defaults.autoLocateReleaseDate = event.target.checked;
                persistDefaults();
                if (event.target.checked) scheduleReleaseDateFromTags(0);
            } else if (setting === 'trimLeadingWhitespace') {
                state.defaults.trimLeadingWhitespace = event.target.checked;
                persistDefaults();
            } else if (setting === 'autoAppendClipboardSources') {
                state.defaults.autoAppendClipboardSources = event.target.checked;
                persistDefaults();
            } else if (setting === 'coverUpscale') {
                state.defaults.coverUpscale = event.target.checked;
                persistDefaults();
            } else if (setting === 'coverPad') {
                state.defaults.coverPad = event.target.value;
                persistDefaults();
            } else if (setting === 'coverMaxSide') {
                state.defaults.coverMaxSide = Number(event.target.value);
                persistDefaults();
            } else if (setting === 'cropJpeg' || setting === 'uploadTimeout') {
                state.defaults[setting] = event.target.checked;
                persistDefaults();
            } else if (setting === 'updateCheck') {
                state.defaults.updateCheck = event.target.checked;
                persistDefaults();
                renderUpdateNotice();
                if (event.target.checked) checkForUpdate().catch(() => {});
            } else if (setting === 'syncAlbumFields' || setting === 'autoTrackOrder') {
                state.defaults[setting] = event.target.checked;
                if (setting === 'syncAlbumFields') state.albumSnapshot = null;
                persistDefaults();
            } else if (setting === 'albumType' || setting === 'language') {
                state.defaults[setting] = event.target.value;
                persistDefaults();
                scheduleConfiguredDefaults();
            } else if (setting === 'genre') {
                const selected = [...panel.querySelectorAll('[data-setting="genre"]:checked')].map(input => Number(input.value));
                if (selected.length > 3) {
                    event.target.checked = false;
                    showToast('网易云最多选 3 个曲风，请先删掉一个', 'error');
                    return;
                }
                state.defaults.genreIds = selected;
                persistDefaults();
                scheduleConfiguredDefaults();
            }
        });
        panel.querySelector('[data-role="discogs-token"]').addEventListener('change', event => {
            state.discogs.token = event.target.value.trim();
            persistDiscogsSettings();
            showToast(state.discogs.token ? '已保存 Discogs token' : '已清除 Discogs token', 'success');
        });
        for (const input of panel.querySelectorAll('[data-discogs-setting]')) {
            input.addEventListener('change', event => {
                state.discogs[event.target.dataset.discogsSetting] = event.target.checked;
                persistDiscogsSettings();
            });
        }
        panel.querySelector('[data-role="filter"]').addEventListener('input', event => {
            state.artistFilter = event.target.value;
            renderArtistPanel();
        });
        panel.querySelector('[data-role="group-form"]').addEventListener('submit', event => {
            event.preventDefault();
            const form = event.currentTarget;
            const name = form.elements.groupName.value;
            const ok = form.dataset.mode === 'rename' ? renameArtistGroup(state.activeGroupId, name) : Boolean(createArtistGroup(name));
            if (ok) { form.reset(); form.hidden = true; }
        });
        panel.querySelector('[data-role="import-file"]').addEventListener('change', event => {
            importArtistPool(event.target.files?.[0]);
            event.target.value = '';
        });
        panel.querySelector('[data-role="add-form"]').addEventListener('submit', event => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const entry = makeArtistEntry(data.get('artistName'), data.get('artistId'));
            if (!entry) return;
            const existing = state.artistPool.artists.find(item => artistKey(item) === artistKey(entry));
            if (existing) {
                existing.artistName = entry.artistName;
                existing.normalizedName = entry.normalizedName;
                existing.groupId = state.activeGroupId;
                existing.updatedAt = Date.now();
                persistArtistPool();
            } else rememberArtist(entry.artistName, entry.artistId);
            form.reset();
            showToast(`已添加 ${entry.artistName}（${entry.artistId}）`, 'success');
            form.elements.artistName.focus();
        });
        bindPanelDrag(panel);
        document.body.append(panel);
        applyPanelTab(panel);
        ensureArtistOrb();
        setArtistPanelOpen(state.artistPanelOpen, false);
        renderArtistPanel();
        window.addEventListener('resize', applyArtistPanelPosition);
    }

    function setArtistPanelOpen(open, save = true) {
        state.artistPanelOpen = Boolean(open);
        const panel = document.getElementById(ARTIST_PANEL_ID);
        if (panel) panel.hidden = !state.artistPanelOpen;
        if (state.artistPanelOpen) {
            applyArtistPanelPosition();
            renderArtistPanel();
        }
        syncLauncher();
        if (save) persistArtistUi();
    }

    function applyArtistOrbPosition() {
        const orb = document.getElementById(ARTIST_ORB_ID);
        if (!orb) return;
        const size = 44;
        const saved = state.artistOrbPosition;
        const left = saved ? Math.max(8, Math.min(saved.left, window.innerWidth - size - 8)) : window.innerWidth - size - 18;
        const top = saved ? Math.max(8, Math.min(saved.top, window.innerHeight - size - 8)) : 132;
        orb.style.left = `${left}px`;
        orb.style.top = `${top}px`;
        orb.style.right = 'auto';
        orb.style.bottom = 'auto';
    }

    // 3.0: one launcher (the research orb) opens everything; the settings and
    // the artist library are a sub-page of the panel.
    function ensureArtistOrb() {}

    // Re-rendering identical markup would close an open <select> or reset a
    // focused control whenever the page mutates, so only write real changes.
    function setHtmlIfChanged(element, html) {
        if (!element || element.__uaaHtml === html) return false;
        element.__uaaHtml = html;
        element.innerHTML = html;
        return true;
    }

    function releaseDateHint() {
        const tags = activeTags();
        const years = albumLevelYears(tags);
        if (years.length > 1) return '文件年份不一致，已暂停定位';
        if (!years.length) return tags.some(item => normalizeReleaseYear(item?.year)) ? '只有少数文件带年份，没有定位' : '尚未读取到发行年份';
        const dates = [...new Set(albumLevelPool(tags, item => normalizeReleaseYear(item.year)).filter(item => item?.year).map(item => item.releaseDate || ''))];
        const fullDate = dates.length === 1 && dates[0] ? `，标签里的完整日期是 ${dates[0]}` : '';
        return `已读取年份：${years[0]}${fullDate}`;
    }

    function renderDefaultSettings() {
        const root = document.querySelector(`#${ARTIST_PANEL_ID} [data-role="default-settings"]`);
        if (!root || !state.defaults) return;
        const selectedGenres = new Set(state.defaults.genreIds);
        const languageOptions = availableLanguageOptions();
        const genreOptions = availableGenreOptions();
        const toggle = (setting, label) => `<label class="ua-switch"><input type="checkbox" data-setting="${setting}"${state.defaults[setting] ? ' checked' : ''}><span>${label}</span></label>`;
        setHtmlIfChanged(root, `
            <div class="ua-group-title">自动行为</div>
            ${toggle('autoFillTrackArtists', '按音频标签匹配并填充曲目艺人')}
            ${toggle('autoLocateReleaseDate', '按音频标签填写发行时间（只有年份时定位到 1 月 1 日）')}
            <div class="ua-hint">${escapeArtistHtml(releaseDateHint())}</div>
            ${toggle('autoAppendClipboardSources', '从剪贴板追加专辑页链接到资料来源（Discogs、Bandcamp、MusicBrainz、Apple Music、Deezer、VocaDB 系、RYM）')}
            ${toggle('trimLeadingWhitespace', '自动清理输入内容开头的空格')}
            ${toggle('autoTrackOrder', '上传后按标签曲序排列曲目')}
            ${toggle('syncAlbumFields', '改专辑艺人、语种、曲风时同步到已上传的曲目')}
            <div class="ua-group-title">专辑图片</div>
            ${toggle('coverUpscale', '封面小于 500×500 时放大到 500×500（网易云最低 320×320）')}
            <div class="ua-field" style="margin:4px 0 0 40px"><label>不是正方形的封面</label><select class="ua-select" data-setting="coverPad" style="width:100%">
                ${[['blur', '补成正方形：模糊背景'], ['edge', '补成正方形：边缘颜色'], ['none', '不补边，自己在裁剪框里选']].map(([value, label]) => `<option value="${value}"${state.defaults.coverPad === value ? ' selected' : ''}>${label}</option>`).join('')}
            </select></div>
            <div class="ua-field" style="margin:4px 0 0 40px"><label>封面上传尺寸上限（越大，网易云上传和裁剪越慢）</label><select class="ua-select" data-setting="coverMaxSide" style="width:100%">
                ${[[1000, '1000×1000（最快）'], [1400, '1400×1400（推荐）'], [2000, '2000×2000'], [0, '不缩小（保持原图，只在放大或补边时重画）']].map(([value, label]) => `<option value="${value}"${Number(state.defaults.coverMaxSide) === value ? ' selected' : ''}>${label}</option>`).join('')}
            </select></div>
            ${toggle('cropJpeg', '裁剪后的封面用 JPEG 上传')}
            <div class="ua-muted" style="margin:2px 0 6px 40px;font-size:12px;line-height:1.5">在裁剪框点“确定”后，网易云会把裁剪图转成 PNG 再传一次，图越大卡得越久。缩小并转成 JPEG 能快一些，画质会略有损失。想传高清原图，就把上限选“不缩小”，补边选“不补边”，再关掉这一项。</div>
            <div class="ua-group-title">上传</div>
            ${toggle('uploadTimeout', '网易云上传卡住时自动重试')}
            <div class="ua-muted" style="margin:2px 0 6px 40px;font-size:12px;line-height:1.5">网易云上传出错时会自己换服务器重试，但卡住又不报错时会一直等下去（常见的是停在 22%）。开启后，一块数据超时（至少 15 秒，大块按 64 KB/s 计算）就按出错处理，让它重试。封面和音频都适用。</div>
            <div class="ua-group-title">更新</div>
            ${toggle('updateCheck', '有新版本时在面板顶部提醒')}
            <div class="ua-muted" style="margin:2px 0 6px 40px;font-size:12px;line-height:1.5">每 12 小时最多向 GitHub 问一次最新版本号，不带 Cookie，也不带页面上的任何内容。Tampermonkey 自己也会按设置检查更新，这里只是提醒。</div>
            <div class="ua-flex" style="margin:0 0 6px 40px"><button class="ua-btn" type="button" data-action="update-check-now">现在检查</button><span class="ua-muted" style="font-size:12px">当前 ${escapeArtistHtml(UA_DISPLAY_VERSION)}</span></div>
            <div class="ua-group-title">专辑默认值</div>
            <div class="ua-field-grid">
                <div class="ua-field"><label>类型</label><select class="ua-select" data-setting="albumType">
                    ${ALBUM_TYPE_OPTIONS.map(value => `<option value="${escapeArtistHtml(value)}"${value === state.defaults.albumType ? ' selected' : ''}>${escapeArtistHtml(value)}</option>`).join('')}
                </select></div>
                <div class="ua-field"><label>语种</label><select class="ua-select" data-setting="language">
                    <option value=""${state.defaults.language ? '' : ' selected'}>不自动填</option>
                    ${languageOptions.map(value => `<option value="${escapeArtistHtml(value)}"${value === state.defaults.language ? ' selected' : ''}>${escapeArtistHtml(value)}</option>`).join('')}
                </select></div>
            </div>
            <div class="ua-group-title">曲风 <span>已选 ${selectedGenres.size} / 3${selectedGenres.size ? '' : '，不选就不自动填'}</span></div>
            <div class="ua-chips">
                ${genreOptions.map(option => `<label class="ua-chip"><input type="checkbox" data-setting="genre" value="${option.id}"${selectedGenres.has(option.id) ? ' checked' : ''}><span>${escapeArtistHtml(option.name)}</span></label>`).join('')}
            </div>
            <div class="ua-sticky"><button class="ua-btn ua-btn-primary" type="button" data-action="apply-defaults">立即应用到页面</button></div>
        `);
    }

    function artistRowMarkup(entry) {
        const key = escapeArtistHtml(artistKey(entry));
        const editing = state.aliasEditingKey === artistKey(entry);
        const armed = isConfirmArmed(`artist:${artistKey(entry)}`);
        const aliases = entry.aliases || [];
        return `
            <div class="ua-item" data-editing="${editing}">
                <div class="ua-item-main">
                    <button class="ua-fill" type="button" data-action="fill" data-artist-key="${key}" title="填入当前聚焦的艺人输入框">
                        <span class="ua-name">${escapeArtistHtml(entry.artistName)}</span>
                        <span class="ua-meta"><span class="ua-id" data-missing="${entry.artistId === null}">${entry.artistId === null ? 'ID 未记录' : entry.artistId}</span>${entry.namesake ? '<span class="ua-pool-tag" title="这个名字有同名歌手：按名字不自动填，只认 Discogs / MusicBrainz 编号">同名</span>' : ''}${aliases.length ? `<span class="ua-alias-text">别名 ${escapeArtistHtml(aliases.join(' / '))}</span>` : ''}</span>
                    </button>
                    <div class="ua-actions">
                        <button class="ua-mini" type="button" data-action="aliases" data-artist-key="${key}" title="编辑别名和同名标记">编辑</button>
                        <select class="ua-select" data-action="move" data-artist-key="${key}" title="移动到分组">
                            ${state.artistPool.groups.map(group => `<option value="${escapeArtistHtml(group.id)}"${group.id === entry.groupId ? ' selected' : ''}>${escapeArtistHtml(group.name)}</option>`).join('')}
                        </select>
                        <button class="ua-mini" type="button" data-action="delete" data-artist-key="${key}"${armed ? ' data-confirm="true"' : ''} title="删除（需点击两次）">${armed ? '确认' : '删除'}</button>
                    </div>
                </div>
                ${editing ? `
                <div class="ua-editor">
                    <textarea class="ua-textarea" data-role="alias-input" placeholder="每行一个别名，也可用分号分隔">${escapeArtistHtml(aliases.join('\n'))}</textarea>
                    <label class="ua-switch"><input type="checkbox" data-role="namesake-input"${entry.namesake ? ' checked' : ''}><span>有同名歌手：按名字不自动填，只认来源编号</span></label>
                    ${refList(entry, 'discogs').length || refList(entry, 'mb').length ? `<div class="ua-muted">已记的来源编号：${[refList(entry, 'discogs').length ? `Discogs ${refList(entry, 'discogs').join('、')}` : '', refList(entry, 'mb').length ? `MusicBrainz ${refList(entry, 'mb').length} 个` : ''].filter(Boolean).join(' · ')}</div>` : ''}
                    <div class="ua-flex">
                        <button class="ua-btn ua-btn-ghost" type="button" data-action="alias-cancel">取消</button>
                        <button class="ua-btn ua-btn-primary" type="button" data-action="alias-save" data-artist-key="${key}">保存</button>
                    </div>
                </div>` : ''}
            </div>`;
    }

    function renderArtistPanel() {
        const panel = document.getElementById(ARTIST_PANEL_ID);
        if (!panel) return;
        if (!state.artistPool.groups.some(group => group.id === state.activeGroupId)) state.activeGroupId = DEFAULT_GROUP_ID;
        const query = normalizeArtistName(state.artistFilter);
        const idQuery = normalizeText(state.artistFilter);
        const entries = groupArtists().filter(entry =>
            !query || entry.normalizedName.includes(query) || entry.normalizedAliases.some(alias => alias.includes(query)) ||
            String(entry.artistId ?? '').includes(idQuery));
        const groupSelect = panel.querySelector('[data-role="group-select"]');
        setHtmlIfChanged(groupSelect, state.artistPool.groups.map(group =>
            `<option value="${escapeArtistHtml(group.id)}">${escapeArtistHtml(group.name)}（${groupArtists(group.id).length}）</option>`
        ).join(''));
        if (groupSelect.value !== state.activeGroupId) groupSelect.value = state.activeGroupId;
        const target = panel.querySelector('[data-role="target"]');
        const input = activeArtistInput();
        const targetLabel = input ? `点击艺人即可填入${artistTargetLabel()}` : '先聚焦艺人输入框，再点击艺人填入';
        if (target.textContent !== targetLabel) target.textContent = targetLabel;
        target.dataset.active = String(Boolean(input));
        renderDefaultSettings();
        renderDiscogsSettings(panel);
        renderHealth();
        renderStatusSummary();
        const count = panel.querySelector('[data-role="count"]');
        const countLabel = query || idQuery ? `${entries.length} / ${groupArtists().length}` : `${groupArtists().length} 位`;
        if (count.textContent !== countLabel) count.textContent = countLabel;
        setHtmlIfChanged(panel.querySelector('[data-role="list"]'), entries.length
            ? entries.map(artistRowMarkup).join('')
            : `<div class="ua-empty">${query || idQuery ? '没有匹配的艺人' : '这个分组还没有艺人。<br>在网易云艺人搜索中选择艺人会自动记录，也可以手动添加。'}</div>`);
        if (state.aliasEditingKey && !panel.__uaaAliasFocused) {
            const textarea = panel.querySelector('[data-role="alias-input"]');
            if (textarea) { textarea.focus(); panel.__uaaAliasFocused = true; }
        }
        if (!state.aliasEditingKey) panel.__uaaAliasFocused = false;
    }

    function renderDiscogsSettings(panel) {
        for (const input of panel.querySelectorAll('[data-discogs-setting]')) {
            const checked = Boolean(state.discogs[input.dataset.discogsSetting]);
            if (input.checked !== checked) input.checked = checked;
        }
        const token = panel.querySelector('[data-role="discogs-token"]');
        if (token && document.activeElement !== token && token.value !== state.discogs.token) token.value = state.discogs.token;
        const mode = panel.querySelector('[data-role="discogs-mode"]');
        const modeText = state.discogs.token ? '已使用 token · 60 次/分钟' : '未填 token · 不查 Discogs';
        if (mode && mode.textContent !== modeText) mode.textContent = modeText;
    }

    function renderStatusSummary() {
        const root = document.querySelector(`#${ARTIST_PANEL_ID} [data-role="status-summary"]`);
        if (!root || state.panelTab !== 'status') return;
        const tags = activeTags();
        const albums = [...new Set(tags.map(item => normalizeText(item?.album)).filter(Boolean))];
        const withArtists = tags.filter(item => item?.artists?.length).length;
        const cover = tags.find(item => item?.picture)?.picture;
        const majorityAlbum = majorityTagValue(tags.map(item => item?.album), tags.length);
        const albumText = majorityAlbum || (albums.length > 1 ? `${albums.length} 个不同专辑名` : albums[0] || '未读取到');
        const albumNote = majorityAlbum ? (albums.length > 1 ? `（${albums.length} 种写法，按过半的那个填）` : '')
            : albums.length > 1 ? '（不一致，没有过半的写法，未自动填写）' : albums.length ? '（带这个标签的文件不到一半，未自动填写）' : '';
        if (!tags.length) {
            setHtmlIfChanged(root, '<div class="ua-empty">还没有读取到音频标签。<br>在歌曲列表中上传音频后，这里会显示专辑名、年份和封面。</div>');
            return;
        }
        setHtmlIfChanged(root, `
            <div class="ua-stats">
                <div class="ua-stat"><b>${tags.length}</b><small>已读取标签的曲目</small></div>
                <div class="ua-stat"><b>${withArtists}</b><small>带艺人标签</small></div>
                <div class="ua-stat ua-stat-wide"><b title="${escapeArtistHtml(albumText)}">${escapeArtistHtml(albumText)}</b><small>专辑名${albumNote}</small></div>
                <div class="ua-stat ua-stat-wide"><b>${escapeArtistHtml(releaseDateHint().replace(/^已读取年份：/, ''))}</b><small>发行年份</small></div>
                <div class="ua-stat ua-stat-wide"><b>${cover ? `${escapeArtistHtml(cover.type.replace('image/', '').toUpperCase())} · ${Math.round(cover.size / 1024)} KB` : '无内嵌封面'}</b><small>封面</small></div>
            </div>
        `);
    }

    // =========================================================
    // 页面兼容性自检：网易云改版时快速定位失效的依赖
    // =========================================================
    function runSelfCheck() {
        const check = (label, required, test) => {
            let ok = false;
            let detail = '';
            try {
                const value = test();
                ok = Boolean(value);
                if (typeof value === 'string') detail = value;
            } catch (error) { detail = error?.message || String(error); }
            return { label, required, ok, detail };
        };
        // The track table only gets a React data source once tracks are added,
        // so it is only a hard requirement after audio files were selected.
        const trackTableRequired = cache.size > 0;
        const checks = [
            check('专辑表单 (Ant Form)', true, () => findAlbumFormInstance()),
            check('曲目表格数据源', trackTableRequired, () => {
                const count = collectJaComponents().length;
                return count ? `${count} 个` : (trackTableRequired ? false : '添加曲目后检测');
            }),
            check('专辑名输入框', true, () => getAlbumNameInput()),
            check('资料来源输入框', true, () => getSourceInput()),
            check('封面上传控件', true, () => getCoverInput()),
            check('专辑艺人输入框', true, () => document.getElementById('artistIds')),
            check('发行时间组件', true, () => findDateGenerateConfig() || makeReleaseDate(2000)),
            check('Artist 官方名查询', true, () => {
                if (findArtistSearchFunction()) return `内部模块 ${state.artistSearchSource}`;
                const input = document.getElementById('artistIds');
                for (let fiber = findReactFiber(input); fiber; fiber = fiber.return) {
                    const props = fiber.memoizedProps || {};
                    if (typeof props.onSearch === 'function' && props.filterOption === false) return 'React 搜索回调';
                }
                return false;
            }),
            check('音频标签库 jsmediatags', false, () => typeof jsmediatags !== 'undefined'),
            check('语种目录', false, () => state.languageOptions.length ? `${state.languageOptions.length} 项` : false),
            check('曲风目录', false, () => state.genreOptions.length ? `${state.genreOptions.length} 项` : false)
        ];
        state.healthReport = { at: Date.now(), checks };
        renderHealth();
        const failed = checks.filter(item => item.required && !item.ok);
        if (failed.length) log('Health', `Self-check: ${failed.map(item => item.label).join(', ')} unavailable`, checks);
        else log('Health', 'Self-check passed', checks);
        return state.healthReport;
    }

    function renderHealth() {
        const report = state.healthReport;
        const orb = document.getElementById(RESEARCH_ORB_ID);
        const failed = report ? report.checks.filter(item => item.required && !item.ok).length : 0;
        if (orb) {
            if (report && failed) orb.dataset.health = 'bad'; else delete orb.dataset.health;
            orb.title = report && failed ? `上传助手：${failed} 项页面兼容性异常，在设置 → 页面自检里查看` : '打开上传助手，拖动可移动位置';
        }
        const panel = document.getElementById(ARTIST_PANEL_ID);
        if (!panel || !report) return;
        const dot = panel.querySelector('[data-role="health-dot"]');
        if (dot) dot.dataset.state = failed ? 'bad' : 'ok';
        const summary = panel.querySelector('[data-role="health-summary"]');
        const summaryText = failed ? `· ${failed} 项异常` : '· 正常';
        if (summary && summary.textContent !== summaryText) summary.textContent = summaryText;
        setHtmlIfChanged(panel.querySelector('[data-role="health-list"]'), report.checks.map(item => {
            const stateName = item.ok ? 'ok' : item.required ? 'bad' : 'warn';
            return `<div class="ua-check" data-state="${stateName}"><i>${item.ok ? '✓' : '!'}</i><span>${escapeArtistHtml(item.label)}${item.required ? '' : '（可选）'}</span><small title="${escapeArtistHtml(item.detail)}">${escapeArtistHtml(item.detail)}</small></div>`;
        }).join(''));
    }

    function ensureArtistPopover() {
        let popover = document.getElementById(ARTIST_POPOVER_ID);
        if (popover) return popover;
        ensureUiStyles();
        popover = document.createElement('section');
        popover.id = ARTIST_POPOVER_ID;
        popover.hidden = true;
        popover.setAttribute('role', 'dialog');
        popover.innerHTML = `
            <div class="uaa-pop-head">
                <div class="uaa-pop-title" data-role="popover-title"></div>
                <div class="uaa-pop-scope" role="group" aria-label="搜索范围">
                    <button type="button" data-action="scope" data-scope="group">本组</button>
                    <button type="button" data-action="scope" data-scope="all">全部</button>
                </div>
                <button class="ua-icon-btn" type="button" data-action="popover-close" title="关闭（Esc）" aria-label="关闭快捷选择">×</button>
            </div>
            <input class="ua-input uaa-pop-search" type="search" data-role="popover-search" placeholder="筛选艺人名、别名或艺人 ID" aria-label="筛选艺人">
            <div class="uaa-pop-list" data-role="popover-list" role="listbox"></div>
            <div class="uaa-pop-foot">↑ ↓ 选择 · Enter 填入 · Esc 关闭</div>
        `;
        popover.addEventListener('pointerdown', event => {
            // Keep focus in the search box so keyboard navigation keeps working.
            if (event.target.closest('button')) event.preventDefault();
        });
        popover.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button) return;
            if (button.dataset.action === 'popover-close') return hideArtistPopover();
            if (button.dataset.action === 'scope') {
                state.popoverScope = button.dataset.scope === 'all' ? 'all' : 'group';
                state.popoverIndex = 0;
                persistArtistUi();
                renderArtistPopover();
                popover.querySelector('[data-role="popover-search"]').focus();
                return;
            }
            const artist = state.artistPool.artists.find(item => artistKey(item) === button.dataset.artistKey);
            if (artist) fillArtist(artist);
        });
        popover.querySelector('[data-role="popover-search"]').addEventListener('input', event => {
            state.artistQuickQuery = event.target.value;
            state.popoverIndex = 0;
            renderArtistPopover();
        });
        popover.addEventListener('keydown', event => {
            const entries = state.popoverEntries || [];
            if (event.key === 'Escape') {
                event.preventDefault();
                const target = state.activeArtistInput;
                hideArtistPopover();
                target?.focus();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!entries.length) return;
                const step = event.key === 'ArrowDown' ? 1 : -1;
                state.popoverIndex = (state.popoverIndex + step + entries.length) % entries.length;
                renderArtistPopover();
            } else if (event.key === 'Enter' && event.target.matches('[data-role="popover-search"]')) {
                event.preventDefault();
                const artist = entries[state.popoverIndex];
                if (artist) fillArtist(artist);
            }
        });
        document.body.append(popover);
        return popover;
    }

    function positionArtistPopover() {
        const popover = document.getElementById(ARTIST_POPOVER_ID);
        const trigger = state.artistQuickTrigger;
        if (!popover || popover.hidden || !trigger?.isConnected) return;
        const rect = (trigger.closest('.ant-form-item-control-input-content') || trigger).getBoundingClientRect();
        const width = Math.min(300, innerWidth - 16);
        const measuredHeight = Math.min(popover.scrollHeight || 380, innerHeight - 20);
        const gap = 8;
        const clampTop = value => Math.max(8, Math.min(value, innerHeight - measuredHeight - 8));
        const panel = document.getElementById(ARTIST_PANEL_ID);
        const panelRect = panel && !panel.hidden ? panel.getBoundingClientRect() : null;
        const hitsPanel = value => Boolean(panelRect && value < panelRect.right + gap && value + width > panelRect.left - gap);
        let left;
        let top;
        // Inside the track dialog, sit beside the dialog instead of over its
        // fields and footer buttons; avoid our own panel when choosing a side.
        const modal = trigger.closest('.ant-modal');
        if (modal) {
            const box = modal.getBoundingClientRect();
            const rightSide = box.right + gap;
            const leftSide = box.left - gap - width;
            const fitsRight = rightSide + width <= innerWidth - 8;
            const fitsLeft = leftSide >= 8;
            if (fitsRight && !hitsPanel(rightSide)) left = rightSide;
            else if (fitsLeft && !hitsPanel(leftSide)) left = leftSide;
            else if (fitsRight) left = rightSide;
            else if (fitsLeft) left = leftSide;
            if (left !== undefined) top = clampTop(rect.top);
        }
        if (left === undefined) {
            if (innerWidth - rect.right >= width + gap && !hitsPanel(rect.right + gap)) {
                left = rect.right + gap;
                top = clampTop(rect.top);
            } else if (rect.left >= width + gap) {
                left = rect.left - width - gap;
                top = clampTop(rect.top);
            } else {
                left = Math.max(8, Math.min(rect.left, innerWidth - width - 8));
                top = rect.top >= measuredHeight + gap
                    ? rect.top - measuredHeight - gap
                    : Math.min(innerHeight - measuredHeight - 8, rect.bottom + gap);
            }
        }
        popover.style.width = `${width}px`;
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
    }

    function renderArtistPopover() {
        const popover = ensureArtistPopover();
        const input = activeArtistInput();
        if (!state.artistQuickOpen || !input || !state.artistQuickTrigger?.isConnected) return hideArtistPopover();
        const scopeAll = state.popoverScope === 'all';
        const query = normalizeArtistName(state.artistQuickQuery);
        const idQuery = normalizeText(state.artistQuickQuery);
        const pool = scopeAll ? state.artistPool.artists : groupArtists();
        const entries = pool.filter(entry => !query || entry.normalizedName.includes(query) ||
            entry.normalizedAliases.some(alias => alias.includes(query)) ||
            (entry.artistId !== null && String(entry.artistId).includes(idQuery))).slice(0, 40);
        state.popoverEntries = entries;
        if (state.popoverIndex >= entries.length) state.popoverIndex = Math.max(0, entries.length - 1);
        const selected = new Set(selectedArtistLabels(input).map(normalizeArtistName));
        const groupName = id => state.artistPool.groups.find(group => group.id === id)?.name || '';
        for (const button of popover.querySelectorAll('[data-action="scope"]')) {
            button.setAttribute('aria-pressed', String((button.dataset.scope === 'all') === scopeAll));
        }
        popover.querySelector('[data-role="popover-title"]').textContent = `${artistTargetLabel()} · ${scopeAll ? '全部分组' : activeGroup().name}`;
        popover.querySelector('[data-role="popover-list"]').innerHTML = entries.length ? entries.map((entry, index) => {
            const aliasHit = query && !entry.normalizedName.includes(query) ? entry.aliases.find(alias => normalizeArtistName(alias).includes(query)) : '';
            const sub = aliasHit ? `别名：${aliasHit}` : scopeAll ? groupName(entry.groupId) : '';
            const isSelected = selected.has(entry.normalizedName) || selected.has(normalizeArtistName(canonicalArtistName(entry.artistId)));
            return `
            <button class="uaa-pop-item" type="button" role="option" data-artist-key="${escapeArtistHtml(artistKey(entry))}" data-active="${index === state.popoverIndex}" data-selected="${isSelected}" aria-selected="${index === state.popoverIndex}">
                <span class="uaa-pop-check">✓</span>
                <span class="uaa-pop-main"><span class="uaa-pop-name">${escapeArtistHtml(entry.artistName)}</span>${sub ? `<span class="uaa-pop-sub">${escapeArtistHtml(sub)}</span>` : ''}</span>
                <span class="uaa-pop-id">${entry.artistId === null ? '未记录' : entry.artistId}</span>
            </button>`;
        }).join('') : `<div class="uaa-pop-empty">${query || idQuery ? '没有匹配的艺人' : scopeAll ? '艺人库是空的' : '当前分组没有艺人，可切换到“全部”'}</div>`;
        popover.querySelector('.uaa-pop-item[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
        popover.hidden = false;
        state.artistQuickTrigger.setAttribute('aria-expanded', 'true');
        positionArtistPopover();
    }

    function toggleArtistPopover(input, trigger) {
        const sameTrigger = state.artistQuickTrigger === trigger;
        if (state.artistQuickOpen && sameTrigger) return hideArtistPopover();
        state.activeArtistInput = input;
        state.artistQuickTrigger?.setAttribute('aria-expanded', 'false');
        state.artistQuickTrigger = trigger;
        state.artistQuickQuery = '';
        state.popoverIndex = 0;
        state.artistQuickOpen = true;
        // Do not synthesize an Escape keydown here: rc-select reads keyCode, so
        // a synthetic event (keyCode 0) counts as typing and OPENS the native
        // dropdown, and a real Esc would bubble up and close the track dialog.
        // Blurring the input closes an open native dropdown on its own.
        if (document.activeElement === input) input.blur();
        renderArtistPopover();
        const search = document.querySelector(`#${ARTIST_POPOVER_ID} [data-role="popover-search"]`);
        search.value = '';
        setTimeout(() => search.focus(), 0);
    }

    function ensureArtistQuickTriggers() {
        for (const input of document.querySelectorAll(ARTIST_INPUT_SELECTOR)) {
            if (!isVisible(input.closest('.ant-select') || input)) continue;
            const content = input.closest('.ant-form-item-control-input-content');
            if (!content || content.querySelector(':scope > .uaa-artist-quick-trigger')) continue;
            content.classList.add('uaa-artist-field-wrap');
            const trigger = document.createElement('button');
            trigger.type = 'button';
            trigger.className = 'uaa-artist-quick-trigger';
            trigger.textContent = 'ID';
            trigger.title = '从艺人库快捷选择';
            trigger.setAttribute('aria-haspopup', 'dialog');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.addEventListener('pointerdown', event => event.preventDefault());
            trigger.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                toggleArtistPopover(input, trigger);
            });
            content.append(trigger);
        }
    }

    function hideArtistPopover() {
        state.artistQuickOpen = false;
        const popover = document.getElementById(ARTIST_POPOVER_ID);
        if (popover) popover.hidden = true;
        state.artistQuickTrigger?.setAttribute('aria-expanded', 'false');
    }

    function bindArtistFeatures() {
        loadArtistPool();
        loadDefaults();
        loadDiscogsSettings();
        installArtistNetworkBridge();
        ensureArtistPanel();
        ensureResearchPanel();
        scheduleUpdateCheck();
        ensureArtistPopover();
        ensureArtistQuickTriggers();
        setTimeout(ensureArtistQuickTriggers, 1200);
        setTimeout(ensureArtistQuickTriggers, 3000);
        scheduleNativeOptionCatalogRefresh(0);
        document.addEventListener('pointerdown', handleArtistOptionPointerDown, true);
        document.addEventListener('focusin', event => {
            const input = event.target instanceof Element ? event.target.closest(ARTIST_INPUT_SELECTOR) : null;
            if (input) { state.activeArtistInput = input; renderArtistPopover(); renderArtistPanel(); }
        });
        document.addEventListener('input', event => {
            if (event.target instanceof HTMLInputElement && event.target.matches(ARTIST_INPUT_SELECTOR)) {
                state.activeArtistInput = event.target;
                renderArtistPanel();
            }
        }, true);
        document.addEventListener('pointerdown', event => {
            const target = event.target instanceof Element ? event.target : null;
            if (state.artistQuickOpen && target && !target.closest(`#${ARTIST_POPOVER_ID}`) && !target.closest('.uaa-artist-quick-trigger')) {
                hideArtistPopover();
            }
        }, true);
        window.addEventListener('resize', positionArtistPopover);
        window.addEventListener('scroll', positionArtistPopover, true);
        const artistId = Number(new URLSearchParams(location.search).get('artistId'));
        if (Number.isFinite(artistId) && artistId > 0) {
            waitForArtist(() => {
                const input = document.getElementById('artistIds');
                const name = selectedArtistLabels(input)[0];
                return name ? { input, name } : null;
            }, 12000).then(({ input, name }) => rememberArtistSelection(input, makeArtistEntry(name, artistId))).catch(() => {});
        }
    }

    function refreshArtistFeatures() {
        learnSelectedArtistOptions();
        scheduleNativeOptionCatalogRefresh();
        ensureArtistQuickTriggers();
        const songInput = document.getElementById('artistRepVos');
        if (songInput && isVisible(songInput)) {
            state.activeArtistInput = songInput;
            normalizeTrackArtistSelectState(songInput);
        }
        else if (state.activeArtistInput?.id === 'artistRepVos') { state.activeArtistInput = null; hideArtistPopover(); }
        renderArtistPanel();
    }

    // =========================================================
    // 全局事件（添加 disc 时触发重新轮询）
    // =========================================================
    function bindGlobalEvents() {
        document.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;

            const now = Date.now();
            if (now - state.lastFileSelectAt < 30000) {
                const addSongBtn = target.closest(SITE.addSongButton) || target.closest('button, [role="button"], div, span');
                if (addSongBtn && textOf(addSongBtn).includes('添加专辑歌曲') && textOf(addSongBtn).length <= 20) {
                    log('Event', 'Add disc clicked, restarting patch polling');
                    resetPatchPolling(20000);
                    return;
                }
                const batchButton = target.closest('button');
                if (batchButton && textOf(batchButton) === '批量上传歌曲') {
                    log('Event', 'Batch upload clicked, restarting patch polling');
                    resetPatchPolling(20000);
                    return;
                }
            }

            const clicked = target.closest('button');
            if (clicked && textOf(clicked).replace(/\s+/g, '') === '提交审核') watchSubmission();

            const source = target.closest('#source');
            if (source) fillSourceIfNeededFromClipboard().catch(() => {});
        }, true);

        document.addEventListener('focusin', (event) => {
            if (event.target?.matches?.('#source')) fillSourceIfNeededFromClipboard().catch(() => {});
        }, true);

        installCropGuard();
        installCropJpeg();
        installUploadTimeout();

        // A Discogs release link typed or pasted into 资料来源 pins the lookup.
        document.addEventListener('input', event => {
            if (event.target !== getSourceInput()) return;
            const ref = discogsRefFromSource();
            if (!ref) return;
            const key = `${ref.type}:${ref.id || ref.url || ''}`;
            if (key === state.discogs.lastSourceRef) return;
            state.discogs.lastSourceRef = key;
            if (state.writingSource) return;
            scheduleDiscogsLookup('source', 700);
        }, true);

        // Typical workflow: copy a link in another tab, then come back. The
        // upload form lives in an iframe, so listen on both realms.
        const onReturn = () => setTimeout(() => fillSourceIfNeededFromClipboard().catch(() => {}), 150);
        window.addEventListener('focus', onReturn);
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') onReturn(); });
        try {
            if (window.top !== window) window.top.addEventListener('focus', onReturn);
        } catch (error) { /* cross-origin top */ }
    }

    // =========================================================
    // DOM 观察器
    // =========================================================
    function scheduleArtistRefresh() {
        clearTimeout(state.artistRefreshTimer);
        state.artistRefreshTimer = setTimeout(() => perfTime('artistRefresh', refreshArtistFeatures), 120);
    }

    function startObserving() {
        // Always observe <body>: the track edit dialog and Select dropdowns are
        // portals outside #songs, so observing #songs alone missed them
        // depending on whether #songs existed at startup.
        const target = document.body;
        if (!target) { setTimeout(startObserving, 500); return; }
        state.mutationObserver?.disconnect();
        state.mutationObserver = new MutationObserver(mutations => {
            const relevant = mutations.some(mutation => {
                const element = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
                if (!element) return false;
                if (element.closest?.(`#${ARTIST_PANEL_ID}, #${ARTIST_POPOVER_ID}, #${RESEARCH_PANEL_ID}, #${RESEARCH_ORB_ID}, #${PALETTE_ID}, .ua-inline-hint, #upload-assistant-toasts, #upload-assistant-status`)) return false;
                return Boolean(
                    element.closest?.(`${SITE.songsRoot}, .ant-modal, .ant-select-dropdown, .ant-form`) ||
                    element.matches?.(`${SITE.artistInputs}, input[type="file"], .ant-table-wrapper`)
                );
            });
            if (!relevant) return;
            invalidateComponentCache();
            debounceRefresh(80);
            scheduleArtistRefresh();
        });
        state.mutationObserver.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'aria-expanded', 'aria-selected']
        });
        log('Observer', 'Watching document.body (filtered)');
    }

    // =========================================================
    // 调试
    // =========================================================
    window.__ncmDumpAlbumState = function () {
        const comps = getJaComponents();
        console.log(`Found ${comps.length} dataSource component(s)`);
        comps.forEach((comp, idx) => {
            const ds = comp.memoizedProps.dataSource;
            console.group(`Component ${idx}`);
            console.table(ds.map(x => ({
                songName: x.songName,
                fileName: firstNonEmpty(x.songMusicVo?.fileName, x.audio?.fileName, x.fileName, x.songName),
                artists: (x.artistRepVos || []).map(artist => `${artist.artistName} (${artist.artistId})`).join(', ')
            })));
            console.groupEnd();
        });
    };
    window.__uploadAssistantSelfCheck = () => runSelfCheck();
    // Developer hook used for scenario testing against live Discogs data.
    window.__uploadAssistantLab = {
        lossless: () => lossless,
        lookupDiscogs: async (ctx, options) => { const result = await discogsLookupCore(ctx, options); if (result) result.weak = isWeakDiscogsResult(result); return result; },
        loadDiscogsRelease, discogsTracks, scoreDiscogsRelease, buildDiscogsQueries, parseBandcampAlbum, parseBandcampRef, bandcampSearchTexts,
        splitFeatCredit, titleFeaturedNames, trackCreditNames, normalizeCoverImage, useCoverCandidate, coverCandidates,
        setFolderCover: blob => { state.folderCover = blob || null; renderDiscogsPanel(); },
        importFiles: files => importFolderFiles(files),
        forceUploadTimeouts: (ms, count) => { state.uploadTimeoutTest = { ms, count }; },
        uploadStats: () => ({ ...(state.uploadStats || {}) }),
        cropInfo: () => state.lastCropBlob || null,
        circleArtists: () => resolveCircleArtists(),
        // Auto-fill from a loaded candidate as if the lookup were certain (undo testing).
        autoFillRelease: id => autoFillFromRelease(state.discogs.releases.get(String(id || state.discogs.selectedId))),
        trimOversizedRelease,
        // For inspecting artist-check cases.
        bandcampSearch, bandcampWorksAt, neteaseAlbums, neteaseCandidates, musicbrainzCandidates, appleCandidates, mbArtistLinks,
        discogsWorks, discogsArtistIdByName, neteaseSongs, mbArtistRecordings, mbArtistWorks, distinctiveTrackKey, titleKeys,
        groundTruth: () => readTruth(), recordGroundTruth,
        existingCheck: async ctx => {
            const saved = state.labContext;
            state.labContext = { album: '', artist: '', year: '', catno: '', label: '', releaseId: null, ...ctx, tracks: ctx.tracks || [] };
            try {
                const result = await checkNeteaseExisting({ force: true });
                return { status: result.status, error: result.error, steps: result.steps, skipped: result.skipped, namesakes: result.namesakes, results: result.results.map(item => ({ ...item, via: [...item.via] })) };
            } finally { state.labContext = saved; }
        },
        newUploadFromFiles: files => { openNewUploadDialog(); return scanForNew(files); },
        // Artist check on a given album context (tags-only, or with a Discogs release selected).
        artistCheck: async (ctx, { releaseId = null, prefetchMusicBrainz = false, autoCompare = false } = {}) => {
            const saved = { status: state.discogs.status, selectedId: state.discogs.selectedId };
            state.labContext = { album: '', artist: '', year: '', catno: '', label: '', releaseId: null, ...ctx, tracks: ctx.tracks || [] };
            const started = Date.now();
            try {
                if (releaseId) {
                    const release = await loadDiscogsRelease(String(releaseId));
                    state.discogs.status = 'ready';
                    state.discogs.selectedId = String(release.id);
                } else {
                    state.discogs.status = 'idle';
                    state.discogs.selectedId = null;
                }
                if (prefetchMusicBrainz) await musicbrainzCandidates(state.labContext).catch(() => null);
                state.artistCheck.items = [];
                const items = collectArtistItems();
                // Judge the matching itself, not the user's artist library.
                for (const item of items) { item.chosenId = null; item.chosenName = ''; item.status = 'pending'; item.library = null; }
                for (const item of items) await resolveArtistItem(item, () => false);
                // The same automatic comparison as 开始核对 (medium artists).
                for (const item of items) item.labBefore = item.confidence;
                if (autoCompare) {
                    const lead = item => (item.candidates?.[0]?.albumOverlap?.length || 0) + (item.candidates?.[0]?.trackOverlap?.length || 0);
                    const toCompare = autoCompareTargets(items).sort((a, b) => lead(b) - lead(a)).slice(0, 6);
                    for (const item of toCompare) await compareArtistTracks(item.key, { auto: true });
                }
                return { ms: Date.now() - started, basis: state.artistCheck.basis, items: items.map(item => ({
                    name: item.name, confidence: item.confidence, chosenId: item.chosenId, status: item.status, note: item.note || '',
                    discogsId: item.discogsId || null, worksSource: item.worksSource || '', workCount: item.workCount || 0,
                    discogsAmbiguous: item.discogsAmbiguous || 0, bandcampAmbiguous: item.bandcampAmbiguous || 0, tie: item.tie || '', mb: item.mb ? { discogs: item.mb.discogs, bandcamp: item.mb.bandcamp } : null, via: [item.identityVia, item.bandcampVia].filter(Boolean).join('+'), unconfirmed: item.worksUnconfirmed || 0, fullNameVia: item.fullNameVia || '',
                    candidates: (item.candidates || []).slice(0, 4).map(c => ({ id: c.id, name: c.name, match: c.nameMatch, score: c.score, albums: c.albumCount ?? null, overlap: c.albumOverlap || [], weak: c.albumOverlapWeak || [], gap: c.albumYearGap || [], via: c.via || '', namesake: (c.namesakeOverlap || []).length, tracks: (c.trackOverlap || []).slice(0, 5) })), compared: Boolean(item.trackCompared), before: item.labBefore || ''
                })) };
            } finally {
                state.labContext = null;
                state.discogs.status = saved.status;
                state.discogs.selectedId = saved.selectedId;
            }
        },
        get requestStats() { return { lastRequestAt: state.discogs.lastRequestAt, cached: state.discogs.releases.size }; }
    };
    window.__ncmUploadAssistantCatalogs = () => ({
        languages: [...availableLanguageOptions()],
        genres: availableGenreOptions().map(option => ({ ...option })),
        canonicalArtists: [...state.canonicalArtistNames].map(([artistId, artistName]) => ({ artistId, artistName }))
    });

    // =========================================================
    // 启动
    // =========================================================
    function isUploadPage() {
        if (location.pathname === SITE.uploadPath) return true;
        // Song and album edit pages (/wiki/song, /wiki/album …) reuse some form ids; they are not the upload page.
        if (/^\/wiki\//.test(location.pathname)) return false;
        return Boolean(document.querySelector('#songs, #albumName, #artistIds'));
    }

    function showBootStatus(message, failed = false) {
        let badge = document.getElementById('upload-assistant-status');
        if (!badge) {
            badge = document.createElement('div');
            badge.id = 'upload-assistant-status';
            Object.assign(badge.style, {
                position: 'fixed', left: '12px', bottom: '12px', zIndex: '1200', maxWidth: '420px',
                padding: '7px 12px', borderRadius: '8px', color: '#fff',
                font: '12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
                boxShadow: '0 8px 22px rgba(15,23,42,.24)'
            });
            document.body.append(badge);
        }
        badge.style.background = failed ? '#c62828' : '#1f8f4e';
        badge.textContent = message;
        badge.title = failed ? '点击关闭。详情见侧栏的“页面兼容性”' : '';
        badge.style.cursor = failed ? 'pointer' : 'default';
        badge.onclick = failed ? () => badge.remove() : null;
        setTimeout(() => badge.remove(), failed ? 15000 : 3500);
    }

    function initialize() {
        if (state.initialized || !isUploadPage()) return false;
        perfMark('formFound');
        state.initialized = true;
        state.handoffJobId = takeHandoffJobName();
        try {
            bindGlobalEvents();
            bindArtistFeatures();
            startObserving();
            setInterval(() => perfTime('albumSync', () => safeRun('Sync', syncAlbumFieldsToRows)), 1500);
            // The form is already on the page when this runs (measured); a short
            // delay is enough for NetEase's own first render to settle.
            setTimeout(() => {
                safeRun('Album', fillAlbumNameIfNeeded);
                safeRun('Cover', uploadCoverIfPossible);
                safeRun('Defaults', refreshNativeOptionCatalogs);
                scheduleConfiguredDefaults(0);
                safeRun('React', tryPatchAllDiscs);
                perfMark('defaultsApplied');
            }, 500);
            setTimeout(() => {
                safeRun('Defaults', refreshNativeOptionCatalogs);
                const report = safeRun('Health', runSelfCheck);
                const failed = report?.checks?.filter(item => item.required && !item.ok) || [];
                if (failed.length) showBootStatus(`Upload Assistant ${UA_VERSION}：${failed.map(item => item.label).join('、')} 未找到，相关功能可能失效`, true);
            }, 3000);
            perfMark('panelReady');
            if (state.handoffJobId) setTimeout(requestHandoff, 300);
            showBootStatus(`上传助手 ${UA_VERSION} 已运行`);
            log('Init', `${UA_VERSION} ready`);
            return true;
        } catch (error) {
            state.initialized = false;
            console.error('[Upload Assistant] initialization failed', error);
            showBootStatus(`Upload Assistant 启动失败：${error.message || error}`, true);
            return false;
        }
    }

    function bootWhenReady() {
        if (!document.body) { setTimeout(bootWhenReady, 50); return; }
        if (isArtistPage()) { bootArtistPage(); return; }
        if (isAlbumPage()) { bootAlbumPage(); return; }
        if (window.top === window) bootTopBar();
        if (initialize()) return;
        // Every NetEase page loads this script; only wiki pages can turn into
        // the upload form, so other pages stop here instead of polling.
        if (window.top !== window && !/^\/wiki\//.test(location.pathname)) return;
        const deadline = Date.now() + 20000;
        const timer = setInterval(() => {
            if (initialize() || Date.now() >= deadline) clearInterval(timer);
        }, 500);
    }

    window.addEventListener('error', event => {
        if (/Upload-Assistant/i.test(String(event.filename || ''))) {
            console.error('[Upload Assistant] uncaught error', event.error || event.message);
        }
    });
    if (UA_SHELL) { bootTopBar(); return; }
    installArtistNetworkBridge();
    bootWhenReady();
})();
