// The public link of a published file, the one to put in an email: the same "direct link" File Links copies
// (cmsFileLinkResolver.directLink in the repo mcnext-cms-file-links), built from the file's delivery record in the workspace's
// public channel (Marketing Messages):
//   <CDN origin>/cms/delivery/media/<contentKey>?channelId=<channel Id, 15>&oid=<org Id, 18>&v=<publication time, ms>
// It works as the src of an <img>; v gives one address per publication, so a link copied earlier keeps the version
// it was copied for.

const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

// 18-character (case-insensitive) form of a Salesforce Id, as File Links writes the org Id.
function to18(id) {
    if (!ID.test(id || '')) return '';
    const base = id.slice(0, 15);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    let suffix = '';
    for (let block = 0; block < 3; block += 1) {
        let bits = 0;
        for (let i = 0; i < 5; i += 1) {
            const c = base.charAt(block * 5 + i);
            if (c >= 'A' && c <= 'Z') bits += 1 << i;
        }
        suffix += alphabet.charAt(bits);
    }
    return base + suffix;
}

function httpsOrigin(url) {
    try {
        const at = new URL(url);
        return at.protocol === 'https:' ? at.origin : '';
    } catch (e) {
        return '';
    }
}

/** What every link of a channel shares, read from one full delivery record; null when it cannot be read. */
export function linkParts(record) {
    const media = record && record.contentBody && record.contentBody['sfdc_cms:media'];
    const origin = httpsOrigin(media && media.url);
    if (!origin || !record.unauthenticatedUrl) {
        return null;
    }
    const at = new URL(record.unauthenticatedUrl, origin);
    const orgId = to18(at.searchParams.get('oid'));
    const channelId = (record.channelSummary && record.channelSummary.id)
        || (at.pathname.match(/\/cms\/delivery\/v[\d.]+\/([A-Za-z0-9]{15,18})\/contents\//) || [])[1];
    return orgId && ID.test(channelId || '') ? { origin, channelId, orgId } : null;
}

/** The direct link of one published item, or '' when any part is missing or unsafe. */
export function directLink(parts, record) {
    if (!parts || !record || !record.contentKey) {
        return '';
    }
    const origin = httpsOrigin(parts.origin);
    const orgId = to18(parts.orgId);
    const published = Date.parse(record.publishedDate || '');
    if (!origin || !orgId || !ID.test(parts.channelId || '') || !published) {
        return '';
    }
    return `${origin}/cms/delivery/media/${encodeURIComponent(record.contentKey)}`
        + `?channelId=${parts.channelId.slice(0, 15)}&oid=${orgId}&v=${published}`;
}
