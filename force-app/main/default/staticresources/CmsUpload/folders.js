// Finds or creates the subfolders a dropped folder needs (Campaigns/Black Friday -> two levels under the target).
// Names are compared as the CMS compares them: it refuses a sibling whose name differs only in letter case or
// Unicode form (DUPLICATE_VALUE). Many files of one new folder arrive at once: each level is looked up or created
// once, the others wait for it. One resolver serves one batch, so a later batch reads the folders afresh.

const keyOf = (name) => name.normalize('NFC').toLowerCase();

function usable(segment) {
    const name = (segment || '').normalize('NFC').trim();
    return name && name !== '.' && name !== '..' ? name : null;
}

/**
 * @param {object} cms
 * @param {(folderId: string) => Promise<Array<{id: string, name: string}>>} cms.listFolders
 * @param {(name: string, parentId: string) => Promise<{id: string, name: string}>} cms.createFolder
 */
export function createFolderResolver({ listFolders, createFolder }) {
    const children = new Map(); // parentId -> Promise<Map<key, id>>
    const pending = new Map(); // parentId/key -> Promise<id>

    function childrenOf(parentId) {
        if (!children.has(parentId)) {
            const read = listFolders(parentId).then((list) => new Map(list.map((f) => [keyOf(f.name), f.id])));
            read.catch(() => children.delete(parentId));
            children.set(parentId, read);
        }
        return children.get(parentId);
    }

    async function findOrCreate(parentId, name, key) {
        const known = await childrenOf(parentId);
        if (known.has(key)) {
            return known.get(key);
        }
        try {
            const made = await createFolder(name, parentId);
            known.set(key, made.id);
            return made.id;
        } catch (e) {
            children.delete(parentId); // the listing may be out of date: read it again next time
            if (e && e.code === 'DUPLICATE_VALUE') {
                const fresh = await childrenOf(parentId);
                if (fresh.has(key)) {
                    return fresh.get(key);
                }
            }
            throw e;
        }
    }

    function child(parentId, name) {
        const key = keyOf(name);
        const slot = `${parentId}/${key}`;
        if (!pending.has(slot)) {
            const find = findOrCreate(parentId, name, key);
            find.catch(() => pending.delete(slot));
            pending.set(slot, find);
        }
        return pending.get(slot);
    }

    return {
        /** Id of the folder at `segments` under `rootId`, created level by level where missing. */
        async resolve(rootId, segments) {
            let id = rootId;
            for (const segment of segments || []) {
                const name = usable(segment);
                if (name) {
                    id = await child(id, name);
                }
            }
            return id;
        }
    };
}
