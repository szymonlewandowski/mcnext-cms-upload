// CMS Upload page: the DOM around the modules. Choose a workspace and a folder (tree or search), drop files or
// folders; uploads.js checks, uploads and (for a batch sent with Publish) publishes them, this file shows it.

import { createClient } from './api.js';
import { createCms } from './cms.js';
import { collectDropped } from './dropped.js';
import { iconFor, kindOf } from './files.js';
import { buildFolderIndex, searchFolders } from './folderIndex.js';
import { Refused, explain } from './messages.js';
import { createUploads } from './uploads.js';
import { copyText, el, formatSize, icon } from './dom.js';

const root = document.getElementById('cms-upload');
const $ = (id) => document.getElementById(id);

// Read once, then taken off the page.
const session = root.dataset.session;
root.removeAttribute('data-session');
const sprites = { utility: root.dataset.icons, doctype: root.dataset.doctype };
const utility = (name, cls) => icon(sprites.utility, name, cls);

function showError(error) {
    $('error').textContent = error ? explain(error) : '';
    $('error').hidden = !error;
}

// ------------------------------------------------------------------ destination: workspace, tree, breadcrumb

const state = { spaces: [], space: null, selected: null, nodes: new Map(), index: null };

function pathOf(node) {
    const nodes = [];
    for (let n = node; n; n = n.parent) {
        nodes.unshift(n);
    }
    return nodes;
}

function renderTarget(node) {
    const steps = pathOf(node);
    $('target-path').replaceChildren(...steps.map((n, i) => el('li', { class: 'slds-breadcrumb__item' },
        i < steps.length - 1
            ? el('button', { type: 'button', title: `Upload to ${n.name}`, text: n.name, onclick: () => select(n, { focus: true }) })
            : el('span', { text: n.name }))));
}

function select(node, { focus = false } = {}) {
    if (state.selected) {
        state.selected.li.setAttribute('aria-selected', 'false');
        state.selected.li.tabIndex = -1;
    }
    state.selected = node;
    node.li.setAttribute('aria-selected', 'true');
    node.li.tabIndex = 0;
    renderTarget(node);
    $('new-folder').disabled = false;
    if (focus) {
        node.li.focus();
    }
}

function setExpanded(node, open) {
    node.expanded = open;
    node.li.setAttribute('aria-expanded', String(open));
}

// Opens a folder and (re)reads its subfolders; nodes already shown are kept, with their own open branches.
async function expand(node, open = true, { reload = false } = {}) {
    setExpanded(node, open);
    if (!open || (node.loaded && !reload)) {
        return;
    }
    if (!node.loaded) {
        node.group.replaceChildren(el('li', { class: 'cu-loading', role: 'none', text: 'Loading…' }));
    }
    try {
        const folders = await cms.listFolders(node.id);
        node.loaded = true;
        node.group.replaceChildren(...folders.map((f) => (state.nodes.get(f.id) || treeNode(f, node, node.level + 1)).li));
        node.li.classList.toggle('cu-leaf', !folders.length);
    } catch (e) {
        if (!node.loaded) {
            node.group.replaceChildren();
            setExpanded(node, false);
        }
        showError(e);
    }
}

function treeNode(folder, parent, level) {
    const node = { id: folder.id, name: folder.name, parent, level, loaded: false, expanded: false };
    node.group = el('ul', { role: 'group' });
    node.li = el('li', { role: 'treeitem', tabindex: '-1', 'aria-level': level, 'aria-expanded': 'false', 'aria-selected': 'false',
        'aria-label': folder.name },
        el('div', { class: 'slds-tree__item', onclick: () => select(node), ondblclick: () => expand(node, !node.expanded) },
            el('button', {
                type: 'button', class: 'slds-button slds-button_icon slds-m-right_x-small cu-chevron', tabindex: '-1',
                title: 'Show subfolders', 'aria-hidden': 'true',
                onclick: (e) => { e.stopPropagation(); expand(node, !node.expanded); }
            }, utility('chevronright', 'slds-button__icon slds-button__icon_small')),
            icon(sprites.doctype, level === 1 ? 'library_folder' : 'folder', 'cu-folder-icon'),
            el('span', { class: 'slds-has-flexi-truncate' },
                el('span', { class: 'slds-tree__item-label slds-truncate', title: folder.name, text: folder.name }))),
        node.group);
    node.li.node = node;
    state.nodes.set(node.id, node);
    return node;
}

