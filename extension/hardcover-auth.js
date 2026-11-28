/**
 * Hardcover API key handling.
 *
 * Hardcover no longer shows a reusable token on hardcover.app/account/api: API keys are
 * shown once when created, and the page now only carries the website's own 15-minute
 * login token (tokenSource: "session"), which the public API rejects. So the extension
 * uses an API key that the user creates and pastes in once.
 *
 * When Hardcover ships OAuth for external apps, this module is the place to swap in
 * chrome.identity.launchWebAuthFlow.
 */

export const HC_ENDPOINT = 'https://api.hardcover.app/v1/graphql';
export const HC_API_KEYS_URL = 'https://hardcover.app/account/api';
const STORAGE_KEY = 'hc_token';

export const EXPIRED_MESSAGE =
    'Hardcover rejected the API key (expired, revoked or reset). Create a new one at hardcover.app/account/api and paste it into the extension.';
export const SCOPE_MESSAGE =
    "The Hardcover API key doesn't have the permissions this sync needs. Create a key that can read your library and add books (or give it the 'all' scope).";
export const SESSION_TOKEN_MESSAGE =
    "That's a hardcover.app login token, not an API key. Create an API key at hardcover.app/account/api.";

// Accepts a pasted key with or without a "Bearer " prefix and surrounding whitespace.
export function normaliseToken(raw) {
    return String(raw ?? '').trim().replace(/^bearer\s+/i, '').trim();
}

// Reads a JWT's payload without verifying it. Returns null for anything that isn't a JWT.
export function decodeJwtPayload(token) {
    const part = String(token ?? '').split('.')[1];
    if (!part) return null;
    try {
        const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
    } catch {
        return null;
    }
}

// Catches keys that can't work before calling the API. Returns an error message, or null
// if the key looks usable (or isn't a JWT we can read, in which case the API decides).
export function checkTokenShape(token, now = Date.now()) {
    if (!token) return 'No API key entered.';
    const payload = decodeJwtPayload(token);
    if (!payload) return null;
    if (payload.tokenSource === 'session') return SESSION_TOKEN_MESSAGE;
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= now) {
        return `This API key expired on ${new Date(payload.exp * 1000).toLocaleString()}. Create a new one at hardcover.app/account/api.`;
    }
    return null;
}

/**
 * Checks a key against the API with a `me` query.
 * Resolves to { ok: true, username, userId } or { ok: false, reason, message },
 * where reason is 'invalid' | 'scope' | 'network'.
 */
export async function verifyToken(token, fetchImpl = globalThis.fetch) {
    const problem = checkTokenShape(token);
    if (problem) return { ok: false, reason: 'invalid', message: problem };

    let res;
    try {
        res = await fetchImpl(HC_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ query: 'query Me { me { id username } }' })
        });
    } catch (e) {
        return { ok: false, reason: 'network', message: `Couldn't reach Hardcover: ${e.message}` };
    }

    if (res.status === 401) return { ok: false, reason: 'invalid', message: EXPIRED_MESSAGE };
    if (res.status === 403) return { ok: false, reason: 'scope', message: SCOPE_MESSAGE };
    if (!res.ok) return { ok: false, reason: 'network', message: `Hardcover returned ${res.status} while checking the key.` };

    const json = await res.json().catch(() => null);
    const me = Array.isArray(json?.data?.me) ? json.data.me[0] : json?.data?.me;
    if (!me) {
        const errors = JSON.stringify(json?.errors ?? '');
        if (/scope|permission|not found in type/i.test(errors)) return { ok: false, reason: 'scope', message: SCOPE_MESSAGE };
        return { ok: false, reason: 'invalid', message: EXPIRED_MESSAGE };
    }
    return { ok: true, username: me.username || `user ${me.id}`, userId: me.id };
}

export function isAuthError(message) {
    return /API Error 401\b/.test(message) || /invalid_token/.test(message);
}

export function isScopeError(message) {
    return /API Error 403\b/.test(message) || /insufficient_scope/.test(message);
}

// Turns raw API errors from a sync into something the user can act on.
export function describeSyncError(message) {
    const text = String(message ?? '');
    if (isAuthError(text)) return EXPIRED_MESSAGE;
    if (isScopeError(text)) return SCOPE_MESSAGE;
    return text;
}

// --- Storage (chrome.storage.local is private to the extension) ---

export async function loadToken() {
    const { [STORAGE_KEY]: stored } = await chrome.storage.local.get(STORAGE_KEY);
    if (!stored) return null;
    // Earlier versions scraped hardcover.app's 15-minute login token into this slot.
    // It never works with the API, so drop it rather than failing every sync.
    if (decodeJwtPayload(stored)?.tokenSource === 'session') {
        await chrome.storage.local.remove(STORAGE_KEY);
        return null;
    }
    return stored;
}

export function saveToken(token) {
    return chrome.storage.local.set({ [STORAGE_KEY]: token });
}

export function clearToken() {
    return chrome.storage.local.remove(STORAGE_KEY);
}
