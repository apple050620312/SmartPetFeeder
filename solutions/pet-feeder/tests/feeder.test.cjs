// 在電腦上模擬 micro:bit，執行與實機相同的程式碼。執行方式：node --test tests/feeder.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = ['planner.ts', 'clock.ts', 'main.ts'].map(f =>
    stripTypeScriptTypes(readFileSync(join(__dirname, '../firmware', f), 'utf8'), { mode: 'transform' }));
const bcd = n => Math.floor(n / 10) * 16 + n % 10;

function boot({ rtc = null, store = {}, tick = 0 } = {}) {
    const b = {
        t: tick, level: { P1: 0, P2: 0, P8: 0, P16: 0 }, pull: {}, accel: 1023, rtc, store,
        logs: [], servo: [], opened: 0, screen: '', on: {}, hook: null,
    };
    let frame, reg = 0;
    const pause = n => { b.t += n; if (b.hook) b.hook(b); };
    const wrap = n => n | 0;
    const mem = () => {
        const m = Buffer.alloc(19), r = b.rtc;
        m[0] = bcd(r.s); m[1] = bcd(r.min); m[2] = bcd(r.h); m[3] = 1; m[4] = bcd(r.d); m[5] = bcd(r.mon); m[6] = bcd(r.y);
        m[15] = r.osf ? 0x80 : 0; return m;
    };
    const wrapBuf = buf => ({ buf, length: buf.length, setNumber: (_, i, v) => { buf[i] = v; }, getNumber: (_, i) => buf[i] });
    const enums = new Proxy({}, { get: (_, k) => k });
    const ctx = vm.createContext({
        Math: Object.assign(Object.create(Math), { idiv: (a, c) => Math.trunc(a / c), abs: Math.abs }),
        AnalogPin: enums, DigitalPin: enums, Button: enums, IconNames: enums, PinPullMode: enums,
        TouchButtonEvent: enums, Dimension: enums, NumberFormat: enums,
        pins: {
            setAudioPinEnabled: on => { b.audioPin = on; },
            setPull: (p, m) => { b.pull[p] = m; },
            digitalReadPin: p => b.level[p],
            digitalWritePin: (p, v) => { assert.equal(p, 'P0'); assert.equal(v, 0); },
            servoWritePin: (p, a) => { assert.equal(p, 'P0'); assert.equal(b.audioPin, false); b.servo.push(a); if (a === 85) b.opened++; },
            createBuffer: n => wrapBuf(Buffer.alloc(n)),
            i2cWriteBuffer: (addr, w) => {
                assert.equal(addr, 0x68);
                if (!b.rtc) return -1010;
                reg = w.buf[0];
                const un = v => (v >> 4) * 10 + (v & 15), d = w.buf.subarray(1);
                if (d.length && reg === 0) Object.assign(b.rtc, { s: un(d[0]), min: un(d[1]), h: un(d[2]) });
                if (d.length && reg === 3) Object.assign(b.rtc, { d: un(d[1]), mon: un(d[2]), y: un(d[3]) });
                if (d.length && reg === 15) b.rtc.osf = false;
                return 0;
            },
            i2cReadBuffer: (_, n) => wrapBuf(mem().subarray(reg, reg + n)),
        },
        input: {
            runningTime: () => wrap(b.t), acceleration: () => b.accel,
            onButtonPressed: (k, f) => { b.on[k] = f; }, onLogoEvent: (_, f) => { b.on.logo = f; },
        },
        basic: {
            pause, forever: f => { frame = f; }, clearScreen: () => { b.screen = ''; },
            showString: s => { b.screen = s; b.said = s; pause(s.length > 1 ? s.length * 600 : 0); },
            showNumber: n => { b.screen = String(n); }, showIcon: i => { b.screen = i; pause(600); },
        },
        music: { playTone: (_, n) => { assert.equal(b.audioPin, false); b.beeps = (b.beeps || 0) + 1; pause(n); } },
        serial: { writeLine: s => b.logs.push(s) },
        settings: {
            exists: k => k in b.store, readNumber: k => b.store[k], writeNumber: (k, v) => { b.store[k] = v; },
        },
    });
    vm.runInContext(source.join('\n'), ctx);
    b.eval = s => vm.runInContext(s, ctx);
    b.run = ms => { const end = b.t + ms; while (b.t < end) frame(); };
    b.press = k => { b.on[k](); frame(); };
    b.setTime = (h, m) => { b.eval(`Clock.set(${h}, ${m}); plan.restart(Clock.now())`); };
    b.count = text => b.logs.filter(l => l.includes(text)).length;
    return b;
}
const MIN = 60000;
const clock = (h, min, d = 30) => ({ y: 26, mon: 12, d, h, min, s: 0, osf: false });

