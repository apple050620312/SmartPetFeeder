// 所有可以從網頁或機器上調整的設定。保存、遠端指令和回報都用同一種逗號分隔的格式：
// 暫停,次數,寬限分鐘,最短間隔分鐘,關閉角度,開啟角度,開閘毫秒,關閘毫秒,撞擊靈敏度,聲音,每次克數x10,餐1[,餐2,餐3,餐4]
// 餐次是當天第幾分鐘。範圍和 web/public/config.js 一致。
namespace Config {
    const LOW = [0, 1, 1, 0, 0, 0, 100, 100, 100, 0, 0]
    const HIGH = [1, 20, 120, 720, 180, 180, 3000, 3000, 2000, 1, 1000]

    export let values = [0, 2, 30, 120, 10, 85, 500, 450, 500, 1, 0]
    export let meals = [8 * 60, 18 * 60]

    export function paused(): boolean { return values[0] == 1 }
    export function pulses(): number { return values[1] }
    export function grace(): number { return values[2] }
    export function minGap(): number { return values[3] }
    export function closed(): number { return values[4] }
    export function open(): number { return values[5] }
    export function openMs(): number { return values[6] }
    export function closeMs(): number { return values[7] }
    export function knock(): number { return values[8] }
    export function sound(): boolean { return values[9] == 1 }

    function whole(s: string): number {
        if (s.length == 0 || s.length > 4) return -1
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i)
            if (c < 48 || c > 57) return -1
        }
        return parseInt(s)
    }

    // 全部欄位都合理才套用，回傳是否成功
    export function apply(text: string): boolean {
        const p = text.split(",")
        const n = LOW.length
        if (p.length < n + 1 || p.length > n + 4) return false
        const v: number[] = []
        const m: number[] = []
        for (let i = 0; i < p.length; i++) {
            const x = whole(p[i])
            if (i < n) {
                if (x < LOW[i] || x > HIGH[i]) return false
                v.push(x)
            } else {
                if (x < 0 || x > 1439 || m.indexOf(x) >= 0) return false
                m.push(x)
            }
        }
        if (Math.abs(v[4] - v[5]) < 10) return false
        values = v
        meals = m
        return true
    }

    export function text(): string {
        return values.join(",") + "," + meals.join(",")
    }

    // 讓網頁確認兩邊的設定相同
    export function checksum(): number {
        const s = text()
        let h = 7
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 65521
        return h
    }
}
