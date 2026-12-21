// Folder search. The CMS search API finds content only, never folders, so the page reads the workspace's folder tree
// once (a few folders at a time, up to a limit) and searches that index in the browser.

const fold = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .toLowerCase();

/**
 * @param {object} options
 * @param {string} options.rootId      the workspace's root folder
 * @param {string} options.rootName    shown as the first step of every path
 * @param {(folderId: string) => Promise<Array<{id: string, name: string}>>} options.listFolders
 * @param {number} [options.concurrency]  folders read at the same time
 * @param {number} [options.limit]        most folders indexed
 * @param {(count: number) => void} [options.onProgress]
 * @returns {Promise<{folders: Array<{id, name, path: string[], ids: string[], key: string}>, complete: boolean}>}
 */
export async function buildFolderIndex({ rootId, rootName, listFolders, concurrency = 4, limit = 2000, onProgress = () => {} }) {
    const folders = [];
    const waiting = [{ id: rootId, path: [rootName], ids: [rootId] }];
    let complete = true;

    async function worker() {
        while (waiting.length) {
            const parent = waiting.shift();
            const children = await listFolders(parent.id);
            for (const child of children) {
                if (folders.length >= limit) {
                    complete = false;
                    waiting.length = 0;
                    return;
                }
                const entry = { id: child.id, name: child.name, path: [...parent.path, child.name], ids: [...parent.ids, child.id] };
                entry.key = fold(entry.path.slice(1).join(' / '));
                folders.push(entry);
                waiting.push(entry);
            }
            onProgress(folders.length);
        }
    }

    // workers start one by one as the queue fills, so a narrow tree is not read by idle workers
    const running = new Set();
    const start = () => {
        while (running.size < concurrency && waiting.length) {
            const w = worker().finally(() => running.delete(w));
            running.add(w);
        }
    };
    start();
    while (running.size) {
        await Promise.race(running);
        start();
    }
    return { folders, complete };
}

/** Folders whose path holds every word of the query; folders named so first, then shorter paths, then by name. */
export function searchFolders(index, query, { limit = 50 } = {}) {
    const words = fold(query || '').split(/\s+/).filter(Boolean);
    if (!words.length) {
        return [];
    }
    const name = (f) => fold(f.name);
    return index.folders
        .filter((f) => words.every((w) => f.key.includes(w)))
        .map((f) => ({ f, rank: words.every((w) => name(f).includes(w)) ? 0 : 1 }))
        .sort((a, b) => a.rank - b.rank || a.f.path.length - b.f.path.length || a.f.name.localeCompare(b.f.name))
        .slice(0, limit)
        .map((x) => x.f);
}
