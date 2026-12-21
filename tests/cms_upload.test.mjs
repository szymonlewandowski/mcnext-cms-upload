// Behaviour tests of the CMS Upload modules (static resource CmsUpload), run by node's own test runner.
// tests/test_cms_upload.py copies the resource folder next to this file in a temporary folder and runs `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { API_VERSION, ApiError, createClient } from './CmsUpload/api.js';
import { createCms } from './CmsUpload/cms.js';
import { MAX_BYTES, checkContent, describeFile, titleFromName } from './CmsUpload/files.js';
import { createFolderResolver } from './CmsUpload/folders.js';
import { collectDropped } from './CmsUpload/dropped.js';
import { createQueue } from './CmsUpload/queue.js';
import { Refused, explain, explainUpload } from './CmsUpload/messages.js';
import { createUploads } from './CmsUpload/uploads.js';
import { el } from './CmsUpload/dom.js';

const SESSION = 'SESSION-SECRET-123';
const ROOT_ID = '9Pu000000000000AAA';

function jsonResponse(status, body) {
    return new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' }
    });
}

// A fake fetch that records every call and answers from a list of handlers.
function fakeFetch(handler) {
    const calls = [];
    const fn = async (url, init = {}) => {
        calls.push({ url, init });
        return handler(url, init, calls.length);
    };
    fn.calls = calls;
    return fn;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------- api.js

test('api: builds a same-origin REST address with the version and the query', async () => {
    const f = fakeFetch(() => jsonResponse(200, { ok: true }));
    const api = createClient({ fetchImpl: f, session: SESSION });
    const out = await api.get('connect/cms/folders/9Pu000000000001AAA/folder-items', { page: 2, pageSize: 250 });
    assert.deepEqual(out, { ok: true });
    assert.equal(f.calls[0].url, `/services/data/v${API_VERSION}/connect/cms/folders/9Pu000000000001AAA/folder-items?page=2&pageSize=250`);
    assert.equal(f.calls[0].init.headers.Authorization, `Bearer ${SESSION}`);
    assert.equal(f.calls[0].init.method, 'GET');
});

test('api: needs Winter 27 (folder-items is new in v68.0)', () => {
    assert.equal(API_VERSION, '68.0');
});

test('api: refuses any address that is not a plain resource path, before calling fetch', async () => {
    const f = fakeFetch(() => jsonResponse(200, {}));
    const api = createClient({ fetchImpl: f, session: SESSION });
    for (const bad of ['https://evil.example.com/x', '//evil.example.com/x', '/services/data/v68.0/x', '../x',
        'connect/../../x', 'connect/cms?x=1', 'connect//cms', '', 'connect/cms#x', 'connect/cms\\x']) {
        await assert.rejects(api.get(bad), (e) => e instanceof ApiError && e.code === 'BAD_RESOURCE', bad);
    }
    assert.equal(f.calls.length, 0, 'nothing leaves the page for a bad address');
});

test('api: posts JSON with its content type', async () => {
    const f = fakeFetch(() => jsonResponse(201, { id: '9Pu000000000002AAA' }));
    const api = createClient({ fetchImpl: f, session: SESSION });
    await api.postJson('connect/cms/folders', { name: 'A' });
    assert.equal(f.calls[0].init.method, 'POST');
    assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
    assert.equal(f.calls[0].init.body, JSON.stringify({ name: 'A' }));
});

test('api: posts a form without setting the content type (the browser adds the boundary)', async () => {
    const f = fakeFetch(() => jsonResponse(201, {}));
    const api = createClient({ fetchImpl: f, session: SESSION });
    const fd = new FormData();
    fd.append('a', 'b');
    await api.postForm('connect/cms/contents', fd);
    assert.equal(f.calls[0].init.body, fd);
    assert.equal(f.calls[0].init.headers['Content-Type'], undefined);
});

test('api: turns the Salesforce error list into one ApiError without the session in it', async () => {
    const f = fakeFetch(() => jsonResponse(403, [{ errorCode: 'INSUFFICIENT_ACCESS', message: 'No access to folder' }]));
    const api = createClient({ fetchImpl: f, session: SESSION });
    await assert.rejects(api.get('connect/cms/spaces'), (e) => {
        assert.ok(e instanceof ApiError);
        assert.equal(e.status, 403);
        assert.equal(e.code, 'INSUFFICIENT_ACCESS');
        assert.equal(e.message, 'No access to folder');
        assert.ok(!JSON.stringify({ ...e, m: e.message, s: e.stack }).includes(SESSION));
        return true;
    });
});

test('api: an answer that is not JSON still gives a plain ApiError', async () => {
    const f = fakeFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const api = createClient({ fetchImpl: f, session: SESSION });
    await assert.rejects(api.get('connect/cms/spaces'), (e) => e.status === 502 && e.code === 'HTTP_502');
});

test('api: a network failure and a timeout are ApiErrors too', async () => {
    const down = createClient({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, session: SESSION });
    await assert.rejects(down.get('connect/cms/spaces'), (e) => e.code === 'NETWORK' && e.status === 0);

    const hang = (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const slow = createClient({ fetchImpl: hang, session: SESSION, timeoutMs: 20 });
    await assert.rejects(slow.get('connect/cms/spaces'), (e) => e.code === 'TIMEOUT');
});

test('api: 204 gives null', async () => {
    const api = createClient({ fetchImpl: async () => new Response(null, { status: 204 }), session: SESSION });
    assert.equal(await api.postJson('connect/cms/contents/publish', {}), null);
});

test('api: refuses to start without a session', () => {
    assert.throws(() => createClient({ fetchImpl: async () => null, session: '' }), /session/i);
});

// ---------------------------------------------------------------- files.js

const file = (name, size = 10, type = '') => new File([new Uint8Array(size)], name, { type });

test('files: images go to the image type, everything else known to the document type', () => {
    for (const n of ['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'f.webp']) {
        const d = describeFile(file(n));
        assert.equal(d.ok, true, n);
        assert.equal(d.contentType, 'sfdc_cms__image', n);
    }
    for (const n of ['a.pdf', 'b.docx', 'c.xlsx', 'd.pptx', 'e.csv', 'f.txt', 'g.zip', 'h.mp4', 'i.wav', 'j.m4a', 'k.mp3']) {
        const d = describeFile(file(n));
        assert.equal(d.ok, true, n);
        assert.equal(d.contentType, 'sfdc_cms__document', n);
    }
});

test('files: the MIME type always comes from the extension (browsers on Windows report odd ones)', () => {
    assert.equal(describeFile(file('a.png', 10, 'image/png')).mimeType, 'image/png');
    assert.equal(describeFile(file('a.pdf', 10, '')).mimeType, 'application/pdf');
    assert.equal(describeFile(file('a.webp', 10, '')).mimeType, 'image/webp');
    assert.equal(describeFile(file('a.zip', 10, 'application/x-zip-compressed')).mimeType, 'application/zip');
    assert.equal(describeFile(file('a.wav', 10, 'audio/x-wav')).mimeType, 'audio/wav');
    assert.equal(describeFile(file('a.csv', 10, 'application/vnd.ms-excel')).mimeType, 'text/csv');
});

test('files: SVG is refused (it can carry scripts onto public links, and email clients do not show it)', () => {
    const d = describeFile(file('logo.svg', 10, 'image/svg+xml'));
    assert.equal(d.ok, false);
    assert.match(d.reason, /SVG/);
    assert.match(d.reason, /PNG/, 'says what to use instead');
});

test('files: refuses what the CMS cannot take, with a reason', () => {
    const cases = {
        'empty.pdf': [0, /empty/i],
        'no-extension': [10, /type/i],
        'script.exe': [10, /type/i],
        'page.html': [10, /type/i],
        '.DS_Store': [10, /system/i],
        'Thumbs.db': [10, /system/i],
        '~$draft.docx': [10, /system/i]
    };
    for (const [name, [size, reason]] of Object.entries(cases)) {
        const d = describeFile(file(name, size));
        assert.equal(d.ok, false, name);
        assert.match(d.reason, reason, name);
    }
    for (const name of Object.keys(cases)) {
        assert.doesNotMatch(describeFile(file(name, cases[name][0])).reason, /skipped/i, 'the page says "Skipped:" itself');
    }
    const big = { name: 'huge.pdf', size: MAX_BYTES + 1, type: 'application/pdf' };
    const d = describeFile(big);
    assert.equal(d.ok, false);
    assert.match(d.reason, /large/i);
    assert.equal(describeFile({ name: 'max.pdf', size: MAX_BYTES, type: 'application/pdf' }).ok, true);
});

test('files: an image must really be the format its name says (the CMS does not check)', async () => {
    const bytes = (arr, name, type = '') => new File([Uint8Array.from(arr)], name, { type });
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
    const JPG = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0];
    const GIF = [...'GIF89a'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0, 0, 0]);
    const WEBP = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBP'].map((c) => c.charCodeAt(0)));
    assert.deepEqual(await checkContent(bytes(PNG, 'a.png')), { ok: true });
    assert.deepEqual(await checkContent(bytes(JPG, 'a.jpeg')), { ok: true });
    assert.deepEqual(await checkContent(bytes(GIF, 'a.gif')), { ok: true });
    assert.deepEqual(await checkContent(bytes(WEBP, 'a.webp')), { ok: true });
    const wrong = await checkContent(bytes(JPG, 'renamed.png'));
    assert.equal(wrong.ok, false);
    assert.match(wrong.reason, /not a PNG/i);
    assert.deepEqual(await checkContent(bytes([1, 2, 3], 'notes.pdf')), { ok: true }, 'documents are not checked');
});

test('files: title is the file name without its extension, tidy and not too long', () => {
    assert.equal(titleFromName('Black Friday banner.PNG'), 'Black Friday banner');
    assert.equal(titleFromName('  spaced    out  name .pdf'), 'spaced out name');
    assert.equal(titleFromName('archive.tar.gz'), 'archive.tar');
    assert.equal(titleFromName('Zażółć gęślą jaźń (v2).pdf'), 'Zażółć gęślą jaźń (v2)');
    assert.equal(titleFromName('x'.repeat(400) + '.pdf').length, 255);
    assert.equal(titleFromName('.pdf'), '.pdf', 'never an empty title');
});

// ---------------------------------------------------------------- cms.js

function cmsWith(handler) {
    const f = fakeFetch(handler);
    return { cms: createCms(createClient({ fetchImpl: f, session: SESSION })), calls: f.calls };
}

test('cms: lists the workspaces page by page, sorted by name', async () => {
    const pages = [
        { spaces: [{ id: '0Zu1', name: 'Zeta', rootFolderId: '9Pu1', spaceType: { apiName: 'marketing' } },
            { id: '0Zu2', name: 'alpha', rootFolderId: '9Pu2', spaceType: { apiName: 'marketing' } }] },
        { spaces: [{ id: '0Zu3', name: 'Beta', rootFolderId: '9Pu3', spaceType: { apiName: 'marketing' } }] }
    ];
    const { cms, calls } = cmsWith((url) => {
        const page = Number(new URL(url, 'https://x').searchParams.get('page'));
        return jsonResponse(200, page < 2 ? pages[page] : { spaces: [] });
    });
    const spaces = await cms.listSpaces({ pageSize: 2 });
    assert.deepEqual(spaces.map((s) => s.name), ['alpha', 'Beta', 'Zeta']);
    assert.deepEqual(spaces[0], { id: '0Zu2', name: 'alpha', rootFolderId: '9Pu2' });
    assert.equal(calls.length, 3, 'reads until an empty page');
});

test('cms: lists only the ordinary subfolders of a folder, every page, sorted by name', async () => {
    const item = (id, title, folderType, isFolder = true) => ({ managedContentOrFolderId: id, title, isFolder,
        folderSummary: isFolder ? { folderType } : undefined });
    const pages = [
        [item('9PuS', 'Shared with Workspace', 'SharedWithSpace'), item('9PuB', 'banners', 'Standard')],
        [item('9PuA', 'Archive', 'Standard'), item('20Y1', 'A picture', null, false)],
        []
    ];
    const { cms, calls } = cmsWith((url) => {
        const page = Number(new URL(url, 'https://x').searchParams.get('page'));
        return jsonResponse(200, { folderId: ROOT_ID, folderItems: pages[page] || [] });
    });
    const folders = await cms.listFolders(ROOT_ID, { pageSize: 2 });
    assert.deepEqual(folders, [{ id: '9PuA', name: 'Archive' }, { id: '9PuB', name: 'banners' }]);
    assert.ok(calls[0].url.includes(`/connect/cms/folders/${ROOT_ID}/folder-items?page=0&pageSize=2`));
    assert.equal(calls.length, 3);
});

test('cms: refuses an Id that is not a Salesforce Id before calling the API', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(200, {}));
    for (const bad of ['../x', '9Pu/../../x', 'abc', '']) {
        await assert.rejects(cms.listFolders(bad), (e) => e.code === 'BAD_ID', bad);
    }
    assert.equal(calls.length, 0);
});