// Keyboard of the SLDS tree pattern: up and down move, right opens, left closes or goes to the parent, Enter selects.
function onTreeKey(e) {
    const li = e.target.closest('[role=treeitem]');
    if (!li) {
        return;
    }
    const node = li.node;
    const visible = [...$('tree').querySelectorAll('[role=treeitem]')].filter((x) => x.offsetParent !== null);
    const move = (to) => {
        if (to) {
            visible.forEach((x) => { x.tabIndex = -1; });
            to.tabIndex = 0;
            to.focus();
        }
    };
    const keys = {
        ArrowDown: () => move(visible[visible.indexOf(li) + 1]),
        ArrowUp: () => move(visible[visible.indexOf(li) - 1]),
        ArrowRight: () => (node.expanded ? move(node.group.querySelector('[role=treeitem]')) : expand(node, true)),
        ArrowLeft: () => (node.expanded ? expand(node, false) : move(node.parent && node.parent.li)),
        Enter: () => select(node, { focus: true }),
        ' ': () => select(node, { focus: true })
    };
    if (keys[e.key]) {
        e.preventDefault();
        keys[e.key]();
    }
}

async function openSpace(space) {
    state.space = space;
    state.nodes.clear();
    state.selected = null;
    state.index = null;
    clearSearch();
    const top = treeNode({ id: space.rootFolderId, name: space.name }, null, 1);
    $('tree').replaceChildren(top.li);
    select(top);
    await expand(top);
}

async function loadSpaces() {
    const picker = $('space');
    try {
        state.spaces = await cms.listSpaces();
    } catch (e) {
        picker.replaceChildren(el('option', { text: 'No workspaces' }));
        showError(e);
        return;
    }
    if (!state.spaces.length) {
        picker.replaceChildren(el('option', { text: 'No workspaces' }));
        showError(new Refused('You are not a member of any CMS workspace.'));
        return;
    }
    picker.replaceChildren(...state.spaces.map((s) => el('option', { value: s.id, text: s.name })));
    picker.disabled = false;
    $('folder-search').disabled = false;
    picker.addEventListener('change', () => openSpace(state.spaces.find((s) => s.id === picker.value)));
    await openSpace(state.spaces[0]);
}

// ------------------------------------------------------------------ folder search

function folderIndex() {
    if (!state.index) {
        const space = state.space;
        state.index = buildFolderIndex({
            rootId: space.rootFolderId,
            rootName: space.name,
            listFolders: (id) => cms.listFolders(id),
            onProgress: (n) => {
                if (state.space === space) {
                    $('folder-search-status').textContent = `Reading folders… ${n}`;
                }
            }
        });
        state.index.catch(() => { state.index = null; });
    }
    return state.index;
}

function clearSearch() {
    $('folder-search').value = '';
    $('folder-results').hidden = true;
    $('folder-results').replaceChildren();
    $('folder-search-status').textContent = '';
    $('tree').parentElement.hidden = false;
}

// Opens the tree down to a folder found by the search and selects it.
async function reveal(entry) {
    let node = state.nodes.get(entry.ids[0]);
    for (const id of entry.ids.slice(1)) {
        await expand(node, true);
        const next = state.nodes.get(id);
        if (!next) {
            showError(new Refused('That folder is no longer there. Reload the page.'));
            return;
        }
        node = next;
    }
    clearSearch();
    select(node, { focus: true });
    node.li.scrollIntoView({ block: 'nearest' });
}

