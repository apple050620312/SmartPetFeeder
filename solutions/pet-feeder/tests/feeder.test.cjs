// 在電腦上模擬 micro:bit、感測器與 Wi-Fi 模組，執行與實機相同的程式碼。
// 執行方式：node --test tests/feeder.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = ['auth.ts', 'config.ts', 'planner.ts', 'clock.ts', 'net.ts', 'main.ts'].map(f =>
    stripTypeScriptTypes(readFileSync(join(__dirname, '../firmware', f), 'utf8'), { mode: 'transform' })).join('\n');
const MIN = 60000;
const two = n => String(n).padStart(2, '0');

// 台灣時間 h:m 對應的 NIST 回應
function nist(h, m, day = 30) {
    const d = new Date(Date.UTC(2026, 11, day, h - 8, m));
    const mjd = Math.floor(d / 86400000) + 40587;
    return `${mjd} ${d.toISOString().slice(2, 10)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:00 00 0 0 1.0 UTC(NIST) *`;
}

function boot({ ssid = '', key = 'KEY', store = {}, tick = 0, module = null, live = '', site = true } = {}) {
    const b = {
        t: tick, level: { P1: 0, P13: 0, P14: 0, P16: 0 }, pull: {}, accel: 1023, store, module,
        site, logs: [], sent: [], uploads: [], live: [], servo: [], opened: 0, screen: '', on: {}, hook: null,
    };
    let frame, receive, line;
    const pause = n => { b.t += n; if (b.hook) b.hook(b); };
    const write = s => {
        b.sent.push(s);
        if (live && s.includes(live)) b.live.push({ t: b.t, params: new URLSearchParams(s.slice(s.indexOf('&') + 1, -1)) });
        else if (s.startsWith('AT+ThingSpeak')) b.uploads.push({ t: b.t, fields: [...s.matchAll(/field\d=(-?\d+)/g)].map(x => +x[1]) });
        // 網站收到後回應編號
        if (live && s.includes(live) && b.site) { line = `200\t@#$@LIVE$=${s.match(/api_key=(\d+)/)[1]}\r`; receive(); }
        for (const l of (b.module && b.module(s, b)) || []) { line = l + '\r'; receive(); }
    };
    const enums = new Proxy({}, { get: (_, k) => k });
    const ctx = vm.createContext({
        Math: Object.assign(Object.create(Math), { idiv: (a, c) => Math.trunc(a / c) }),
        WIFI_SSID: ssid, WIFI_PASSWORD: 'pass', THINGSPEAK_KEY: key,
        CONTROL_SECRET: '0011223344556677', LIVE_URL: live,
        control: { reset: () => { b.resets = (b.resets || 0) + 1; } },
        AnalogPin: enums, DigitalPin: enums, SerialPin: enums, BaudRate: enums, Delimiters: enums, Button: enums,
        IconNames: enums, PinPullMode: enums, TouchButtonEvent: enums, Dimension: enums,
        pins: {
            setAudioPinEnabled: on => { b.audioPin = on; },
            setPull: (p, m) => { b.pull[p] = m; },
            digitalReadPin: p => { assert(p in b.level, p); return b.level[p]; },
            digitalWritePin: (p, v) => { assert.equal(p, 'P0'); assert.equal(v, 0); },
            servoWritePin: (p, a) => { assert.equal(p, 'P0'); assert.equal(b.audioPin, false); b.servo.push(a); if (a === 85) b.opened++; },
        },
        serial: {
            redirect: (tx, rx) => { b.serialPins = [tx, rx]; }, setRxBufferSize() {}, setTxBufferSize: n => { b.tx = n; },
            delimiters: d => d, onDataReceived: (_, f) => { assert(!receive); receive = f; }, readLine: () => line,
            writeLine: s => { assert(s.length + 2 <= b.tx, '指令超過傳送緩衝區'); write(s); },
            writeString: s => { assert(s.endsWith('\r\n')); write(s.trimEnd()); },
        },
        input: {
            runningTime: () => b.t | 0, acceleration: () => b.accel, temperature: () => 24,
            onButtonPressed: (k, f) => { b.on[k] = f; }, onLogoEvent: (_, f) => { b.on.logo = f; },
        },
        basic: {
            pause, forever: f => { frame = f; }, clearScreen: () => { b.screen = ''; },
            showString: s => { b.screen = s; b.said = s; pause(s.length > 1 ? s.length * 600 : 0); },
            showNumber: n => { b.screen = String(n); }, showIcon: i => { b.screen = i; pause(600); },
        },
        music: { playTone: (_, n) => { assert.equal(b.audioPin, false); b.beeps = (b.beeps || 0) + 1; pause(n); } },
        settings: { exists: k => k in b.store, readNumber: k => b.store[k], writeNumber: (k, v) => { b.store[k] = v; }, readString: k => b.store[k], writeString: (k, v) => { b.store[k] = v; } },
    });
    vm.runInContext(source, ctx);
    b.eval = s => vm.runInContext(s, ctx);
    b.reports = ctx.reports = [];
    ctx.log = f => b.logs.push(`${b.eval('Clock.isSet() ? hhmm(Clock.now()) : "--:--"')},${b.eval(`Kind[${f[1]}]`)},${f[0]}`);
    b.receive = s => { line = s + '\r'; receive(); };
    // 送來一則簽章正確的指令
    b.command = text => b.receive(`200\t@#$@LIVE$=0/${text};${b.eval(`Auth.tag(${JSON.stringify(text)}, CONTROL_SECRET)`)}`);
    b.eval('{ const push = Net.push; Net.push = f => { log(f); push(f); }; const back = Net.report; Net.report = f => { reports.push(f); back(f); }; }');
    b.run = ms => { const end = b.t + ms; while (b.t < end) frame(); };
    b.press = k => { b.on[k](); frame(); };
    b.setTime = (h, m) => b.eval(`Clock.setManual(${h * 60 + m}); plan.restart(Clock.now())`);
    b.now = () => b.eval('hhmm(Clock.now())');
    b.count = text => b.logs.filter(l => l.includes(text)).length;
    return b;
}
// 正常的 Wi-Fi 模組，start 是開機當下的台灣時間（分鐘）
const wifi = (start, day = 30) => (s, b) => {
    if (s.startsWith('AT+AP_SET')) return ['@#$@STIP$home=192.168.1.5'];
    if (!s.startsWith('AT+TCP_Client')) return [];
    const m = start + Math.floor(b.t / MIN);
    return ['', nist(Math.floor(m / 60) % 24, m % 60, day + Math.floor(m / 1440))];
};
const online = (start, extra) => boot({ ssid: 'home', module: wifi(start), ...extra });
// 依序送出設定畫面的按鍵
function type(b, keys) {
    const steps = [...keys]; let wait = 0;
    b.hook = () => { if (/^\d+$/.test(b.screen) && ++wait % 2 === 0 && steps.length) b.on[steps.shift()](); };
    b.press('AB'); b.hook = null; assert.equal(steps.length, 0);
}
const KEEP = 'BBB';  // 時、分十位、分個位都不改

