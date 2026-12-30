// 模擬 KSB039 的 Wi-Fi 模組。執行方式：node --test tests/wifi.test.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = ['wifi.ts', 'main.ts'].map(f =>
    stripTypeScriptTypes(readFileSync(join(__dirname, '../wifi-test', f), 'utf8'), { mode: 'transform' })).join('\n');
const NIST = ['', '61404 26-12-30 02:47:42 00 0 0 514.8 UTC(NIST) * '];

function run(reply, { ssid = 'home', key = 'KEY' } = {}) {
    const r = { sent: [], shown: [], on: {} };
    let receive, line;
    const enums = new Proxy({}, { get: (_, k) => k });
    const ctx = vm.createContext({
        Math: Object.assign(Object.create(Math), { idiv: (a, b) => Math.trunc(a / b) }),
        WIFI_SSID: ssid, WIFI_PASSWORD: 'pass', THINGSPEAK_KEY: key,
        DigitalPin: enums, SerialPin: enums, BaudRate: enums, PinPullMode: enums, Delimiters: enums, IconNames: enums, Button: enums,
        pins: { setPull() {} },
        serial: {
            redirect: (tx, rx) => { r.pins = [tx, rx]; }, setRxBufferSize() {}, setTxBufferSize() {}, delimiters: d => d,
            onDataReceived: (_, f) => { receive = f; }, readLine: () => line,
            writeString(s) { this.writeLine(s.trimEnd()); },
            writeLine: s => { r.sent.push(s); for (const l of reply(s, r.sent) || []) { line = l + '\r'; receive(); } },
        },
        basic: { pause() {}, showString: s => r.shown.push(s), showIcon: s => r.shown.push(s) },
        input: { temperature: () => 24, lightLevel: () => 90, onButtonPressed: (b, f) => { r.on[b] = f; } },
    });
    vm.runInContext(source, ctx);
    r.eval = s => vm.runInContext(s, ctx);
    return r;
}
const good = s => s.startsWith('AT+AP_SET') ? ['@#$@Version$=7', '@#$@STIP$home=192.168.1.5'] : s.startsWith('AT+TCP_Client') ? NIST : [];

test('連線、校時、上傳都成功', () => {
    const r = run(good);
    assert.deepEqual(r.pins, ['P15', 'P8']);
    assert(r.sent.includes('AT+AP_SET?ssid=home&pwd=pass&AP=0='));
    assert.deepEqual(r.shown, ['1', '2', '10:47', '3', 'Yes']);
    assert.equal(r.sent.at(-1), 'AT+ThingSpeak?host=http://api.thingspeak.com/update&api_key=KEY'
        + '&field1=647&field2=24&field3=90&field4=0&field5=0&field6=0&field7=0&field8=0=');
});
test('各種失敗顯示對應代號', () => {
    assert.equal(run(good, { ssid: '' }).shown.at(-1), 'E0');
    assert.equal(run(() => []).shown.at(-1), 'E1');
    assert.equal(run(s => s.startsWith('AT+Restart') ? ['ready'] : []).shown.at(-1), 'E2');
    assert.equal(run(s => s.startsWith('AT+AP_SET') ? good(s) : []).shown.at(-1), 'E3');
    assert.equal(run(good, { key: '' }).shown.at(-1), 'E4');
});
test('第一個時間伺服器失敗時改用另一個', () => {
    const r = run(s => s.includes('host=time.nist.gov') ? [] : good(s));
    assert.equal(r.shown.at(-1), 'Yes');
});
test('台灣時間跨日正確，錯誤或不可靠的資料會拒絕', () => {
    const r = run(good), parse = s => r.eval(`Wifi.parseTime(${JSON.stringify(s)})`);
    const days = Date.UTC(2026, 11, 31) / 86400000 - Date.UTC(2000, 0, 1) / 86400000;
    assert.equal(parse('61404 26-12-30 23:05:00 00 0 0 1.0 UTC(NIST) *'), days * 1440 + 7 * 60 + 5);
    for (const s of ['', 'hello', '61404 26-12-30 23:05:00 00 0 4 1.0 UTC(NIST) *', 'xx 26-12-30 aa:bb:cc 00 0 0 1.0 UTC(NIST) *'])
        assert.equal(parse(s), -1);
});
test('按 B 顯示原始文字，按 A 可重測', () => {
    const r = run(() => []); r.on.B(); assert.equal(r.shown.at(-1), 'NONE');
    const n = r.sent.length; r.on.A(); assert(r.sent.length > n);
});
