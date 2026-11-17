import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Utils, SyncEngine } from '../extension/core.js';

// Synthetic rows that mirror the structure of the signed-in /review/list page
// (hidden columns are still in the HTML, with style="display: none").
function row({ id, bookId, slug, title, author, isbn = '', isbn13 = '', rating = 0, readAt = null, startedAt = null, added }) {
    const stars = [1, 2, 3, 4, 5].map(n =>
        `<a class="star ${n <= rating ? 'on' : 'off'}" title="x">${n === rating ? `[ ${n} of 5 stars ]` : `${n} of 5 stars`}</a>`).join('');
    const date = (cls, v) => v
        ? `<div class="date_row"><div class="editable_date x"><span class="${cls}">${v}</span> <a class="floatingBoxLink smallText">[edit]</a></div></div>`
        : `<span class="greyText">not set</span>`;
    return `<tr id="review_${id}" class="bookalike review">
<td class="field cover"><div class="value"><a href="/book/show/${bookId}-${slug}"><img src="x.jpg"></a></div></td>
<td class="field title"><label>title</label><div class="value">
  <a href="/book/show/${bookId}-${slug}?from=list" title="${title}">
    ${title}
  </a></div></td>
<td class="field author"><label>author</label><div class="value"><a href="/author/show/1.x">${author}</a> *</div></td>
<td class="field isbn" style="display: none"><label>isbn</label><div class="value">
  ${isbn}
</div></td>
<td class="field isbn13" style="display: none"><label>isbn13</label><div class="value">
  ${isbn13}
</div></td>
<td class="field rating"><label>my rating</label><div class="value"><div class="stars">${stars}</div></div></td>
<td class="field date_started" style="display: none"><label>date started</label><div class="value">${date('date_started_value', startedAt)}</div></td>
<td class="field date_read"><label>date read</label><div class="value">${date('date_read_value', readAt)}</div></td>
<td class="field date_added"><label>date added</label><div class="value"><span title="long">${added}</span></div></td>
</tr>`;
}

const page = (rows) => `<html><body><table id="books" class="table stacked"><tbody id="booksBody">${rows.join('\n')}</tbody></table></body></html>`;

const ROW_A = { id: 1, bookId: 100, slug: 'alpha-tales', title: 'Alpha Tales', author: 'Doe, Jane', isbn13: '9780000000001', rating: 4, readAt: 'Nov 16, 2026', startedAt: 'Nov 01, 2026', added: 'Nov 01, 2026' };
const ROW_B = { id: 2, bookId: 200, slug: 'bravo', title: 'Bravo &amp; Friends: It&#39;s Complicated', author: 'Smith, John', isbn13: '9780000000002', rating: 0, readAt: 'Jul 2026', added: 'Jun 01, 2026' };
const ROW_C = { id: 3, bookId: 300, slug: 'charlie', title: 'Charlie Chronicles', author: 'Roe, Richard', isbn13: '9780000000003', startedAt: 'Nov 17, 2026', added: 'Nov 17, 2026' };

test('parseShelfPage reads title, author, ids, rating and dates', () => {
    const [a, b] = Utils.parseShelfPage(page([row(ROW_A), row(ROW_B)]));

    assert.deepEqual(a, {
        title: 'Alpha Tales',
        author_name: 'Jane Doe',
        isbn: null,
        isbn13: '9780000000001',
        user_rating: '4',
        user_read_at: 'Nov 16, 2026',
        user_date_started: 'Nov 01, 2026',
        user_date_added: 'Nov 01, 2026',
        book_id: '100'
    });
    assert.equal(b.title, "Bravo & Friends: It's Complicated");
    assert.equal(b.user_rating, '0');
    assert.equal(b.user_read_at, 'Jul 2026');
    assert.equal(b.user_date_started, null);
});

test('parseShelfPage handles an empty shelf and non-shelf pages', () => {
    const empty = page([]);
    assert.equal(Utils.isShelfPage(empty), true);
    assert.deepEqual(Utils.parseShelfPage(empty), []);
    assert.equal(Utils.isShelfPage('<html><form action="/user/sign_in"></form></html>'), false);
});

test('parseShelfDate builds dates without timezone shifts', () => {
    assert.equal(Utils.parseShelfDate('Nov 16, 2026'), '2026-11-16');
    assert.equal(Utils.parseShelfDate('Jan 1, 2026'), '2026-01-01');
    assert.equal(Utils.parseShelfDate('Jul 2026'), '2026-07-01');
    assert.equal(Utils.parseShelfDate('not set'), null);
    assert.equal(Utils.parseShelfDate(null), null);
});