let searchTimer;
async function runSearch() {
    const query = $('folder-search').value.trim();
    if (!query) {
        clearSearch();
        return;
    }
    const space = state.space;
    let index;
    try {
        index = await folderIndex();
    } catch (e) {
        showError(e);
        return;
    }
    if (state.space !== space || $('folder-search').value.trim() !== query) {
        return; // a newer search or another workspace took over
    }
    const found = searchFolders(index, query);
    const more = index.complete ? '' : ` (only the first ${index.folders.length} folders were read)`;
    $('folder-search-status').textContent = found.length
        ? `${found.length === 50 ? 'First 50' : found.length} folder${found.length === 1 ? '' : 's'} found${more}`
        : `No folder matches “${query}”${more}`;
    $('folder-results').replaceChildren(...found.map((f) => el('li', {},
        el('button', { type: 'button', onclick: () => reveal(f) },
            icon(sprites.doctype, 'folder', 'cu-folder-icon'),
            el('span', {},
                el('span', { class: 'cu-result-name', text: f.name }),
                el('span', { class: 'cu-result-path', text: f.path.slice(0, -1).join(' / ') }))))));
    $('folder-results').hidden = !found.length;
    $('tree').parentElement.hidden = true;
}

// New folder under the selected one.
function toggleNewFolder(open) {
    $('new-folder-form').hidden = !open;
    if (open) {
        $('new-folder-name').value = '';
        $('new-folder-name').focus();
    }
}

async function createFolder(event) {
    event.preventDefault();
    const form = $('new-folder-form');
    const name = $('new-folder-name').value.trim();
    const parent = state.selected;
    if (!name || !parent || form.dataset.busy) {
        return;
    }
    form.dataset.busy = 'true';
    form.querySelectorAll('input, button').forEach((x) => { x.disabled = true; });
    try {
        const made = await cms.createFolder(name, parent.id);
        state.index = null;
        toggleNewFolder(false);
        await expand(parent, true, { reload: true });
        const node = state.nodes.get(made.id);
        if (node) {
            select(node, { focus: true });
        }
        showError(null);
    } catch (e) {
        showError(e);
    } finally {
        delete form.dataset.busy;
        form.querySelectorAll('input, button').forEach((x) => { x.disabled = false; });
    }
}

// ------------------------------------------------------------------ uploads and their table

const rows = new Map();
let skippedRows = [];
const selected = new Set(); // job ids chosen with the row checkboxes

// Folder column: the path inside the workspace (its name is shown above), the full path as the tooltip.
function folderText(target, dirs) {
    const inside = [...target.path.slice(1), ...dirs];
    return { text: inside.length ? inside.join(' / ') : 'Workspace root', title: [...target.path, ...dirs].join(' / ') };
}

const STATUS_ICON = { queued: 'clock', done: 'success', failed: 'error', skipped: 'ban' };

function statusCell(status, text) {
    const mark = status === 'running'
        ? el('div', { class: 'slds-spinner_container' },
            el('div', { class: 'slds-spinner slds-spinner_xx-small slds-spinner_brand', role: 'status' },
                el('span', { class: 'slds-assistive-text', text: 'Uploading' }),
                el('div', { class: 'slds-spinner__dot-a' }), el('div', { class: 'slds-spinner__dot-b' })))
        : utility(STATUS_ICON[status], 'slds-icon');
    return el('td', { class: 'status' }, el('div', { class: `cu-status cu-status_${status}` }, mark, el('span', { text })));
}

function selectBox(job) {
    if (!job || !uploads.selectable([job]).length) {
        selected.delete(job && job.id);
        return el('td', {});
    }
    const id = `select-${job.id}`;
    const box = el('input', { type: 'checkbox', id, onchange: (e) => toggleSelected(job.id, e.target.checked) });
    box.checked = selected.has(job.id);
    return el('td', {}, el('div', { class: 'slds-checkbox' }, box,
        el('label', { class: 'slds-checkbox__label', for: id },
            el('span', { class: 'slds-checkbox_faux' }),
            el('span', { class: 'slds-form-element__label slds-assistive-text', text: `Select ${job.payload.file.name}` }))));
}

