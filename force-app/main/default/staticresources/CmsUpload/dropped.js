// Turns a drop (files and whole folders) into a flat list of files with the folder path of each.
// Two browser traps handled here: the DataTransferItemList is emptied as soon as the drop handler yields, so every
// entry is taken first; and a directory reader returns its entries in batches until it returns an empty one.

function readBatch(reader) {
    return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function fileOf(entry) {
    return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function walk(entry, dirs, out) {
    if (entry.isFile) {
        out.push({ file: await fileOf(entry), dirs });
        return;
    }
    if (!entry.isDirectory) {
        return;
    }
    const reader = entry.createReader();
    const inside = [...dirs, entry.name];
    for (let batch = await readBatch(reader); batch.length; batch = await readBatch(reader)) {
        for (const child of batch) {
            await walk(child, inside, out);
        }
    }
}

/**
 * @param {ArrayLike<DataTransferItem>} items  event.dataTransfer.items
 * @returns {Promise<Array<{file: File, dirs: string[]}>>} in drop order, folders depth first
 */
export async function collectDropped(items) {
    // synchronously, before the first await
    const taken = Array.from(items)
        .filter((item) => item.kind === 'file')
        .map((item) => {
            const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
            return entry ? { entry } : { file: item.getAsFile() };
        });
    const out = [];
    for (const t of taken) {
        if (t.entry) {
            await walk(t.entry, [], out);
        } else if (t.file) {
            out.push({ file: t.file, dirs: [] });
        }
    }
    return out;
}