test('cms: creates a folder under its parent', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(201, { id: '9Pu000000000009AAA', name: 'New' }));
    const f = await cms.createFolder('New', '9Pu000000000001AAA');
    assert.deepEqual(f, { id: '9Pu000000000009AAA', name: 'New' });
    assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'New', parentFolderId: '9Pu000000000001AAA' });
});

test('cms: uploads one file as a form with the JSON field and the file part named contentData', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(201, {
        managedContentId: '20Y000000000001AAA', managedContentVariantId: '9Ps000000000001AAA', contentKey: 'MCKEY', title: 'Banner',
        folder: { id: '9Pu000000000001AAA' }
    }));
    const out = await cms.upload({ file: file('Banner.png', 5, 'image/png'), folderId: '9Pu000000000001AAA',
        contentType: 'sfdc_cms__image', mimeType: 'image/png', title: 'Banner' });
    assert.deepEqual(out, { id: '20Y000000000001AAA', variantId: '9Ps000000000001AAA', contentKey: 'MCKEY', title: 'Banner' });
    const body = calls[0].init.body;
    assert.ok(body instanceof FormData);
    const param = JSON.parse(body.get('ManagedContentInputParam'));
    assert.equal(typeof body.get('ManagedContentInputParam'), 'string', 'the JSON is a plain field, not a file part');
    assert.deepEqual(param, {
        contentSpaceOrFolderId: '9Pu000000000001AAA', contentType: 'sfdc_cms__image', title: 'Banner',
        contentBody: { altText: 'Banner', 'sfdc_cms:media': { source: { type: 'file' } } }
    });
    const part = body.get('contentData');
    assert.equal(part.name, 'Banner.png');
    assert.equal(part.type, 'image/png');
    assert.ok(calls[0].url.endsWith('/connect/cms/contents'));
});

