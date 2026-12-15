'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const handler = require('../api/backend');
process.env.FIREBASE_API_KEY = 'test-server-only-key';
process.env.FIREBASE_PROJECT_ID = 'testing-project';
process.env.SESSION_SECRET = 'ab'.repeat(32);
const origin = 'https://test.example';
const reply = (data, status=200) => new Response(JSON.stringify(data), { status });
const user = { uid: 'u-123', username: 'hari' };
const sample = { name:'Hari', joined:'2026-12-16', f:[{id:1,n:'Rice',q:'1 pack',e:'2026-12-18'}], fl:[], w:{'2026-12-16':[{n:'Shower',l:40}]}, m:{'2026-12-16':[{t:'Lunch',items:['🍚'],co:0.4}]}, g:[], score:999999 };
let calls = [];
global.fetch = async (url, options) => {
  calls.push({ url, options });
  if (url.includes('identitytoolkit.googleapis.com')) {
    assert.ok(url.endsWith('test-server-only-key'));
    assert.equal(JSON.parse(options.body).email,'hari@sustainableyou.app');
    return reply({ localId:user.uid, idToken:'private-id-token', refreshToken:'private-refresh-token', expiresIn:'3600' });
  }
  assert.equal(options.headers.Authorization,'Bearer private-id-token');
  if (url.includes('/users/')) return reply({ error:{ message:'missing' }},404);
  if (url.endsWith(':commit')) return reply({});
  if (url.endsWith(':runQuery')) return reply([{ document:{name:'projects/test/documents/board/u-123',fields:{name:{stringValue:'Hari'},score:{integerValue:'16'}}} }]);
  throw Error('unexpected upstream');
};
async function request(action, payload = {}, cookie = '', override = {}) {
  const req = { method:'POST', headers:{ host:'test.example', origin, 'content-type':'application/json', cookie, ...override }, body:{ action, ...payload } };
  const res = { headers:{}, setHeader(k,v){ this.headers[k.toLowerCase()] = v; }, end(v){ this.body=JSON.parse(v); } };
  await handler(req,res);
  return res;
}
test('frontend contains no key or Firebase client; JavaScript parses', () => {
  const html = fs.readFileSync('index.html','utf8');
  assert.doesNotMatch(html,/AIza|firebaseConfig|firebasejs|FIREBASE_API_KEY/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script));
  assert.ok(script.includes("fetch('/api/backend'"));
});
test('same-origin, session, profile, leaderboard, logout and score integrity', async () => {
  const initial = await request('session');
  assert.equal(initial.statusCode,200);
  assert.equal(initial.body.account,null);
  assert.equal((await request('save',{profile:sample})).statusCode,401);
  assert.equal((await request('login',{username:'Hari',password:'testpassword'},'',{origin:'https://wrong.example'})).statusCode,403);
  assert.equal(calls.length,0);
  const auth = await request('login',{username:'Hari',password:'testpassword'});
  assert.equal(auth.statusCode,200);
  assert.deepEqual(auth.body.account,user);
  assert.doesNotMatch(JSON.stringify(auth.body),/test-server-only-key|private-id-token|private-refresh-token/);
  const setCookie = auth.headers['set-cookie'];
  assert.match(setCookie,/__Host-sy_session=.*HttpOnly.*SameSite=Strict.*Secure/);
  assert.doesNotMatch(setCookie,/private-id-token|private-refresh-token|test-server-only-key/);
  const cookie=setCookie.split(';')[0];
  assert.deepEqual((await request('session',{},cookie)).body.account,user);
  const bad = cookie.slice(0,-3)+'AAA';
  assert.equal((await request('profile',{},bad)).statusCode,401);
  assert.equal((await request('profile',{},cookie)).body.profile,null);
  const saved=await request('save',{profile:sample,uid:'another-user'},cookie);
  assert.equal(saved.statusCode,200);
  assert.equal(saved.body.score,16);
  const commit=JSON.parse(calls.find(c=>c.url.endsWith(':commit')).options.body);
  assert.equal(commit.writes[0].update.name,'projects/testing-project/databases/(default)/documents/users/u-123');
  assert.equal(commit.writes[1].update.name,'projects/testing-project/databases/(default)/documents/board/u-123');
  assert.equal(commit.writes[1].update.fields.score.integerValue,'16');
  assert.equal((await request('save',{profile:{...sample,name:'impersonator'}},cookie)).statusCode,400);
  const board=await request('leaderboard',{score:16},cookie);
  assert.deepEqual(board.body.top,[{id:'u-123',name:'Hari',score:16}]);
  const out=await request('logout',{},cookie);
  assert.match(out.headers['set-cookie'],/Max-Age=0/);
});
test('fails closed when server environment is missing', async () => {
  const key=process.env.FIREBASE_API_KEY; delete process.env.FIREBASE_API_KEY;
  try {
    const res=await request('login',{username:'Hari',password:'testpassword'});
    assert.equal(res.statusCode,503);
    assert.deepEqual(res.body,{error:'server-not-configured'});
  } finally { process.env.FIREBASE_API_KEY=key; }
});
