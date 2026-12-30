// 時鐘：由 micro:bit 計時，連上網路後定期校正。時間是 2000-01-01 起算的累計分鐘數；
// 只手動設定、還沒連過網路時，日期從第 0 天起算。
namespace Clock {
    const DAY = 1440

    let minutes = 0
    let ms = 0
    let lastTick = 0
    let valid = false
    let network = false

    // 距離某個 runningTime 多久。計時器約 25 天會溢位一次
    export function since(t: number): number {
        const gone = input.runningTime() - t
        return gone < 0 ? gone + 4294967296 : gone
    }

    export function tick() {
        ms += since(lastTick)
        lastTick = input.runningTime()
        while (ms >= 60000) {
            ms -= 60000
            minutes++
        }
    }

    export function now(): number {
        return minutes
    }

    export function seconds(): number {
        return minutes * 60 + Math.idiv(ms, 1000)
    }

    export function isSet(): boolean {
        return valid
    }

    export function fromNetwork(): boolean {
        return network
    }

    export function setManual(minuteOfDay: number) {
        minutes = minutes - minutes % DAY + minuteOfDay
        ms = 0
        lastTick = input.runningTime()
        valid = true
    }

    // 回傳日期改變了幾天（以分鐘計），讓既有紀錄跟著平移
    export function setNetwork(seconds: number): number {
        tick()
        const before = minutes
        minutes = Math.idiv(seconds, 60)
        ms = seconds % 60 * 1000
        const shift = valid ? Math.round((minutes - before) / DAY) * DAY : 0
        valid = true
        network = true
        return shift
    }
}
