/**
 * KSB039 Wi-Fi 測試：連線 → 抓時間 → 上傳
 * 1、2、3 代表進行到第幾步，E 開頭代表失敗。A 重新測試，B 看模組回傳的原始文字。
 */
let running = false

function two(n: number): string {
    return (n < 10 ? "0" : "") + n
}

function fail(code: string) {
    basic.showIcon(IconNames.No)
    basic.pause(1000)
    basic.showString(code)
}

function runTest() {
    if (WIFI_SSID == "") {
        fail("E0")
        return
    }
    basic.showString("1")
    if (!Wifi.connect(WIFI_SSID, WIFI_PASSWORD)) {
        fail(Wifi.lines.length == 0 ? "E1" : "E2")
        return
    }

    basic.showString("2")
    const now = Wifi.fetchTime()
    if (now < 0) {
        fail("E3")
        return
    }
    const minute = now % 1440
    basic.showString(two(Math.idiv(minute, 60)) + ":" + two(minute % 60))

    if (THINGSPEAK_KEY == "") {
        fail("E4")
        return
    }
    basic.showString("3")
    Wifi.upload(THINGSPEAK_KEY, [minute, input.temperature(), input.lightLevel()])
    basic.showIcon(IconNames.Yes)
}

function start() {
    if (running) return
    running = true
    runTest()
    running = false
}

input.onButtonPressed(Button.A, start)
input.onButtonPressed(Button.B, function () {
    if (running) return
    basic.showString(Wifi.lines.length == 0 ? "NONE" : Wifi.lines.join(" / "))
})
start()