test('沒有設定時間時不會自動餵食，也不接受手動餵食', () => {
    const b = boot();
    b.press('A'); b.run(2 * MIN);
    assert.equal(b.opened, 0); assert.equal(b.screen, 'T');
    assert.deepEqual(b.servo, [10]);
});

test('用按鈕設定時間與份量', () => {
    const b = boot();
    const steps = [...'AAAAAAAB', ...'AAAAAB', ...'AAAAAAAAAB', ...'AB'];  // 07:59，份量 3
    let wait = 0;
    b.hook = () => { if (b.screen !== '' && /^\d+$/.test(b.screen) && ++wait % 2 === 0 && steps.length) b.on[steps.shift()](); };
    b.press('AB');
    assert.equal(b.eval('hhmm(Clock.now())'), '07:59'); assert.equal(b.eval('pulses'), 3); assert.equal(b.store.pulses, 3);
    b.hook = null; b.run(2 * MIN);
    assert.equal(b.opened, 3); assert.equal(b.count('08:00,meal,3/3'), 1);
});

test('一天兩餐，每餐只餵一次，結束後閘門關閉', () => {
    const b = boot(); b.setTime(7, 58); b.run(24 * 60 * MIN);
    assert.equal(b.count('meal,2/2'), 2); assert.equal(b.opened, 4); assert.equal(b.servo.at(-1), 10);
    assert.equal(b.count('08:00,meal'), 1); assert.equal(b.count('18:00,meal'), 1);
});

for (const [name, pin, code] of [['食碗', 'P1', 'B'], ['飼料', 'P2', 'F'], ['上蓋', 'P16', 'L']]) {
    test(`${name}異常時不出料，恢復後補餵`, () => {
        const b = boot(); b.setTime(7, 59); b.level[pin] = 1; b.run(5 * MIN);
        assert.equal(b.opened, 0); assert.equal(b.screen, code); assert(b.count(`meal,blocked ${code}`) >= 3); assert(b.beeps > 0);
        b.level[pin] = 0; b.run(MIN);
        assert.equal(b.count('meal,2/2'), 1);
    });
}

test('超過寬限時間就放棄該餐，之後不補', () => {
    const b = boot(); b.setTime(7, 59); b.level.P1 = 1; b.run(35 * MIN);
    assert.equal(b.count('meal,missed'), 1);
    b.level.P1 = 0; b.run(60 * MIN); assert.equal(b.opened, 0);
});

test('剛餵過時拒絕手動餵食，並跳過接近的排程', () => {
    const b = boot(); b.setTime(7, 0); b.press('A');
    assert.equal(b.count('manual,2/2'), 1);
    b.press('A'); assert.equal(b.count('manual,refused'), 1); assert.match(b.said, /^FED \d+m$/);
    b.run(90 * MIN);
    assert.equal(b.count('meal,skipped'), 1); assert.equal(b.opened, 2);
});

test('出料中途拿走食碗會暫停，放回後續完', () => {
    const b = boot(); b.setTime(7, 0); let at = 0;
    b.hook = () => { if (b.opened === 1 && !at) { at = b.t; b.level.P1 = 1; } if (at && b.t > at + 5000) b.level.P1 = 0; };
    b.press('A');
    assert.equal(b.count('manual,2/2'), 1);
});

