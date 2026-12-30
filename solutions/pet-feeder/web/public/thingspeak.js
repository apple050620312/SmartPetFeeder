// ThingSpeak 區塊：Channel 狀態、8 個欄位的小圖和原始紀錄。
import { ago, clock, dayKey, dayLabel, describe } from './model.js';

const POINTS = 60, ROWS = 20, W = 220, H = 64, PAD = 5;
const yes = (a, b) => v => (v ? a : b);
export const COLUMNS = [
    { key: 'portions', name: '開閘次數', text: v => `${v} 次`, kind: 'step' },
    { key: 'event', name: '事件', text: (v, e) => describe(e).title, kind: 'dots' },
    { key: 'lid', name: '上蓋', text: yes('關妥', '沒關好'), kind: 'step' },
    { key: 'bowl', name: '食碗', text: yes('在位', '不在'), kind: 'step' },
    { key: 'food', name: '飼料', text: yes('有', '偵測不到'), kind: 'step' },
    { key: 'knocks', name: '抓扒次數', text: v => `${v} 次`, kind: 'step' },
    { key: 'today', name: '今日累計', text: v => `${v} 次`, kind: 'step' },
    { key: 'temperature', name: '晶片溫度', text: v => `${v}°C`, kind: 'line' },
];
const when = (ms, now) => (dayKey(ms) === dayKey(now) ? '' : `${dayLabel(dayKey(ms))} `) + clock(ms);
const day = (ms, now) => (dayKey(ms) === dayKey(now) ? '今天 ' : ' ') + when(ms, now) + ' ';

// 把一個欄位的數值換成座標。全部相同時畫在中間
export function plot(events, key) {
    const list = events.filter(e => e[key] !== null && e[key] !== undefined);
    if (!list.length) return [];
    const v = list.map(e => e[key]), low = Math.min(...v), high = Math.max(...v), from = list[0].ms, span = list.at(-1).ms - from || 1;
    return list.map(e => ({ e, x: PAD + (W - 2 * PAD) * (list.length === 1 ? 1 : (e.ms - from) / span), y: high === low ? H / 2 : H - PAD - (H - 2 * PAD) * (e[key] - low) / (high - low) }));
}

export function createThingSpeak({ $, el, svg }) {
    function chart(col, points, now) {
        const box = el('div', 'field'), root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0 });
        const last = points.at(-1), head = el('div', 'field-head');
        head.append(el('span', '', col.name), el('b', '', last ? col.text(last.e[col.key], last.e) : '沒有資料'));
        root.setAttribute('aria-label', `${col.name}，最新 ${last ? col.text(last.e[col.key], last.e) : '沒有資料'}`);
        root.append(svg('line', { x1: 0, x2: W, y1: H - 0.5, y2: H - 0.5, class: 'base' }));
        if (col.kind === 'dots') for (const p of points) root.append(svg('circle', { cx: p.x, cy: p.y, r: 2.5, class: 'dot' }));
        else if (points.length) root.append(svg('path', { class: 'trace', d: points.map((p, i) => (!i ? `M${p.x} ${p.y}` : col.kind === 'step' ? `H${p.x}V${p.y}` : `L${p.x} ${p.y}`)).join('') }));
        const mark = svg('circle', { r: 4, class: 'mark' });
        if (last) { mark.setAttribute('cx', last.x); mark.setAttribute('cy', last.y); root.append(mark); }
        const show = p => {
            const t = $('tip'), r = root.getBoundingClientRect();
            mark.setAttribute('cx', p.x); mark.setAttribute('cy', p.y);
            t.textContent = `${col.text(p.e[col.key], p.e)}\n${when(p.e.ms, now)}`; t.hidden = false;
            t.style.left = `${Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, r.left + r.width * p.x / W - t.offsetWidth / 2))}px`;
            t.style.top = `${Math.max(8, r.top - t.offsetHeight - 4)}px`;
        };
        const hide = () => { $('tip').hidden = true; if (last) { mark.setAttribute('cx', last.x); mark.setAttribute('cy', last.y); } };
        root.addEventListener('pointermove', ev => {
            const r = root.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * W;
            if (last) show(points.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a)));
        });
        root.addEventListener('focus', () => last && show(last));
        root.addEventListener('pointerleave', hide); root.addEventListener('blur', hide);
        box.append(head, root);
        return box;
    }

    let drawn = '';
    return function draw(state, now) {
        const c = state.cloud;
        if (!c) return;
        $('ts-channel').textContent = c.channel;
        $('ts-count').textContent = `${c.count} 筆`;
        $('ts-last').textContent = c.last ? ago(Date.parse(c.last.at), now) : '沒有資料';
        // 沒有新紀錄就不重畫，游標停在圖上時不會跳掉
        const key = `${c.last?.id} ${dayKey(now)}`;
        if (key === drawn) return;
        drawn = key;
        const events = state.events.map(e => ({ ...e, ms: Date.parse(e.at) })), recent = events.slice(-POINTS);
        $('ts-fields').replaceChildren(...COLUMNS.map(col => chart(col, plot(recent, col.key), now)));
        $('ts-range').textContent = recent.length ? `圖上是${day(recent[0].ms, now)}到${day(recent.at(-1).ms, now)}的 ${recent.length} 筆紀錄。` : '';
        $('ts-rows').replaceChildren(...events.slice(-ROWS).reverse().map(e => {
            const tr = el('tr');
            tr.append(el('td', '', e.id), el('td', '', when(e.ms, now)), ...COLUMNS.map(col => el('td', '', e[col.key] ?? '')));
            return tr;
        }));
    };
}
