// 快速通道：保存餵食器直接送來的最新狀態，並即時推給開著的網頁。
// 長期紀錄仍以 ThingSpeak 為準，這裡只留最新一份。
import { readReport } from './public/config.js';
import { tag } from './auth.js';

const MAX_VIEWERS = 200;
const EMPTY = { seq: 0, status: null, report: null, replies: [], sent: [] };

// 檢查餵食器送來的資料。格式和 ThingSpeak 相同，api_key 是「編號.簽章」。不正確時回傳 null
export function verify(params, secret, now) {
    const [, seq, mac] = (params.get('api_key') ?? '').match(/^(\d{1,10})\.(\d{1,5}\.\d{1,5})$/) ?? [];
    const fields = Array.from({ length: 8 }, (_, i) => params.get(`field${i + 1}`) ?? '');
    if (!seq || !/^[0-9a-f]{16}$/.test(secret ?? '') || !fields.every(f => /^-?\d{1,10}$/.test(f))) return null;
    if (tag(['s', seq, ...fields].join(','), secret) !== mac) return null;
    // 編號是 2000-01-01 起算的台灣時間秒數，差太多代表是舊資料
    if (Math.abs(Number(seq) - (now + 8 * 3600000 - Date.UTC(2000, 0, 1)) / 1000) > 600) return null;
    const [portions, event, lid, bowl, food, knocks, today, temperature] = fields.map(Number);
    return { seq: Number(seq), at: new Date(now).toISOString(), portions, event, lid, bowl, food, knocks, today, temperature };
}

export class Live {
    constructor(ctx) { this.ctx = ctx; }

    async load() { return this.data ??= (await this.ctx.storage.get('live')) ?? structuredClone(EMPTY); }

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
                if (id > 0) data.replies = [...data.replies.filter(r => r.id !== id), { id, code, done }].slice(-20);
            } else data.status = e;
            await this.ctx.storage.put('live', data);
            const text = JSON.stringify(e);
            for (const ws of this.ctx.getWebSockets()) try { ws.send(text); } catch { /* 對方已離線 */ }
        }
        if (path === '/sent') {
            data.sent = [await request.text(), ...data.sent].slice(0, 5);
            await this.ctx.storage.put('live', data);
        }
        return Response.json(data);
    }

    webSocketMessage() { /* 網頁只收不送 */ }
    webSocketClose(ws) { try { ws.close(); } catch { /* 已關閉 */ } }
}