test('cms: a document has no alt text', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(201, { managedContentId: '20Y000000000002AAA', contentKey: 'K', title: 'T' }));
    await cms.upload({ file: file('T.pdf', 5), folderId: '9Pu000000000001AAA', contentType: 'sfdc_cms__document',
        mimeType: 'application/pdf', title: 'T' });
    const param = JSON.parse(calls[0].init.body.get('ManagedContentInputParam'));
    assert.deepEqual(param.contentBody, { 'sfdc_cms:media': { source: { type: 'file' } } });
});

test('cms: publishes in chunks', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(201, { deploymentId: '0jk' }));
    const ids = Array.from({ length: 120 }, (_, i) => `20Y${String(i).padStart(12, '0')}AAA`);
    await cms.publish(ids, { chunk: 50 });
    assert.equal(calls.length, 3);
    assert.deepEqual(JSON.parse(calls[2].init.body), { contentIds: ids.slice(100) });
    await cms.publish([]);
    assert.equal(calls.length, 3, 'nothing to publish, no call');
});

test('cms: the address of an item in the CMS', () => {
    const { cms } = cmsWith(() => jsonResponse(200, {}));
    assert.equal(cms.itemUrl('20Y000000000001AAA'), '/lightning/r/ManagedContent/20Y000000000001AAA/view');
    assert.equal(cms.itemUrl('javascript:alert(1)'), null);
});

// ---------------------------------------------------------------- folders.js

test('folders: reuses an existing subfolder and creates a missing one, level by level', async () => {
    const tree = { root: [{ id: 'F1', name: 'Campaigns' }], F1: [] };
    const created = [];
    const r = createFolderResolver({
        listFolders: async (id) => tree[id] || [],
        createFolder: async (name, parent) => {
            const f = { id: `N${created.length + 1}`, name };
            created.push([name, parent]);
            (tree[parent] = tree[parent] || []).push(f);
            return f;
        }
    });
    assert.equal(await r.resolve('root', []), 'root');
    const id = await r.resolve('root', ['Campaigns', 'Black Friday 2026']);
    assert.equal(id, 'N1');
    assert.deepEqual(created, [['Black Friday 2026', 'F1']]);
});

test('folders: many files of one new folder create it once', async () => {
    let creates = 0;
    const r = createFolderResolver({
        listFolders: async () => { await tick(); return []; },
        createFolder: async (name) => { creates++; await tick(); return { id: `id-${name}`, name }; }
    });
    const ids = await Promise.all(Array.from({ length: 8 }, () => r.resolve('root', ['Same', 'Deep'])));
    assert.ok(ids.every((x) => x === 'id-Deep'));
    assert.equal(creates, 2);
});

test('folders: a failed create can be tried again', async () => {
    let fail = true;
    const r = createFolderResolver({
        listFolders: async () => [],
        createFolder: async (name) => {
            if (fail) { fail = false; throw new Error('boom'); }
            return { id: 'ok', name };
        }
    });
    await assert.rejects(r.resolve('root', ['X']));
    assert.equal(await r.resolve('root', ['X']), 'ok');
});

test('folders: path segments that are not folder names are ignored', async () => {
    const r = createFolderResolver({ listFolders: async () => [], createFolder: async (n) => ({ id: n, name: n }) });
    assert.equal(await r.resolve('root', ['', '.', '..', '  ']), 'root');
});

// ---------------------------------------------------------------- dropped.js

function fileEntry(name) {
    return { isFile: true, isDirectory: false, name, file: (ok) => setTimeout(() => ok(file(name)), 0) };
}
function dirEntry(name, children, batch = 2) {
    return {
        isFile: false, isDirectory: true, name,
        createReader() {
            let i = 0;
            // like browsers: readEntries returns at most `batch` entries per call, [] at the end
            return { readEntries: (ok) => setTimeout(() => { ok(children.slice(i, i + batch)); i += batch; }, 0) };
        }
    };
}
// A DataTransferItemList that, like the browser's, is emptied once the drop handler yields.
function dropItems(entries) {
    let alive = true;
    setTimeout(() => { alive = false; }, 0);
    const items = entries.map((e) => ({
        kind: 'file',
        webkitGetAsEntry: () => (alive ? e : null),
        getAsFile: () => (alive && e.isFile ? file(e.name) : null)
    }));
    return items;
}

test('dropped: files and whole folders, with each file\'s folder path, all batches read', async () => {
    const tree = dirEntry('Black Friday', [
        fileEntry('a.png'), fileEntry('b.png'), fileEntry('c.png'),
        dirEntry('Docs', [fileEntry('terms.pdf')])
    ]);
    const got = await collectDropped(dropItems([fileEntry('loose.pdf'), tree]));
    assert.deepEqual(got.map((g) => [g.file.name, g.dirs.join('/')]), [
        ['loose.pdf', ''],
        ['a.png', 'Black Friday'], ['b.png', 'Black Friday'], ['c.png', 'Black Friday'],
        ['terms.pdf', 'Black Friday/Docs']
    ]);
});

test('dropped: falls back to plain files where entries are not offered', async () => {
    const items = [{ kind: 'file', getAsFile: () => file('x.pdf') }, { kind: 'string', getAsFile: () => null }];
    const got = await collectDropped(items);
    assert.deepEqual(got.map((g) => g.file.name), ['x.pdf']);
});

// ---------------------------------------------------------------- queue.js

test('queue: runs at most N at a time, in the order added, and a failure stops nothing else', async () => {
    let running = 0;
    let peak = 0;
    const started = [];
    const q = createQueue({
        concurrency: 3,
        run: async (p) => {
            running++; peak = Math.max(peak, running); started.push(p);
            await tick(); await tick();
            running--;
            if (p === 4) throw new Error('nope');
            return p * 10;
        }
    });
    q.add([1, 2, 3, 4, 5, 6, 7]);
    await q.idle();
    assert.equal(peak, 3);
    assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7]);
    const jobs = q.jobs();
    assert.deepEqual(jobs.map((j) => j.status), ['done', 'done', 'done', 'failed', 'done', 'done', 'done']);
    assert.equal(jobs[0].result, 10);
    assert.equal(jobs[3].error.message, 'nope');
});

test('queue: retry runs a failed job again, and only that one', async () => {
    let attempts = 0;
    const q = createQueue({ run: async (p) => { if (p === 'x' && attempts++ === 0) throw new Error('first'); return p; } });
    const [a, b] = q.add(['x', 'y']);
    await q.idle();
    assert.equal(q.jobs()[0].status, 'failed');
    q.retry(a.id);
    q.retry(b.id);
    await q.idle();
    assert.deepEqual(q.jobs().map((j) => j.status), ['done', 'done']);
    assert.equal(attempts, 2);
});

