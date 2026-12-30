// 把事件整理成畫面要用的資料。不碰 DOM，可單獨測試。時間一律用台灣時間。
export const Kind = { Status: 0, Meal: 1, Manual: 2, Skipped: 3, Missed: 4, Blocked: 5, Refused: 6, Knock: 7, Test: 8, Wifi: 9 };
const STALE_MS = 15 * 60000;  // 裝置每 10 分鐘回報一次
const DAY = 86400000, OFFSET = 8 * 3600000;

export const dayKey = ms => new Date(ms + OFFSET).toISOString().slice(0, 10);
export const clock = ms => new Date(ms + OFFSET).toISOString().slice(11, 16);
export const dayLabel = key => `${Number(key.slice(5, 7))}/${Number(key.slice(8))}`;

export function ago(ms, now) {
    const m = Math.floor((now - ms) / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return `${m} 分鐘前`;
    if (m < 1440) return `${Math.floor(m / 60)} 小時前`;
    return `${Math.floor(m / 1440)} 天前`;
}

function reasons(e) {
    const r = [];
    if (e.lid === 0) r.push('上蓋沒關好');
    if (e.bowl === 0) r.push('食碗不在');
    if (e.food === 0) r.push('偵測不到飼料');
    return r;
}

export function describe(e) {
    const n = e.portions ?? 0;
    switch (e.event) {
        case Kind.Meal: return { tone: 'good', title: '定時餵食', detail: `開閘 ${n} 次` };
        case Kind.Manual: return { tone: 'good', title: '手動餵食', detail: `開閘 ${n} 次` };
        case Kind.Skipped: return { tone: 'info', title: '跳過這餐', detail: '不久前才餵過' };
        case Kind.Missed: return { tone: 'critical', title: '放棄這餐', detail: reasons(e).join('、') || '超過 30 分鐘仍無法出料' };
        case Kind.Blocked: return { tone: 'warning', title: '暫停出料', detail: reasons(e).join('、') || '機身剛被碰撞或抓扒' };
        case Kind.Refused: return { tone: 'info', title: '拒絕手動餵食', detail: '不久前才餵過' };
        case Kind.Knock: return { tone: 'warning', title: '機身被碰撞或抓扒', detail: `${e.knocks ?? 1} 次` };
        case Kind.Test: return { tone: 'info', title: '測試出料', detail: `開閘 ${n} 次，不計入今日` };
        case Kind.Status: return { tone: 'info', title: '定時回報', detail: reasons(e).join('、') || '一切正常' };
        default: return { tone: 'info', title: '連線測試', detail: '' };
    }
}

export function summarize(raw, now, seen = null) {
    const events = raw.map(e => ({ ...e, ms: Date.parse(e.at) })).filter(e => Number.isFinite(e.ms)).sort((a, b) => a.ms - b.ms);
    const device = events.filter(e => e.event !== Kind.Wifi);
    const last = device.at(-1) ?? null;
    const today = dayKey(now);
    const isFeed = e => (e.event === Kind.Meal || e.event === Kind.Manual) && e.portions > 0;
    const days = Array.from({ length: 7 }, (_, i) => ({ key: dayKey(now - (6 - i) * DAY), meal: 0, manual: 0 }));
    const byKey = new Map(days.map(d => [d.key, d]));
    for (const e of device.filter(isFeed)) {
        const d = byKey.get(dayKey(e.ms));
        if (d) d[e.event === Kind.Meal ? 'meal' : 'manual'] += e.portions;
    }
    const problems = last ? reasons(last) : [];
    const seenMs = Math.max(last?.ms ?? 0, Date.parse(seen ?? 0) || 0);
    const stale = !last || now - seenMs > STALE_MS;
    let headline = '準備好了';
    if (!last) headline = '還沒收到資料';
    else if (stale) headline = '目前離線';
    else if (problems.length) headline = problems[0];
    return {
        last, seenMs, stale, problems, headline, days,
        todayPortions: days[6].meal + days[6].manual,
        todayKnocks: device.filter(e => dayKey(e.ms) === today).reduce((n, e) => n + (e.knocks ?? 0), 0),
        lastFeed: device.filter(isFeed).at(-1) ?? null,
        log: device.filter(e => e.event !== Kind.Status).reverse(),
        led: !last || stale ? 'blank' : last.lid === 0 ? 'L' : last.bowl === 0 ? 'B' : last.food === 0 ? 'F' : 'heart',
    };
}
