/**
 * Hardcover Sync Extension Logic
 */
import { SyncEngine, Utils } from './core.js';
import {
    HC_API_KEYS_URL, loadToken, saveToken, normaliseToken, verifyToken,
    describeSyncError, isAuthError, isScopeError
} from './hardcover-auth.js';

// DOM Elements
const btnSync = document.getElementById('btn-sync');
const statusGoodreads = document.getElementById('status-goodreads');
const statusHardcover = document.getElementById('status-hardcover');
const btnChangeKey = document.getElementById('btn-change-key');
const keyCard = document.getElementById('key-card');
const keyInput = document.getElementById('hc-key');
const btnSaveKey = document.getElementById('btn-save-key');

let HC_TOKEN = null;
let HARDCOVER_OK = false;
let GOODREADS_OK = false;

// --- Helpers ---

function log(msg, type='info') {
    console.log(`[${type.toUpperCase()}] ${msg}`);
    const container = document.getElementById('log-container');
    if (container) {
        const div = document.createElement('div');
        div.className = `log-${type}`;
        div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
        container.appendChild(div);
        container.scrollTop = container.scrollHeight;
    }
}

function setStatus(el, text, isGood) {
    el.textContent = text;
    el.className = `status-value ${isGood === null ? 'disconnected' : isGood ? 'connected' : 'error'}`;
}

function updateSyncButton() {
    btnSync.disabled = !(HARDCOVER_OK && GOODREADS_OK);
}

function showKeyForm(show) {
    keyCard.classList.toggle('hidden', !show);
    btnChangeKey.classList.toggle('hidden', show || !HARDCOVER_OK);
    if (show) keyInput.focus();
}

// --- Initialization ---

document.addEventListener('DOMContentLoaded', async () => {
    log("Initializing...", "debug");

    // Show how the last sync (e.g. the automatic one at browser start) went
    const { last_sync } = await chrome.storage.local.get('last_sync');
    if (last_sync) {
        const when = new Date(last_sync.time).toLocaleString();
        if (last_sync.ok) log(`Last sync ${when}: added ${last_sync.added} book(s).`, "info");
        else log(`Last sync ${when} failed: ${describeSyncError(last_sync.error)}`, "error");
        chrome.action.setBadgeText({ text: "" });
    }

    // The Hardcover key and the Goodreads session are both checked live
    await Promise.all([checkHardcoverKey(), checkGoodreadsSession()]);
    updateSyncButton();
});

// --- Hardcover API key ---

async function checkHardcoverKey() {
    HC_TOKEN = await loadToken();
    if (!HC_TOKEN) {
        HARDCOVER_OK = false;
        setStatus(statusHardcover, "Not set", false);
        log("Add a Hardcover API key to start syncing.", "info");
        showKeyForm(true);
        return;
    }

    log("Checking Hardcover API key...", "debug");
    const result = await verifyToken(HC_TOKEN);
    applyKeyResult(result);
    if (!result.ok) log(result.message, "error");
}

function applyKeyResult(result) {
    HARDCOVER_OK = result.ok;
    if (result.ok) {
        setStatus(statusHardcover, `Connected as ${result.username}`, true);
        statusHardcover.title = `Connected to Hardcover as ${result.username}`;
        showKeyForm(false);
    } else {
        const label = { invalid: "Expired / invalid", scope: "Missing permissions", network: "Can't reach" }[result.reason] || "Error";
        setStatus(statusHardcover, label, false);
        statusHardcover.title = result.message;
        // A network blip doesn't mean the key is bad, so only ask for a new one otherwise
        if (result.reason !== 'network') showKeyForm(true);
    }
    updateSyncButton();
}

keyCard.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = normaliseToken(keyInput.value);
    if (!token) {
        log("Paste an API key first.", "warn");
        return;
    }

    btnSaveKey.disabled = true;
    btnSaveKey.textContent = "Checking...";
    try {
        const result = await verifyToken(token);
        if (!result.ok) {
            log(result.message, "error");
            return; // keep whatever key was saved before
        }
        await saveToken(token);
        HC_TOKEN = token;
        keyInput.value = "";
        applyKeyResult(result);
        log(`API key saved. Connected to Hardcover as ${result.username}.`, "success");
    } finally {
        btnSaveKey.disabled = false;
        btnSaveKey.textContent = "Save key";
    }
});

btnChangeKey.addEventListener('click', () => showKeyForm(true));

document.getElementById('link-api-keys').addEventListener('click', (event) => {
    event.preventDefault();
    chrome.tabs.create({ url: HC_API_KEYS_URL });
});

// --- Sync ---

btnSync.addEventListener('click', async () => {
    btnSync.disabled = true;
    btnSync.textContent = "Syncing...";

    try {
        if (!HC_TOKEN || !HARDCOVER_OK || !GOODREADS_OK) {
            log("Missing credentials.", "error");
            return;
        }

        const engine = new SyncEngine({
            hcToken: HC_TOKEN,
            isDryRun: false,
            limit: 10, // Safety limit for manual sync
            onLog: (msg, type) => {
                // Bridge engine logs to UI logs
                log(msg, type);
            }
        });

        // Run Sync
        const results = await engine.run();

        // Summary
        if (results.newBooks > 0) {
             log(`=== Sync Complete. Added ${results.newBooks} books. ===`, "success");
        } else {
             log("Sync Complete. No new books to add.", "success");
        }
        const failed = results.errors.length > 0;
        await recordSyncOutcome({
            ok: !failed,
            added: results.newBooks,
            error: failed ? `Could not add: ${results.errors.join("; ")}` : null
        });

        btnSync.textContent = "Sync Complete!";

    } catch (e) {
        const message = describeSyncError(e.message);
        log(`Sync Failed: ${message}`, "error");
        await recordSyncOutcome({ ok: false, error: e.message });
        if (isAuthError(e.message)) applyKeyResult({ ok: false, reason: 'invalid', message });
        else if (isScopeError(e.message)) applyKeyResult({ ok: false, reason: 'scope', message });
        btnSync.textContent = "Sync Failed";
    } finally {
        setTimeout(() => {
            updateSyncButton();
            if (btnSync.textContent === "Sync Complete!" || btnSync.textContent === "Sync Failed") {
                btnSync.textContent = "Sync Now";
            }
        }, 3000);
    }
});

// Keeps the stored outcome current, so an old failure isn't shown after a manual sync works
async function recordSyncOutcome({ ok, added = 0, error = null }) {
    await chrome.storage.local.set({ last_sync: { time: Date.now(), ok, added, error } });
    await chrome.action.setBadgeText({ text: "" });
}

// --- Goodreads session ---

async function checkGoodreadsSession() {
    log("Checking Goodreads session...", "debug");
    try {
        const response = await fetch("https://www.goodreads.com/review/list?shelf=read&per_page=1", { credentials: 'include' });
        const html = await response.text();

        if (Utils.isShelfPage(html)) {
            GOODREADS_OK = true;
            setStatus(statusGoodreads, "Signed in", true);
        } else if (/sign_?in|login/i.test(response.url)) {
            setStatus(statusGoodreads, "Login Required", false);
            log("Please log in to Goodreads.com in a new tab.", "error");
        } else {
            setStatus(statusGoodreads, "Not Recognised", false);
            log("Goodreads shelf page not recognised (layout may have changed).", "error");
        }

    } catch (e) {
        setStatus(statusGoodreads, "Error", false);
        log(`Goodreads Check Error: ${e.message}`, "error");
    }
}
