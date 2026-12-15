'use strict';
const crypto = require('node:crypto');

const COOKIE = '__Host-sy_session';
const MAX_AGE = 7 * 24 * 3600;
const MAX_BYTES = 512 * 1024;
class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
function fail(status, code) { throw new ApiError(status, code); }
function config() {
  const { FIREBASE_API_KEY: key, FIREBASE_PROJECT_ID: project, SESSION_SECRET: secret } = process.env;
  if (!key || !project || !/^[a-z][a-z0-9-]{3,35}$/.test(project) || !/^[a-fA-F0-9]{64}$/.test(secret || '')) {
    fail(503, 'server-not-configured');
  }
  return { key, project, cipherKey: Buffer.from(secret, 'hex') };
}
function cookies(req, secure) {
  const name = secure ? COOKIE : 'sy_local_session';
  return (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
}
function secureRequest(req) {
  return process.env.VERCEL === '1' || !/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host || '');
}
function putCookie(res, session, cfg, secure) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cfg.cipherKey, nonce);
  cipher.setAAD(Buffer.from('sustainable-you-session-v1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(session)), cipher.final()]);
  const value = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
  if (value.length > 3700) fail(502, 'session-too-large');
  const remaining = Math.max(0, Math.floor((session.until - Date.now()) / 1000));
  res.setHeader('Set-Cookie', (secure ? COOKIE : 'sy_local_session') + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + remaining + (secure ? '; Secure' : ''));
}
function clearCookie(res, secure) {
  res.setHeader('Set-Cookie', (secure ? COOKIE : 'sy_local_session') + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + (secure ? '; Secure' : ''));
}
function readSession(req, cfg, secure) {
  try {
    const value = cookies(req, secure);
    if (!value || value.length > 4000) return null;
    const packed = Buffer.from(value, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', cfg.cipherKey, packed.subarray(0, 12));
    decipher.setAAD(Buffer.from('sustainable-you-session-v1'));
    decipher.setAuthTag(packed.subarray(12, 28));
    const session = JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString());
    if (!session.uid || typeof session.token !== 'string' || typeof session.refresh !== 'string' || !Number.isFinite(session.until) || Date.now() >= session.until) return null;
    return session;
  } catch { return null; }
}
async function upstream(url, options, kind) {
  let response, data;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000), redirect: 'error' });
    data = await response.json();
  } catch { fail(502, 'firebase-unavailable'); }
  if (response.ok) return data;
  const code = String(data?.error?.message || '').split(' : ')[0];
  if (kind === 'auth') {
    if (code === 'EMAIL_EXISTS') fail(409, 'username-taken');
    if (['INVALID_LOGIN_CREDENTIALS','INVALID_PASSWORD','EMAIL_NOT_FOUND','USER_DISABLED','INVALID_EMAIL'].includes(code)) fail(401, 'invalid-credentials');
    if (['TOKEN_EXPIRED','INVALID_REFRESH_TOKEN','USER_NOT_FOUND','INVALID_GRANT','USER_DISABLED'].includes(code)) fail(401, 'session-expired');
    if (code === 'WEAK_PASSWORD') fail(400, 'invalid-password');
    if (response.status === 429 || code === 'TOO_MANY_ATTEMPTS_TRY_LATER' || code === 'QUOTA_EXCEEDED') fail(429, 'rate-limited');
    fail(502, 'auth-service-error');
  }
  if (response.status === 404) fail(404, 'not-found');
  if (response.status === 401) fail(401, 'session-expired');
  if (response.status === 403) fail(403, 'database-permission-denied');
  if (response.status === 429) fail(429, 'rate-limited');
  fail(502, 'database-service-error');
}
async function login(body, cfg) {
  if (typeof body.username !== 'string' || !/^[A-Za-z0-9_]{2,16}$/.test(body.username) || typeof body.password !== 'string' || body.password.length < 6 || body.password.length > 256) fail(400, 'invalid-credentials');
  const username = body.username.toLowerCase();
  const method = body.action === 'signup' ? 'signUp' : 'signInWithPassword';
  const data = await upstream('https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + encodeURIComponent(cfg.key), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: username + '@sustainableyou.app', password: body.password, returnSecureToken: true })
  }, 'auth');
  if (!data.localId || !data.idToken || !data.refreshToken || !Number(data.expiresIn)) fail(502, 'auth-service-error');
  return { uid: data.localId, username, token: data.idToken, refresh: data.refreshToken, expires: Date.now() + Number(data.expiresIn) * 1000, until: Date.now() + MAX_AGE * 1000 };
}
async function validSession(req, res, cfg, secure) {
  const session = readSession(req, cfg, secure);
  if (!session) return null;
  if (session.expires > Date.now() + 60000) return session;
  try {
    const data = await upstream('https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(cfg.key), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refresh })
    }, 'auth');
    if (data.user_id !== session.uid || !data.id_token || !data.refresh_token || !Number(data.expires_in)) fail(401, 'session-expired');
    Object.assign(session, { token: data.id_token, refresh: data.refresh_token, expires: Date.now() + Number(data.expires_in) * 1000 });
    putCookie(res, session, cfg, secure);
    return session;
  } catch (e) {
    if (e.status === 401) { clearCookie(res, secure); return null; }
    throw e;
  }
}
const publicAccount = session => ({ uid: session.uid, username: session.username });
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = v => typeof v === 'string' && v.length <= 512;
const number = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const list = (v, test) => Array.isArray(v) && v.length <= 10000 && v.every(test);
const daily = (v, test) => isObject(v) && Object.entries(v).every(([k, a]) => date(k) && list(a, test));
function cleanProfile(p, username) {
  if (!isObject(p) || typeof p.name !== 'string' || !/^[A-Za-z0-9_]{2,16}$/.test(p.name) || p.name.toLowerCase() !== username ||
      !date(p.joined) ||
      !list(p.f, x => isObject(x) && Number.isSafeInteger(x.id) && string(x.n) && string(x.q) && date(x.e)) ||
      !list(p.fl, x => isObject(x) && date(x.d) && ['u','r','w'].includes(x.k) && string(x.n)) ||
      !daily(p.w, x => isObject(x) && string(x.n) && number(x.l)) ||
      !daily(p.m, x => isObject(x) && string(x.t) && list(x.items, string) && number(x.co)) ||
      !list(p.g, x => isObject(x) && date(x.d) && Number.isSafeInteger(x.s) && x.s >= 0)) fail(400, 'invalid-profile');
  const { name, joined, f, fl, w, m, g } = p;
  // Derive score on the server from activity data, not a client-provided score.
  let score = 0;
  for (const a of Object.values(w)) {
    if (!a.length) continue;
    const litres = a.reduce((sum, x) => sum + x.l, 0);
    score += litres <= 100 ? 10 : litres <= 150 ? 5 : 2;
  }
  for (const a of Object.values(m)) for (const meal of a) score += meal.co <= 1.5 ? 6 : meal.co <= 3 ? 3 : 1;
  for (const item of fl) score += { u: 4, r: 6, w: -3 }[item.k];
  for (const game of g) score += Math.min(30, Math.floor(game.s / 5));
  return { name, joined, f: f.map(({id,n,q,e}) => ({id,n,q,e})),
    fl: fl.map(({d,k,n}) => ({d,k,n})),
    w: Object.fromEntries(Object.entries(w).map(([day,a]) => [day,a.map(({n,l})=>({n,l}))])),
    m: Object.fromEntries(Object.entries(m).map(([day,a]) => [day,a.map(({t,items,co})=>({t,items,co}))])),
    g: g.map(({d,s})=>({d,s})), score: Math.max(0, score) };
}
function field(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number' && Number.isFinite(v)) return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(field) } };
  if (isObject(v)) return { mapValue: { fields: fields(v) } };
  fail(400, 'invalid-profile');
}
const fields = o => Object.fromEntries(Object.entries(o).map(([k,v]) => [k, field(v)]));
function readField(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(readField);
  if ('mapValue' in v) return readFields(v.mapValue.fields);
  return null;
}
const readFields = f => Object.fromEntries(Object.entries(f || {}).map(([k,v])=>[k,readField(v)]));
const root = cfg => 'projects/' + cfg.project + '/databases/(default)/documents';
async function firestore(cfg, session, suffix, method = 'GET', data) {
  return upstream('https://firestore.googleapis.com/v1/' + root(cfg) + suffix, {
    method,
    headers: { 'Authorization': 'Bearer ' + session.token, 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  }, 'firestore');
}
function documentPath(collection, session) { return '/' + collection + '/' + encodeURIComponent(session.uid); }
async function profile(cfg, session) {
  try {
    const doc = await firestore(cfg, session, documentPath('users', session));
    // Normalise existing records and validate values before they reach HTML templates.
    return cleanProfile(readFields(doc.fields), session.username);
  } catch (e) { if (e.status === 404) return null; throw e; }
}
async function saveProfile(cfg, session, input) {
  const p = cleanProfile(input, session.username);
  // Atomic write of personal progress and the public board row. User ID comes only from the session.
  await firestore(cfg, session, ':commit', 'POST', {
    writes: [
      { update: { name: root(cfg) + documentPath('users', session), fields: fields(p) } },
      { update: { name: root(cfg) + documentPath('board', session), fields: fields({ name: p.name, score: p.score }) } }
    ]
  });
  return p.score;
}
async function leaderboard(cfg, session, score) {
  if (!Number.isSafeInteger(score) || score < 0) fail(400, 'invalid-score');
  const from = [{ collectionId: 'board' }];
  const orderBy = [{ field: { fieldPath: 'score' }, direction: 'DESCENDING' }];
  const [top, higher] = await Promise.all([
    firestore(cfg, session, ':runQuery', 'POST', { structuredQuery: { from, orderBy, limit: 10 } }),
    firestore(cfg, session, ':runQuery', 'POST', { structuredQuery: { from, where: { fieldFilter: { field: { fieldPath: 'score' }, op: 'GREATER_THAN', value: field(score) } }, limit: 1000 } })
  ]);
  return { top: top.filter(x => x.document).map(x => {
    const v = readFields(x.document.fields);
    return { id: x.document.name.split('/').at(-1), name: typeof v.name === 'string' ? v.name.slice(0, 64) : 'Unknown', score: number(v.score) ? v.score : 0 };
  }), position: higher.filter(x => x.document).length + 1 };
}
async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (status, data) => { res.statusCode = status; res.end(JSON.stringify(data)); };
  const secure = secureRequest(req);
  try {
    if (req.method !== 'POST') fail(405, 'method-not-allowed');
    // Require a same-origin browser POST and JSON. No CORS is enabled.
    const host = req.headers.host;
    if (!host || req.headers.origin !== (secure ? 'https://' : 'http://') + host ||
        req.headers['sec-fetch-site'] === 'cross-site') fail(403, 'invalid-origin');
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'json-required');
    if (Number(req.headers['content-length']) > MAX_BYTES) fail(413, 'request-too-large');
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!isObject(body)) fail(400, 'invalid-request');
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BYTES) fail(413, 'request-too-large');
    const cfg = config();
    if (body.action === 'logout') { clearCookie(res, secure); return send(200, { ok: true }); }
    if (body.action === 'login' || body.action === 'signup') {
      const session = await login(body, cfg);
      putCookie(res, session, cfg, secure);
      return send(200, { account: publicAccount(session) });
    }
    const session = await validSession(req, res, cfg, secure);
    if (body.action === 'session') return send(200, { account: session ? publicAccount(session) : null });
    if (!session) fail(401, 'login-required');
    if (body.action === 'profile') return send(200, { profile: await profile(cfg, session) });
    if (body.action === 'save') return send(200, { score: await saveProfile(cfg, session, body.profile) });
    if (body.action === 'leaderboard') return send(200, await leaderboard(cfg, session, body.score));
    fail(400, 'unknown-action');
  } catch (e) {
    // Do not log or echo upstream URLs, passwords, tokens, or keys.
    if (e instanceof SyntaxError) return send(400, { error: 'invalid-json' });
    if (e instanceof ApiError) { if (e.status === 401 && e.code === 'session-expired') clearCookie(res, secure); return send(e.status, { error: e.code }); }
    return send(500, { error: 'server-error' });
  }
}
module.exports = handler;
