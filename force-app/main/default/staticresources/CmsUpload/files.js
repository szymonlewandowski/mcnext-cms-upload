// Which files the CMS takes, as which content type, under which title. Decided in the browser before anything is
// sent, so a marketer sees at once why a file was left out.

/** Largest file sent: the largest size proven to upload (40 MB in 23 s); larger files were not tried. */
export const MAX_BYTES = 40 * 1024 * 1024;

/** The CMS refuses longer titles (STRING_TOO_LONG). */
const TITLE_MAX = 255;
const IMAGE = 'sfdc_cms__image';
const DOCUMENT = 'sfdc_cms__document';

// extension -> [content type, MIME type sent]. The MIME type always comes from here: browsers (Windows above all)
// report variants such as application/x-zip-compressed or audio/x-wav.
// SVG is left out on purpose: it can carry scripts onto public delivery links, and email clients do not show it.
const TYPES = {
    png: [IMAGE, 'image/png'],
    jpg: [IMAGE, 'image/jpeg'],
    jpeg: [IMAGE, 'image/jpeg'],
    gif: [IMAGE, 'image/gif'],
    webp: [IMAGE, 'image/webp'],
    pdf: [DOCUMENT, 'application/pdf'],
    doc: [DOCUMENT, 'application/msword'],
    docx: [DOCUMENT, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xls: [DOCUMENT, 'application/vnd.ms-excel'],
    xlsx: [DOCUMENT, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ppt: [DOCUMENT, 'application/vnd.ms-powerpoint'],
    pptx: [DOCUMENT, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    csv: [DOCUMENT, 'text/csv'],
    txt: [DOCUMENT, 'text/plain'],
    zip: [DOCUMENT, 'application/zip'],
    mp4: [DOCUMENT, 'video/mp4'],
    wav: [DOCUMENT, 'audio/wav'],
    m4a: [DOCUMENT, 'audio/mp4'],
    mp3: [DOCUMENT, 'audio/mpeg']
};

// Files an operating system or an office suite leaves next to real ones.
const SYSTEM_FILE = /^(?:\..*|~\$.*|thumbs\.db|desktop\.ini)$/i;

function extension(name) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function megabytes(bytes) {
    return `${Math.round(bytes / 1048576)} MB`;
}

/** Title of a CMS item from a file name: no extension, single spaces, at most 255 characters, never empty. */
export function titleFromName(name) {
    const dot = name.lastIndexOf('.');
    const base = (dot > 0 ? name.slice(0, dot) : name).replace(/\s+/g, ' ').trim();
    return (base || name.trim()).slice(0, TITLE_MAX);
}

/**
 * @param {{name: string, size: number, type?: string}} file
 * @returns {{ok: true, contentType: string, mimeType: string, title: string} | {ok: false, reason: string}}
 */
export function describeFile(file) {
    const name = file.name || '';
    if (SYSTEM_FILE.test(name)) {
        return { ok: false, reason: 'System file.' };
    }
    const ext = extension(name);
    if (ext === 'svg') {
        // SVG can carry scripts onto public delivery links, and email clients do not show it
        return { ok: false, reason: 'SVG is not supported. Use PNG.' };
    }
    const known = TYPES[ext];
    if (!known) {
        return { ok: false, reason: 'This file type is not supported by the CMS upload.' };
    }
    if (!file.size) {
        return { ok: false, reason: 'The file is empty.' };
    }
    if (file.size > MAX_BYTES) {
        return { ok: false, reason: `The file is too large (${megabytes(file.size)}; the limit is ${megabytes(MAX_BYTES)}).` };
    }
    const [contentType, mimeType] = known;
    return { ok: true, contentType, mimeType, title: titleFromName(name) };
}

// First bytes of each image format. The CMS stores whatever it gets, so a renamed file would become a broken image.
const SIGNATURES = {
    png: { label: 'PNG', test: (b) => b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x) },
    jpg: { label: 'JPEG', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    gif: { label: 'GIF', test: (b) => ascii(b, 0, 4) === 'GIF8' },
    webp: { label: 'WebP', test: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP' }
};
SIGNATURES.jpeg = SIGNATURES.jpg;

function ascii(bytes, from, to) {
    return String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
}

/** Checks that an image file starts like its format. Documents are not checked. */
export async function checkContent(file) {
    const signature = SIGNATURES[extension(file.name || '')];
    if (!signature) {
        return { ok: true };
    }
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    return signature.test(head)
        ? { ok: true }
        : { ok: false, reason: `The file is not a ${signature.label} image, whatever its name says.` };
}

// SLDS doctype icon per extension, as the CMS and File Links show files.
const ICONS = {
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', pdf: 'pdf', doc: 'word', docx: 'word',
    xls: 'excel', xlsx: 'excel', ppt: 'ppt', pptx: 'ppt', csv: 'csv', txt: 'txt', zip: 'zip', wav: 'audio', m4a: 'audio',
    mp3: 'audio', mp4: 'video'
};

/** Name of the doctype icon for a file name ('attachment' when unknown). */
export function iconFor(name) {
    return ICONS[extension(name || '')] || 'attachment';
}

/** 'Image', 'Document' or 'File', as the CMS names the content type. */
export function kindOf(name) {
    const known = TYPES[extension(name || '')];
    if (!known) {
        return 'File';
    }
    return known[0] === IMAGE ? 'Image' : 'Document';
}
