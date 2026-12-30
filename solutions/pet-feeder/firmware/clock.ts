// 時鐘：平常由 micro:bit 計時，接了 DS3231 就每 10 秒校正一次。
// 沒接 DS3231 也能用，但斷電後要重新設定時間。
namespace Clock {
    const RTC = 0x68
    const DAY = 1440

    let minutes = 0
    let ms = 0
    let lastTick = 0
    let lastSync = 0
    let valid = false
    let rtcFound = false

    function bcd(n: number): number {
        return (n >> 4) * 10 + (n & 15)
    }

    function toBcd(n: number): number {
        return Math.idiv(n, 10) * 16 + n % 10
    }

    // 2000-01-01 起算的天數
    export function days(y: number, m: number, d: number): number {
        const before = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
        const leap = m > 2 && y % 4 == 0 ? 1 : 0
        return y * 365 + Math.idiv(y + 3, 4) + before[m - 1] + d - 1 + leap
    }

    function write(bytes: number[]): boolean {
        const buf = pins.createBuffer(bytes.length)
        for (let i = 0; i < bytes.length; i++) buf.setNumber(NumberFormat.UInt8LE, i, bytes[i])
        return pins.i2cWriteBuffer(RTC, buf, false) == 0
    }

    function sync() {
        lastSync = input.runningTime()
        rtcFound = write([0])
        if (!rtcFound) return
        const r = pins.i2cReadBuffer(RTC, 16, false)
        const at = (i: number) => r.getNumber(NumberFormat.UInt8LE, i)
        if (at(15) & 0x80) return  // DS3231 曾經停振，時間不可信
        const s = bcd(at(0) & 0x7f)
        const min = bcd(at(1) & 0x7f)
        const h = bcd(at(2) & 0x3f)
        const d = bcd(at(4) & 0x3f)
        const mon = bcd(at(5) & 0x1f)
        const y = bcd(at(6))
        if (s > 59 || min > 59 || h > 23 || d < 1 || d > 31 || mon < 1 || mon > 12) return
        minutes = days(y, mon, d) * DAY + h * 60 + min
        ms = s * 1000
        valid = true
    }

    export function begin() {
        lastTick = input.runningTime()
        sync()
    }

    export function tick() {
        const t = input.runningTime()
        let gone = t - lastTick
        if (gone < 0) gone += 4294967296  // 約 25 天會溢位一次
        lastTick = t
        ms += gone
        while (ms >= 60000) {
            ms -= 60000
            minutes++
        }
        if (Math.abs(t - lastSync) >= 10000) sync()
    }

    export function now(): number {
        return minutes
    }

    export function isSet(): boolean {
        return valid
    }

    export function hasRtc(): boolean {
        return rtcFound
    }

    export function set(hour: number, minute: number) {
        const wasValid = valid
        minutes = minutes - minutes % DAY + hour * 60 + minute
        ms = 0
        lastTick = input.runningTime()
        valid = true
        if (!rtcFound) return
        // 日期只用來分辨前後天，沒有有效日期時從 2026-01-01 起算
        if (!wasValid) write([3, 5, 1, 1, 0x26])
        write([0, 0, toBcd(minute), toBcd(hour)])
        write([15, 0])  // 清除停振旗標
        sync()
    }
}