test('沒有時間時不會自動餵食，也不接受手動餵食', () => {
    const b = boot(); b.press('A'); b.run(2 * MIN);
    assert.equal(b.opened, 0); assert.equal(b.screen, 'T'); assert.deepEqual(b.servo, [10]); assert.equal(b.sent.length, 0);
});

test('離線時可手動設定時間、餐次與份量，並保存', () => {
    const b = boot();
    type(b, 'AAAAAAAB' + 'AAAAAB' + 'AAAAAAAAB' + KEEP + 'AB' + 'BB' + 'AB' + 'B');  // 07:58、08:00、19:00、3 次
    assert.equal(b.now(), '07:58'); assert.equal(b.store.cfg, '0,3,30,120,10,85,500,450,500,1,0,480,1140');
    b.run(3 * MIN);
    assert.equal(b.count('08:00,Meal,3'), 1); assert.equal(b.opened, 3);
});

test('一天兩餐，每餐只餵一次，結束後閘門關閉', () => {
    const b = boot(); b.setTime(7, 58); b.run(24 * 60 * MIN);
    assert.equal(b.count('08:00,Meal,2'), 1); assert.equal(b.count('18:00,Meal,2'), 1);
    assert.equal(b.opened, 4); assert.equal(b.servo.at(-1), 10);
});

for (const [name, pin, code] of [['食碗', 'P1', 'B'], ['飼料', 'P13', 'F'], ['上蓋', 'P16', 'L']]) {
    test(`${name}異常時不出料並只上傳一次，恢復後補餵`, () => {
        const b = boot(); b.setTime(7, 59); b.level[pin] = 1; b.run(5 * MIN);
        assert.equal(b.opened, 0); assert.equal(b.screen, code); assert.equal(b.count('Blocked'), 1); assert(b.beeps >= 6);
        b.level[pin] = 0; b.run(MIN); assert.equal(b.count('Meal,2'), 1);
    });
}

