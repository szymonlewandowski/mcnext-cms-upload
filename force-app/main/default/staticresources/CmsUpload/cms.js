// CMS operations of the uploader on top of the REST client: workspaces, folders, upload, publish.
// Every Id that goes into an address is checked first, so a value from the page cannot change the path.

import { ApiError } from './api.js';

const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

function checkId(id) {
    if (typeof id !== 'string' || !ID.test(id)) {
        throw new ApiError(0, 'BAD_ID', 'Refused a value that is not a Salesforce Id.');
    }
    return id;
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

const MAX_PAGES = 200;

/** Items per delivery-record call: the delivery API refuses more ("Specify up to 50 content keys"). */
const CHUNK = 50;
/** Items per publish or unpublish call, and its time limit: the CMS publishes slowly. */
const PUBLISH_CHUNK = 25;
const PUBLISH_TIMEOUT_MS = 3 * 60 * 1000;

function* chunks(list, size) {
    for (let i = 0; i < list.length; i += size) {
        yield list.slice(i, i + size);
    }
}

// Reads page after page until an empty one (the CMS gives no total and may give fewer items than asked). A page
// that starts like the one before means the page number was ignored: stop with an error instead of looping.
async function allPages(read, key) {
    const out = [];
    let previous = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        const items = await read(page);
        if (!items.length) {
            return out;
        }
        const first = key(items[0]);
        if (first === previous) {
            break;
        }
        previous = first;
        out.push(...items);
    }
    throw new ApiError(0, 'PAGING', 'The list could not be read page by page.');
}

export function createCms(api) {
    return {
        /** Workspaces the user can see, by name. */
        async listSpaces({ pageSize = 100 } = {}) {
            const spaces = await allPages(
                async (page) => (await api.get('connect/cms/spaces', { page, pageSize })).spaces || [], (s) => s.id);
            return spaces
                .filter((s) => s.rootFolderId)
                .map((s) => ({ id: s.id, name: s.name, rootFolderId: s.rootFolderId }))
                .sort(byName);
        },

        /** Ordinary subfolders of a folder, by name (the system 'Shared with Workspace' folder is left out). */
        async listFolders(folderId, { pageSize = 250 } = {}) {
            const id = checkId(folderId);
            const items = await allPages(async (page) =>
                (await api.get(`connect/cms/folders/${id}/folder-items`, { page, pageSize })).folderItems || [],
            (i) => i.managedContentOrFolderId);
            return items
                .filter((i) => i.isFolder && i.folderSummary && i.folderSummary.folderType === 'Standard')
                .map((i) => ({ id: i.managedContentOrFolderId, name: i.title }))
                .sort(byName);
        },

        async createFolder(name, parentFolderId) {
            const f = await api.postJson('connect/cms/folders', { name, parentFolderId: checkId(parentFolderId) });
            return { id: f.id, name: f.name };
        },

        /**
         * One file as a new CMS item in a folder. The item description goes as a plain form field (as a file part
         * the CMS answers UNKNOWN_EXCEPTION), the file as the part named contentData.
         */
        async upload({ file, folderId, contentType, mimeType, title }) {
            // alt text of an image = its title (from the file name); marketers can change it in the CMS
            const media = { source: { type: 'file' } };
            const contentBody = contentType === 'sfdc_cms__image'
                ? { altText: title, 'sfdc_cms:media': media }
                : { 'sfdc_cms:media': media };
            const form = new FormData();
            form.append('ManagedContentInputParam', JSON.stringify({
                contentSpaceOrFolderId: checkId(folderId), contentType, title, contentBody
            }));
            form.append('contentData', new Blob([file], { type: mimeType }), file.name);
            const item = await api.postForm('connect/cms/contents', form, { timeoutMs: UPLOAD_TIMEOUT_MS });
            return { id: item.managedContentId, variantId: item.managedContentVariantId, contentKey: item.contentKey,
                title: item.title };
        },

        /**
         * Publishes items of one workspace (the CMS takes one workspace per call) in slices; onSlice(ids) after each
         * slice the CMS confirmed, so the page can show progress and a later failure does not hide earlier success.
         * Publishing is slow (100 items took more than 30 s), hence small slices and a long time limit.
         */
        async publish(ids, { chunk = PUBLISH_CHUNK, onSlice = () => {} } = {}) {
            for (const part of chunks(ids, chunk)) {
                await api.postJson('connect/cms/contents/publish', { contentIds: part.map(checkId) }, { timeoutMs: PUBLISH_TIMEOUT_MS });
                onSlice(part);
            }
        },

        /** Takes items off every channel (their public links stop working); in slices, like publish. */
        async unpublish(ids, { chunk = PUBLISH_CHUNK, onSlice = () => {} } = {}) {
            for (const part of chunks(ids, chunk)) {
                await api.postJson('connect/cms/contents/unpublish', { contentIds: part.map(checkId) }, { timeoutMs: PUBLISH_TIMEOUT_MS });
                onSlice(part);
            }
        },

        /** Deletes one variant; an item with a single variant goes to the Recycle Bin. Published: unpublish first. */
        async deleteVariant(variantId) {
            await api.del(`connect/cms/contents/variants/${checkId(variantId)}`);
        },

        /** The public channel of a workspace (type UserPermission, "Marketing Messages"): the one whose links go in email. */
        async publicChannel(spaceId) {
            const out = await api.get(`connect/cms/spaces/${checkId(spaceId)}/channels`, { pageSize: 100 });
            const channel = (out.spaceChannels || []).map((c) => c.channelSummary || {}).find((c) => c.type === 'UserPermission');
            return channel ? channel.id : null;
        },

        /**
         * Delivery records of published items (without their body), read in slices of at most 50 content keys.
         */
        async deliveryRecords(channelId, contentKeys, { chunk = CHUNK } = {}) {
            const channel = checkId(channelId);
            const out = [];
            for (const part of chunks(contentKeys, chunk)) {
                const page = await api.get(`connect/cms/delivery/channels/${channel}/contents`,
                    { contentKeys: part.join(','), showAbsoluteUrl: true, pageSize: part.length });
                out.push(...(page.contents || []));
            }
            return out;
        },

        /** One full delivery record (with the CDN address of its file). */
        async deliveryRecord(channelId, contentKey) {
            if (!/^[A-Za-z0-9]+$/.test(contentKey || '')) {
                throw new ApiError(0, 'BAD_ID', 'Refused a value that is not a content key.');
            }
            return api.get(`connect/cms/delivery/channels/${checkId(channelId)}/contents/${contentKey}`);
        },

        /** Address of an item in the CMS, or null for anything that is not an Id. */
        itemUrl(id) {
            return typeof id === 'string' && ID.test(id) ? `/lightning/r/ManagedContent/${id}/view` : null;
        }
    };
}