test('queue: tells about every change', async () => {
    const seen = [];
    const q = createQueue({ run: async () => 1, onChange: (job) => seen.push(job.status) });
    q.add(['a']);
    await q.idle();
    assert.deepEqual(seen, ['queued', 'running', 'done']);
});

test('queue: idle resolves at once when there is nothing to do', async () => {
    const q = createQueue({ run: async () => 1 });
    await q.idle();
});

// ---------------------------------------------------------------- messages.js

test('messages: plain words for the errors a marketer can meet', () => {
    assert.match(explain(new ApiError(401, 'INVALID_SESSION_ID', 'x')), /reload/i);
    assert.match(explain(new ApiError(403, 'INSUFFICIENT_ACCESS', 'x')), /permission|access/i);
    assert.match(explain(new ApiError(403, 'API_DISABLED_FOR_ORG', 'x')), /API Enabled/);
    assert.match(explain(new ApiError(413, 'HTTP_413', 'x')), /too large/i);
    assert.match(explain(new ApiError(0, 'TIMEOUT', 'x')), /time/i);
    assert.match(explain(new ApiError(0, 'NETWORK', 'x')), /connection/i);
    assert.equal(explain(new ApiError(400, 'INVALID_FIELD', 'This image reference isn\'t available.')),
        'This image reference isn\'t available.');
    assert.match(explain(new Error('internal stack detail')), /something went wrong/i);
});

// ---------------------------------------------------------------- after the review (2nd round)

test('api: never follows a redirect, sends no cookies, never puts the session in the address', async () => {
    const f = fakeFetch(() => jsonResponse(200, {}));
    const api = createClient({ fetchImpl: f, session: SESSION });
    await api.get('connect/cms/spaces', { page: 0 });
    await api.postJson('connect/cms/folders', { name: 'x' });
    for (const call of f.calls) {
        assert.equal(call.init.redirect, 'error');
        assert.equal(call.init.credentials, 'omit');
        assert.ok(!call.url.includes(SESSION));
    }
});

test('api: a success answer that is not JSON (a login page) is an ApiError, not a crash', async () => {
    const api = createClient({ fetchImpl: async () => new Response('<html>login</html>', { status: 200 }), session: SESSION });
    await assert.rejects(api.get('connect/cms/spaces'), (e) => e instanceof ApiError && e.code === 'BAD_RESPONSE');
});

test('cms: reads on when the server gives fewer items than asked, and stops on an empty page', async () => {
    const item = (n) => ({ managedContentOrFolderId: `9Pu${String(n).padStart(15, '0')}`, title: `F${n}`, isFolder: true,
        folderSummary: { folderType: 'Standard' } });
    const pages = [[item(1), item(2)], [item(3), item(4)], [item(5)], []]; // asked for 3, the server caps at 2
    const { cms, calls } = cmsWith((url) => {
        const page = Number(new URL(url, 'https://x').searchParams.get('page'));
        return jsonResponse(200, { folderItems: pages[page] || [] });
    });
    const folders = await cms.listFolders(ROOT_ID, { pageSize: 3 });
    assert.equal(folders.length, 5);
    assert.equal(calls.length, 4);
});

test('cms: a server that ignores the page number is caught, not read forever', async () => {
    const item = { managedContentOrFolderId: '9Pu000000000001AAA', title: 'Same', isFolder: true, folderSummary: { folderType: 'Standard' } };
    const { cms, calls } = cmsWith(() => jsonResponse(200, { folderItems: [item] }));
    await assert.rejects(cms.listFolders(ROOT_ID, { pageSize: 1 }), (e) => e.code === 'PAGING');
    assert.ok(calls.length <= 3);
});

test('folders: names match the way the CMS compares them (case and Unicode form ignored)', async () => {
    const nfc = 'Zażółć';
    const tree = { root: [{ id: 'D', name: 'docs' }, { id: 'Z', name: nfc }] };
    const created = [];
    const r = createFolderResolver({
        listFolders: async (id) => tree[id] || [],
        createFolder: async (name) => { created.push(name); return { id: 'new', name }; }
    });
    assert.equal(await r.resolve('root', ['Docs']), 'D');
    assert.equal(await r.resolve('root', [nfc.normalize('NFD')]), 'Z');
    assert.deepEqual(created, []);
});

test('folders: a folder someone else just made (DUPLICATE_VALUE) is found and used', async () => {
    const tree = { root: [] };
    let lists = 0;
    const r = createFolderResolver({
        listFolders: async (id) => { lists++; return tree[id] || []; },
        createFolder: async (name) => {
            tree.root = [{ id: 'theirs', name }];
            throw new ApiError(400, 'DUPLICATE_VALUE', 'Something with that name already exists');
        }
    });
    assert.equal(await r.resolve('root', ['Shared']), 'theirs');
    assert.equal(lists, 2, 'listed again after the refusal');
});

test('folders: after a failed create the parent is listed again on the next try', async () => {
    let lists = 0;
    let fail = true;
    const r = createFolderResolver({
        listFolders: async () => { lists++; return []; },
        createFolder: async (name) => {
            if (fail) { fail = false; throw new Error('boom'); }
            return { id: 'ok', name };
        }
    });
    await assert.rejects(r.resolve('root', ['X']));
    await r.resolve('root', ['X']);
    assert.equal(lists, 2);
});

test('messages: a vanished folder, the API limit and our own refusals', () => {
    assert.match(explain(new ApiError(404, 'NOT_FOUND', 'x')), /no longer exists/i);
    assert.match(explain(new ApiError(403, 'REQUEST_LIMIT_EXCEEDED', 'x')), /API limit/i);
    assert.equal(explain(new Refused('Plain words.')), 'Plain words.');
    assert.match(explainUpload(new ApiError(0, 'TIMEOUT', 'x')), /may have saved/i);
    assert.match(explainUpload(new ApiError(0, 'NETWORK', 'x')), /may have saved/i);
    assert.equal(explainUpload(new ApiError(400, 'INVALID_FIELD', 'Bad type')), 'Bad type');
});

test('dom: an on* property must be a function (no inline handler from a string)', () => {
    const made = [];
    globalThis.document = {
        createElement: (tag) => {
            const n = { tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append() {} };
            made.push(n);
            return n;
        }
    };
    try {
        assert.throws(() => el('button', { onclick: 'alert(1)' }), /function/);
        el('button', { onclick: () => {} });
        assert.equal(made[made.length - 1].attrs.onclick, undefined);
    } finally {
        delete globalThis.document;
    }
});

// ---------------------------------------------------------------- uploads.js (batches: publish, retry, folders)

const ID = (n) => `20Y${String(n).padStart(15, '0')}`;
const TARGET = (spaceId = '0Zu000000000001AAA') => ({ spaceId, folderId: ROOT_ID, path: ['WS'] });

function fakeCms({ failFirst = [] } = {}) {
    let n = 0;
    const failed = new Set();
    const cms = {
        uploads: [], published: [], folders: [],
        listFolders: async () => [],
        createFolder: async (name) => { cms.folders.push(name); return { id: `9Pu${name}`, name }; },
        upload: async ({ file, folderId }) => {
            await tick();
            if (failFirst.includes(file.name) && !failed.has(file.name)) {
                failed.add(file.name);
                throw new ApiError(0, 'NETWORK', 'x'); // not retried on its own: the user retries
            }
            cms.uploads.push([file.name, folderId]);
            return { id: ID(++n), title: file.name };
        },
        publish: async (ids) => { cms.published.push(ids); }
    };
    return cms;
}

