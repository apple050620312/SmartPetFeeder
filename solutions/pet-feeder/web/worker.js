// 儀表板後端：讀取 ThingSpeak、驗證密碼、把網頁指令寫進控制 Channel。
// 餵食器用 MQTT 訂閱控制 Channel，收到後執行並回報。所有 Key 都是 Worker secret。
import { seal } from './auth.js';
import { Live, verify } from './live.js';
import { FIELDS, fromText, invalid, readReport, resolveConfig, toText } from './public/config.js';

export { Live };

const API = 'https://api.thingspeak.com';
const PAGES = ['/settings', '/history', '/thingspeak'];
const SESSION_DAYS = 30;
const EPOCH = Date.UTC(2000, 0, 1) - 8 * 3600000;  // 指令編號：2000-01-01 起算的台灣時間秒數
const encoder = new TextEncoder();
const number = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function toEvents(feeds) {
    return feeds.map(f => ({
        id: f.entry_id, at: f.created_at,
        portions: number(f.field1), event: number(f.field2), lid: number(f.field3), bowl: number(f.field4),
        food: number(f.field5), knocks: number(f.field6), today: number(f.field7), temperature: number(f.field8),
    })).filter(e => e.event !== null);
}

const reply = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });

async function feeds(channel, key, query) {
    const r = await fetch(`${API}/channels/${channel}/feeds.json?${query}&api_key=${key}`, { signal: AbortSignal.timeout(10000) });
    const data = r.ok ? await r.json() : null;
    if (!Array.isArray(data?.feeds)) throw new Error(`ThingSpeak 回應異常 ${r.status}`);
    return data.feeds;
}

// 7 天份的查詢會晚 30 秒以上才出現新紀錄，所以另外查最近幾筆，再依編號合併
export function mergeFeeds(history, recent) {
    return [...new Map([...history, ...recent].map(f => [f.entry_id, f])).values()].sort((a, b) => a.entry_id - b.entry_id);
}

// 同一個執行個體內共用結果，很多人同時看也不會一直打 ThingSpeak。
// busyUntil 之前已經有人在查，其他人先拿上一份。用時間而不是旗標，查詢中斷時會自動解除
const BUSY_MS = 10000, RETRY_MS = 3000;
let memo = { at: 0, value: null }, busyUntil = 0, retryAt = 0;
export const clearMemo = () => { memo = { at: 0, value: null }; busyUntil = 0; retryAt = 0; };
async function readState(env, maxAge) {
    const at = Date.now();
    if (memo.value && (at - memo.at < maxAge || at < busyUntil)) return memo.value;
    if (at < retryAt) throw new Error('剛才查詢失敗，稍後再試');
    busyUntil = at + BUSY_MS;
    try {
        const value = await loadState(env, at);
        if (at >= memo.at) memo = { at, value };
        return value;
    } catch (e) {
        retryAt = Date.now() + RETRY_MS;
        throw e;
    } finally { busyUntil = 0; }
}

async function loadState(env, at) {
    const [history, recent, control] = await Promise.all([
        feeds(env.CHANNEL_ID, env.THINGSPEAK_KEY, 'days=7&results=8000'),
        feeds(env.CHANNEL_ID, env.THINGSPEAK_KEY, 'results=30'),
        feeds(env.CONTROL_CHANNEL_ID, env.CONTROL_READ_KEY, 'results=100'),
    ]);
    // 很久沒開機時，最近幾筆可能早於 7 天，不列入
    const week = at - 7 * 86400000;
    const all = toEvents(mergeFeeds(history, recent.filter(f => Date.parse(f.created_at) >= week)));
    const reports = all.filter(e => e.event === 10).map(readReport);
    const sent = control.map(f => String(f.field1 ?? '').match(/^\d+,S,([\d,]+)/)?.[1]).filter(Boolean).reverse();
    return { events: all.filter(e => e.event !== 10), seen: all.filter(e => e.event !== 9).at(-1)?.at ?? null,
        cloud: { channel: env.CHANNEL_ID, count: all.length, last: all.length ? { id: all.at(-1).id, at: all.at(-1).at } : null },
        report: reports.at(-1) ?? null, sent, replies: reports.filter(r => r.id > 0).slice(-20).map(({ id, code, done }) => ({ id, code, done })) };
}

// 快速通道的資料。沒有設定或暫時故障時回傳 null，只用 ThingSpeak 也能運作
const live = (env, path, init) => env.LIVE.get(env.LIVE.idFromName('feeder')).fetch(`https://live${path}`, init);
async function readLive(env) {
    try { return env.LIVE ? await (await live(env, '/')).json() : null; } catch (e) { console.error(e.message); return null; }
}

// ThingSpeak 會排隊，晚到的可能是較舊的內容，所以時間相近時以快速通道為準
const LIVE_LEAD = 5 * 60000;
export function combine({ events, seen, cloud, report, sent, replies }, quick) {
    const fast = quick?.report ? readReport(quick.report) : null;
    const latest = fast && (!report || fast.ms >= report.ms - LIVE_LEAD) ? fast : report;
    const known = new Map([...replies, ...(quick?.replies ?? [])].map(r => [r.id, r]));
    return { events, seen, cloud, live: quick?.status ?? null, config: resolveConfig(latest, [...(quick?.sent ?? []), ...sent]), replies: [...known.values()].slice(-20) };
}

