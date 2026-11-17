import { SyncEngine, Utils } from './core.js';

// --- Constants & State ---
let HC_TOKEN = null;
let isChecking = false;
let isSyncing = false;
let lastCheckTime = 0;
const CHECK_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

// --- Listeners ---

// 1. Tab Update (Navigation)
// 1. Tab Update (Navigation) - DISABLED (User requested manual sync only)
// chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
//     if (changeInfo.status === 'complete' && tab.url && tab.url.includes('hardcover.app')) {
//         checkAndNotify(tabId);
//     }
// });

// 2. Message from Content Script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "START_SYNC") {
        // Force run (ignoring cooldown)
        runSync(sender.tab.id, false);
    }
});

// 3. Browser start: sync the Goodreads shelves using the signed-in session.
// (onStartup fires when Chrome launches with this profile, not on install/update.)
chrome.runtime.onStartup.addListener(async () => {
    console.log("Chrome started. Running Goodreads sync...");
    await loadCredentials();
    if (!HC_TOKEN) await discoverHardcoverToken();
    if (!HC_TOKEN) {
        await recordSyncOutcome({ ok: false, error: "Hardcover login required (sign in to hardcover.app, then open the extension)." });
        return;
    }
    await runSync(null, false);
});

// --- Core Logic ---

// --- Auto-Discovery Logic ---

async function discoverHardcoverToken() {
    console.log("Auto-discovering Hardcover token...");
    try {
        // Since we are likely ON hardcover.app, this fetch should work if logged in
        const response = await fetch("https://hardcover.app/account/api", { credentials: 'include' });
        if (response.url.includes("login")) {
            console.warn("Hardcover Login Required");
            return null;
        }

        const html = await response.text();
        const match = html.match(/eyJ[a-zA-Z0-9\-_]+\.[a-zA-Z0-9\-_]+\.[a-zA-Z0-9\-_]+/);
        
        if (match) {
            const token = match[0];
            await chrome.storage.local.set({ hc_token: token });
            HC_TOKEN = token;
            console.log("Hardcover Token Discovered!");
            return token;
        }
    } catch (e) {
        console.error("Hardcover Discovery Failed:", e);
    }
    return null;
}

// Checks the signed-in Goodreads session by loading a one-book shelf page.
async function checkGoodreadsSession() {
    try {
        const response = await fetch("https://www.goodreads.com/review/list?shelf=read&per_page=1", { credentials: 'include' });
        const html = await response.text();

        if (Utils.isShelfPage(html)) return { success: true };
        if (/sign_?in|login/i.test(response.url)) return { success: false, reason: "Login Required" };
        return { success: false, reason: "Shelf page not recognised (layout changed?)" };
    } catch (e) {
        console.error("Goodreads Session Check Failed:", e);
        return { success: false, reason: `Network Error: ${e.message}` };
    }
}

// Remembers how the last real sync went and flags failures on the toolbar icon,
// since a startup sync has no tab to show a log in.
async function recordSyncOutcome({ ok, added = 0, error = null }) {
    try {
        await chrome.storage.local.set({ last_sync: { time: Date.now(), ok, added, error } });
        await chrome.action.setBadgeText({ text: ok ? "" : "!" });
        if (!ok) {
            await chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });
            await chrome.action.setTitle({ title: `Goodreads Sync failed: ${error}` });
        } else {
            await chrome.action.setTitle({ title: "Goodreads to Hardcover Sync" });
        }
    } catch (e) {
        console.error("Could not record sync outcome:", e);
    }
}

// --- Core Logic ---

