// Small DOM builder: text always goes in as text (textContent / text nodes), never as HTML.

const SVG = 'http://www.w3.org/2000/svg';

/** el('td', { class: 'x', text: 'y', onclick: fn }, child, ...) */
export function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) {
            continue;
        }
        if (key === 'class') {
            node.className = value;
        } else if (key === 'text') {
            node.textContent = value;
        } else if (key.startsWith('on')) {
            if (typeof value !== 'function') {
                throw new TypeError(`${key} must be a function`);
            }
            node.addEventListener(key.slice(2), value);
        } else {
            node.setAttribute(key, value === true ? '' : String(value));
        }
    }
    for (const child of children.flat()) {
        if (child !== null && child !== undefined && child !== false) {
            node.append(child);
        }
    }
    return node;
}

/** An SLDS utility icon from the sprite the page passes in. */
export function icon(sprite, name, className = 'slds-button__icon') {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG, 'use');
    use.setAttribute('href', `${sprite}#${name}`);
    svg.append(use);
    return svg;
}

/**
 * Copies text to the clipboard. Inside Lightning this page is a cross-origin frame without the clipboard-write
 * permission, so the Clipboard API is refused there: the old execCommand('copy') (allowed on a click) is tried next.
 * Returns false when neither worked, so the caller can show the text to copy by hand.
 */
export async function copyText(text) {
    const policy = document.featurePolicy;
    if (navigator.clipboard && (!policy || policy.allowsFeature('clipboard-write'))) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (e) {
            // refused: try the next way
        }
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let done = false;
    try {
        done = document.execCommand('copy');
    } catch (e) {
        done = false;
    }
    area.remove();
    return done;
}

export function formatSize(bytes) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1048576) {
        return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
    }
    return `${(bytes / 1048576).toFixed(1)} MB`;
}