const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
async function sign(env, text) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(`${env.SESSION_SECRET}:${env.CONTROL_PASSWORD}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}
function same(a, b) {
    let diff = a.length ^ b.length;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
    return diff === 0;
}
async function signedIn(request, env) {
    const m = (request.headers.get('Cookie') ?? '').match(/(?:^|;\s*)__Host-session=(\d+)\.([0-9a-f]{64})/);
    return Boolean(m) && Number(m[1]) > Date.now() && same(m[2], await sign(env, `session ${m[1]}`));
}
const cookie = (value, age) => ({ 'Set-Cookie': `__Host-session=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict` });

// 把網頁送來的內容轉成餵食器的指令，不合理時丟出錯誤說明
export function toCommand(body) {
    switch (body?.type) {
        case 'feed': return body.force === true ? 'F,1' : 'F';
        case 'test': return 'T';
        case 'refresh': return 'U';
        case 'restart': return 'R';
        case 'angle':
            if (!Number.isInteger(body.angle) || body.angle < 0 || body.angle > 180) throw new RangeError('角度要在 0 到 180 之間');
            return `A,${body.angle}`;
        case 'config': {
            const c = Object.fromEntries([...FIELDS.map(f => f.key), 'meals'].map(k => [k, body.config?.[k]]));
            const problem = invalid(c);
            if (problem) throw new RangeError(problem);
            return `S,${toText({ ...c, meals: [...c.meals].sort((a, b) => a - b) })}`;
        }
        default: throw new RangeError('不認得的指令');
    }
}

async function post(request, env, path) {
    // 只接受同網站送出的 JSON，其他網站無法代替使用者下指令
    const origin = request.headers.get('Origin');
    if (origin && origin !== new URL(request.url).origin) return reply({ error: '來源不正確' }, 403);
    if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) return reply({ error: '格式不正確' }, 415);
    const text = await request.text();
    let body = null;
    if (text.length < 2000) try { body = JSON.parse(text); } catch { /* 下面回報錯誤 */ }
    if (!body || typeof body !== 'object') return reply({ error: '格式不正確' }, 400);

    if (path === '/api/login') {
        const { success } = await env.LOGIN_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' });
        if (!success) return reply({ error: '試太多次了，請等一分鐘' }, 429);
        // 比對簽章而不是原文，長度和內容都不會影響比對時間
        if (typeof body.password !== 'string' || !same(await sign(env, `password ${body.password}`), await sign(env, `password ${env.CONTROL_PASSWORD}`))) return reply({ error: '密碼不正確' }, 401);
        const until = Date.now() + SESSION_DAYS * 86400000;
        return reply({ ok: true }, 200, cookie(`${until}.${await sign(env, `session ${until}`)}`, SESSION_DAYS * 86400));
    }
    if (path === '/api/logout') return reply({ ok: true }, 200, cookie('', 0));
    if (path === '/api/command') {
        if (!await signedIn(request, env)) return reply({ error: '請先登入' }, 401);
        let command;
        try { command = toCommand(body); } catch (e) { return reply({ error: e.message }, 400); }
        const id = Math.floor((Date.now() - EPOCH) / 1000);
        const r = await fetch(`${API}/update`, { method: 'POST', body: new URLSearchParams({ api_key: env.CONTROL_WRITE_KEY, field1: seal(`${id},${command}`, env.CONTROL_SECRET) }), signal: AbortSignal.timeout(10000) });
        const entry = r.ok ? (await r.text()).trim() : '';
        if (entry === '0') return reply({ error: '指令間隔要 15 秒，請稍等再按一次' }, 429);
        if (!/^\d+$/.test(entry)) throw new Error(`寫入指令失敗 ${r.status}`);
        memo.at = 0;  // 下次讀取時重新查詢
        if (env.LIVE && body.type === 'config') await live(env, '/sent', { method: 'POST', body: command.slice(2) }).catch(e => console.error(e.message));
        return reply({ id });
    }
    return reply({ error: 'not found' }, 404);
}

// 餵食器直接送來的資料。模組用 GET 或 POST 都接受，回應格式和 ThingSpeak 一樣是純文字
async function receive(request, env, url) {
    const params = new URLSearchParams(url.search);
    if (request.method === 'POST') {
        const text = await request.text();
        if (text.length < 1000) for (const [k, v] of new URLSearchParams(text)) params.set(k, v);
    }
    const e = env.LIVE ? verify(params, env.CONTROL_SECRET, Date.now()) : null;
    if (!e) return new Response('0', { status: 403 });
    const r = await live(env, '/push', { method: 'POST', body: JSON.stringify(e) });
    return new Response(r.ok ? '1' : '0', { status: r.ok ? 200 : 409 });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        try {
            if (url.pathname === '/u') return await receive(request, env, url);
            if (request.method === 'POST') return await post(request, env, url.pathname);
            if (request.method !== 'GET') return reply({ error: 'method not allowed' }, 405);
            // 每一頁有自己的網址，內容都是同一份 index.html
            if (PAGES.includes(url.pathname)) return await env.ASSETS.fetch(new URL('/', url));
            if (url.pathname === '/api/live' && env.LIVE) {
                if (request.headers.get('Upgrade') !== 'websocket') return reply({ error: '需要 WebSocket' }, 426);
                return await live(env, '/watch', { headers: request.headers });
            }
            if (url.pathname !== '/api/state') return reply({ error: 'not found' }, 404);
            const authed = await signedIn(request, env);
            const [state, quick] = await Promise.all([readState(env, authed && url.searchParams.has('wait') ? 2000 : 10000), readLive(env)]);
            return reply({ ...combine(state, quick), authed });
        } catch (e) {
            console.error(e.message);
            return reply({ error: '暫時連不上 ThingSpeak' }, 502);
        }
    },
};
