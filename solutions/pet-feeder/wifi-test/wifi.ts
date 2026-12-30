// KSB039 背面的 Wi-Fi 模組。指令格式取自 kaise-ksrobot/pxt-ksrobot-iot（MIT）。
// 指撥開關 4（P8）與 7（P15）要在 ON。
namespace Wifi {
    export let lines: string[] = []  // 模組傳回的原始文字，除錯用
    let listening = false

    function listen() {
        if (listening) return
        listening = true
        serial.onDataReceived(serial.delimiters(Delimiters.NewLine), function () {
            let s = serial.readLine()
            while (s.length > 0 && s.charCodeAt(s.length - 1) <= 32) s = s.substr(0, s.length - 1)
            if (s.length == 0) return
            lines.push(s)
            if (lines.length > 20) lines.shift()
        })
    }

    // 等待含有指定文字的一行，逾時回傳空字串
    function waitFor(text: string, timeout: number): string {
        for (let waited = 0; waited < timeout; waited += 100) {
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].indexOf(text) >= 0) return lines[i]
            }
            basic.pause(100)
        }
        return ""
    }

    export function connect(ssid: string, password: string): boolean {
        lines = []
        pins.setPull(DigitalPin.P8, PinPullMode.PullUp)
        basic.pause(500)
        serial.redirect(SerialPin.P15, SerialPin.P8, BaudRate.BaudRate115200)
        serial.setRxBufferSize(128)
        serial.setTxBufferSize(128)
        basic.pause(500)
        listen()
        serial.writeLine("AT+Restart=")
        basic.pause(1500)
        pins.setPull(DigitalPin.P8, PinPullMode.PullNone)
        serial.writeLine("AT+AP_SET?ssid=" + ssid + "&pwd=" + password + "&AP=0=")
        return waitFor("@#$@STIP$", 25000) != ""
    }

    // 解析 NIST 的時間，回傳台灣時間從 2000-01-01 起算的分鐘數，無效時回傳 -1
    // 格式：61404 26-12-30 02:47:42 00 0 0 514.8 UTC(NIST) *
    export function parseTime(line: string): number {
        const p = line.split(" ")
        if (p.length < 8 || p[7] != "UTC(NIST)" || p[2].length != 8) return -1
        if (p[5] != "0" && p[5] != "1") return -1  // 伺服器自己回報時間不可靠
        const day = parseInt(p[0]) - 51544  // 51544 是 2000-01-01 的儒略日
        const hour = parseInt(p[2].substr(0, 2))
        const minute = parseInt(p[2].substr(3, 2))
        if (!(day >= 9000 && hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return -1
        return day * 1440 + hour * 60 + minute + 8 * 60
    }

    export function fetchTime(): number {
        const hosts = ["time.nist.gov", "time-a-wwv.nist.gov"]
        for (let i = 0; i < 4; i++) {
            lines = []
            serial.writeString("AT+TCP_Client?host=" + hosts[i % 2] + "&port=13&senddata=hi=\r\n")
            const line = waitFor("UTC(NIST)", 8000)
            serial.writeLine("AT+TCP_Close=")
            basic.pause(500)
            const t = parseTime(line)
            if (t >= 0) return t
        }
        return -1
    }

    // 八個欄位都要有數值。ThingSpeak 免費版至少間隔 15 秒
    export function upload(key: string, fields: number[]) {
        lines = []
        let s = "AT+ThingSpeak?host=http://api.thingspeak.com/update&api_key=" + key
        for (let i = 0; i < 8; i++) s += "&field" + (i + 1) + "=" + (i < fields.length ? fields[i] : 0)
        serial.writeLine(s + "=")
        basic.pause(5000)
    }
}