function row(file, folder, status, text, action, job = null) {
    return el('tr', { class: `slds-hint-parent${job && job.deleted ? ' cu-deleted' : ''}` },
        selectBox(job),
        el('th', { scope: 'row' },
            el('div', { class: 'cu-name' },
                icon(sprites.doctype, iconFor(file.name), 'slds-icon'),
                el('div', { class: 'cu-name-text' },
                    el('span', { class: 'cu-file slds-truncate', title: file.name, text: file.name }),
                    el('span', { class: 'cu-file-meta', text: `${kindOf(file.name)} · ${formatSize(file.size)}` })))),
        el('td', { class: 'cu-folder' }, el('div', { class: 'slds-truncate', title: folder.title, text: folder.text })),
        statusCell(status, text),
        el('td', {}, action));
}

// Row actions: a draft can be published, a published file's link copied; both open in the CMS.
function actionFor(job) {
    if (job.status === 'done' && !job.deleted) {
        // relative: Salesforce sends /lightning/... on this page's (Visualforce) domain on to Lightning
        const path = cms.itemUrl(job.result.id);
        const main = job.published
            ? el('button', { type: 'button', class: 'cu-link-button', text: 'Copy link', onclick: () => copyLinks([job]) })
            : el('button', { type: 'button', class: 'cu-link-button', text: 'Publish', onclick: () => publishJobs([job]) });
        return el('div', { class: 'cu-row-actions' }, main,
            path ? el('a', { href: path, target: '_blank', rel: 'noopener noreferrer', text: 'Open' }) : null);
    }
    return uploads.canRetry(job)
        ? el('div', { class: 'cu-row-actions' },
            el('button', { type: 'button', class: 'slds-button slds-button_neutral', text: 'Retry', onclick: () => uploads.retry(job.id) }))
        : null;
}

// ------------------------------------------------------------------ selection and actions on uploaded files

const chosenJobs = () => uploads.jobs().filter((j) => selected.has(j.id));

function toggleSelected(id, on) {
    if (on) {
        selected.add(id);
    } else {
        selected.delete(id);
    }
    renderSelection();
}

function renderSelection() {
    const choosable = uploads.selectable(uploads.jobs());
    [...selected].forEach((id) => { if (!choosable.some((j) => j.id === id)) selected.delete(id); });
    const chosen = chosenJobs();
    $('selection-count').textContent = chosen.length ? `${chosen.length} selected` : '';
    $('publish-selected').disabled = !chosen.some((j) => !j.published) || actionRunning;
    $('copy-selected').disabled = !chosen.some((j) => j.published) || actionRunning;
    $('delete-selected').disabled = !chosen.length || actionRunning;
    const all = $('select-all');
    all.disabled = !choosable.length;
    all.checked = choosable.length > 0 && chosen.length === choosable.length;
    all.indeterminate = chosen.length > 0 && chosen.length < choosable.length;
}

function setStatus(text) {
    $('action-status').textContent = text || '';
}