// --- Engine, with Goodreads and Hardcover mocked ---

function installMocks({ hardcoverBooks }) {
    const calls = [];
    const shelves = { 'read': [ROW_A, ROW_B], 'currently-reading': [ROW_C] };
    const bookIdByIsbn = { '9780000000001': 11, '9780000000002': 22, '9780000000003': 33 };

    globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('goodreads.com/review/list')) {
            const shelf = new URL(u).searchParams.get('shelf');
            calls.push({ goodreads: shelf, credentials: opts.credentials });
            return { ok: true, status: 200, url: u, text: async () => page((shelves[shelf] || []).map(row)) };
        }
        const { query, variables } = JSON.parse(opts.body);
        const data = (d) => ({ ok: true, status: 200, json: async () => ({ data: d }) });

        if (query.includes('GetMyBooks')) return data({ me: [{ user_books: hardcoverBooks }] });
        if (query.includes('SearchByISBN')) return data({ editions: [{ book: { id: bookIdByIsbn[variables.isbn], title: 'x', users_count: 1 } }] });
        if (query.includes('SearchBooks')) return data({ books: [] });
        if (query.includes('AddUserBook')) {
            calls.push({ add: variables.book_id, status: variables.status_id, rating: variables.rating });
            if (variables.book_id === 22 && variables.status_id === 3) return data({ insert_user_book: { id: null, error: 'Uniqueness violation' } });
            return data({ insert_user_book: { id: 9000 + variables.book_id, error: null } });
        }
        if (query.includes('ExistingUserBook')) return data({ me: [{ user_books: [{ id: 777, status_id: 2 }] }] });
        if (query.includes('MarkRead')) { calls.push({ markRead: variables }); return data({ update_user_book: { id: 777, error: null } }); }
        if (query.includes('ExistingReads')) return data({ user_book_reads: [{ id: 5, started_at: null, finished_at: null }] });
        if (query.includes('SetReadDate')) { calls.push({ readDate: variables }); return data({ update_user_book_read: { id: variables.id } }); }
        throw new Error('Unexpected query: ' + query);
    };
    return calls;
}

test('engine syncs Read and Currently Reading shelves, promoting a finished book', async () => {
    const realFetch = globalThis.fetch;
    const realTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn) => { fn(); return 0; }; // skip rate-limit sleeps
    // Book 22 is already on Hardcover as Currently Reading (e.g. synced earlier, now finished).
    const calls = installMocks({
        hardcoverBooks: [{ status_id: 2, book: { id: 22, title: 'Unrelated Existing Title', editions: [] } }]
    });

    try {
        const engine = new SyncEngine({ hcToken: 'token', limit: 10, onLog: () => {} });
        const results = await engine.run();

        // Both shelves fetched with the browser session's cookies
        assert.deepEqual(calls.filter(c => c.goodreads).map(c => c.goodreads), ['read', 'currently-reading']);
        assert.ok(calls.filter(c => c.goodreads).every(c => c.credentials === 'include'));

        // Read shelf is processed oldest first: B (older read date) then A
        const adds = calls.filter(c => c.add);
        // Unrated books (Goodreads "0") are sent with no rating; Hardcover rejects 0
        assert.deepEqual(adds, [
            { add: 22, status: 3, rating: null },  // B: uniqueness violation -> promoted
            { add: 11, status: 3, rating: 4 },      // A: new
            { add: 33, status: 2, rating: null }   // C: currently reading
        ]);
        assert.deepEqual(calls.find(c => c.markRead).markRead, { id: 777, object: { status_id: 3 } });

        // Read dates: shelf format converted without timezone drift; month-only -> 1st
        const dates = calls.filter(c => c.readDate).map(c => c.readDate.finished_at);
        assert.deepEqual(dates, ['2026-07-01', '2026-11-16']);

        assert.equal(results.newBooks, 3);
        assert.deepEqual(results.errors, []);
    } finally {
        globalThis.fetch = realFetch;
        globalThis.setTimeout = realTimeout;
    }
});

test('engine reports a login error when Goodreads serves the sign-in page', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => ({ ok: true, status: 200, url: 'https://www.goodreads.com/user/sign_in', text: async () => '<html>sign in</html>' });
    try {
        const engine = new SyncEngine({ hcToken: 'token', onLog: () => {} });
        await assert.rejects(() => engine.run(), /Goodreads login required/);
    } finally {
        globalThis.fetch = realFetch;
    }
});
