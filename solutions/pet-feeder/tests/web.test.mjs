// 儀表板的資料整理與後端。執行方式：node --test tests/web.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, summarize, ago, duration, nextMeal } from '../web/public/model.js';
import { Live, nextCommand } from '../web/live.js';
import worker, { clearMemo, combine, mergeFeeds, toCommand, toEvents } from '../web/worker.js';
import { seal, tag } from '../web/auth.js';
import { FIELDS, checksum, defaults, fromText, invalid, readReport, resolveConfig, toText } from '../web/public/config.js';
import { COLUMNS, plot } from '../web/public/thingspeak.js';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const NOW = Date.parse('2026-12-30T04:00:00Z');  // 台灣時間 12:00
let id = 0;
const ev = (at, event, o = {}) => ({ id: ++id, at, portions: 0, event, lid: 1, bowl: 1, food: 1, knocks: 0, today: 0, temperature: 24, ...o });

test('依最後一次回報判斷狀態', () => {
    assert.equal(summarize([], NOW).headline, '還沒收到資料');
    assert.equal(summarize([ev('2026-12-30T03:55:00Z', 0)], NOW).headline, '準備好了');
    const bad = summarize([ev('2026-12-30T03:55:00Z', 0, { bowl: 0, food: 0 })], NOW);
    assert.equal(bad.headline, '食碗不在'); assert.equal(bad.led, 'B');
    const old = summarize([ev('2026-12-30T03:40:00Z', 0)], NOW);
    assert.equal(old.headline, '目前離線'); assert.equal(old.led, 'blank');
});
test('連線測試不算裝置資料，測試出料不計入今日', () => {
    assert.equal(summarize([ev('2026-12-30T03:59:00Z', 9)], NOW).last, null);
    const s = summarize([ev('2026-12-30T03:50:00Z', 8, { portions: 2 })], NOW);
    assert.equal(s.todayPortions, 0); assert.equal(s.lastFeed, null); assert.equal(s.log.length, 1);
});
test('以台灣時間分日，定時與手動分開加總', () => {
    const s = summarize([
        ev('2026-12-29T15:59:00Z', 1, { portions: 2 }),  // 12/29 23:59
        ev('2026-12-29T16:01:00Z', 1, { portions: 3 }),  // 12/30 00:01
        ev('2026-12-30T01:00:00Z', 2, { portions: 1, knocks: 2 }),
        ev('2026-12-22T01:00:00Z', 1, { portions: 9 }),
    ], NOW);
    assert.deepEqual(s.days.map(d => d.key), ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
    assert.deepEqual([s.days[5].meal, s.days[6].meal, s.days[6].manual, s.todayPortions, s.todayKnocks], [2, 3, 1, 4, 2]);
    assert.equal(s.lastFeed.portions, 1);
});
test('事件說明與時間文字', () => {
    assert.equal(describe(ev('', 5, { lid: 0, food: 0 })).detail, '上蓋沒關好、偵測不到飼料');
    assert.equal(describe(ev('', 5)).detail, '機身剛被碰撞或抓扒');
    assert.equal(describe(ev('', 7, { knocks: 3 })).detail, '3 次');
    assert.deepEqual([30e3, 5 * 60e3, 3 * 3600e3, 50 * 3600e3].map(d => ago(NOW - d, NOW)), ['剛剛', '5 分鐘前', '3 小時前', '2 天前']);
});
test('只回報設定時仍算在線上', () => {
    const s = summarize([ev('2026-12-30T03:30:00Z', 0)], NOW, '2026-12-30T03:59:00Z');
    assert.equal(s.stale, false); assert.equal(s.headline, '準備好了');
});

// 載入餵食器實際使用的 config.ts，確認兩邊判斷相同
const firmware = vm.createContext({ Math });
vm.runInContext(stripTypeScriptTypes(readFileSync(new URL('../firmware/config.ts', import.meta.url), 'utf8'), { mode: 'transform' }), firmware);
const device = (f, ...a) => vm.runInContext(`Config.${f}(${a.map(x => JSON.stringify(x)).join()})`, firmware);

test('網頁與餵食器對設定的判斷、文字與檢查碼完全相同', () => {
    assert.equal(device('text'), toText(defaults())); assert.equal(device('checksum'), checksum(toText(defaults())));
    let seed = 1, accepted = 0; const rnd = n => (seed = seed * 48271 % 2147483647) % n;
    for (let i = 0; i < 3000; i++) {
        const c = Object.fromEntries(FIELDS.map(f => [f.key, rnd(40) ? f.low + rnd(f.high - f.low + 1) : f.high + 1 + rnd(3)]));
        c.meals = Array.from({ length: rnd(30) ? 1 + rnd(4) : 5 }, () => rnd(1445));
        const text = toText(c), ok = !invalid(c);
        assert.equal(device('apply', text), ok, text);
        if (ok) { accepted++; assert.equal(device('checksum'), checksum(text)); assert.deepEqual(fromText(text), c); }
    }
    assert(accepted > 500);
});
test('簽章符合公開的測試值，網頁與餵食器算法相同', () => {
    const ctx = vm.createContext({ CONTROL_SECRET: '' });
    vm.runInContext(stripTypeScriptTypes(readFileSync(new URL('../firmware/auth.ts', import.meta.url), 'utf8'), { mode: 'transform' }), ctx);
    const key = '0001020304050607', device = (t, k) => vm.runInContext(`Auth.tag(${JSON.stringify(t)}, '${k}')`, ctx);
    // HalfSipHash 官方測試值，輸入為空、00、00 01
    const words = [[0xa9, 0x35, 0x9f, 0x5b], [0x27, 0x47, 0x5a, 0xb8], [0xfa, 0x62, 0xa6, 0x03]];
    ['', '\0', '\0\x01'].forEach((t, i) => { const [a, b, c, d] = words[i], want = `${d * 256 + c}.${b * 256 + a}`; assert.equal(tag(t, key), want); assert.equal(device(t, key), want); });
    for (let i = 0; i < 300; i++) { const t = '820000000,S,0,2,30,120,'.repeat(4).slice(0, i % 90) + i, k = tag(t, key).replace('.', '').padStart(16, 'a').slice(-16); assert.equal(tag(t, k), device(t, k)); }
    assert.throws(() => seal('1,F', undefined));
});
test('由回報與檢查碼還原完整設定', () => {
    const c = { ...defaults(), open: 95, sound: 0, grams: 35, pulses: 4, meals: [480, 725, 1200] };
    const report = readReport({ at: '2026-12-30T04:00:00Z', portions: 104, event: 10, lid: 4800725, bowl: 12009999, food: 9, knocks: 23, today: 0, temperature: checksum(toText({ ...c, paused: 1 })) });
    assert.deepEqual([report.paused, report.pulses, report.meals, report.code, report.done], [1, 4, [480, 725, 1200], 3, 2]);
    // 之後在機器上改過餐次也比對得到
    const sent = [toText({ ...c, meals: [60], pulses: 1 }), 'junk'];
    assert.deepEqual(resolveConfig(report, sent), { ...c, paused: 1, exact: true });
    assert.equal(resolveConfig(report, []).exact, false); assert.equal(resolveConfig(null, sent), null);
});
test('7 天份的資料還沒更新時，仍看得到最近的回覆', () => {
    const history = [{ entry_id: 1 }, { entry_id: 2 }], recent = [{ entry_id: 2 }, { entry_id: 3 }];
    assert.deepEqual(mergeFeeds(history, recent).map(f => f.entry_id), [1, 2, 3]);
    assert.deepEqual(mergeFeeds([], recent).length, 2); assert.deepEqual(mergeFeeds(history, []).length, 2);
});
test('多人同時查看時只查一次，失敗後暫停幾秒再試', async () => {
    const realFetch = globalThis.fetch, realNow = Date.now; let now = NOW, calls = 0, fail = false, release = null;
    const env = { CHANNEL_ID: '1' }, view = async () => (await worker.fetch(new Request('https://x.test/api/state'), env)).status;
    Date.now = () => now;
    globalThis.fetch = async () => { calls++; if (fail) throw new Error('連線失敗'); if (release) await release; return Response.json({ feeds: [] }); };
    try {
        clearMemo(); assert.equal(await view(), 200); assert.equal(calls, 2);
        await Promise.all(Array.from({ length: 20 }, view)); assert.equal(calls, 2);
        // 資料過期，第一個人還在查的時候，其他人先拿上一份
        now += 11000; let open; release = new Promise(r => { open = r; });
        const first = view(); await new Promise(r => setImmediate(r));
        assert.deepEqual(new Set(await Promise.all(Array.from({ length: 20 }, view))), new Set([200])); assert.equal(calls, 4);
        open(); assert.equal(await first, 200); release = null;
        now += 11000; fail = true; assert.equal(await view(), 502); assert.equal(calls, 6);
        assert.equal(await view(), 502); assert.equal(calls, 6);
        now += 4000; fail = false; assert.equal(await view(), 200); assert.equal(calls, 8);
    } finally { globalThis.fetch = realFetch; Date.now = realNow; clearMemo(); }
});
test('自有通道的狀態優先，中斷時改用 ThingSpeak', () => {
    const iso = ms => new Date(NOW - ms).toISOString(), live = ms => ({ at: iso(ms), portions: 0, event: 0, lid: 0, bowl: 1, food: 1, knocks: 0, today: 0, temperature: 25 });
    const old = [ev(iso(600e3), 0)], late = [ev(iso(5e3), 0)];
    assert.equal(summarize(old, NOW, null, live(1000)).headline, '上蓋沒關好');
    // 剛寫進 ThingSpeak 的可能是排隊中的舊狀態
    assert.equal(summarize(late, NOW, null, live(20e3)).headline, '上蓋沒關好');
    assert.equal(summarize(old, NOW, null, live(130e3)).stale, true);
    // 自有通道壞掉，但 ThingSpeak 還有資料
    const s = summarize([ev(iso(300e3), 0)], NOW, null, live(3600e3)); assert.equal(s.stale, false); assert.equal(s.headline, '準備好了');
});
test('自有通道的保存、推送與合併', async () => {
    const store = new Map(), got = [], ctx = { storage: { get: async k => structuredClone(store.get(k)), put: async (k, v) => { store.set(k, structuredClone(v)); } }, getWebSockets: () => [{ send: x => got.push(JSON.parse(x)) }, { send() { throw new Error('離線'); } }] };
    const text = toText({ ...defaults(), open: 95 }), post = (o, path, body) => o.fetch(new Request(`https://live${path}`, { method: 'POST', body }));
    const status = { seq: 5, at: '2026-12-30T04:00:00Z', portions: 0, event: 0, lid: 1, bowl: 1, food: 1, knocks: 0, today: 0, temperature: 25 };
    let o = new Live(ctx); const at = Date.parse(status.at), id = (await (await post(o, '/command', JSON.stringify({ text: `S,${text}`, now: at }))).json()).id;
    const report = { seq: 6, at: '2026-12-30T04:00:01Z', portions: 2, event: 10, lid: 4801080, bowl: 99999999, food: id, knocks: 5, today: 0, temperature: checksum(text) };
    const first = await post(o, '/push', JSON.stringify(status)); assert.equal((await first.json()).next, `${id},S,${text}`); await post(o, '/push', JSON.stringify(report));
    assert.equal((await post(o, '/push', JSON.stringify(status))).status, 409); assert.equal(got.length, 2);
    o = new Live(ctx); const quick = await (await o.fetch(new Request('https://live/'))).json();
    assert.deepEqual(quick.replies, [{ id, code: 5, done: 0 }]); assert.equal(quick.status.seq, 5);
    assert.deepEqual(quick.queue, []);  // 收到結果後不再給
    const base = { events: [], seen: null, cloud: null }, m = combine(base, quick); assert.equal(m.config.exact, true); assert.equal(m.config.open, 95); assert.deepEqual(m.replies.map(x => x.id), [id]);
    assert.equal(combine(base, null).config, null); assert.equal(combine(base, { ...quick, sent: [] }).config.exact, false);
});
test('等待中的指令：沒收到結果會再給，有次數和時間限制，重新啟動只給一次', async () => {
    const q = (...c) => ({ queue: c.map(([id, text, at = 0, tries = 0]) => ({ id, text, at, tries })) });
    let d = q([1, 'F'], [2, 'T']); for (let i = 0; i < 4; i++) assert.equal(nextCommand(d, 1000), '1,F'); assert.equal(nextCommand(d, 1000), '2,T');
    d = q([1, 'F', 0], [2, 'T', 100000]); assert.equal(nextCommand(d, 151000), '2,T');
    d = q([1, 'R']); assert.equal(nextCommand(d, 0), '1,R'); assert.equal(nextCommand(d, 0), null);
    const o = new Live({ storage: { get: async () => undefined, put: async () => {} }, getWebSockets: () => [] }), send = () => o.fetch(new Request('https://live/command', { method: 'POST', body: JSON.stringify({ text: 'F', now: NOW }) })), ids = [];
    for (let i = 0; i < 5; i++) ids.push((await (await send()).json()).id); assert.equal(new Set(ids).size, 5); assert(ids.every((x, i) => !i || x > ids[i - 1])); assert.equal((await send()).status, 429);
});
test('後端：沒有簽章的即時資料會拒絕', async () => {
    const env = { LIVE: { idFromName: x => x, get: () => { throw new Error('不該執行到這裡'); } }, CONTROL_SECRET: '0011223344556677' };
    for (const init of [undefined, { method: 'POST', body: 'field1=1&api_key=5.1.1' }]) assert.equal((await worker.fetch(new Request('https://x.test/u?api_key=1.2.3&field1=0'.slice(0, init ? 21 : undefined), init), env)).status, 403);
});
test('ThingSpeak 欄位小圖的座標', () => {
    const e = (ms, v) => ({ ms, a: v }); assert.deepEqual(plot([], 'a'), []);
    const p = plot([e(0, 1), e(5, null), e(10, 3)], 'a'); assert.equal(p.length, 2); assert(p[0].y > p[1].y && p[0].x < p[1].x);
    assert.equal(plot([e(0, 2), e(1, 2)], 'a')[0].y, 32); assert(plot([e(0, 2)], 'a').every(q => Number.isFinite(q.x)));
    assert.equal(COLUMNS.length, 8);
});
test('下一餐的時間與倒數', () => {
    const c = meals => ({ paused: 0, meals });  // NOW 是台灣時間 12:00
    assert.deepEqual(nextMeal(c([480, 1080]), NOW), { minute: 1080, wait: 360, tomorrow: false });
    assert.deepEqual(nextMeal(c([480]), NOW), { minute: 480, wait: 1200, tomorrow: true });
    assert.deepEqual(nextMeal(c([720]), NOW), { minute: 720, wait: 1440, tomorrow: true });
    assert.equal(nextMeal({ paused: 1, meals: [480] }, NOW), null); assert.equal(nextMeal(null, NOW), null);
    assert.deepEqual([59, 60, 125].map(duration), ['59 分鐘', '1 小時', '2 小時 5 分鐘']);
});
test('指令內容轉換與檢查', () => {
    assert.deepEqual(['feed', 'test', 'refresh', 'restart'].map(type => toCommand({ type })), ['F', 'T', 'U', 'R']);
    assert.equal(toCommand({ type: 'feed', force: true }), 'F,1'); assert.equal(toCommand({ type: 'angle', angle: 90 }), 'A,90');
    assert.equal(toCommand({ type: 'config', config: { ...defaults(), meals: [1080, 480] } }), `S,${toText(defaults())}`);
    for (const bad of [{}, { type: 'x' }, { type: 'angle', angle: 181 }, { type: 'angle', angle: '9,F' }, { type: 'config' }, { type: 'config', config: { ...defaults(), pulses: '2,9' } }, { type: 'config', config: { ...defaults(), meals: [] } }])
        assert.throws(() => toCommand(bad), RangeError);
});

test('後端：權限、登入、指令與錯誤處理，不洩漏金鑰', async () => {
    assert.deepEqual(toEvents([{ entry_id: 1, created_at: 'x', field1: '2', field2: '1', field3: null, field4: '' }])[0],
        { id: 1, at: 'x', portions: 2, event: 1, lid: null, bowl: null, food: null, knocks: null, today: null, temperature: null });
    const real = globalThis.fetch; let allow = true, broken = false;
    const text = toText(defaults()), saved = new Map([['live', { seq: 1, status: { at: new Date().toISOString(), event: 0 }, sent: [text], replies: [{ id: 55, code: 0, done: 2 }], report: { at: new Date().toISOString(), portions: 2, event: 10, lid: 4801080, bowl: 99999999, food: 55, knocks: 20, today: 0, temperature: checksum(text) } }]]);
    const feeder = new Live({ storage: { get: async k => structuredClone(saved.get(k)), put: async (k, v) => { saved.set(k, structuredClone(v)); } }, getWebSockets: () => [] }), queue = () => saved.get('live').queue ?? [];
    const env = { CHANNEL_ID: '1', THINGSPEAK_KEY: 'READMAIN', LIVE: { idFromName: x => x, get: () => ({ fetch: (u, i) => feeder.fetch(new Request(u, i)) }) }, CONTROL_SECRET: '0011223344556677', CONTROL_PASSWORD: 'right', SESSION_SECRET: 's', LOGIN_LIMIT: { limit: async () => ({ success: allow }) } };
    const call = (path, init) => worker.fetch(new Request(`https://x.test${path}`, init), env);
    const post = (path, body, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } });
    globalThis.fetch = async (u, init) => {
        if (broken) throw new Error('連線失敗');
        if (String(u).includes('days=7')) return Response.json({ feeds: [] });  // 模擬還沒更新
        return Response.json({ feeds: [{ entry_id: 1, created_at: new Date().toISOString(), field1: '2', field2: '10' }] });  // 舊版留下的回報不算事件
    };
    try {
        clearMemo();
        const view = await call('/api/state'), body = await view.text(); assert.equal(view.status, 200);
        for (const k of ['READMAIN', '0011223344556677', 'right']) assert(!body.includes(k));
        const st = JSON.parse(body); assert.equal(st.authed, false); assert.deepEqual(st.config, { ...defaults(), exact: true }); assert.deepEqual(st.replies, [{ id: 55, code: 0, done: 2 }]); assert.deepEqual(st.events, []);
        // 沒登入不能下指令
        assert.equal((await post('/api/command', { type: 'feed' })).status, 401);
        assert.equal((await post('/api/command', { type: 'feed' }, { Cookie: `__Host-session=${Date.now() + 1e9}.${'0'.repeat(64)}` })).status, 401);
        assert.equal(queue().length, 0);
        assert.equal((await post('/api/login', { password: 'wrong' })).status, 401); assert.equal((await post('/api/login', { password: 1 })).status, 401);
        allow = false; assert.equal((await post('/api/login', { password: 'right' })).status, 429); allow = true;
        const ok = await post('/api/login', { password: 'right' }), set = ok.headers.get('Set-Cookie'); assert.match(set, /HttpOnly; Secure; SameSite=Strict/);
        const Cookie = set.split(';')[0];
        assert.equal((await (await call('/api/state', { headers: { Cookie } })).json()).authed, true);
        const sent = await post('/api/command', { type: 'feed' }, { Cookie }); assert.equal(sent.status, 200);
        const { id } = await sent.json(), now = Math.floor((Date.now() + 8 * 3600e3 - Date.UTC(2000, 0, 1)) / 1000); assert(Math.abs(id - now) <= 1); assert.deepEqual(queue().map(c => [c.id, c.text]), [[id, 'F']]);
        assert.equal((await post('/api/command', { type: 'angle', angle: 999 }, { Cookie })).status, 400);
        assert.equal((await post('/api/command', { type: 'feed' }, { Cookie, Origin: 'https://evil.test' })).status, 403);
        assert.equal((await call('/api/command', { method: 'POST', body: '{"type":"feed"}', headers: { Cookie } })).status, 415);
        for (let i = 0; i < 4; i++) assert.equal((await post('/api/command', { type: 'refresh' }, { Cookie })).status, 200);
        assert.equal((await post('/api/command', { type: 'feed' }, { Cookie })).status, 429);
        // 換密碼後舊的登入失效
        env.CONTROL_PASSWORD = 'new'; assert.equal((await post('/api/command', { type: 'feed' }, { Cookie })).status, 401); env.CONTROL_PASSWORD = 'right';
        const [until, mac] = Cookie.split('=')[1].split('.'); assert.equal((await post('/api/command', { type: 'feed' }, { Cookie: `__Host-session=${Number(until) + 1}.${mac}` })).status, 401);
        // ThingSpeak 故障時仍看得到即時狀態與設定
        broken = true; clearMemo(); const half = await call('/api/state'); assert.equal(half.status, 200); assert.equal((await half.json()).config.exact, true);
        env.LIVE = null; clearMemo(); const bad = await call('/api/state'); assert.equal(bad.status, 502); assert(!(await bad.text()).includes('READ'));
        assert.equal((await call('/api/other')).status, 404); assert.equal((await call('/api/state', { method: 'PUT' })).status, 405);
    } finally { globalThis.fetch = real; }
});
