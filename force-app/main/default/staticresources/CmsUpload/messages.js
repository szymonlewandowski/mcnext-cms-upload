// Plain words for what went wrong. Server messages about the request itself (a field, a type) are shown as they
// are; anything else unexpected gets a general sentence, never a stack or an internal detail.

import { ApiError } from './api.js';

/** A refusal of this page (not of the server): its message is already plain words. */
export class Refused extends Error {}

const ACCESS = /^(INSUFFICIENT_ACCESS|INSUFFICIENT_PRIVILEGES|FUNCTIONALITY_NOT_ENABLED)/;
const API_OFF = /^(API_DISABLED_FOR_ORG|API_CURRENTLY_DISABLED)$/;

export function explain(error) {
    if (error instanceof Refused) {
        return error.message;
    }
    if (!(error instanceof ApiError)) {
        return 'Something went wrong in the page. Reload it and try again.';
    }
    if (error.status === 401) {
        return 'Your Salesforce session has expired. Reload the page.';
    }
    if (API_OFF.test(error.code)) {
        return 'Your user cannot call the Salesforce API (permission API Enabled). Ask your admin.';
    }
    if (error.code === 'REQUEST_LIMIT_EXCEEDED') {
        return 'The org has used up its daily API limit. Try again tomorrow or ask your admin.';
    }
    if (error.code === 'NOT_FOUND' || error.status === 404) {
        return 'The folder or item no longer exists (or the org is older than Winter \'27). Reload the page.';
    }
    if (error.status === 403 || ACCESS.test(error.code)) {
        return 'You have no permission to do this in this workspace or folder. Ask a workspace admin for a content role.';
    }
    if (error.status === 413) {
        return 'The file is too large for the CMS.';
    }
    if (error.code === 'TIMEOUT') {
        return 'Salesforce did not answer in time. Try again.';
    }
    if (error.code === 'NETWORK') {
        return 'No connection to Salesforce. Check the network and try again.';
    }
    if (error.status >= 500 || error.code === 'UNKNOWN_EXCEPTION') {
        return 'Salesforce could not save the file (server error). Try again later.';
    }
    return error.message;
}

/**
 * Whether a failed request may still have been saved: cut off on the way (TIMEOUT, NETWORK), or answered by a gateway
 * that gave up waiting (502, 504) while the server behind it may still finish. Such an upload is never repeated on
 * its own, and the user is told to check the folder first.
 */
export function mayHaveSaved(error) {
    return error instanceof ApiError
        && (error.code === 'TIMEOUT' || error.code === 'NETWORK' || error.status === 502 || error.status === 504);
}

/** Like explain, for an upload: a request that may have been saved could make a copy when retried. */
export function explainUpload(error) {
    if (mayHaveSaved(error)) {
        return 'Not confirmed: Salesforce may have saved the file. Check the folder before you retry.';
    }
    return explain(error);
}