test('出料中途一直沒有食碗就停止，仍記為已餵', () => {
    const b = boot(); b.setTime(7, 0);
    b.hook = () => { if (b.opened === 1) b.level.P1 = 1; };
    b.press('A');
    assert.equal(b.count('manual,1/2'), 1); assert.equal(b.servo.at(-1), 10);
    b.hook = null; b.level.P1 = 0; b.press('A'); assert.equal(b.opened, 1);
});

test('機身受撞擊或被觸摸時暫停，穩定後才餵', () => {
    for (const hit of [b => { b.accel = 2000; }, b => { b.level.P8 = 1; }]) {
        const b = boot(); b.setTime(7, 59); b.run(30000); hit(b); b.run(MIN);
        assert.equal(b.opened, 0); assert.equal(b.screen, 'K');
        b.accel = 1023; b.level.P8 = 0; b.run(20000); assert.equal(b.opened, 2);
    }
});

test('測試出料不受防重複限制，也不寫入紀錄', () => {
    const b = boot(); b.setTime(7, 0); b.press('logo'); b.press('logo');
    assert.equal(b.count('test,2/2'), 2); assert.equal(b.eval('plan.lastFeed'), -1);
});

test('DS3231：斷電重開後保留時間，同一餐不會重餵', () => {
    const store = {};
    let b = boot({ rtc: clock(7, 59), store });
    assert.equal(b.count('boot,DS3231'), 1); assert.equal(b.eval('Clock.isSet()'), true);
    b.rtc.h = 8; b.rtc.min = 0; b.run(15000); assert.equal(b.opened, 2);
    b = boot({ rtc: clock(8, 5), store }); b.run(9000); assert.equal(b.opened, 0);
});

test('DS3231：用餐時間剛好停電，寬限內復電會補餵', () => {
    const store = {};
    let b = boot({ rtc: clock(7, 0), store }); b.eval('save()');
    b = boot({ rtc: clock(8, 10), store }); b.run(9000); assert.equal(b.opened, 2);
});

test('DS3231：電池沒電時要求重設，設定後寫回模組', () => {
    const b = boot({ rtc: { ...clock(0, 0, 1), osf: true } });
    b.run(1000); assert.equal(b.screen, 'T');
    b.setTime(21, 47);
    assert.deepEqual([b.rtc.h, b.rtc.min, b.rtc.osf, b.rtc.y], [21, 47, false, 26]);
    assert.equal(b.eval('hhmm(Clock.now())'), '21:47');
});

test('DS3231：使用中脫落時繼續由 micro:bit 計時', () => {
    const b = boot({ rtc: clock(7, 58) }); b.rtc = null; b.run(3 * MIN);
    assert.equal(b.opened, 2);
});

test('計時器溢位後時間仍正確', () => {
    const b = boot({ tick: 2 ** 31 - 5 * MIN }); b.setTime(7, 50); b.run(20 * MIN + 1000);
    assert.equal(b.opened, 2);
    assert.equal(b.eval('hhmm(Clock.now())'), '08:10');
});

test('日期換算正確', () => {
    const b = boot();
    for (const [y, m, d] of [[0, 1, 1], [0, 3, 1], [24, 2, 29], [26, 12, 30], [27, 1, 1], [28, 3, 1]]) {
        const want = (Date.UTC(2000 + y, m - 1, d) - Date.UTC(2000, 0, 1)) / 86400000;
        assert.equal(b.eval(`Clock.days(${y}, ${m}, ${d})`), want);
    }
});

test('斷線時：三個必要條件視為異常，觸摸視為沒碰到', () => {
    assert.deepEqual(boot().pull, { P1: 'PullUp', P2: 'PullUp', P8: 'PullDown', P16: 'PullUp' });
});