const png = (name) => new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])], name, { type: 'image/png' });

test('uploads: only a batch sent with Publish is published, after it is done', async () => {
    const cms = fakeCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('draft.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    up.addBatch([{ file: png('live.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    assert.deepEqual(cms.published, [[ID(2)]], 'the earlier draft stays a draft');
    assert.deepEqual(up.jobs().map((j) => [j.payload.file.name, j.published === true]), [['draft.png', false], ['live.png', true]]);
});

test('uploads: a retried file of a Publish batch is published when it succeeds', async () => {
    const cms = fakeCms({ failFirst: ['b.png'] });
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }, { file: png('b.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    const b = up.jobs().find((j) => j.payload.file.name === 'b.png');
    assert.equal(b.status, 'failed');
    up.retry(b.id);
    await up.settled();
    assert.equal(b.status, 'done');
    assert.equal(b.published, true);
    assert.deepEqual(cms.published.flat().sort(), [ID(1), ID(2)]);
});

test('uploads: one publish call per workspace', async () => {
    const cms = fakeCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET('0Zu000000000001AAA'), { publish: true });
    up.addBatch([{ file: png('b.png'), dirs: [] }], TARGET('0Zu000000000002AAA'), { publish: true });
    await up.settled();
    assert.equal(cms.published.length, 2);
    assert.ok(cms.published.every((ids) => ids.length === 1));
});

test('uploads: a failed publish is reported and later batches still publish', async () => {
    const cms = fakeCms();
    let fail = true;
    cms.publish = async (ids) => { if (fail) { fail = false; throw new ApiError(403, 'INSUFFICIENT_ACCESS', 'x'); } cms.published.push(ids); };
    const errors = [];
    const up = createUploads({ cms, onError: (e) => errors.push(e.code) });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    up.addBatch([{ file: png('b.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    assert.deepEqual(errors, ['INSUFFICIENT_ACCESS']);
    assert.equal(up.jobs()[1].published, true);
});

test('uploads: skipped files are reported, not queued; a renamed image fails as our refusal', async () => {
    const cms = fakeCms();
    const skipped = [];
    const up = createUploads({ cms, onSkip: (file, reason) => skipped.push([file.name, reason]) });
    const fake = new File([Uint8Array.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0])], 'fake.png', { type: 'image/png' });
    up.addBatch([{ file: new File(['x'], 'run.exe'), dirs: [] }, { file: fake, dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0][0], 'run.exe');
    const job = up.jobs()[0];
    assert.equal(job.status, 'failed');
    assert.ok(job.error instanceof Refused);
    assert.equal(cms.uploads.length, 0);
});

test('uploads: subfolders are made once per batch, a retry reuses the batch, the tree hears about new folders', async () => {
    const cms = fakeCms({ failFirst: ['b.png'] });
    const changed = [];
    let resolvers = 0;
    const up = createUploads({
        cms,
        onFoldersChanged: (id) => changed.push(id),
        createFolderResolver: (deps) => { resolvers++; return createFolderResolver(deps); }
    });
    up.addBatch([{ file: png('a.png'), dirs: ['Promo'] }, { file: png('b.png'), dirs: ['Promo'] }], TARGET(), { publish: false });
    await up.settled();
    assert.deepEqual(cms.folders, ['Promo']);
    up.retry(up.jobs()[1].id);
    await up.settled();
    assert.equal(resolvers, 1, 'the retry used the batch it belongs to');
    assert.deepEqual(cms.uploads.map((u) => u[1]), ['9PuPromo', '9PuPromo']);
    assert.deepEqual(changed, [ROOT_ID, ROOT_ID]);
});

test('uploads: an upload cut off by a timeout says it may already be saved', async () => {
    const cms = fakeCms();
    cms.upload = async () => { throw new ApiError(0, 'TIMEOUT', 'x'); };
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    assert.match(up.statusText(up.jobs()[0]), /may have saved/i);
});

test('uploads: status words', async () => {
    const cms = fakeCms();
    const up = createUploads({ cms, concurrency: 1 });
    up.addBatch([{ file: png('a.png'), dirs: [] }, { file: png('b.png'), dirs: [] }], TARGET(), { publish: true });
    assert.equal(up.statusText(up.jobs()[0]), 'Uploading…');
    assert.equal(up.statusText(up.jobs()[1]), 'Waiting');
    assert.equal(up.busy(), true);
    await up.settled();
    assert.equal(up.statusText(up.jobs()[0]), 'Published');
    assert.equal(up.busy(), false);
});

// ---------------------------------------------------------------- folderIndex.js (folder search)

import { buildFolderIndex, searchFolders } from './CmsUpload/folderIndex.js';

const TREE = {
    R: [{ id: 'A', name: 'Campaigns' }, { id: 'B', name: 'Brand assets' }],
    A: [{ id: 'A1', name: 'Black Friday 2026' }, { id: 'A2', name: 'Zażółć promo' }],
    A1: [{ id: 'A11', name: 'Docs' }],
    B: [{ id: 'B1', name: 'Logos' }],
    A2: [], A11: [], B1: []
};

test('folderIndex: reads the whole folder tree of a workspace, with the path and the Ids down to each folder', async () => {
    const index = await buildFolderIndex({ rootId: 'R', rootName: 'WS', listFolders: async (id) => TREE[id] || [] });
    const docs = index.folders.find((f) => f.id === 'A11');
    assert.deepEqual(docs.path, ['WS', 'Campaigns', 'Black Friday 2026', 'Docs']);
    assert.deepEqual(docs.ids, ['R', 'A', 'A1', 'A11']);
    assert.equal(index.folders.length, 6);
    assert.equal(index.complete, true);
});

test('folderIndex: reads a few folders at a time and stops at a limit', async () => {
    let running = 0;
    let peak = 0;
    const wide = { R: Array.from({ length: 30 }, (_, i) => ({ id: `F${i}`, name: `Folder ${i}` })) };
    const index = await buildFolderIndex({
        rootId: 'R', rootName: 'WS', concurrency: 4, limit: 20,
        listFolders: async (id) => { running++; peak = Math.max(peak, running); await tick(); running--; return wide[id] || []; }
    });
    assert.ok(peak <= 4, `peak ${peak}`);
    assert.equal(index.folders.length, 20);
    assert.equal(index.complete, false, 'says it stopped early');
});

test('folderIndex: tells how far it got while reading', async () => {
    const seen = [];
    await buildFolderIndex({ rootId: 'R', rootName: 'WS', listFolders: async (id) => TREE[id] || [], onProgress: (n) => seen.push(n) });
    assert.ok(seen.length > 0 && seen[seen.length - 1] === 6);
});

test('folderIndex: search ignores case and Polish letters, names first, then paths, at most N results', async () => {
    const index = await buildFolderIndex({ rootId: 'R', rootName: 'WS', listFolders: async (id) => TREE[id] || [] });
    assert.deepEqual(searchFolders(index, 'zazolc').map((f) => f.id), ['A2']);
    assert.deepEqual(searchFolders(index, 'DOCS').map((f) => f.id), ['A11']);
    assert.deepEqual(searchFolders(index, 'black docs').map((f) => f.id), ['A11'], 'every word must match the path');
    const camp = searchFolders(index, 'campaigns').map((f) => f.id);
    assert.equal(camp[0], 'A', 'the folder named so comes before folders inside it');
    assert.deepEqual(new Set(camp), new Set(['A', 'A1', 'A2', 'A11']));
    assert.deepEqual(searchFolders(index, ''), []);
    assert.equal(searchFolders(index, 'o', { limit: 2 }).length, 2);
});

test('files: a doctype icon and a kind label for each file, like the CMS lists', async () => {
    const { iconFor, kindOf } = await import('./CmsUpload/files.js');
    assert.equal(iconFor('a.PNG'), 'image');
    assert.equal(iconFor('a.pdf'), 'pdf');
    assert.equal(iconFor('a.docx'), 'word');
    assert.equal(iconFor('a.xlsx'), 'excel');
    assert.equal(iconFor('a.pptx'), 'ppt');
    assert.equal(iconFor('a.csv'), 'csv');
    assert.equal(iconFor('a.zip'), 'zip');
    assert.equal(iconFor('a.mp3'), 'audio');
    assert.equal(iconFor('a.mp4'), 'video');
    assert.equal(iconFor('a.exe'), 'attachment');
    assert.equal(kindOf('a.png'), 'Image');
    assert.equal(kindOf('a.pdf'), 'Document');
    assert.equal(kindOf('a.exe'), 'File');
});

test('uploads: Clear list drops finished rows only; files still uploading stay', async () => {
    const cms = fakeCms();
    let release;
    const gate = new Promise((r) => { release = r; });
    const slow = { ...cms, upload: async (args) => { if (args.file.name === 'slow.png') { await gate; } return cms.upload(args); } };
    const up = createUploads({ cms: slow });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    up.addBatch([{ file: png('slow.png'), dirs: [] }], TARGET(), { publish: false });
    await tick();
    const removed = up.clearFinished();
    assert.deepEqual(removed.map((j) => j.payload.file.name), ['a.png']);
    assert.deepEqual(up.jobs().map((j) => j.payload.file.name), ['slow.png']);
    release();
    await up.settled();
    assert.equal(up.jobs()[0].status, 'done');
});

test('files: the SVG refusal is short enough for a table cell', () => {
    const reason = describeFile(file('logo.svg', 10)).reason;
    assert.ok(reason.length <= 40, reason);
});

// ---------------------------------------------------------------- after upload: publish, copy link, delete

import { directLink, linkParts } from './CmsUpload/links.js';

const RECORD = {
    contentKey: 'MCEXAMPLECONTENTKEYABCDEF0001',
    publishedDate: '2026-12-17T13:14:19.000Z',
    unauthenticatedUrl: '/cms/delivery/v68.0/0ap5g00000XyZ12AAF/contents/20Y5g00000QrStUEAV?oid=00D5g00000AbCdEEAV&language=en_US',
    channelSummary: { id: '0ap5g00000XyZ12AAF' },
    contentBody: { 'sfdc_cms:media': { url: 'https://acme--uat.sandbox.cdn.salesforce-experience.com/_scs/cms/00D5g00000AbCdE/0ap5g00000XyZ12/879/tile.png' } }
};

test('links: the direct link, built like File Links builds it (one address per publication)', () => {
    const parts = linkParts(RECORD);
    assert.deepEqual(parts, { origin: 'https://acme--uat.sandbox.cdn.salesforce-experience.com', channelId: '0ap5g00000XyZ12AAF',
        orgId: '00D5g00000AbCdEEAV' });
    assert.equal(directLink(parts, RECORD),
        'https://acme--uat.sandbox.cdn.salesforce-experience.com/cms/delivery/media/MCEXAMPLECONTENTKEYABCDEF0001'
        + '?channelId=0ap5g00000XyZ12&oid=00D5g00000AbCdEEAV&v=1797513259000');
});

test('links: nothing unsafe or half-built comes out', () => {
    const parts = linkParts(RECORD);
    assert.equal(directLink(parts, { ...RECORD, publishedDate: null }), '');
    assert.equal(directLink({ ...parts, origin: 'http://evil.example.com' }, RECORD), '', 'https only');
    assert.equal(directLink({ ...parts, orgId: 'bad' }, RECORD), '');
    assert.equal(linkParts({ ...RECORD, contentBody: {} }), null, 'no CDN address, no link');
    assert.ok(directLink(parts, { ...RECORD, contentKey: 'A B/../x' }).includes('/media/A%20B%2F..%2Fx?'));
});

test('cms: finds the public channel (Marketing Messages) of a workspace', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(200, { spaceChannels: [
        { channelSummary: { id: '0ap000000000001AAA', name: 'Marketing Landing Pages', type: 'Community' } },
        { channelSummary: { id: '0ap000000000002AAA', name: 'Marketing Messages', type: 'UserPermission' } }] }));
    assert.equal(await cms.publicChannel('0Zu000000000001AAA'), '0ap000000000002AAA');
    assert.ok(calls[0].url.includes('/connect/cms/spaces/0Zu000000000001AAA/channels'));
    const none = cmsWith(() => jsonResponse(200, { spaceChannels: [] }));
    assert.equal(await none.cms.publicChannel('0Zu000000000001AAA'), null);
});

test('cms: reads the delivery records of many items in one call', async () => {
    const { cms, calls } = cmsWith(() => jsonResponse(200, { contents: [{ contentKey: 'K1' }, { contentKey: 'K2' }] }));
    const out = await cms.deliveryRecords('0ap000000000002AAA', ['K1', 'K2']);
    assert.deepEqual(out.map((r) => r.contentKey), ['K1', 'K2']);
    const url = new URL(calls[0].url, 'https://x');
    assert.ok(url.pathname.endsWith('/connect/cms/delivery/channels/0ap000000000002AAA/contents'));
    assert.equal(url.searchParams.get('contentKeys'), 'K1,K2');
});

test('cms: unpublishes and deletes a variant (DELETE without a body)', async () => {
    const { cms, calls } = cmsWith((url, init) => (init.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse(201, {})));
    await cms.unpublish(['20Y000000000001AAA']);
    await cms.deleteVariant('9Ps000000000001AAA');
    assert.deepEqual(JSON.parse(calls[0].init.body), { contentIds: ['20Y000000000001AAA'] });
    assert.ok(calls[0].url.endsWith('/connect/cms/contents/unpublish'));
    assert.equal(calls[1].init.method, 'DELETE');
    assert.ok(calls[1].url.endsWith('/connect/cms/contents/variants/9Ps000000000001AAA'));
    await assert.rejects(cms.deleteVariant('../x'), (e) => e.code === 'BAD_ID');
});

test('cms: an upload also returns the variant Id (needed to delete)', async () => {
    const { cms } = cmsWith(() => jsonResponse(201, { managedContentId: '20Y000000000001AAA', managedContentVariantId: '9Ps000000000001AAA',
        contentKey: 'K', title: 'T' }));
    const out = await cms.upload({ file: file('T.pdf', 5), folderId: '9Pu000000000001AAA', contentType: 'sfdc_cms__document',
        mimeType: 'application/pdf', title: 'T' });
    assert.equal(out.variantId, '9Ps000000000001AAA');
});

function actionsCms() {
    const cms = fakeCms();
    let n = 0;
    cms.upload = async ({ file }) => ({ id: ID(++n), variantId: `9Ps${String(n).padStart(15, '0')}`, contentKey: `K${n}`, title: file.name });
    cms.unpublished = [];
    cms.deleted = [];
    cms.unpublish = async (ids) => { cms.unpublished.push(ids); };
    cms.deleteVariant = async (id) => { cms.deleted.push(id); };
    cms.publicChannel = async () => '0ap000000000002AAA';
    cms.deliveryRecords = async (channel, keys) => keys.map((k) => ({ ...RECORD, contentKey: k }));
    cms.deliveryRecord = async (channel, key) => ({ ...RECORD, contentKey: key });
    return cms;
}

test('uploads: publish chosen uploaded files later', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }, { file: png('b.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    const [a, b] = up.jobs();
    await up.publish([a]);
    assert.deepEqual(cms.published, [[a.result.id]]);
    assert.equal(a.published, true);
    assert.equal(b.published, undefined);
    assert.deepEqual(up.selectable(up.jobs()).map((j) => j.id), [a.id, b.id]);
});

test('uploads: copy links gives the direct links of published files and says which have none yet', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }, { file: png('b.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    const [a, b] = up.jobs();
    await up.publish([a]);
    const out = await up.links([a, b]);
    assert.deepEqual(out.links, [`https://acme--uat.sandbox.cdn.salesforce-experience.com/cms/delivery/media/K1?channelId=0ap5g00000XyZ12&oid=00D5g00000AbCdEEAV&v=1797513259000`]);
    assert.deepEqual(out.drafts.map((j) => j.id), [b.id]);
});

test('uploads: delete unpublishes published files first, then deletes every chosen file', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }, { file: png('b.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    const [a, b] = up.jobs();
    await up.publish([a]);
    const result = await up.remove([a, b]);
    assert.deepEqual(cms.unpublished, [[a.result.id]]);
    assert.deepEqual(cms.deleted.sort(), [a.result.variantId, b.result.variantId].sort());
    assert.deepEqual(result.failed, []);
    assert.equal(a.deleted, true);
    assert.equal(up.statusText(a), 'Deleted (in the Recycle Bin)');
    assert.deepEqual(up.selectable(up.jobs()), [], 'deleted files cannot be chosen again');
});

test('uploads: a file whose delete fails stays, with the reason', async () => {
    const cms = actionsCms();
    cms.deleteVariant = async () => { throw new ApiError(403, 'INSUFFICIENT_ACCESS', 'x'); };
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    const result = await up.remove(up.jobs());
    assert.equal(result.failed.length, 1);
    assert.equal(up.jobs()[0].deleted, undefined);
    assert.match(result.failed[0].reason, /permission/i);
});

test('uploads: a deleted file of a Publish batch is never published again and leaves with Clear list', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    const [a] = up.jobs();
    await up.remove([a]);
    up.addBatch([{ file: png('b.png'), dirs: [] }], TARGET(), { publish: true });
    await up.settled();
    assert.ok(!cms.published.flat().includes(a.result.id) || cms.published.length === 2 && cms.published[1].every((id) => id !== a.result.id),
        'the deleted file is not in a later publish call');
    assert.deepEqual(cms.published[cms.published.length - 1], [up.jobs()[1].result.id]);
    assert.deepEqual(up.clearFinished().map((j) => j.payload.file.name), ['a.png', 'b.png']);
});

// ---------------------------------------------------------------- review fixes: time limits, slices, retries

// A fetch that answers after `ms`, or fails like the browser when the request is aborted.
function slowFetch(ms, answer = () => jsonResponse(201, {})) {
    return fakeFetch((url, init) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(answer(url, init)), ms);
        init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); });
    }));
}