test('超過寬限時間就放棄該餐，之後不補', () => {
    const b = boot(); b.setTime(7, 59); b.level.P1 = 1; b.run(35 * MIN);
    assert.equal(b.count('Missed'), 1); b.level.P1 = 0; b.run(60 * MIN); assert.equal(b.opened, 0);
});

test('剛餵過時拒絕手動餵食，並跳過接近的排程', () => {
    const b = boot(); b.setTime(7, 0); b.press('A'); assert.equal(b.count('Manual,2'), 1);
    b.press('A'); assert.equal(b.count('Refused'), 1); assert.match(b.said, /^FED \d+m$/);
    b.run(90 * MIN); assert.equal(b.count('Skipped'), 1); assert.equal(b.opened, 2);
});

test('出料中途拿走食碗會暫停，放回後續完', () => {
    const b = boot(); b.setTime(7, 0); let at = 0;
    b.hook = () => { if (b.opened === 1 && !at) { at = b.t; b.level.P1 = 1; } if (at && b.t > at + 5000) b.level.P1 = 0; };
    b.press('A'); assert.equal(b.count('Manual,2'), 1);
});

test('出料中途一直沒有食碗就停止，仍記為已餵', () => {
    const b = boot(); b.setTime(7, 0); b.hook = () => { if (b.opened === 1) b.level.P1 = 1; }; b.press('A');
    assert.equal(b.count('Manual,1'), 1); assert.equal(b.servo.at(-1), 10);
    b.hook = null; b.level.P1 = 0; b.press('A'); assert.equal(b.opened, 1);
});

test('被撞擊或抓扒時暫停，穩定後才餵', () => {
    for (const hit of [b => { b.accel = 2000; }, b => { b.level.P14 = 1; }]) {
        const b = boot(); b.setTime(7, 59); b.run(50000); hit(b); b.run(20000);
        assert.equal(b.opened, 0); assert.equal(b.screen, 'K');
        b.accel = 1023; b.level.P14 = 0; b.run(20000); assert.equal(b.opened, 2);
    }
});

test('觸摸模組沒接或故障時不會永遠卡住', () => {
    const b = boot(); b.level.P14 = 1; b.setTime(7, 59); b.run(3 * MIN); assert.equal(b.opened, 2);
});

test('測試出料不受防重複限制，也不寫入紀錄', () => {
    const b = boot(); b.setTime(7, 0); b.press('logo'); b.press('logo');
    assert.equal(b.count('Test,2'), 2); assert.equal(b.eval('plan.lastFeed'), -1); assert.equal(b.eval('today'), 0);
});

test('連網後自動校時、準時餵食並上傳', () => {
    const b = online(7 * 60 + 58); b.run(6 * MIN);
    assert.deepEqual(b.serialPins, ['P15', 'P8']); assert.equal(b.screen, 'Heart');
    assert.equal(b.count('08:00,Meal,2'), 1); assert(['08:03', '08:04'].includes(b.now()));
    const events = b.uploads.map(u => u.fields).filter(f => f[1] !== 10);
    assert.deepEqual(events[0], [0, 0, 1, 1, 1, 0, 0, 24]);
    assert.deepEqual(events[1], [2, 1, 1, 1, 1, 0, 2, 24]);
});

test('上傳間隔至少 15 秒，每 10 分鐘回報一次狀態', () => {
    const b = online(12 * 60); b.run(3000);
    for (let i = 0; i < 6; i++) b.press('logo');
    b.run(60 * MIN);
    for (let i = 1; i < b.uploads.length; i++) assert(b.uploads[i].t - b.uploads[i - 1].t >= 15000);
    assert.equal(b.uploads.filter(u => u.fields[1] === 8).length, 6);
    assert(b.uploads.filter(u => u.fields[1] === 0).length >= 5);
});

test('連不上 Wi-Fi 時照樣餵食，並持續重試', () => {
    const b = boot({ ssid: 'home' }); b.setTime(7, 58); b.run(6 * MIN);
    assert.equal(b.opened, 2); assert.equal(b.screen, 'SmallHeart');
    assert(b.sent.filter(s => s.startsWith('AT+AP_SET')).length >= 3); assert.equal(b.uploads.length, 0);
    assert(b.eval('Net.push([0,0,0,0,0,0,0,0]); true'));
});

