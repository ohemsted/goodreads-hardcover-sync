/**
 * Shared Core Logic for Kindle Sync
 * Used by both Chrome Extension and Node.js Script
 */

export const Utils = {
    // Port of thefuzz's token_sort_ratio basic approximation or standard levenshtein
    tokenSortRatio: (str1, str2) => {
        if (!str1 || !str2) return 0;
        
        // 1. Tokenize & Sort
        const s1 = str1.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).sort().join(" ");
        const s2 = str2.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).sort().join(" ");
        
        if (s1 === s2) return 100;
        
        // 2. Levenshtein
        const lev = Utils.levenshtein(s1, s2);
        const maxLen = Math.max(s1.length, s2.length);
        
        return Math.floor((1 - lev / maxLen) * 100);
    },

    levenshtein: (a, b) => {
        if (a.length === 0) return b.length;
        if (b.length === 0) return a.length;
        
        const matrix = [];
        for (let i = 0; i <= b.length; i++) matrix[i] = [i];
        for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
        
        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                } else {
                    matrix[i][j] = Math.min(
                        matrix[i - 1][j - 1] + 1, // substitution
                        Math.min(
                            matrix[i][j - 1] + 1, // insertion
                            matrix[i - 1][j] + 1  // deletion
                        )
                    );
                }
            }
        }
        return matrix[b.length][a.length];
    },

    // --- Goodreads shelf page (/review/list) ---
    //
    // The signed-in shelf page is server-rendered: one <tr id="review_N"> per book,
    // with a <td class="field NAME"> per column. Hidden columns (isbn13, date
    // started, ...) are still present in the HTML with style="display: none".
    // Regex based on purpose: the extension's service worker has no DOMParser.

    // True when the HTML is a rendered shelf page (an empty shelf still has the
    // table). False for the sign-in page or if Goodreads changes the layout.
    isShelfPage: (html) => /<table[^>]*\bid="books"/.test(html),

    decodeEntities: (str) => {
        const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
        return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
            if (e[0] === '#') {
                const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                try { return String.fromCodePoint(code); } catch { return m; }
            }
            return named[e.toLowerCase()] ?? m;
        });
    },

    // "Nov 16, 2026" -> "2026-11-16", "Jul 2026" -> "2026-07-01" (Goodreads lets
    // you record a month only). Built from the parts so there is no timezone shift.
    parseShelfDate: (str) => {
        if (!str) return null;
        const months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
        const s = str.trim();
        let m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
        if (m && months[m[1].toLowerCase()]) return `${m[3]}-${months[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
        m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s);
        if (m && months[m[1].toLowerCase()]) return `${m[2]}-${months[m[1].toLowerCase()]}-01`;
        return null;
    },

    /**
     * Parses one page of a shelf. Returns entries in page order, shaped like the
     * old RSS entries (title, author_name, isbn, isbn13, user_rating,
     * user_read_at, user_date_added, book_id) plus user_date_started.
     */
    parseShelfPage: (html) => {
        const text = (fragment) => Utils.decodeEntities(
            fragment.replace(/<label>[\s\S]*?<\/label>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        );
        const entries = [];
        const rows = html.split(/(?=<tr id="review_\d+")/).filter(r => r.startsWith('<tr id="review_'));

        for (const row of rows) {
            const cell = (name) => {
                const m = new RegExp(`<td class="field ${name}"[^>]*>([\\s\\S]*?)</td>`).exec(row);
                return m ? m[1] : '';
            };
            const span = (fragment, cls) => {
                const m = new RegExp(`<span class="${cls}">([^<]*)</span>`).exec(fragment);
                return m ? Utils.decodeEntities(m[1].trim()) : null;
            };

            const titleCell = cell('title');
            const titleLink = /<a [^>]*>([\s\S]*?)<\/a>/.exec(titleCell);
            const bookId = /href="\/book\/show\/(\d+)/.exec(titleCell);

            // Shelf pages list authors as "Last, First"; the matching code expects "First Last".
            let author = null;
            const authorLink = /<a [^>]*>([\s\S]*?)<\/a>/.exec(cell('author'));
            if (authorLink) {
                author = text(authorLink[1]);
                const flipped = /^([^,]+),\s*([^,]+)$/.exec(author);
                if (flipped) author = `${flipped[2]} ${flipped[1]}`;
            }

            const isbn = text(cell('isbn')).replace(/[="\s]/g, '');
            const isbn13 = text(cell('isbn13')).replace(/[="\s]/g, '');
            const rating = /\[\s*(\d) of 5 stars/.exec(cell('rating'));

            entries.push({
                title: titleLink ? text(titleLink[1]) : null,
                author_name: author,
                isbn: isbn || null,
                isbn13: isbn13 || null,
                user_rating: rating ? rating[1] : "0",
                user_read_at: span(cell('date_read'), 'date_read_value'),
                user_date_started: span(cell('date_started'), 'date_started_value'),
                user_date_added: text(cell('date_added')) || null,
                book_id: bookId ? bookId[1] : null
            });
        }
        return entries.filter(e => e.title);
    }
};

// Goodreads shelves to sync, with the Hardcover status each maps to.
// Hardcover status ids: 1 = Want to Read, 2 = Currently Reading, 3 = Read.
export const SHELVES = [
    { name: 'read', statusId: 3, sort: 'date_read' },
    { name: 'currently-reading', statusId: 2, sort: 'date_added' }
];

export class SyncEngine {
    constructor({ hcToken, shelves = SHELVES, isDryRun = false, limit = 20, onLog = () => {} }) {
        this.hcToken = hcToken;
        this.shelves = shelves;
        this.isDryRun = isDryRun;
        this.limit = limit;
        this.onLog = onLog;
        this.hcEndpoint = "https://api.hardcover.app/v1/graphql";
        this.results = {
            newBooks: 0,
            added: [],
            errors: []
        };
    }

    log(msg, type = 'info') {
        this.onLog(msg, type);
        // Console fallback is managed by the caller usually, but helpful for debugging
        if (type === 'error') console.error(msg);
        else console.log(msg);
    }

    async run() {
        try {
            if (!this.hcToken) {
                this.log("Missing credentials.", "error");
                return this.results;
            }

            // 1. Fetch Goodreads shelves (signed-in session)
            // Use configured limit or default to 20 (per shelf). If 0, use all.
            const limitVal = (this.limit === 0) ? Infinity : (this.limit || 20);
            const processList = [];
            for (const shelf of this.shelves) {
                this.log(`Fetching Goodreads '${shelf.name}' shelf...`, "info");
                const shelfEntries = await this.fetchShelf(shelf, limitVal);
                // Oldest first, so books land in Hardcover in the order they were read
                shelfEntries.reverse().forEach(e => processList.push({ ...e, statusId: shelf.statusId }));
            }

            if (processList.length === 0) {
                this.log("No books found on the Goodreads shelves.", "warn");
                return this.results;
            }

            // 2. Fetch Library
            this.log("Fetching Hardcover Library...", "info");
            const library = await this.getHardcoverLibraryIds();
            this.log(`Library loaded. ${library.all.bookIds.size} books.`, "info");

            // 3. Compare
            this.log(`Processing ${processList.length} recent books... (Limit: ${this.limit === 0 ? 'ALL' : limitVal} per shelf)`, "info");

            for (const entry of processList) {
                // Read books are only compared against what is already Read; a book
                // that is on Hardcover under another status still needs promoting.
                // Currently-reading books are skipped if the book is in any status.
                const { bookIds, existingIsbns, existingTitles } = entry.statusId === 3 ? library.read : library.all;

                // --- A. Cache Check ---
                if (entry.isbn13 && existingIsbns.has(entry.isbn13)) {
                    this.log(`[Skip] '${entry.title}' (ISBN Cache Hit)`, 'debug');
                    continue;
                }
                if (existingTitles.has(entry.title.trim().toLowerCase())) {
                    this.log(`[Skip] '${entry.title}' (Title Cache Hit)`, 'debug');
                    continue;
                }

                // Fuzzy Check
                let isFuzzyMatch = false;
                for (const existingTitle of existingTitles) {
                    if (Utils.tokenSortRatio(entry.title, existingTitle) > 90) {
                        this.log(`[Skip] '${entry.title}' (Fuzzy Cache Hit: '${existingTitle}')`, 'debug');
                        isFuzzyMatch = true;
                        break;
                    }
                }
                if (isFuzzyMatch) continue;

                // --- B. API Verification ---
                this.log(`[Candidate] '${entry.title}' - Verifying...`, 'info');
                
                let candidateIds = [];
                try {
                    candidateIds = await this.searchHardcoverBookIds(entry.title, entry.author_name, entry.isbn13 || entry.isbn);
                } catch (e) {
                    this.log(`Search failed for ${entry.title}: ${e.message}`, 'error');
                }

                let bookId = candidateIds[0] ?? null;

                if (!bookId) {
                    this.log(`[No Match] Could not find '${entry.title}' in Hardcover.`, 'warn');
                    // We DO NOT count unmatchable books as newBooks, same as extension fix
                    continue;
                }

                // --- C. ID Check ---
                if (bookIds.has(bookId)) {
                    this.log(`[False Positive] Resolved to ID ${bookId}, already in library.`, 'debug');
                    continue;
                }

                // --- D. Action ---
                this.log(`[Verified New] '${entry.title}' (ID: ${bookId})`, 'success');
                
                if (this.isDryRun) {
                    this.results.newBooks++;
                    this.results.added.push({ title: entry.title, id: bookId });
                    continue;
                }

                // REAL RUN
                try {
                    const added = await this.addFirstAvailableBook(candidateIds, entry);
                    const userBookId = added.userBookId;
                    if (userBookId) {
                        bookId = added.bookId;
                        bookIds.add(bookId);
                        this.results.newBooks++;
                        this.results.added.push({ title: entry.title, id: bookId });
                        this.log(`✅ Added: ${entry.title}`, 'success');

                        // Handle Date (Read books only)
                        // Logic: Prefer 'user_read_at'. Fallback to 'user_date_added' if missing.
                        const rawDate = entry.statusId === 3 ? (entry.user_read_at || entry.user_date_added) : null;

                        if (rawDate) {
                            this.log(`Received Date: '${rawDate}' (Source: ${entry.user_read_at ? 'Read At' : 'Date Added'})`, 'debug');
                            // Strategy 0: shelf page format, "Nov 16, 2026" (or "Nov 2026")
                            let dateStr = Utils.parseShelfDate(rawDate);

                            // Strategy 1: Try to capture "DD Mon YYYY" directly (legacy RSS format)
                            // Example: "Sat, 20 Jan 2024..."
                            const match = dateStr ? null : rawDate.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
                            if (match) {
                                const [_, day, monthStr, year] = match;
                                // Convert Month "Jan" -> "01"
                                const months = {Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12'};
                                const month = months[monthStr];
                                if (month) {
                                    dateStr = `${year}-${month}-${day.padStart(2, '0')}`;
                                }
                            }

                            // Strategy 2: Fallback to JS Date if regex fails (simplified)
                            if (!dateStr) {
                                 const d = new Date(rawDate);
                                 if (!isNaN(d)) {
                                     // Use YYYY-MM-DD from the parsed date (WARNING: Timezone shift possibility if env is UTC)
                                     dateStr = d.toISOString().split('T')[0];
                                 }
                            }

                            if (dateStr) {
                                this.log(`Adding Read Date: ${dateStr}`, 'info');
                                await this.setReadDate(userBookId, dateStr);
                            } else {
                                this.log(`Could not parse date: '${rawDate}'`, 'warn');
                            }
                        } else if (entry.statusId === 3) {
                            this.log(`No date found for '${entry.title}' (read_at and date_added both empty)`, 'warn');
                        }
                    } else {
                        this.log(`❌ Failed to add: ${entry.title}`, 'error');
                        this.results.errors.push(entry.title);
                    }
                } catch (e) {
                    this.log(`❌ Error adding '${entry.title}': ${e.message}`, 'error');
                    this.results.errors.push(`${entry.title} (${e.message})`);
                }

                // Rate Limit
                await new Promise(r => setTimeout(r, 2000));
            }

            return this.results;

        } catch (e) {
            this.log(`Sync Critical Error: ${e.message}`, 'error');
            throw e;
        }
    }

    // --- Goodreads ---

    /**
     * Fetches a shelf from the signed-in Goodreads session, newest first, following
     * pagination until `max` entries are collected or the shelf runs out.
     */
    async fetchShelf(shelf, max = Infinity) {
        const perPage = 100;
        const entries = [];

        for (let page = 1; page <= 50 && entries.length < max; page++) {
            const url = `https://www.goodreads.com/review/list?shelf=${shelf.name}&per_page=${perPage}&sort=${shelf.sort}&order=d&page=${page}`;
            const res = await this.fetchGoodreads(url);
            const html = await res.text();

            if (!Utils.isShelfPage(html)) {
                if (/sign_?in|login/i.test(res.url)) throw new Error("Goodreads login required (sign in to goodreads.com in Chrome).");
                throw new Error(`Unrecognised Goodreads shelf page for '${shelf.name}' (the page layout may have changed).`);
            }

            const pageEntries = Utils.parseShelfPage(html);
            entries.push(...pageEntries);
            if (pageEntries.length < perPage) break;
        }
        return entries.slice(0, max);
    }

    // Chrome can start before the network is up, so retry transient failures.
    async fetchGoodreads(url, attempts = 3) {
        for (let i = 1; ; i++) {
            try {
                const res = await fetch(url, { credentials: 'include' });
                if (res.ok) return res;
                throw new Error(`Goodreads responded ${res.status}`);
            } catch (e) {
                if (i >= attempts) throw e;
                this.log(`Goodreads fetch failed (${e.message}). Retrying in 5s...`, 'warn');
                await new Promise(r => setTimeout(r, 5000));
            }
        }
    }

    // --- API Helpers ---

    async graphqlQuery(query, variables, retries = 3) {
        const authHeader = this.hcToken.startsWith("Bearer ") ? this.hcToken : `Bearer ${this.hcToken}`;
        
        try {
            const res = await fetch(this.hcEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': authHeader },
                body: JSON.stringify({ query, variables })
            });

            if (res.status === 429) {
                if (retries > 0) {
                    this.log(`[API] Throttled. Waiting 3s...`, 'warn');
                    await new Promise(r => setTimeout(r, 3000));
                    return this.graphqlQuery(query, variables, retries - 1);
                } else {
                    throw new Error("429 Throttled (Max Retries)");
                }
            }

            if (!res.ok) {
                const text = await res.text();
                throw new Error(`API Error ${res.status}: ${res.statusText} | ${text}`);
            }

            const json = await res.json();
            if (json.errors) {
                throw new Error("GraphQL Error: " + JSON.stringify(json.errors));
            }
            return json;

        } catch (e) {
            if (retries > 0 && e.message.includes("Failed to fetch")) {
                this.log(`Network Error. Retry...`, 'warn');
                await new Promise(r => setTimeout(r, 2000));
                return this.graphqlQuery(query, variables, retries - 1);
            }
            throw e;
        }
    }

    async getHardcoverLibraryIds() {
        const query = `query GetMyBooks { me { user_books { status_id book { id title editions { isbn_10 isbn_13 } } } } }`;
        const res = await this.graphqlQuery(query);
        const newSets = () => ({ bookIds: new Set(), existingIsbns: new Set(), existingTitles: new Set() });
        const read = newSets();   // status 3 only (what Read shelf entries are compared against)
        const all = newSets();    // every status

        const userBooks = res.data.me?.[0]?.user_books || [];
        userBooks.forEach(ub => {
            const targets = ub.status_id === 3 ? [all, read] : [all];
            targets.forEach(t => {
                t.bookIds.add(ub.book.id);
                t.existingTitles.add(ub.book.title.trim().toLowerCase());
                if (ub.book.editions) ub.book.editions.forEach(ed => {
                    if (ed.isbn_10) t.existingIsbns.add(ed.isbn_10);
                    if (ed.isbn_13) t.existingIsbns.add(ed.isbn_13);
                });
            });
        });
        return { read, all };
    }

    async searchHardcoverBookIds(title, author, isbn) {
        const candidates = {};
        
        const searchAndVerify = async (searchTitle, sourceLabel) => {
            const query = `query SearchBooks($title: String!) { books(where: {title: {_eq: $title}}, limit: 50, order_by: {users_count: desc}) { id title users_count contributions { author { name } } } }`;
            const res = await this.graphqlQuery(query, { title: searchTitle });
            (res.data.books || []).forEach(bk => {
                 let authors = (bk.contributions || []).map(c => c.author?.name).filter(n => n);
                 if (authors.some(ba => Utils.tokenSortRatio(author, ba) > 70)) {
                     if (!candidates[bk.id]) candidates[bk.id] = { ...bk, match_source: sourceLabel };
                 }
            });
        };

        if (isbn) {
             const query = `query SearchByISBN($isbn:String!) { editions(where: {_or: [{isbn_10: {_eq: $isbn}}, {isbn_13: {_eq: $isbn}}]}) { book { id title users_count } } }`;
             const res = await this.graphqlQuery(query, { isbn });
             (res.data.editions || []).forEach(ed => {
                 if (ed.book && !candidates[ed.book.id]) candidates[ed.book.id] = { ...ed.book, match_source: 'ISBN' };
             });
        }

        await searchAndVerify(title.trim(), "FullTitle");
        const separators = [':', '(', '-'];
        for (const sep of separators) {
            if (title.includes(sep)) {
                const short = title.split(sep)[0].trim();
                // Ensure sufficient length for short title search
                if (short.length >= 4) await searchAndVerify(short, `ShortTitle(${sep})`);
            }
        }

        // Ranked best-first, so callers can fall back when Hardcover rejects the top match
        return Object.values(candidates)
            .sort((a, b) => (b.users_count || 0) - (a.users_count || 0))
            .map(c => c.id);
    }

    // Inserts the first candidate Hardcover accepts. Moves past records Hardcover reports
    // as missing ("Was it deleted?"); any other failure stops the attempt.
    // If every candidate is missing, retries with Hardcover's full-text search, which finds
    // the live record when its title differs from the dead one's.
    async addFirstAvailableBook(candidateIds, entry) {
        const tried = new Set();
        const tryAll = async (ids) => {
            for (const bookId of ids) {
                if (tried.has(bookId)) continue;
                tried.add(bookId);
                const { userBookId, missing } = await this.addBookToHardcover(bookId, entry.user_rating, entry.statusId);
                if (userBookId) return { bookId, userBookId, allMissing: false };
                if (!missing) return { bookId: null, userBookId: null, allMissing: false };
                this.log(`Book ID ${bookId} is missing on Hardcover, trying next match...`, 'warn');
            }
            return { bookId: null, userBookId: null, allMissing: true };
        };

        const result = await tryAll(candidateIds);
        if (!result.allMissing) return result;

        let fallbackIds = [];
        try {
            fallbackIds = await this.fullTextSearchBookIds(entry.title, entry.author_name);
        } catch (e) {
            this.log(`Full-text search failed for ${entry.title}: ${e.message}`, 'error');
        }
        this.log(`[Fallback] Full-text search found ${fallbackIds.length} match(es) for '${entry.title}'`, 'info');
        return tryAll(fallbackIds);
    }

    async fullTextSearchBookIds(title, author) {
        const query = `query FullTextSearch($query: String!) { search(query: $query, query_type: "Book", per_page: 10) { results } }`;
        const short = title.split(':')[0].trim();
        const res = await this.graphqlQuery(query, { query: `${short} ${author || ''}`.trim() });
        let results = res.data.search?.results;
        if (typeof results === 'string') results = JSON.parse(results);
        return (results?.hits || [])
            .map(h => h.document || {})
            .filter(d => (d.author_names || []).some(a => Utils.tokenSortRatio(author, a) > 70))
            .map(d => parseInt(d.id, 10))
            .filter(id => !Number.isNaN(id));
    }

    async addBookToHardcover(bookId, rating, statusId = 3) {
        const mutation = `mutation AddUserBook($book_id: Int!, $rating: numeric, $status_id: Int!) { insert_user_book(object: { book_id: $book_id, status_id: $status_id, rating: $rating }) { id error } }`;
        // Goodreads reports "no rating" as 0, which Hardcover rejects (minimum 0.5)
        const stars = parseInt(rating);
        const res = await this.graphqlQuery(mutation, { book_id: bookId, rating: stars > 0 ? stars : null, status_id: statusId });

        const data = res.data.insert_user_book;
        if (data && data.error) {
             if (data.error.includes("Uniqueness violation")) {
                 // Typically a book synced earlier as Currently Reading that has now been
                 // finished: move the existing entry to Read instead of failing.
                 if (statusId === 3) {
                     const promoted = await this.promoteToRead(bookId, rating);
                     if (promoted) return { userBookId: promoted, missing: false };
                 }
                 this.log(`[Duplicate] Book ID ${bookId} already in library (API).`, 'warn');
             } else {
                 this.log(`[API Error] Failed to add book ${bookId}: ${data.error}`, 'error');
             }
             return { userBookId: null, missing: /weren't able to find that book/i.test(data.error) };
        }
        
        return { userBookId: data?.id, missing: false };
    }

    /**
     * Moves an existing Hardcover entry (Want to Read / Currently Reading) to Read.
     * Returns the user_book id, or null if there was nothing to promote.
     */
    async promoteToRead(bookId, rating) {
        const find = `query ExistingUserBook($book_id: Int!) { me { user_books(where: {book_id: {_eq: $book_id}}) { id status_id } } }`;
        const found = await this.graphqlQuery(find, { book_id: bookId });
        const existing = found.data.me?.[0]?.user_books?.[0];
        if (!existing || existing.status_id === 3) return null;

        const mutation = `mutation MarkRead($id: Int!, $object: UserBookUpdateInput!) { update_user_book(id: $id, object: $object) { id error } }`;
        const object = { status_id: 3 };
        if (rating && parseInt(rating)) object.rating = parseInt(rating);
        const res = await this.graphqlQuery(mutation, { id: existing.id, object });
        const data = res.data.update_user_book;
        if (!data || data.error) {
            this.log(`[API Error] Failed to mark book ${bookId} as Read: ${data?.error}`, 'error');
            return null;
        }
        this.log(`[Promoted] Book ID ${bookId} moved to Read.`, 'info');
        return data.id;
    }

    async getReads(userBookId) {
        const query = `query ExistingReads($user_book_id: Int!) { user_book_reads(where: {user_book_id: {_eq: $user_book_id}}, order_by: {id: asc}) { id started_at finished_at } }`;
        const res = await this.graphqlQuery(query, { user_book_id: userBookId });
        return res?.data?.user_book_reads || [];
    }

    /**
     * Records the finish date for a book.
     *
     * Hardcover creates a read entry of its own when a user_book is inserted
     * with the Read status, so inserting a second one here left every synced
     * book with two reads — which anything reading the history back reports as
     * a re-read. Fill in the entry Hardcover already made, and only insert when
     * there genuinely isn't one.
     */
    async setReadDate(userBookId, finishedAt) {
        const existing = await this.getReads(userBookId);

        if (existing.length === 0) {
            const mutation = `mutation AddReadDate($user_book_id: Int!, $finished_at: date) { insert_user_book_read(user_book_id: $user_book_id, user_book_read: {finished_at: $finished_at}) { id } }`;
            await this.graphqlQuery(mutation, { user_book_id: userBookId, finished_at: finishedAt });
            return;
        }

        // The oldest entry is the one created alongside the user_book. Updating
        // it keeps whatever started_at Hardcover recorded with it.
        const mutation = `mutation SetReadDate($id: Int!, $finished_at: date) { update_user_book_read(id: $id, object: {finished_at: $finished_at}) { id } }`;
        await this.graphqlQuery(mutation, { id: existing[0].id, finished_at: finishedAt });
    }
}
