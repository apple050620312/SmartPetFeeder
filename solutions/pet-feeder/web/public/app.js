import { createControl } from './control.js';
import { createThingSpeak } from './thingspeak.js';
import { Kind, ago, clock, dayKey, dayLabel, describe, duration, nextMeal, summarize } from './model.js';

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
};
const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
};
const ICONS = { good: 'M4 11l4 4 8-9', warning: 'M10 3l8 14H2zM10 8v4M10 14.5v.1', critical: 'M5 5l10 10M15 5L5 15', info: 'M10 9v5M10 6v.1M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16' };
const icon = tone => {
    const s = svg('svg', { viewBox: '0 0 20 20', class: tone, 'aria-hidden': 'true' });
    s.append(svg('path', { d: ICONS[tone] }));
    return s;
};
// 與 micro:bit 螢幕相同的 5×5 圖案
const GLYPHS = {
    heart: '01010 11111 11111 01110 00100', L: '10000 10000 10000 10000 11110', B: '11100 10010 11100 10010 11100',
    F: '11110 10000 11100 10000 10000', P: '11100 10010 11100 10000 10000', blank: '00000 00000 00000 00000 00000',
};
const minute = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let state = null, droppedAt = 0, shownId = null, limit = 12, filter = 'all', view = 'home', streaming = false;

// 飼料顆粒的位置固定，重新整理時不會跳動
const PELLETS = [];
for (let row = 0; row < 9; row++) for (let col = 0; col < 14; col++) PELLETS.push([82 + col * 12 + (row % 2) * 6, 200 - row * 11 + (col * 7 + row * 5) % 4]);

function drawFeeder(s) {
    const f = $('feeder'), e = s.last;
    f.classList.toggle('stale', s.stale);
    f.classList.toggle('lid-open', e?.lid === 0);
    f.classList.toggle('no-bowl', e?.bowl === 0);
    const rows = e?.food === 0 ? 2 : 9;
    $('kibble').replaceChildren(...PELLETS.filter((_, i) => i < rows * 14).map(([cx, cy]) => svg('circle', { cx, cy, r: 5.6, class: 'kibble' })));
    $('leds').replaceChildren(...GLYPHS[s.led].replaceAll(' ', '').split('').map((v, i) =>
        svg('rect', { x: 77 + (i % 5) * 7.2, y: 235 + Math.floor(i / 5) * 7.2, width: 5, height: 5, rx: 1, class: v === '1' ? 'on' : 'off' })));
    $('feeder-title').textContent = `餵食器：${s.headline}`;
}

function dropKibble() {
    if (reduced.matches) return;
    const f = $('feeder');
    f.classList.add('feeding');
    $('drops').replaceChildren(...[168, 178, 190, 173, 185].map((cx, i) => {
        const c = svg('circle', { cx, cy: 222, r: 5, class: 'kibble drop' });
        c.style.animationDelay = `${0.2 + i * 0.12}s`;
        return c;
    }));
    setTimeout(() => { f.classList.remove('feeding'); $('drops').replaceChildren(); }, 1700);
}

function drawChecks(s) {
    const e = s.last;
    const row = (name, v, yes, no) => {
        const tone = v === null || v === undefined ? 'info' : v ? 'good' : 'critical';
        const li = el('li');
        li.append(icon(tone), el('span', '', name), el('b', '', tone === 'info' ? '未知' : v ? yes : no));
        return li;
    };
    $('checks').replaceChildren(row('上蓋', e?.lid, '關妥', '沒關好'), row('食碗', e?.bowl, '在位', '不在'), row('飼料', e?.food, '有', '偵測不到'));
}