test('api: postJson takes its own time limit (publishing is slower than the default)', async () => {
    const api = createClient({ fetchImpl: slowFetch(60), session: SESSION, timeoutMs: 20 });
    await assert.rejects(api.postJson('connect/cms/contents/publish', {}), (e) => e.code === 'TIMEOUT', 'default limit');
    assert.deepEqual(await api.postJson('connect/cms/contents/publish', {}, { timeoutMs: 1000 }), {});
});

// A fake REST client that records what cms.js asks of it.
function recordingApi(answer = () => ({})) {
    const calls = [];
    const call = (method) => async (resource, payload, options) => {
        calls.push({ method, resource, payload, options });
        return answer(resource, payload, calls.length);
    };
    return { api: { get: call('GET'), postJson: call('POST'), postForm: call('FORM'), del: call('DELETE') }, calls };
}
const IDS = (n) => Array.from({ length: n }, (_, i) => `20Y${String(i).padStart(12, '0')}AAA`);

for (const action of ['publish', 'unpublish']) {
    test(`cms: ${action} goes in slices of 25, each with a 3-minute limit, and tells about each confirmed slice`, async () => {
        const { api, calls } = recordingApi();
        const slices = [];
        await createCms(api)[action](IDS(60), { onSlice: (ids) => slices.push(ids.length) });
        assert.deepEqual(calls.map((c) => c.payload.contentIds.length), [25, 25, 10]);
        assert.ok(calls.every((c) => c.resource === `connect/cms/contents/${action}`));
        assert.ok(calls.every((c) => c.options.timeoutMs === 180000));
        assert.deepEqual(slices, [25, 25, 10]);
    });

    test(`cms: ${action} stops at a failed slice; earlier slices were reported, later ones not sent`, async () => {
        const { api, calls } = recordingApi((r, p, n) => { if (n === 2) { throw new ApiError(500, 'UNKNOWN_EXCEPTION', 'x'); } return {}; });
        const slices = [];
        await assert.rejects(createCms(api)[action](IDS(60), { onSlice: (ids) => slices.push(ids) }), (e) => e.status === 500);
        assert.equal(calls.length, 2);
        assert.deepEqual(slices, [IDS(60).slice(0, 25)]);
    });

    test(`cms: ${action} of nothing sends nothing`, async () => {
        const { api, calls } = recordingApi();
        await createCms(api)[action]([]);
        assert.equal(calls.length, 0);
    });
}

