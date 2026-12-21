// REST client for the page's own origin. The only module that sends requests.
// The session comes from the Visualforce page ($Api.Session_ID) and is used only in the Authorization header of
// requests to /services/data on the same origin: a resource is a plain path such as 'connect/cms/spaces', so no
// caller can point a request (and the session) at another host.

/** Winter '27: GET connect/cms/folders/{id}/folder-items is new in v68.0. */
export const API_VERSION = '68.0';

const RESOURCE = /^[A-Za-z][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_-]+)*$/;
const DEFAULT_TIMEOUT_MS = 30000;

export class ApiError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
    }
}

function query(params) {
    const entries = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null);
    return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : '';
}

async function failure(response) {
    const text = await response.text().catch(() => '');
    try {
        const body = JSON.parse(text);
        const first = Array.isArray(body) ? body[0] : body;
        if (first && (first.errorCode || first.message)) {
            return new ApiError(response.status, first.errorCode || `HTTP_${response.status}`,
                first.message || `HTTP ${response.status}`);
        }
    } catch (e) {
        // not JSON: fall through to the status line
    }
    return new ApiError(response.status, `HTTP_${response.status}`, `The server answered with status ${response.status}.`);
}

/**
 * @param {object} options
 * @param {Function} [options.fetchImpl]  fetch to use (a fake in tests); the browser's by default
 * @param {string} options.session      API session of the page
 * @param {string} [options.version]    REST API version
 * @param {number} [options.timeoutMs]  default time limit per request
 */
export function createClient({ fetchImpl = (...args) => globalThis.fetch(...args), session, version = API_VERSION, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    if (!session) {
        throw new Error('No API session: open this page inside Salesforce.');
    }

    async function send(method, resource, { params, body, json, limitMs = timeoutMs } = {}) {
        if (typeof resource !== 'string' || !RESOURCE.test(resource)) {
            throw new ApiError(0, 'BAD_RESOURCE', 'Refused an address that is not a REST resource path.');
        }
        const headers = { Authorization: `Bearer ${session}`, Accept: 'application/json' };
        if (json) {
            headers['Content-Type'] = 'application/json';
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), limitMs);
        let response;
        try {
            // no redirects (the bearer header must not follow one; a login page is not an answer), no cookies
            response = await fetchImpl(`/services/data/v${version}/${resource}${query(params)}`, {
                method, headers, body, signal: controller.signal, redirect: 'error', credentials: 'omit'
            });
        } catch (e) {
            if (controller.signal.aborted) {
                throw new ApiError(0, 'TIMEOUT', 'The request took too long.');
            }
            throw new ApiError(0, 'NETWORK', 'The request did not reach Salesforce.');
        } finally {
            clearTimeout(timer);
        }
        if (!response.ok) {
            throw await failure(response);
        }
        if (response.status === 204) {
            return null;
        }
        const text = await response.text();
        try {
            return text ? JSON.parse(text) : null;
        } catch (e) {
            throw new ApiError(response.status, 'BAD_RESPONSE', 'Salesforce answered with something that is not data.');
        }
    }

    return {
        get: (resource, params) => send('GET', resource, { params }),
        postJson: (resource, payload, { timeoutMs: limitMs } = {}) =>
            send('POST', resource, { body: JSON.stringify(payload), json: true, limitMs: limitMs || timeoutMs }),
        del: (resource) => send('DELETE', resource),
        postForm: (resource, form, { timeoutMs: limitMs } = {}) =>
            send('POST', resource, { body: form, limitMs: limitMs || timeoutMs })
    };
}