function drawChart(days) {
    const box = $('chart'), W = Math.max(box.clientWidth, 280), H = 220, left = 28, top = 22, bottom = 28;
    const max = Math.max(...days.map(d => d.meal + d.manual));
    if (!max) { box.replaceChildren(el('p', 'empty', '這 7 天還沒有餵食紀錄。測試出料不會算在這裡。')); return; }
    const step = Math.ceil(max / 4), lim = step * Math.ceil(max / step), y = v => top + (H - top - bottom) * (1 - v / lim);
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '近 7 天每日出料次數長條圖' });
    for (let v = 0; v <= lim; v += step) root.append(svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }), svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, v));
    const band = (W - left) / 7, bw = Math.min(24, band * 0.6);
    days.forEach((d, i) => {
        const cx = left + band * (i + 0.5), total = d.meal + d.manual, g = svg('g');
        const parts = [['meal', 0, d.meal], ['manual', d.meal, total]].filter(p => p[2] > p[1]);
        parts.forEach(([cls, a, b], k) => {
            const y0 = y(a) - (k ? 2 : 0), y1 = y(b), r = k === parts.length - 1 ? Math.min(4, y0 - y1) : 0, x = cx - bw / 2;
            g.append(svg('path', { class: cls, d: `M${x} ${y0}V${y1 + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${y0}Z` }));
        });
        if (total && (i === 6 || total === max)) g.append(svg('text', { x: cx, y: y(total) - 7, 'text-anchor': 'middle', class: 'total' }, total));
        g.append(svg('text', { x: cx, y: H - 8, 'text-anchor': 'middle' }, i === 6 ? '今天' : dayLabel(d.key)));
        const text = `${dayLabel(d.key)}\n${total} 次\n定時 ${d.meal}、手動 ${d.manual}`;
        const hit = svg('rect', { x: cx - band / 2, y: 0, width: band, height: H, class: 'hit', tabindex: 0, role: 'img', 'aria-label': text.replaceAll('\n', '，') });
        const show = () => {
            const t = $('tip'), r = hit.getBoundingClientRect();
            t.textContent = text; t.hidden = false;
            t.style.left = `${Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, r.left + r.width / 2 - t.offsetWidth / 2))}px`;
            t.style.top = `${Math.max(8, r.top - t.offsetHeight + 8)}px`;
        };
        const hide = () => { $('tip').hidden = true; };
        hit.addEventListener('pointerenter', show); hit.addEventListener('focus', show);
        hit.addEventListener('pointerleave', hide); hit.addEventListener('blur', hide);
        g.append(hit);
        root.append(g);
    });
    box.replaceChildren(root);
}

const FILTERS = { all: () => true, feed: e => [Kind.Meal, Kind.Manual, Kind.Test].includes(e.event), alert: e => [Kind.Skipped, Kind.Missed, Kind.Blocked, Kind.Refused, Kind.Knock].includes(e.event) };

function drawLog(s, now) {
    const list = s.log.filter(FILTERS[filter]);
    const rows = list.slice(0, limit).map(e => {
        const d = describe(e), li = el('li'), t = el('time', '', (dayKey(e.ms) === dayKey(now) ? '' : `${dayLabel(dayKey(e.ms))} `) + clock(e.ms));
        t.dateTime = e.at;
        li.append(icon(d.tone), el('b', '', d.title), el('span', 'detail', d.detail), t);
        return li;
    });
    $('log').replaceChildren(...(rows.length ? rows : [el('li', 'empty', filter === 'all' ? '這 7 天還沒有事件。' : '這 7 天沒有這類事件。')]));
    $('more').hidden = list.length <= limit;
}

function stat(id, value, note) {
    $(id).textContent = value;
    if (note) $(id).append(el('small', '', note));
}

const drawCloud = createThingSpeak({ $, el, svg });
const summary = (now = Date.now()) => summarize(state.events, now, state.seen, state.live);