test('cms: delivery records are read 50 keys at a time (the API refuses more) and joined in order', async () => {
    const { cms, calls } = cmsWith((url) => {
        const keys = new URL(url, 'https://x').searchParams.get('contentKeys').split(',');
        if (keys.length > 50) {
            return jsonResponse(400, [{ errorCode: 'INVALID_INPUT', message: 'Specify up to 50 content keys.' }]);
        }
        return jsonResponse(200, { contents: keys.map((contentKey) => ({ contentKey })) });
    });
    const keys = Array.from({ length: 120 }, (_, i) => `K${i}`);
    const out = await cms.deliveryRecords('0ap000000000002AAA', keys);
    assert.deepEqual(out.map((r) => r.contentKey), keys);
    const sent = calls.map((c) => new URL(c.url, 'https://x').searchParams);
    assert.deepEqual(sent.map((p) => p.get('contentKeys').split(',').length), [50, 50, 20]);
    assert.deepEqual(sent.map((p) => p.get('pageSize')), ['50', '50', '20']);
    assert.deepEqual(await cms.deliveryRecords('0ap000000000002AAA', []), []);
    assert.equal(calls.length, 3, 'no keys, no call');
});

test('uploads: copy links of more than 50 published files of one workspace', async () => {
    // the fake CMS of the uploads, with the real delivery-record reader over a server that refuses more than 50 keys
    const cms = actionsCms();
    const { cms: real, calls } = cmsWith((url) => {
        const keys = new URL(url, 'https://x').searchParams.get('contentKeys').split(',');
        return keys.length > 50 ? jsonResponse(400, [{ errorCode: 'INVALID_INPUT', message: 'x' }])
            : jsonResponse(200, { contents: keys.map((k) => ({ ...RECORD, contentKey: k })) });
    });
    cms.deliveryRecords = real.deliveryRecords;
    const up = createUploads({ cms });
    up.addBatch(Array.from({ length: 60 }, (_, i) => ({ file: png(`f${i}.png`), dirs: [] })), TARGET(), { publish: true });
    await up.settled();
    const out = await up.links(up.jobs());
    assert.equal(out.links.length, 60);
    assert.deepEqual(out.missing, []);
    assert.equal(calls.length, 2);
});

