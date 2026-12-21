// Upload batches: what one drop (or pick) becomes. Each batch keeps its own target, its own Publish choice and its
// own folder resolver, so a later choice never changes an earlier batch and a retry runs in the batch it belongs to.
// After a batch (or a retry) has finished: the tree hears about new subfolders, then every finished item of a
// batch sent with Publish that is not yet published is published, per workspace in slices (cms.js).

import { checkContent, describeFile } from './files.js';
import { createFolderResolver as defaultResolver } from './folders.js';
import { createQueue } from './queue.js';
import { Refused, explain, explainUpload } from './messages.js';
import { directLink, linkParts } from './links.js';
import { ApiError } from './api.js';

// Under load the CMS now and then answers an upload with 500 or 503, and then saves nothing: such an upload is tried
// again after a pause. A request that may have been saved is never repeated on its own, or the folder would get a
// second copy: one cut off on the way (TIMEOUT, NETWORK) and one a gateway gave up waiting for (502, 504) while the
// server behind it may still finish.
const RETRY_DELAYS_MS = [1500, 5000];
const RETRY_STATUS = new Set([500, 503]);
const worthRetrying = (e) => e instanceof ApiError && RETRY_STATUS.has(e.status);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createUploads({
    cms,
    concurrency = 3,
    onJob = () => {},
    onSkip = () => {},
    onFoldersChanged = () => {},
    onError = () => {},
    createFolderResolver = defaultResolver,
    retryDelaysMs = RETRY_DELAYS_MS,
    sleep = pause
}) {
    async function upload({ file, dirs, described, batch }) {
        const check = await checkContent(file);
        if (!check.ok) {
            throw new Refused(check.reason);
        }
        const folderId = await batch.folders.resolve(batch.target.folderId, dirs);
        const send = () => cms.upload({ file, folderId, contentType: described.contentType, mimeType: described.mimeType,
            title: described.title });
        for (const delay of retryDelaysMs) {
            try {
                return await send();
            } catch (e) {
                if (!worthRetrying(e)) {
                    throw e;
                }
                await sleep(delay);
            }
        }
        return send();
    }

    const queue = createQueue({ run: upload, concurrency, onChange: (job) => onJob(job) });
    let tail = Promise.resolve();

    // Sets `published` on jobs (and tells the page about each change).
    function markPublished(jobs, published) {
        jobs.filter((j) => Boolean(j.published) !== published).forEach((j) => {
            j.published = published;
            onJob(j);
        });
    }

    // Publishes jobs of one workspace: each slice the CMS confirmed shows at once, and when the call succeeds every
    // job is published (onSlice is progress, the finished call is the proof).
    async function publishJobs(jobs) {
        const byId = new Map(jobs.map((j) => [j.result.id, j]));
        await cms.publish([...byId.keys()], { onSlice: (ids) => markPublished(ids.map((id) => byId.get(id)), true) });
        markPublished(jobs, true);
    }

    async function publishFinished() {
        const ready = queue.jobs().filter((j) => j.status === 'done' && !j.deleted && j.payload.batch.publish && !j.published);
        for (const jobs of bySpace(ready).values()) {
            try {
                await publishJobs(jobs);
            } catch (e) {
                onError(e);
            }
        }
    }

    // Runs after the queue is idle; the chain never breaks, whatever a step throws.
    function whenDone(batch) {
        tail = tail
            .then(() => queue.idle())
            .then(() => {
                if (batch.makesFolders) {
                    onFoldersChanged(batch.target.folderId);
                }
                return publishFinished();
            })
            .catch(onError);
    }

    const canRetry = (job) => job.status === 'failed' && !(job.error instanceof Refused);
    const uploaded = (job) => job.status === 'done' && !job.deleted;
    const bySpace = (jobs) => {
        const groups = new Map();
        jobs.forEach((j) => {
            const space = j.payload.batch.target.spaceId;
            groups.set(space, [...(groups.get(space) || []), j]);
        });
        return groups;
    };
    const channels = new Map(); // spaceId -> Promise<{id, parts}>

    // The public channel of a workspace and what its links share (read once per workspace).
    function channelOf(spaceId, sampleKey) {
        if (!channels.has(spaceId)) {
            const read = (async () => {
                const id = await cms.publicChannel(spaceId);
                if (!id) {
                    throw new Refused('This workspace has no public channel (Marketing Messages), so its files have no links.');
                }
                const parts = linkParts(await cms.deliveryRecord(id, sampleKey));
                if (!parts) {
                    throw new Refused('The public link could not be read. Try again in a moment.');
                }
                return { id, parts };
            })();
            read.catch(() => channels.delete(spaceId));
            channels.set(spaceId, read);
        }
        return channels.get(spaceId);
    }

    return {
        /**
         * @param {Array<{file: File, dirs: string[]}>} list
         * @param {{spaceId: string, folderId: string, path: string[]}} target
         * @param {{publish: boolean}} options
         */
        addBatch(list, target, { publish }) {
            const batch = {
                target,
                publish: Boolean(publish),
                makesFolders: list.some((x) => x.dirs.length),
                folders: createFolderResolver({
                    listFolders: (id) => cms.listFolders(id),
                    createFolder: (name, parentId) => cms.createFolder(name, parentId)
                })
            };
            const payloads = [];
            for (const { file, dirs } of list) {
                const described = describeFile(file);
                if (described.ok) {
                    payloads.push({ file, dirs, described, batch });
                } else {
                    onSkip(file, described.reason, { dirs, target });
                }
            }
            queue.add(payloads);
            whenDone(batch);
        },
        retry(id) {
            const job = queue.jobs().find((j) => j.id === id);
            if (job && canRetry(job)) {
                queue.retry(id);
                whenDone(job.payload.batch);
            }
        },
        canRetry,
        /** Files that can be chosen for Publish, Copy links and Delete: uploaded and not deleted. */
        selectable: (jobs) => jobs.filter(uploaded),

        /**
         * Publishes chosen uploaded files, per workspace in slices; the files of a confirmed slice stay published
         * when a later slice fails.
         */
        async publish(jobs) {
            for (const group of bySpace(jobs.filter((j) => uploaded(j) && !j.published)).values()) {
                await publishJobs(group);
            }
        },

        /** Direct links of chosen published files, in the order given; drafts are returned apart. */
        async links(jobs) {
            const chosen = jobs.filter(uploaded);
            const drafts = chosen.filter((j) => !j.published);
            const byKey = new Map();
            for (const [spaceId, group] of bySpace(chosen.filter((j) => j.published))) {
                const keys = group.map((j) => j.result.contentKey);
                const channel = await channelOf(spaceId, keys[0]);
                const records = await cms.deliveryRecords(channel.id, keys);
                records.forEach((r) => byKey.set(r.contentKey, directLink(channel.parts, r)));
            }
            const links = chosen.filter((j) => j.published).map((j) => byKey.get(j.result.contentKey)).filter(Boolean);
            const missing = chosen.filter((j) => j.published && !byKey.get(j.result.contentKey));
            return { links, drafts, missing };
        },

        /**
         * Deletes chosen files: published ones are unpublished first (the CMS refuses to delete them otherwise), then
         * each file goes to the Recycle Bin. A file that cannot be deleted stays, with the reason.
         */
        async remove(jobs) {
            const chosen = jobs.filter(uploaded);
            const failed = [];
            for (const group of bySpace(chosen.filter((j) => j.published)).values()) {
                const byId = new Map(group.map((j) => [j.result.id, j]));
                const unpublished = (list) => list.forEach((j) => { j.published = false; });
                try {
                    await cms.unpublish([...byId.keys()], { onSlice: (ids) => unpublished(ids.map((id) => byId.get(id))) });
                    unpublished(group);
                } catch (e) {
                    // only the files still published stay out of the delete
                    group.filter((j) => j.published).forEach((j) => failed.push({ job: j, reason: explain(e) }));
                }
            }
            for (const job of chosen.filter((j) => !failed.some((f) => f.job === j))) {
                try {
                    await cms.deleteVariant(job.result.variantId);
                    job.deleted = true;
                } catch (e) {
                    failed.push({ job, reason: explain(e) });
                }
                onJob(job);
            }
            return { failed };
        },
        /**
         * Takes finished files off the list: failed or deleted ones, and uploaded ones that need nothing more
         * (published, or sent without Publish). Files waiting, uploading or still to be published stay.
         */
        clearFinished: () => queue.remove((j) => j.status === 'failed'
            || (j.status === 'done' && (j.deleted || j.published || !j.payload.batch.publish))),
        statusText(job) {
            switch (job.status) {
                case 'queued': return 'Waiting';
                case 'running': return 'Uploading…';
                case 'done': return job.deleted ? 'Deleted (in the Recycle Bin)' : job.published ? 'Published' : 'Uploaded';
                default: return explainUpload(job.error);
            }
        },
        busy: () => queue.jobs().some((j) => j.status === 'queued' || j.status === 'running'),
        jobs: () => queue.jobs(),
        /** Resolves when every upload, folder refresh and publish started so far has finished. */
        settled: () => tail
    };
}
