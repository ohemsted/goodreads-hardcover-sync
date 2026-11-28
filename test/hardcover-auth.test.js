import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    normaliseToken, decodeJwtPayload, checkTokenShape, verifyToken, describeSyncError,
    EXPIRED_MESSAGE, SCOPE_MESSAGE, SESSION_TOKEN_MESSAGE, HC_ENDPOINT
} from '../extension/hardcover-auth.js';

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (payload) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`;
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
});

test('normaliseToken trims whitespace and a Bearer prefix', () => {
    assert.equal(normaliseToken('  Bearer abc.def.ghi \n'), 'abc.def.ghi');
    assert.equal(normaliseToken('bearer   abc'), 'abc');
    assert.equal(normaliseToken('abc'), 'abc');
    assert.equal(normaliseToken(undefined), '');
});

test('decodeJwtPayload reads a JWT payload and ignores non-JWTs', () => {
    assert.deepEqual(decodeJwtPayload(jwt({ sub: '50789', tokenSource: 'api' })), { sub: '50789', tokenSource: 'api' });
    assert.equal(decodeJwtPayload('not-a-jwt'), null);
    assert.equal(decodeJwtPayload('a.!!!.c'), null);
});

test('checkTokenShape rejects website login tokens and expired keys', () => {
    assert.equal(checkTokenShape(jwt({ tokenSource: 'session', exp: inAnHour() })), SESSION_TOKEN_MESSAGE);
    assert.match(checkTokenShape(jwt({ exp: 1000 })), /expired/);
    assert.equal(checkTokenShape(jwt({ exp: inAnHour() })), null);
    assert.equal(checkTokenShape('opaque-api-key'), null); // let the API decide
    assert.equal(checkTokenShape(''), 'No API key entered.');
});

test('verifyToken returns the username for a working key', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        return response(200, { data: { me: [{ id: 50789, username: 'ohemsted' }] } });
    };
    const result = await verifyToken('opaque-api-key', fetchImpl);
    assert.deepEqual(result, { ok: true, username: 'ohemsted', userId: 50789 });
    assert.equal(calls[0].url, HC_ENDPOINT);
    assert.equal(calls[0].init.headers.Authorization, 'Bearer opaque-api-key');
});

test('verifyToken maps 401, 403 and network failures', async () => {
    assert.deepEqual(await verifyToken('k', async () => response(401, {})), { ok: false, reason: 'invalid', message: EXPIRED_MESSAGE });
    assert.deepEqual(await verifyToken('k', async () => response(403, {})), { ok: false, reason: 'scope', message: SCOPE_MESSAGE });
    const offline = await verifyToken('k', async () => { throw new Error('Failed to fetch'); });
    assert.equal(offline.reason, 'network');
});

test('verifyToken does not call the API for a login token', async () => {
    let called = false;
    const result = await verifyToken(jwt({ tokenSource: 'session', exp: inAnHour() }), async () => { called = true; });
    assert.equal(result.message, SESSION_TOKEN_MESSAGE);
    assert.equal(called, false);
});

test('describeSyncError turns raw API errors into instructions', () => {
    const raw = 'API Error 401:  | {"error":"invalid_token","error_description":"Token is not associated with a user"}';
    assert.equal(describeSyncError(raw), EXPIRED_MESSAGE);
    assert.equal(describeSyncError('API Error 403: Forbidden | {"error":"insufficient_scope"}'), SCOPE_MESSAGE);
    assert.equal(describeSyncError('Goodreads login required'), 'Goodreads login required');
});
