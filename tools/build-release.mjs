import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const VERSION = '3.1.5';
const REVIEW_ONLY = process.argv.includes('--review-only');
const root = path.resolve(import.meta.dirname, '..');
const applicationPath = path.join(root, 'src', 'Upload-Assistant.application.js');
const libraryPath = path.join(root, 'tools', 'jsmediatags-3.9.7.min.js');
const licensePath = path.join(root, 'tools', 'jsmediatags-3.9.7-LICENSE.md');
const outputPath = path.join(root, 'outputs', `Upload-Assistant-${VERSION}.user.js`);
// Page-realm bundle for Upload-Assistant-Dev-Loader.user.js (served from outputs/).
const devBundlePath = path.join(root, 'outputs', 'Upload-Assistant-dev.page.js');

// "owner/name" of the GitHub repository (UA_GITHUB_REPO=owner/name node tools/build-release.mjs).
// Left as the placeholder, the links stay "UnavailableEternity/ncm-upload-assistant" for a later search-and-replace.
const GITHUB_REPO = process.env.UA_GITHUB_REPO || 'UnavailableEternity/ncm-upload-assistant';
const source = fs.readFileSync(applicationPath, 'utf8').replaceAll('UnavailableEternity/ncm-upload-assistant', GITHUB_REPO);
const reviewMarker = 'const UA_REVIEW_BUILD = false;';
if (REVIEW_ONLY && !source.includes(reviewMarker)) throw new Error('Local review build marker is missing');
const application = REVIEW_ONLY ? source.replace(reviewMarker, 'const UA_REVIEW_BUILD = true;') : source;
const bridge = fs.readFileSync(path.join(root, 'tools', 'cross-fetch-bridge.js'), 'utf8');
const devLoaderPath = path.join(root, 'outputs', 'Upload-Assistant-Dev-Loader.user.js');
const DEV_LOADER_VERSION = '0.4.1';
const library = fs.readFileSync(libraryPath, 'utf8');
const license = fs.readFileSync(licensePath, 'utf8')
    .replace(/^# .+\r?\n+/, '')
    .replaceAll('*/', '* /');

const metadata = `// ==UserScript==
// @name         ${REVIEW_ONLY ? 'Upload Assistant - Astra Review (local)' : 'Upload Assistant'}
// @namespace    https://github.com/${GITHUB_REPO}${REVIEW_ONLY ? '/astra-review-local' : ''}
// @version      ${VERSION}
// @description  从音频标签自动填写网易云专辑资料，并管理、匹配和绑定 Artist ID
// @author       Eternity
// @homepageURL  https://github.com/${GITHUB_REPO}
// @supportURL   https://github.com/${GITHUB_REPO}/issues
// @updateURL    ${REVIEW_ONLY ? 'none' : `https://github.com/${GITHUB_REPO}/releases/latest/download/Upload-Assistant.meta.js`}
// @downloadURL  ${REVIEW_ONLY ? 'none' : `https://github.com/${GITHUB_REPO}/releases/latest/download/Upload-Assistant.user.js`}
// @license      MIT
// @match        https://music.163.com/*
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @connect      bandcamp.com
// @connect      bcbits.com
// @connect      vocadb.net
// @connect      touhoudb.com
// @connect      utaitedb.net
// @connect      deezer.com
// @connect      dzcdn.net
// ==/UserScript==`;

const release = `${metadata}

/*
 * Bundled dependency: jsmediatags 3.9.7
${license.split(/\r?\n/).map(line => ` * ${line}`).join('\n')}
 */

(function loadUploadAssistantInPageRealm() {
    'use strict';

${bridge}

    const librarySource = ${JSON.stringify(library)};
    const applicationSource = ${JSON.stringify(application)};
    try {
        if (typeof unsafeWindow.jsmediatags === 'undefined') {
            unsafeWindow.eval(librarySource + '\\n//# sourceURL=Upload-Assistant-jsmediatags-3.9.7.js');
        }
        unsafeWindow.eval(applicationSource + '\\n//# sourceURL=Upload-Assistant-${VERSION}-page.js');
    } catch (error) {
        console.error('[Upload Assistant] page-realm launch failed', error);
    }
})();
`;

new Function(library);
new Function(application);
new Function('unsafeWindow', release);
const libraryContext = {};
libraryContext.window = libraryContext;
libraryContext.self = libraryContext;
vm.runInNewContext(library, libraryContext);
if (typeof libraryContext.jsmediatags?.read !== 'function') throw new Error('Bundled media parser did not initialize');
if (!application.includes(`const UA_VERSION = '${VERSION}';`)) throw new Error('Application version does not match builder version');
if (release.includes('@require')) throw new Error('Release unexpectedly has an external dependency');
if (!release.includes('@grant        unsafeWindow')) throw new Error('Page-realm grant is missing');
if (!release.includes('@connect      bandcamp.com') || !release.includes('__uaCrossFetch')) throw new Error('Bandcamp bridge is missing');
for (const host of ['vocadb.net', 'touhoudb.com', 'utaitedb.net', 'deezer.com', 'dzcdn.net']) {
    if (!release.includes(`@connect      ${host}`)) throw new Error(`@connect ${host} is missing`);
}
if (!application.includes('async function parseWav(file)')) throw new Error('Range-based WAV parser is missing');
if (!application.includes('state.fileTagKeys.get(task.file)')) throw new Error('File-identity cache binding is missing');

if (!application.includes('window.__uploadAssistantInstance')) throw new Error('Single-instance guard is missing');

if (REVIEW_ONLY) {
    const reviewPath = path.join(root, 'outputs', 'review', 'Upload-Assistant-Astra-Review.user.js');
    fs.mkdirSync(path.dirname(reviewPath), { recursive: true });
    fs.writeFileSync(reviewPath, release, 'utf8');
    console.log(reviewPath);
    process.exit(0);
}

const devLoader = `// ==UserScript==
// @name         Upload Assistant Dev Loader
// @namespace    http://tampermonkey.net/
// @version      ${DEV_LOADER_VERSION}
// @description  Loads the current local Upload Assistant dev bundle (outputs/Upload-Assistant-dev.page.js, built by tools/build-release.mjs) on every page refresh.
// @match        https://music.163.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      bandcamp.com
// @connect      bcbits.com
// @connect      vgmdb.info
// @connect      vgm.io
// @connect      vocadb.net
// @connect      touhoudb.com
// @connect      utaitedb.net
// @connect      deezer.com
// @connect      dzcdn.net
// @updateURL    http://127.0.0.1:8765/Upload-Assistant-Dev-Loader.user.js
// @downloadURL  http://127.0.0.1:8765/Upload-Assistant-Dev-Loader.user.js
// ==/UserScript==

(function () {
    'use strict';

${bridge}
    const sourceUrl = \`http://127.0.0.1:8765/Upload-Assistant-dev.page.js?t=\${Date.now()}\`;
    GM_xmlhttpRequest({
        method: 'GET',
        url: sourceUrl,
        timeout: 5000,
        onload(response) {
            if (response.status < 200 || response.status >= 300) {
                console.error('[Upload Assistant Dev Loader] HTTP', response.status);
                return;
            }
            try {
                unsafeWindow.eval(\`\${response.responseText}\\n//# sourceURL=\${sourceUrl}\`);
            } catch (error) {
                console.error('[Upload Assistant Dev Loader] Evaluation failed', error);
            }
        },
        onerror(error) {
            console.error('[Upload Assistant Dev Loader] Local server unavailable', error);
        },
        ontimeout() {
            console.error('[Upload Assistant Dev Loader] Local server timed out');
        }
    });
})();
`;
new Function('GM_xmlhttpRequest', 'unsafeWindow', 'exportFunction', devLoader.replace(/^\/\/.*$/gm, ''));

const devBundle = `${library}\n;\n${application}\n//# sourceURL=Upload-Assistant-dev.page.js\n`;
new Function(devBundle);

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, release, 'utf8');
// Fixed names for GitHub Releases: @updateURL / @downloadURL point at the latest release's assets.
const githubDir = path.join(root, 'outputs', 'github');
fs.mkdirSync(githubDir, { recursive: true });
fs.writeFileSync(path.join(githubDir, 'Upload-Assistant.user.js'), release, 'utf8');
fs.writeFileSync(path.join(githubDir, 'Upload-Assistant.meta.js'), `${metadata}\n`, 'utf8');
fs.writeFileSync(devBundlePath, devBundle, 'utf8');
fs.writeFileSync(devLoaderPath, devLoader, 'utf8');
console.log(outputPath);
console.log(devBundlePath);
console.log(devLoaderPath);