test('網路中途斷線會重連，恢復後補傳', () => {
    const good = wifi(7 * 60); const b = online(7 * 60); b.run(MIN); const before = b.uploads.length;
    b.module = null; b.run(70 * MIN);
    assert.equal(b.count('08:00,Meal,2'), 1); assert.equal(b.screen, 'SmallHeart');
    b.module = good; b.run(10 * MIN);
    assert.equal(b.screen, 'Heart'); assert(b.uploads.length > before);
});

test('先手動設定、後來才連上網，同一餐不會重餵', () => {
    const b = boot({ ssid: 'home' }); b.setTime(7, 59); b.run(5 * MIN); assert.equal(b.opened, 2);
    b.module = (s, x) => wifi(8 * 60 + 5 - Math.floor(x.t / MIN))(s, x);
    b.run(10 * MIN); assert.equal(b.eval('Clock.fromNetwork()'), true);
    assert.equal(b.opened, 2); assert.equal(b.count('Skipped'), 0); assert.equal(b.eval('today'), 2);
});

test('斷電重開後自動取回時間，同一餐不會重餵，累計次數保留', () => {
    const store = {}; let b = online(7 * 60 + 58, { store }); b.run(4 * MIN); assert.equal(b.opened, 2);
    b = online(8 * 60 + 5, { store }); b.run(3 * MIN);
    assert.equal(b.opened, 0); assert.equal(b.eval('today'), 2); assert.equal(b.eval('hhmm(plan.lastFeed)'), '08:00');
});

test('用餐時間剛好停電，寬限內復電會補餵', () => {
    const store = {}; let b = online(7 * 60, { store }); b.run(MIN); b.press('logo'); b.eval('save()');
    b = online(8 * 60 + 10, { store }); b.run(MIN); assert.equal(b.opened, 2);
});

test('沒有真實日期或太舊的紀錄不會造成誤餵', () => {
    for (const meal of [500, 1]) {
        const b = online(8 * 60 + 5, { store: { feed: meal, meal, today: 2, day: 0 } }); b.run(MIN);
        assert.equal(b.opened, 0); assert.equal(b.eval('plan.lastFeed'), -1);
    }
});

test('連網時設定畫面不問現在時間，改餐次可當天展示', () => {
    const b = online(14 * 60); b.run(MIN);
    type(b, 'AAAAAABBAAAAAB' + KEEP + 'B' + 'B');  // 第一餐 08:00 改成 14:05
    assert.match(b.store.cfg, /,845,1080$/); b.run(6 * MIN);
    assert.equal(b.count('14:05,Meal,2'), 1);
});

test('校時後時間突然大幅跳動時不採用，也不會提早餵食', () => {
    const b = online(6 * 60 + 30); b.run(MIN); const good = b.module;
    b.module = wifi(7 * 60 + 30);  // 之後的校時都快一小時
    const asked = () => b.sent.filter(x => x.startsWith('AT+TCP_Client')).length, before = asked();
    b.run(75 * MIN);
    assert(asked() > before); assert.equal(b.opened, 0); assert(['07:45', '07:46'].includes(b.now()));
    b.module = good; b.run(20 * MIN); assert.equal(b.count('08:00,Meal,2'), 1);
});

test('手動時間設錯，連網校正後防重複仍有效', () => {
    const b = boot({ ssid: 'home' }); b.setTime(7, 59); b.run(5 * MIN); assert.equal(b.opened, 2);
    b.module = (s, x) => wifi(13 * 60 - Math.floor(x.t / MIN))(s, x);
    b.run(5 * MIN); assert.equal(b.eval('Clock.fromNetwork()'), true);
    b.press('A'); assert.equal(b.count('Refused'), 1); assert.equal(b.opened, 2);
});

test('時間早於已存紀錄時不覆蓋紀錄', () => {
    const store = {}; let b = online(8 * 60 - 2, { store }); b.run(4 * MIN); const meal = store.meal;
    b = boot({ ssid: 'home', store, module: wifi(8 * 60, 20) }); b.run(MIN);
    assert.equal(store.meal, meal);
});