let actionRunning = false;
async function runAction(work) {
    if (actionRunning) {
        return;
    }
    actionRunning = true;
    renderSelection();
    showError(null);
    setStatus('');
    try {
        await work();
    } catch (e) {
        showError(e);
    } finally {
        actionRunning = false;
        renderSelection();
    }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function publishJobs(jobs) {
    return runAction(async () => {
        const drafts = jobs.filter((j) => !j.published);
        await uploads.publish(drafts);
        setStatus(`Published ${plural(drafts.length, 'file')}. Copy links gives their public addresses.`);
    });
}

// A file published a moment ago may not be in the delivery channel yet: read again a few times.
async function linksOf(jobs) {
    let out = await uploads.links(jobs);
    for (let attempt = 0; out.missing.length && attempt < 4; attempt++) {
        await new Promise((r) => setTimeout(r, 1500));
        out = await uploads.links(jobs);
    }
    return out;
}

function copyLinks(jobs) {
    return runAction(async () => {
        const { links, drafts, missing } = await linksOf(jobs);
        const notes = [
            drafts.length && `${plural(drafts.length, 'draft')} ${drafts.length === 1 ? 'has' : 'have'} no link yet: publish first.`,
            missing.length && `${plural(missing.length, 'link')} not ready yet: try again in a moment.`
        ].filter(Boolean).join(' ');
        if (!links.length) {
            showError(new Refused(notes || 'No link to copy.'));
            return;
        }
        if (await copyText(links.join('\n'))) {
            setStatus(`Copied ${plural(links.length, 'link')}. ${notes}`.trim());
        } else {
            openDialog('copy-dialog');
            $('copy-text').value = links.join('\n');
            $('copy-text').select();
            setStatus(notes);
        }
    });
}

// Dialogs: one open at a time, Escape closes, focus goes back to where it was.
let lastFocus = null;
function openDialog(id) {
    lastFocus = document.activeElement;
    $(id).hidden = false;
    $('dialog-backdrop').hidden = false;
    $(id).focus();
}

function closeDialogs() {
    ['delete-dialog', 'copy-dialog'].forEach((id) => { $(id).hidden = true; });
    $('dialog-backdrop').hidden = true;
    if (lastFocus) {
        lastFocus.focus();
    }
}

function askDelete() {
    const chosen = chosenJobs();
    const published = chosen.filter((j) => j.published).length;
    $('delete-title').textContent = `Delete ${plural(chosen.length, 'file')}?`;
    $('delete-text').replaceChildren(
        el('p', { text: 'The files go to the Recycle Bin, where they stay for 15 days.' }),
        published ? el('p', { class: 'slds-m-top_small', text: `${plural(published, 'published file')} will be unpublished first: `
            + 'their public links stop working, also in emails already sent. A browser or the CDN that opened a link '
            + 'before may still show its copy of the file for up to 30 days (the links are sent with that cache time).' })
            : null);
    openDialog('delete-dialog');
    $('delete-confirm').focus();
}

function deleteChosen() {
    const chosen = chosenJobs();
    closeDialogs();
    return runAction(async () => {
        const { failed } = await uploads.remove(chosen);
        chosen.forEach((j) => selected.delete(j.id));
        const done = chosen.length - failed.length;
        setStatus(done ? `Deleted ${plural(done, 'file')} (Recycle Bin).` : '');
        if (failed.length) {
            showError(new Refused(`${plural(failed.length, 'file')} could not be deleted: ${failed[0].reason}`));
        }
    });
}

function renderJob(job) {
    const { file, dirs, batch } = job.payload;
    const status = job.deleted ? 'skipped' : job.status;
    const tr = row(file, folderText(batch.target, dirs), status, uploads.statusText(job), actionFor(job), job);
    const old = rows.get(job.id);
    if (old) {
        old.replaceWith(tr);
    } else {
        $('jobs').append(tr);
    }
    rows.set(job.id, tr);
    renderSummary();
    renderSelection();
}

function renderSkip(file, reason, { dirs, target }) {
    const tr = row(file, folderText(target, dirs), 'skipped', `Skipped: ${reason}`, null);
    skippedRows.push(tr);
    $('jobs').append(tr);
    renderSummary();
}

// Clear list: finished and skipped rows go; files still waiting or uploading stay.
function clearList() {
    for (const job of uploads.clearFinished()) {
        rows.get(job.id).remove();
        rows.delete(job.id);
        selected.delete(job.id);
    }
    setStatus('');
    renderSelection();
    skippedRows.forEach((tr) => tr.remove());
    skippedRows = [];
    showError(null);
    renderSummary();
}

function renderSummary() {
    const jobs = uploads.jobs();
    const count = (s) => jobs.filter((j) => j.status === s).length;
    const busy = count('queued') + count('running');
    const published = jobs.filter((j) => j.published).length;
    $('summary').textContent = [
        busy && `${busy} in progress`,
        count('done') && `${count('done')} uploaded`,
        published && `${published} published`,
        count('failed') && `${count('failed')} failed`,
        skippedRows.length && `${skippedRows.length} skipped`
    ].filter(Boolean).join(' · ');
    const listed = jobs.length + skippedRows.length;
    $('list-head').hidden = !listed;
    $('list-count').textContent = `(${listed} file${listed === 1 ? '' : 's'})`;
    $('clear-list').disabled = busy === jobs.length && !skippedRows.length;
    const pct = jobs.length ? Math.round(((jobs.length - busy) / jobs.length) * 100) : 0;
    $('progress-value').style.width = `${pct}%`;
    $('progress').querySelector('[role=progressbar]').setAttribute('aria-valuenow', String(pct));
    $('progress').hidden = !jobs.length;
    $('busy').hidden = !busy;
}

// After a batch made subfolders under a folder that is open in the tree, show them (keeping what is open).
function refreshFolder(folderId) {
    state.index = null;
    const node = state.nodes.get(folderId);
    if (node && node.loaded) {
        expand(node, node.expanded, { reload: true });
    }
}

function addFiles(list) {
    if (!state.selected || !state.space) {
        showError(new Refused('Choose a workspace and a folder first.'));
        return;
    }
    showError(null);
    const target = { spaceId: state.space.id, folderId: state.selected.id, path: pathOf(state.selected).map((n) => n.name) };
    uploads.addBatch(list, target, { publish: $('publish').checked });
    renderSummary();
}

// ------------------------------------------------------------------ drop and pick

function wireDrop() {
    const zone = $('dropzone');
    // a file dropped next to the zone must not replace the page
    ['dragover', 'drop'].forEach((type) => document.addEventListener(type, (e) => e.preventDefault()));
    zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        zone.classList.add('slds-has-drag-over');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('slds-has-drag-over'));
    zone.addEventListener('drop', async (e) => {
        e.preventDefault();
        zone.classList.remove('slds-has-drag-over');
        try {
            addFiles(await collectDropped(e.dataTransfer.items));
        } catch (err) {
            showError(err);
        }
    });
    const fromInput = (input) => () => {
        addFiles(Array.from(input.files, (file) => ({
            file, dirs: (file.webkitRelativePath || '').split('/').slice(0, -1)
        })));
        input.value = '';
    };
    $('pick-files').addEventListener('change', fromInput($('pick-files')));
    $('pick-folder').addEventListener('change', fromInput($('pick-folder')));
    window.addEventListener('beforeunload', (e) => {
        if (uploads.busy()) {
            e.preventDefault();
            e.returnValue = '';
        }
    });
}

