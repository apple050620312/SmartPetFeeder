// 自有通道：保存餵食器直接送來的最新狀態，即時推給開著的網頁，並把網頁的指令交給餵食器。
// 長期紀錄仍以 ThingSpeak 為準，這裡只留最新一份。
import { readReport } from './public/config.js';
import { tag } from './auth.js';

const MAX_VIEWERS = 200;
const MAX_WAITING = 5, COMMAND_MS = 150000, MAX_TRIES = 4;  // 餵食器不執行超過 3 分鐘的指令
export const EPOCH = Date.UTC(2000, 0, 1) - 8 * 3600000;     // 編號：2000-01-01 起算的台灣時間秒數
const EMPTY = { seq: 0, status: null, report: null, replies: [], sent: [], queue: [], lastId: 0 };

// 取出要交給餵食器的指令。沒收到結果前每次連線都會再給，餵食器會略過已經執行過的編號
export function nextCommand(data, now) {
    data.queue = data.queue.filter(c => now - c.at < COMMAND_MS && c.tries < MAX_TRIES);
    const c = data.queue[0];
    if (!c) return null;
    c.tries++;
    if (c.text === 'R') data.queue.shift();  // 重新啟動不會回報結果，只給一次
    return `${c.id},${c.text}`;
}

// 檢查餵食器送來的資料。格式和 ThingSpeak 相同，api_key 是「編號.簽章」。不正確時回傳 null
export function verify(params, secret, now) {
    const [, seq, mac] = (params.get('api_key') ?? '').match(/^(\d{1,10})\.(\d{1,5}\.\d{1,5})$/) ?? [];
    const fields = Array.from({ length: 8 }, (_, i) => params.get(`field${i + 1}`) ?? '');
    if (!seq || !/^[0-9a-f]{16}$/.test(secret ?? '') || !fields.every(f => /^-?\d{1,10}$/.test(f))) return null;
    if (tag(['s', seq, ...fields].join(','), secret) !== mac) return null;
    // 編號是 2000-01-01 起算的台灣時間秒數，差太多代表是舊資料
    if (Math.abs(Number(seq) - (now - EPOCH) / 1000) > 600) return null;
    const [portions, event, lid, bowl, food, knocks, today, temperature] = fields.map(Number);
    return { seq: Number(seq), at: new Date(now).toISOString(), portions, event, lid, bowl, food, knocks, today, temperature };
}

export class Live {
    constructor(ctx) { this.ctx = ctx; }

    async load() { return this.data ??= { ...structuredClone(EMPTY), ...await this.ctx.storage.get('live') }; }

    async fetch(request) {
        const path = new URL(request.url).pathname, data = await this.load();
        if (path === '/watch') {
            if (this.ctx.getWebSockets().length >= MAX_VIEWERS) return new Response('too many', { status: 503 });
            const pair = new WebSocketPair();
            this.ctx.acceptWebSocket(pair[1]);
            return new Response(null, { status: 101, webSocket: pair[0] });
        }
        if (path === '/push') {
            const e = await request.json();
            if (e.seq <= data.seq) return new Response('old', { status: 409 });
            data.seq = e.seq;
            if (e.event === 10) {
                data.report = e;
                const { id, code, done } = readReport(e);
                data.queue = data.queue.filter(c => c.id > id);
                if (id > 0) data.replies = [...data.replies.filter(r => r.id !== id), { id, code, done }].slice(-20);
            } else data.status = e;
            const next = nextCommand(data, Date.parse(e.at));
            await this.ctx.storage.put('live', data);
            const text = JSON.stringify(e);
            for (const ws of this.ctx.getWebSockets()) try { ws.send(text); } catch { /* 對方已離線 */ }
            return Response.json({ next });
        }
        if (path === '/command') {
            const { text, now } = await request.json();
            data.queue = data.queue.filter(c => now - c.at < COMMAND_MS);
            if (data.queue.length >= MAX_WAITING) return new Response('full', { status: 429 });
            const id = data.lastId = Math.max(data.lastId + 1, Math.floor((now - EPOCH) / 1000));
            data.queue.push({ id, text, at: now, tries: 0 });
            if (text.startsWith('S,')) data.sent = [text.slice(2), ...data.sent].slice(0, 5);
            await this.ctx.storage.put('live', data);
            return Response.json({ id });
        }
        return Response.json(data);
    }

    webSocketMessage() { /* 網頁只收不送 */ }
    webSocketClose(ws) { try { ws.close(); } catch { /* 已關閉 */ } }
}