// 網頁送來一則指令，at 是送出時間（台灣時間的分鐘）。回傳 [結果, 開閘次數]
const T0 = Math.round((Date.UTC(2026, 11, 30) - Date.UTC(2000, 0, 1)) / 1000);
let seq = 0;
function remote(b, body, late = 0) {
    const id = T0 + b.eval('Clock.now() % 1440') * 60 + (++seq % 60) - late;
    b.eval(`lastCommand = Math.min(lastCommand, ${id - 1})`);
    b.command(`${id},${body}`);
    b.run(1000);
    const q = b.reports.filter(x => x[4] === id).at(-1);
    return q && [q[5] % 10, Math.floor(q[5] / 10), q];
}
const linked = (start, extra) => { const b = online(start, { live: 'http://x.test/u', ...extra }); b.run(MIN); return b; };

test('網站沒有回應時，指令結果會補送，ThingSpeak 照常上傳，並重新確認網路', () => {
    const b = linked(12 * 60, { site: false }), [, , f] = remote(b, 'U'), mine = () => b.live.filter(x => x.params.get('field5') === String(f[4]));
    b.run(MIN); assert.equal(mine().length, 3);
    const ups = b.uploads.length, syncs = () => b.sent.filter(s => s.startsWith('AT+TCP_Client')).length, n = syncs();
    for (let i = 0; i < 4; i++) { b.level.P1 = 1 - b.level.P1; b.run(MIN); }
    assert(b.uploads.length >= ups + 4); assert(syncs() > n); assert(syncs() - n <= 6);
    b.site = true; const [, , g] = remote(b, 'U'); b.run(10000); assert.equal(b.live.filter(x => x.params.get('field5') === String(g[4])).length, 1);
});
test('離線時在機器上改的設定，連上後會送到網站', () => {
    const b = boot({ ssid: 'home', live: 'http://x.test/u' }); type(b, 'AAAAAAAB' + 'AAAAAB' + 'AAAAAAAAB' + KEEP + 'AB' + 'BB' + 'AB' + 'B');
    assert.equal(b.live.length, 0); b.module = wifi(8 * 60); b.run(3 * MIN);
    assert(b.live.some(x => x.params.get('field2') === '10' && x.params.get('field1') === '3'));
});
test('完整流程：網頁送指令，餵食器下次連線時帶回、執行並回覆', async () => {
    const { default: worker } = await import('../web/worker.js'), { Live } = await import('../web/live.js');
    const store = new Map(), ctx = { storage: { get: async k => structuredClone(store.get(k)), put: async (k, v) => { store.set(k, structuredClone(v)); } }, getWebSockets: () => [] };
    const live = new Live(ctx), env = { CHANNEL_ID: '1', CONTROL_SECRET: '0011223344556677', CONTROL_PASSWORD: 'pw', SESSION_SECRET: 's', LOGIN_LIMIT: { limit: async () => ({ success: true }) }, LIVE: { idFromName: x => x, get: () => ({ fetch: (u, i) => live.fetch(new Request(u, i)) }) } };
    const realNow = Date.now, realFetch = globalThis.fetch, b = online(12 * 60, { live: 'http://x.test/u', site: false }); let seen = 0;
    Date.now = () => Date.UTC(2026, 11, 30, 4) + b.t; globalThis.fetch = async () => Response.json({ feeds: [] });
    const post = (path, body, Cookie = '') => worker.fetch(new Request(`https://x.test${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Cookie } }), env);
    // 一邊跑餵食器，一邊把它送出的內容交給真正的網站程式
    const run = async ms => { for (const end = b.t + ms; b.t < end;) { b.run(100); for (; seen < b.live.length; seen++) { const r = await worker.fetch(new Request('https://x.test/u', { method: 'POST', body: b.live[seen].params }), env); assert.equal(r.status, 200); b.receive(`200\t${(await r.text()).trimEnd()}`); } } };
    try {
        await run(MIN); const Cookie = (await post('/api/login', { password: 'pw' })).headers.get('Set-Cookie').split(';')[0];
        const state = async () => (await worker.fetch(new Request('https://x.test/api/state'), env)).json(), ask = async (body, ms = 12000) => { const { id } = await (await post('/api/command', body, Cookie)).json(); await run(ms); return (await state()).replies.find(r => r.id === id); };
        assert.equal((await state()).config.exact, true);
        let r = await ask({ type: 'feed' }); assert.deepEqual([r.code, r.done], [0, 2]); assert.equal(b.opened, 2);
        // 同一秒送出兩則也都會執行，而且各只執行一次
        const two = await Promise.all([post('/api/command', { type: 'feed', force: true }, Cookie), post('/api/command', { type: 'test' }, Cookie)]); assert(two.every(x => x.status === 200)); await run(40000); assert.equal(b.opened, 6);
        const { exact, ...config } = (await state()).config; r = await ask({ type: 'config', config: { ...config, open: 95, meals: [500, 1100] } }); assert.equal(r.code, 0);
        const now = (await state()).config; assert.deepEqual([now.exact, now.open, now.meals], [true, 95, [500, 1100]]);
        await ask({ type: 'restart' }, 40000); assert.equal(b.resets, 1);
        // 斷線太久的指令不會在連回後才執行
        await post('/api/command', { type: 'feed', force: true }, Cookie); const n = b.opened, servo = b.servo.length; b.t += 4 * MIN; await run(30000); assert.equal(b.opened, n); assert.equal(b.servo.length, servo);
    } finally { Date.now = realNow; globalThis.fetch = realFetch; }
});
test('遠端餵食：成功、剛餵過會拒絕、確認後可再餵', () => {
    const b = linked(12 * 60);
    assert.deepEqual(remote(b, 'F').slice(0, 2), [0, 2]); assert.equal(b.opened, 2);
    assert.deepEqual(remote(b, 'F').slice(0, 2), [3, 0]); assert.equal(b.opened, 2);
    assert.deepEqual(remote(b, 'F,1').slice(0, 2), [0, 2]); assert.equal(b.eval('today'), 4);
});
test('遠端餵食一樣要通過感測器檢查', () => {
    for (const [pin, code] of [['P16', 4], ['P1', 5], ['P13', 7]]) {
        const b = linked(12 * 60); b.level[pin] = 1;
        assert.deepEqual(remote(b, 'F,1').slice(0, 2), [code, 0]); assert.equal(b.opened, 0);
    }
    const b = linked(12 * 60); b.hook = () => { if (b.opened === 1) b.level.P1 = 1; };
    assert.deepEqual(remote(b, 'F').slice(0, 2), [5, 1]); assert.equal(b.servo.at(-1), 10);
});
test('遠端設定立即生效、保存，並回報相同的檢查碼', () => {
    const store = {}, b = linked(12 * 60, { store }), cfg = '0,3,10,60,20,90,400,300,800,0,35,725,1200,1300';
    const [code, , f] = remote(b, `S,${cfg}`); assert.equal(code, 0); assert.equal(store.cfg, cfg);
    let h = 7; for (const c of cfg) h = (h * 31 + c.charCodeAt(0)) % 65521;
    assert.deepEqual([f[0], f[2], f[3], f[7]], [3, 7251200, 13009999, h]);
    b.beeps = 0; b.run(6 * MIN); assert.equal(b.count('12:05,Meal,3'), 1); assert.equal(b.beeps, 0); assert.equal(b.servo.at(-1), 20);
    const again = linked(13 * 60, { store }); assert.equal(again.eval('Config.text()'), cfg);
});
test('不合理的設定整組拒絕，原設定不變', () => {
    const b = linked(12 * 60), before = b.eval('Config.text()');
    for (const bad of ['', '0,2', '0,0,30,120,10,85,500,450,500,1,0,480', '0,2,30,120,10,15,500,450,500,1,0,480', '0,2,30,120,10,200,500,450,500,1,0,480',
        '0,2,30,120,10,85,500,450,500,1,0', '0,2,30,120,10,85,500,450,500,1,0,1440', '0,2,30,120,10,85,500,450,500,1,0,480,480', '0,2,30,120,10,85,500,450,500,1,0,1,2,3,4,5', '0,x,30,120,10,85,500,450,500,1,0,480'])
        assert.equal(remote(b, `S,${bad}`)[0], 2, bad);
    assert.equal(b.eval('Config.text()'), before);
});
test('暫停期間不自動餵食，恢復後不補餵，手動仍可用', () => {
    const b = linked(7 * 60 + 50), cfg = p => `S,${p},2,30,120,10,85,500,450,500,1,0,480,1080`;
    remote(b, cfg(1)); b.run(20 * MIN); assert.equal(b.opened, 0);
    remote(b, cfg(0)); b.run(10 * MIN); assert.equal(b.opened, 0); assert.equal(remote(b, 'F')[1], 2);
});
test('網頁暫停後斷網，仍可在機器上恢復，也可在機器上暫停', () => {
    const b = linked(7 * 60 + 50); remote(b, 'S,1,2,30,120,10,85,500,450,500,1,0,480,1080'); b.run(1000); assert.equal(b.screen, 'P');
    b.module = null; type(b, KEEP + KEEP + 'B' + 'AB'); b.run(20 * MIN);
    assert.equal(b.count('08:00,Meal,2'), 1); assert.match(b.store.cfg, /^0,/);
    type(b, KEEP + KEEP + 'B' + 'AB'); b.run(12 * 60 * MIN); assert.equal(b.opened, 2); assert.match(b.store.cfg, /^1,/); assert.equal(b.screen, 'P');
});
test('完全沒有網路時，按 A 會提示設定，設好後可以手動餵食', () => {
    const b = boot(), seen = []; b.hook = () => seen.push(b.screen); b.press('A'); b.hook = null; assert(seen.includes('A+B')); b.run(1000); assert.equal(b.screen, 'T');
    type(b, 'AAAAAAAAAB' + 'BB' + KEEP + KEEP + 'B' + 'B'); b.press('A'); assert.equal(b.opened, 2); assert.equal(b.now(), '09:00');
});
test('過期、重複與未知的指令不執行', () => {
    const b = linked(12 * 60);
    assert.equal(remote(b, 'F', 600)[0], 1); assert.equal(b.opened, 0); assert.equal(remote(b, 'X')[0], 2);
    const [, , f] = remote(b, 'F'); b.command(`${f[4]},F,1`); b.run(1000); assert.equal(b.opened, 2);
    for (const junk of ['', 'abc,F', '5']) { b.command(junk); b.run(500); }
    assert.equal(b.opened, 2);
});
test('簽章不正確的指令一律不理會', () => {
    const b = linked(12 * 60), id = T0 + 12 * 3600 + 120, good = `${id},F`, sign = t => b.eval(`Auth.tag('${t}', CONTROL_SECRET)`), n = b.reports.length;
    for (const line of ['', '=', good, `${good};`, `${good};0.0`, `${id},F,1;${sign(good)}`, `${good};${sign(good)}0`, `${good};${b.eval(`Auth.tag('${good}', '0011223344556678')`)}`]) { b.receive(`200\t@#$@LIVE$=0/${line}`); b.run(500); }
    assert.equal(b.opened, 0); assert.equal(b.reports.length, n);
    b.receive('@#$@LIVE$='); b.receive('403\t0'); b.receive(`200\t@#$@LIVE$=0/${good};${sign(good)}`); b.run(500); assert.equal(b.opened, 2);
});
test('上蓋、食碗或飼料改變時很快上傳，晃動或離線時不會洗版', () => {
    const b = linked(12 * 60); b.run(MIN); let n = b.count('Status'), t = b.t;
    b.level.P1 = 1; b.run(4000); assert.equal(b.count('Status'), n + 1);
    b.run(30000); const up = b.uploads.at(-1); assert.equal(up.fields[3], 0); assert(up.t - t < 30000);
    b.run(5 * MIN); assert.equal(b.count('Status'), n + 1);
    b.level.P1 = 0; b.run(4000); assert.equal(b.count('Status'), n + 2);
    // 每秒開關一次，連續 3 分鐘
    for (let i = 0; i < 180; i++) { b.level.P16 = i % 2; b.run(1000); } b.level.P16 = 0; b.run(4000); assert(b.count('Status') <= n + 3);
    // 每 5 秒改變一次，也不會比 20 秒更密
    n = b.count('Status'); for (let i = 0; i < 24; i++) { b.level.P16 = i % 2; b.run(5000); } assert(b.count('Status') - n <= 6);
    const off = boot(); off.setTime(12, 0); off.level.P1 = 1; off.run(MIN); assert.equal(off.count('Status'), 0);
});
test('自有通道：狀態一變就直接送到網站，後端驗證得過，ThingSpeak 照常上傳', async () => {
    const { verify } = await import('../web/live.js'), secret = '0011223344556677', at = t => Date.UTC(2026, 11, 30, 4) + t;
    const b = linked(12 * 60); b.run(MIN);
    let n = b.live.length, t = b.t; b.level.P1 = 1; b.run(3000);
    const hit = b.live.slice(n).find(x => x.params.get('field4') === '0'); assert(hit); assert(hit.t - t <= 2500, `${hit.t - t}`);
    n = b.live.length; t = b.t; const [code, , f] = remote(b, 'T'); assert.equal(code, 5); b.run(5000);
    const answer = b.live.slice(n).find(x => x.params.get('field5') === String(f[4])); assert(answer); assert(answer.t - t < 6000);
    n = b.live.length; const ups = b.uploads.length; b.run(5 * MIN); assert(b.live.length - n >= 50 && b.live.length - n <= 65, `${b.live.length - n}`); assert(b.uploads.length >= ups);
    let last = 0;
    for (const x of b.live) { const e = verify(x.params, secret, at(x.t)); assert(e, x.params.toString()); assert(e.seq > last); last = e.seq; }
    const all = [...b.live, ...b.uploads].map(x => x.t).sort((p, q) => p - q); assert(all.every((v, i) => !i || v - all[i - 1] >= 200)); assert(b.uploads.every(u => b.live.every(x => x.t <= u.t || x.t - u.t >= 1500)));
    assert(b.uploads.every(u => u.fields[1] !== 10));  // 設定與指令結果不存進 ThingSpeak
    // 改過內容、金鑰不同或太舊的資料都不接受
    const p = new URLSearchParams(b.live.at(-1).params), now = at(b.live.at(-1).t); assert.equal(verify(p, secret, now + 3600e3), null); assert.equal(verify(p, '0011223344556678', now), null);
    p.set('field3', '7'); assert.equal(verify(p, secret, now), null); assert.equal(verify(new URLSearchParams(), secret, now), null);
    assert.equal(online(12 * 60).live.length, 0);
});
test('重新開機後不會重做同一則指令', () => {
    const store = {}, b = linked(12 * 60, { store }), [, , f] = remote(b, 'F,1'); assert.equal(b.opened, 2);
    const again = linked(12 * 60, { store }); again.command(`${f[4]},F,1`); again.run(1000);
    assert.equal(again.opened, 0);
    // 過期而沒執行的指令，之後時間被改回去也不會執行
    const late = linked(12 * 60 + 30), id = T0 + 12 * 3600 + 300; late.command(`${id},F,1`); late.run(1000);
    late.eval('Clock.setNetwork(' + (id + 5) + ')'); late.command(`${id},F,1`); late.run(1000); assert.equal(late.opened, 0);
});
test('試轉角度後回到關閉位置，更新狀態與重新啟動', () => {
    const b = linked(12 * 60);
    assert.equal(remote(b, 'A,60')[0], 0); assert.deepEqual(b.servo.slice(-2), [60, 10]);
    assert.equal(remote(b, 'A,181')[0], 2); assert.equal(remote(b, 'A')[0], 2);
    const n = b.count('Status'); remote(b, 'U'); assert.equal(b.count('Status'), n + 1);
    remote(b, 'R'); assert.equal(b.resets, 1);
});
test('指令的回覆優先送出，不用等 ThingSpeak 排隊', () => {
    const b = linked(12 * 60); for (let i = 0; i < 4; i++) b.press('logo');
    const t = b.t, [, , f] = remote(b, 'U'); b.run(MIN);
    const hit = b.live.find(x => x.params.get('field5') === String(f[4])); assert(hit); assert(hit.t - t < 5000, `${hit.t - t}`);
});

test('校時結果晚到、跨日與錯誤資料', () => {
    const b = boot(), parse = s => b.eval(`Net.parseTime(${JSON.stringify(s)})`);
    const want = (Date.UTC(2026, 11, 31, 7, 5) - Date.UTC(2000, 0, 1)) / 1000;
    assert.equal(parse('61404 26-12-30 23:05:00 00 0 0 1.0 UTC(NIST) *'), want);
    for (const s of ['', 'hello', '61404 26-12-30 23:05:00 00 0 4 1.0 UTC(NIST) *', 'xx 26-12-30 aa:bb:cc 00 0 0 1.0 UTC(NIST) *'])
        assert.equal(parse(s), -1);
});

test('計時器溢位後時間仍正確', () => {
    const b = boot({ tick: 2 ** 31 - 5 * MIN }); b.setTime(7, 50); b.run(20 * MIN + 1000);
    assert.equal(b.opened, 2); assert.equal(b.now(), '08:10');
});

test('訊號線脫落時視為異常', () => {
    const { P1, P13, P16 } = boot().pull; assert.deepEqual([P1, P13, P16], ['PullUp', 'PullUp', 'PullUp']);
});