// ------------------------------------------------------------------ start

let cms;
let uploads;
try {
    cms = createCms(createClient({ session }));
    uploads = createUploads({
        cms,
        onJob: renderJob,
        onSkip: renderSkip,
        onFoldersChanged: refreshFolder,
        onError: showError
    });
} catch (e) {
    showError(new Refused('Open this page from Salesforce (the CMS Upload tab).'));
}

if (uploads) {
    wireDrop();
    $('tree').addEventListener('keydown', onTreeKey);
    $('folder-search').addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(runSearch, 200);
    });
    $('folder-search').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            clearSearch();
        }
    });
    $('clear-list').addEventListener('click', clearList);
    $('select-all').addEventListener('change', (e) => {
        uploads.selectable(uploads.jobs()).forEach((j) => (e.target.checked ? selected.add(j.id) : selected.delete(j.id)));
        uploads.jobs().forEach((j) => renderJob(j));
    });
    $('publish-selected').addEventListener('click', () => publishJobs(chosenJobs()));
    $('copy-selected').addEventListener('click', () => copyLinks(chosenJobs()));
    $('delete-selected').addEventListener('click', askDelete);
    $('delete-cancel').addEventListener('click', closeDialogs);
    $('delete-confirm').addEventListener('click', deleteChosen);
    $('copy-close').addEventListener('click', closeDialogs);
    $('dialog-backdrop').addEventListener('click', closeDialogs);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !$('dialog-backdrop').hidden) {
            closeDialogs();
        }
    });
    $('new-folder').addEventListener('click', () => toggleNewFolder(true));
    $('new-folder-cancel').addEventListener('click', () => toggleNewFolder(false));
    $('new-folder-form').addEventListener('submit', createFolder);
    loadSpaces();
}
