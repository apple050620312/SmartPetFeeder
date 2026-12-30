// 把事件整理成畫面要用的資料。不碰 DOM，可單獨測試。時間一律用台灣時間。
export const Kind = { Status: 0, Meal: 1, Manual: 2, Skipped: 3, Missed: 4, Blocked: 5, Refused: 6, Knock: 7, Test: 8, Wifi: 9 };
const STALE_MS = 15 * 60000;  // ThingSpeak 每 10 分鐘收到一次
const LIVE_MS = 120000;       // 快速通道每 30 秒收到一次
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

export function summarize(raw, now, seen = null, live = null) {
    const events = raw.map(e => ({ ...e, ms: Date.parse(e.at) })).filter(e => Number.isFinite(e.ms)).sort((a, b) => a.ms - b.ms);
    const device = events.filter(e => e.event !== Kind.Wifi);
    const saved = device.at(-1) ?? null, savedMs = Math.max(saved?.ms ?? 0, Date.parse(seen ?? 0) || 0);
    const liveMs = Date.parse(live?.at ?? 0) || 0;
    // 快速通道正常時以它為準：ThingSpeak 會排隊，晚到的可能是較舊的狀態
    const quick = liveMs > 0 && (now - liveMs <= LIVE_MS || liveMs > savedMs);
    const last = quick ? { ...live, id: saved?.id ?? 0, ms: liveMs } : saved;
    const today = dayKey(now);
    const isFeed = e => (e.event === Kind.Meal || e.event === Kind.Manual) && e.portions > 0;
    const days = Array.from({ length: 7 }, (_, i) => ({ key: dayKey(now - (6 - i) * DAY), meal: 0, manual: 0 }));
    const byKey = new Map(days.map(d => [d.key, d]));
    for (const e of device.filter(isFeed)) {
        const d = byKey.get(dayKey(e.ms));
        if (d) d[e.event === Kind.Meal ? 'meal' : 'manual'] += e.portions;
    }
    const problems = last ? reasons(last) : [];
    const seenMs = Math.max(savedMs, liveMs);
    // 快速通道一直有資料時，2 分鐘沒消息就算離線；沒有快速通道時看 ThingSpeak
    const stale = !last || now - seenMs > (liveMs > 0 && liveMs >= savedMs - LIVE_MS ? LIVE_MS : STALE_MS);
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

// 下一餐是幾點、還有多久。暫停或沒有設定時回傳 null
export function nextMeal(config, now) {
    if (!config || config.paused || !config.meals.length) return null;
    const at = Math.floor((now + OFFSET) / 60000) % 1440;
    const [wait, minute] = config.meals.map(m => [(m - at + 1439) % 1440 + 1, m]).sort((a, b) => a[0] - b[0])[0];
    return { minute, wait, tomorrow: minute <= at };
}
export const duration = m => (m < 60 ? `${m} 分鐘` : m % 60 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分鐘` : `${m / 60} 小時`);