// Uploads with a fake pause that only records how long it would wait.
function retrying(cms, extra = {}) {
    const waits = [];
    const up = createUploads({ cms, sleep: async (ms) => { waits.push(ms); }, ...extra });
    return { up, waits };
}
function failingUpload(cms, errors) {
    const real = cms.upload;
    cms.tries = 0;
    cms.upload = async (args) => {
        const e = errors[cms.tries++];
        if (e) {
            throw e;
        }
        return real(args);
    };
}

test('uploads: a server error (500, 503) on upload is tried again after 1.5 s, then 5 s, and saves one copy', async () => {
    for (const status of [500, 503]) {
        const cms = fakeCms();
        failingUpload(cms, [new ApiError(status, 'X', 'x'), new ApiError(status, 'X', 'x')]);
        const { up, waits } = retrying(cms);
        up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
        await up.settled();
        assert.equal(up.jobs()[0].status, 'done', `status ${status}`);
        assert.equal(cms.tries, 3);
        assert.deepEqual(waits, [1500, 5000]);
        assert.equal(cms.uploads.length, 1);
    }
});

test('uploads: three server errors in a row fail the file (no endless retry)', async () => {
    const cms = fakeCms();
    failingUpload(cms, [1, 2, 3, 4].map(() => new ApiError(500, 'UNKNOWN_EXCEPTION', 'x')));
    const { up, waits } = retrying(cms);
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    assert.equal(up.jobs()[0].status, 'failed');
    assert.equal(cms.tries, 3);
    assert.deepEqual(waits, [1500, 5000]);
});

test('uploads: a request that may have been saved (TIMEOUT, NETWORK, 502, 504) is never sent again on its own', async () => {
    // 502 and 504 come from a gateway that gave up waiting: the server behind it may still save the file.
    const cut = [new ApiError(0, 'TIMEOUT', 'x'), new ApiError(0, 'NETWORK', 'x'), new ApiError(502, 'HTTP_502', 'x'),
        new ApiError(504, 'HTTP_504', 'x')];
    for (const error of cut) {
        const cms = fakeCms();
        failingUpload(cms, [error]);
        const { up, waits } = retrying(cms);
        up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
        await up.settled();
        assert.equal(up.jobs()[0].status, 'failed', error.code);
        assert.equal(cms.tries, 1, `${error.code}: one request only`);
        assert.deepEqual(waits, []);
    }
});

test('uploads: a refusal from the CMS (4xx) is not tried again', async () => {
    const cms = fakeCms();
    failingUpload(cms, [new ApiError(400, 'INVALID_INPUT', 'x')]);
    const { up } = retrying(cms);
    up.addBatch([{ file: png('a.png'), dirs: [] }], TARGET(), { publish: false });
    await up.settled();
    assert.equal(cms.tries, 1);
});

// A fake publish/unpublish that confirms the first slice of `size` and then fails.
function failsAfterFirstSlice(size = 2) {
    return async (ids, { onSlice = () => {} } = {}) => {
        onSlice(ids.slice(0, size));
        if (ids.length > size) {
            throw new ApiError(500, 'UNKNOWN_EXCEPTION', 'x');
        }
    };
}

test('uploads: Publish batch shows each confirmed slice as published, even when a later slice fails', async () => {
    const cms = actionsCms();
    cms.publish = failsAfterFirstSlice(2);
    const errors = [];
    const changed = [];
    const up = createUploads({ cms, onError: (e) => errors.push(e.status), onJob: (j) => changed.push(j) });
    up.addBatch(['a', 'b', 'c'].map((n) => ({ file: png(`${n}.png`), dirs: [] })), TARGET(), { publish: true });
    await up.settled();
    assert.deepEqual(up.jobs().map((j) => j.published === true), [true, true, false]);
    assert.deepEqual(errors, [500]);
    assert.ok(changed.filter((j) => j.published).length >= 2, 'the page heard about each published file');
});

test('uploads: Publish chosen files keeps the slices that went through when a later one fails', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch(['a', 'b', 'c'].map((n) => ({ file: png(`${n}.png`), dirs: [] })), TARGET(), { publish: false });
    await up.settled();
    cms.publish = failsAfterFirstSlice(2);
    await assert.rejects(up.publish(up.jobs()), (e) => e.status === 500);
    assert.deepEqual(up.jobs().map((j) => j.published === true), [true, true, false]);
});

test('uploads: delete keeps out only the files still published after a failed unpublish', async () => {
    const cms = actionsCms();
    const up = createUploads({ cms });
    up.addBatch(['a', 'b', 'c'].map((n) => ({ file: png(`${n}.png`), dirs: [] })), TARGET(), { publish: true });
    await up.settled();
    const [a, b, c] = up.jobs();
    cms.unpublish = failsAfterFirstSlice(2);
    const { failed } = await up.remove([a, b, c]);
    assert.deepEqual(failed.map((f) => f.job), [c], 'only the file still published stays');
    assert.deepEqual(cms.deleted.sort(), [a.result.variantId, b.result.variantId].sort());
    assert.equal(a.deleted, true);
    assert.equal(c.deleted, undefined);
    assert.equal(c.published, true);
});

test('messages: a gateway error on upload (502, 504) says the file may be saved, like a time-out; 500 does not', () => {
    for (const e of [new ApiError(0, 'TIMEOUT', 'x'), new ApiError(0, 'NETWORK', 'x'), new ApiError(502, 'HTTP_502', 'x'),
        new ApiError(504, 'HTTP_504', 'x')]) {
        assert.match(explainUpload(e), /^Not confirmed/, e.code);
    }
    assert.doesNotMatch(explainUpload(new ApiError(500, 'UNKNOWN_EXCEPTION', 'x')), /Not confirmed/);
    assert.doesNotMatch(explainUpload(new ApiError(503, 'HTTP_503', 'x')), /Not confirmed/);
});
