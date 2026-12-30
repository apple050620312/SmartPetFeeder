// 設定的欄位、範圍與文字格式，和 firmware/config.ts 一致。網頁與後端共用。
export const FIELDS = [
    { key: 'paused', low: 0, high: 1, start: 0, name: '暫停' },
    { key: 'pulses', low: 1, high: 20, start: 2, name: '每餐開閘次數' },
    { key: 'grace', low: 1, high: 120, start: 30, name: '異常時最長等待' },
    { key: 'gap', low: 0, high: 720, start: 120, name: '最短餵食間隔' },
    { key: 'closed', low: 0, high: 180, start: 10, name: '關閉角度' },
    { key: 'open', low: 0, high: 180, start: 85, name: '開啟角度' },
    { key: 'openMs', low: 100, high: 3000, start: 500, name: '開閘時間' },
    { key: 'closeMs', low: 100, high: 3000, start: 450, name: '關閘等待' },
    { key: 'knock', low: 100, high: 2000, start: 500, name: '碰撞靈敏度' },
    { key: 'sound', low: 0, high: 1, start: 1, name: '提示音' },
    { key: 'grams', low: 0, high: 1000, start: 0, name: '每次開閘克數' },  // 十分之一公克，0 代表還沒校正
];
export const MAX_MEALS = 4;
export const defaults = () => ({ ...Object.fromEntries(FIELDS.map(f => [f.key, f.start])), meals: [480, 1080] });

const whole = (v, low, high) => Number.isInteger(v) && v >= low && v <= high;

// 回傳錯誤說明，沒有錯誤時回傳空字串
export function invalid(c) {
    for (const f of FIELDS) if (!whole(c?.[f.key], f.low, f.high)) return `${f.name}超出範圍`;
    if (!Array.isArray(c.meals) || c.meals.length < 1 || c.meals.length > MAX_MEALS) return `餐次要有 1 到 ${MAX_MEALS} 餐`;
    if (!c.meals.every(m => whole(m, 0, 1439))) return '餵食時間不正確';
    if (new Set(c.meals).size !== c.meals.length) return '有兩餐的時間相同';
    if (Math.abs(c.open - c.closed) < 10) return '開啟和關閉角度至少要差 10 度';
    return '';
}

export const toText = c => [...FIELDS.map(f => c[f.key]), ...c.meals].join(',');

export function fromText(text) {
    const p = text.split(',').map(Number);
    if (p.length <= FIELDS.length) return null;
    const c = { ...Object.fromEntries(FIELDS.map((f, i) => [f.key, p[i]])), meals: p.slice(FIELDS.length) };
    return invalid(c) ? null : c;
}

export function checksum(text) {
    let h = 7;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 65521;
    return h;
}

// 裝置回報（事件 10）的欄位意義與一般事件不同
export function readReport(e) {
    const split = n => [Math.floor(n / 10000), n % 10000].filter(m => m < 1440);
    return {
        ms: Date.parse(e.at), paused: e.portions >= 100 ? 1 : 0, pulses: e.portions % 100, meals: [...split(e.lid ?? 99999999), ...split(e.bowl ?? 99999999)],
        id: e.food, code: e.knocks % 10, done: Math.floor(e.knocks / 10), checksum: e.temperature,
    };
}

// 裝置只回報餐次、次數和檢查碼。用送過的設定比對檢查碼，還原其餘設定；比對不到時 exact 為 false
export function resolveConfig(report, sentTexts) {
    if (!report) return null;
    const candidates = [...sentTexts.map(fromText).filter(Boolean), defaults()].map(c => ({ ...c, paused: report.paused, pulses: report.pulses, meals: report.meals }));
    const match = candidates.find(c => checksum(toText(c)) === report.checksum);
    return { ...(match ?? candidates[0]), exact: Boolean(match) };
}

export const RESULTS = ['完成', '指令過期，沒有執行', '餵食器不接受這個內容', '不久前才餵過，沒有出料', '上蓋沒關好', '食碗不在', '機身剛被碰撞或抓扒', '偵測不到飼料'];