async function checkAndNotify(tabId) {
    if (isChecking) {
        console.log("Check already in progress. Skipping.");
        return;
    }
    
    // Cooldown Check (only for auto-check)
    const timeSinceLast = Date.now() - lastCheckTime;
    if (timeSinceLast < CHECK_COOLDOWN_MS) {
        console.log(`Skipping check (Cooldown: needs ${Math.ceil((CHECK_COOLDOWN_MS - timeSinceLast)/1000)}s more).`);
        return;
    }

    try {
        isChecking = true;
        console.log("Checking for updates...");
        
        // 1. Credentials
        await loadCredentials();
        
        // 2. Auto-Discovery if missing
        if (!HC_TOKEN) await discoverHardcoverToken();
        const grStatus = await checkGoodreadsSession();

        console.log(`Credentials Status: Token: ${!!HC_TOKEN}, Goodreads: ${grStatus.success}`);

        if (!HC_TOKEN || !grStatus.success) {
            console.warn("Credentials still missing after auto-discovery. Prompting user.");
            try {
                chrome.tabs.sendMessage(tabId, {
                    action: 'SHOW_SETUP_REQUIRED',
                    data: {
                        missingHardcover: !HC_TOKEN,
                        missingGoodreads: !grStatus.success,
                        goodreadsError: grStatus.reason || "Unknown"
                    }
                });
            } catch (e) { console.error(e); }
            return; 
        } 

        // 3. Dry Run Check
        console.log("Starting Dry Run...");
        const newBooksCount = await runSync(tabId, true); // Dry Run
        console.log(`Dry Run Complete. Found ${newBooksCount} new books.`);
        
        if (newBooksCount > 0) {
            console.log("Sending SHOW_MODAL message...");
            try {
                chrome.tabs.sendMessage(tabId, {
                    action: 'SHOW_MODAL',
                    data: { newCount: newBooksCount }
                });
                console.log("Message sent.");
            } catch (e) {
                console.error("Failed to send message:", e);
            }
        } else {
            console.log("No new books found, staying silent.");
        }
        
        // Only update timestamp if we successfully ran a check
        lastCheckTime = Date.now();

    } finally {
        isChecking = false;
    }
}

async function loadCredentials() {
    const storage = await chrome.storage.local.get(['hc_token']);
    if (storage.hc_token) HC_TOKEN = storage.hc_token;
    // The RSS URL stored by earlier versions is no longer used.
    chrome.storage.local.remove('rss_url');
}

// --- Sync Engine Adapter ---

async function runSync(tabId, isDryRun) {
    if (!HC_TOKEN) {
        console.error("Missing credentials for sync.");
        return 0;
    }
    if (isSyncing) {
        console.log("A sync is already running. Skipping.");
        return 0;
    }
    isSyncing = true;

    try {
        const engine = new SyncEngine({
            hcToken: HC_TOKEN,
            isDryRun: isDryRun,
            limit: 10, // Reduced to 10 as requested
            onLog: (msg, type) => {
                // 1. Console Log (Always)
                if (type === 'error') console.error(msg);
                else if (type === 'warn') console.warn(msg);
                else console.log(msg);

                // 2. Tab Message (If Tab ID exists and NOT debug)
                if (tabId && type !== 'debug') {
                    chrome.tabs.sendMessage(tabId, {
                        action: 'UPDATE_LOG',
                        message: msg,
                        type: type
                    }).catch(() => { /* Ignore tab closed */ });
                }
            }
        });

        const results = await engine.run();

        if (!isDryRun) {
            const failed = results.errors.length > 0;
            await recordSyncOutcome({
                ok: !failed,
                added: results.newBooks,
                error: failed ? `Could not add: ${results.errors.join("; ")}` : null
            });
            if (tabId) chrome.tabs.sendMessage(tabId, { action: 'SYNC_COMPLETE' }).catch(() => {});
        }

        return results.newBooks;

    } catch (e) {
        console.error("Sync Critical Error:", e);
        if (!isDryRun) await recordSyncOutcome({ ok: false, error: e.message });
        if (tabId && !isDryRun) {
             chrome.tabs.sendMessage(tabId, {
                 action: 'UPDATE_LOG',
                 message: `Critical Error: ${e.message}`,
                 type: 'error'
             }).catch(() => {});
        }
        return 0;
    } finally {
        isSyncing = false;
    }
}