function render() {
    if (!state) return;
    const now = Date.now(), s = summary(now), config = state.config;
    if (config?.paused && s.led === 'heart') { s.led = 'P'; s.headline = '已暫停'; }
    $('headline').textContent = s.headline;
    $('reported').textContent = !s.last ? '近 7 天沒有資料' : s.stale ? `最後回報在 ${ago(s.seenMs, now)}，以下是當時的狀態` : `${ago(s.seenMs, now)}回報${s.last.temperature === null ? '' : `，晶片 ${s.last.temperature}°C`}`;
    $('reported').classList.toggle('live', streaming && now - s.seenMs < 120000);
    drawFeeder(s); drawChecks(s); drawLog(s, now); drawCloud(state, now);
    if (view === 'history') drawChart(s.days);
    const next = nextMeal(config, now);
    $('next-label').textContent = next ? `下一餐，還有 ${duration(next.wait)}` : '下一餐';
    $('next-time').textContent = next ? `${next.tomorrow ? '明天' : '今天'} ${minute(next.minute)}` : config?.paused ? '自動餵食已暫停' : '等待餵食器回報';
    $('plan').textContent = config ? `每天 ${config.meals.map(minute).join('、')}，每餐開閘 ${config.pulses} 次` : '';
    const grams = n => (config?.grams ? `，約 ${Math.round(n * config.grams / 10)} 公克` : '');
    stat('s-today', `${s.todayPortions} 次`, `開閘次數${grams(s.todayPortions)}`);
    stat('s-last', s.lastFeed ? clock(s.lastFeed.ms) : '沒有紀錄', s.lastFeed ? `${ago(s.lastFeed.ms, now)}，開閘 ${s.lastFeed.portions} 次` : '近 7 天');
    stat('s-knocks', `${s.todayKnocks} 次`, '含碰撞');
    $('week-table').replaceChildren(...s.days.map(d => {
        const tr = el('tr');
        tr.append(...[dayLabel(d.key), d.meal, d.manual, d.meal + d.manual].map(v => el('td', '', v)));
        return tr;
    }));
    if (s.last) {
        if (shownId !== null && Date.now() - droppedAt > 60000 && s.log.some(e => e.id > shownId && e.portions > 0)) dropKibble();
        shownId = Math.max(shownId ?? 0, s.last.id);
    }
}

async function refresh(wait = false) {
    try {
        const r = await fetch(wait ? '/api/state?wait=1' : '/api/state');
        if (!r.ok) throw new Error();
        state = await r.json();
        $('error').hidden = true;
        render();
        control.update(state, summary().stale);
    } catch {
        $('error').textContent = state ? '暫時無法更新，畫面是上次取得的資料。' : '暫時讀不到資料，稍後會自動再試。';
        $('error').hidden = false;
        if (!state) $('headline').textContent = '讀不到資料';
    }
}
const control = createControl({ $, el, svg, refresh });

// 即時通道：狀態一到就更新畫面。連不上時靠下面每 15 秒的更新
function watch() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/live`);
    ws.addEventListener('message', m => {
        const e = JSON.parse(m.data);
        if (e.event === 10) { refresh(true); return; }
        if (!state) return;
        state.live = e;
        render();
        control.update(state, summary().stale);
        if (e.portions > 0) { droppedAt = Date.now(); dropKibble(); }
    });
    ws.addEventListener('open', () => { streaming = true; render(); });
    ws.addEventListener('close', () => { streaming = false; setTimeout(watch, 5000); });
}

// 每一頁有自己的網址，切換時不重新載入，還沒套用的設定也不會不見
const PAGES = { '/': 'home', '/settings': 'settings', '/history': 'history', '/thingspeak': 'thingspeak' };
const TITLES = { home: '', settings: '設定', history: '紀錄', thingspeak: 'ThingSpeak' };
function route(focus) {
    view = PAGES[location.pathname] ?? 'home';
    for (const v of Object.values(PAGES)) $(`view-${v}`).hidden = v !== view;
    for (const a of document.querySelectorAll('.tabs a')) a.toggleAttribute('aria-current', a.dataset.view === view);
    for (const a of document.querySelectorAll('.tabs [aria-current]')) a.setAttribute('aria-current', 'page');
    document.title = `${TITLES[view] ? `${TITLES[view]}：` : ''}智慧寵物餵食器`;
    $('tip').hidden = true;
    render();
    if (focus) { scrollTo(0, 0); $('main').focus({ preventScroll: true }); }
}
document.addEventListener('click', e => {
    const a = e.target.closest('a[data-view]');
    if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (a.pathname !== location.pathname) history.pushState(null, '', a.pathname);
    route(true);
});
addEventListener('popstate', () => route(true));
for (const b of document.querySelectorAll('[data-filter]')) b.addEventListener('click', () => {
    filter = b.dataset.filter; limit = 12;
    for (const x of document.querySelectorAll('[data-filter]')) x.setAttribute('aria-pressed', x === b);
    render();
});
$('more').addEventListener('click', () => { limit += 30; render(); });
let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(render, 150); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 15000);
route();
refresh().then(watch);
