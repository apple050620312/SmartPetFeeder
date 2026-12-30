// KSB039 背面的 Wi-Fi 模組：連線、校時、把長期紀錄存到 ThingSpeak、和網站交換即時狀態與指令。
// 每次 tick 只做一小步，不會讓餵食停下來等網路。
// 指令格式取自 kaise-ksrobot/pxt-ksrobot-iot（MIT）。指撥開關 4（P8）與 7（P15）要在 ON。
namespace Net {
    const UPLOAD_GAP = 20000      // ThingSpeak 免費版至少間隔 15 秒
    const GAP = 1500              // 模組沒有回應的指令，留給它處理的時間
    const GAP_ANSWERED = 200      // 已經收到網站回應，模組可以接下一個指令
    const ANSWER_MS = 5000        // 等網站回應的時間
    const REPORT_TRIES = 3        // 指令結果沒送到時，最多送幾次
    const MISS_LIMIT = 12         // 連續這麼多次沒有回應，就重新校時確認網路
    const REPORT = 10             // 事件代碼：回報設定與指令結果
    const SYNC_EVERY = 3600000    // 每小時校時，同時確認網路還通
    const SYNC_RETRY = 30000
    const HOSTS = ["time.nist.gov", "time-a-wwv.nist.gov"]

    enum Step { Off, PullUp, Open, Restart, Join, Joining, Retry, Ready, Timing }

    let step = Step.Off
    let entered = 0
    let listening = false
    let joined = false
    let gotTime = false
    let synced = false
    let syncAt = 0
    let failures = 0
    let uploadAt = 0
    let queue: number[][] = []
    let live: number[][] = []     // 等著直接送到網站的資料
    let waiting: number[] = null  // 已送出，還在等網站回應的資料
    let answered = false
    let tries = 0
    let misses = 0
    let liveSeq = 0
    let sentAt = 0
    let commands: string[] = []
    let onTime: (seconds: number) => boolean = null  // 回傳 false 代表時間不合理

    function go(next: Step) {
        step = next
        entered = input.runningTime()
    }

    // 解析 NIST 的時間，回傳台灣時間從 2000-01-01 起算的秒數，無效時回傳 -1
    // 格式：61404 26-12-30 02:47:42 00 0 0 514.8 UTC(NIST) *
    export function parseTime(line: string): number {
        const p = line.split(" ")
        if (p.length < 8 || p[7] != "UTC(NIST)" || p[2].length != 8) return -1
        if (p[5] != "0" && p[5] != "1") return -1  // 伺服器自己回報時間不可靠
        const day = parseInt(p[0]) - 51544         // 51544 是 2000-01-01 的儒略日
        const h = parseInt(p[2].substr(0, 2))
        const m = parseInt(p[2].substr(3, 2))
        const s = parseInt(p[2].substr(6, 2))
        if (!(day >= 9000 && h >= 0 && h < 24 && m >= 0 && m < 60 && s >= 0 && s <= 60)) return -1
        return ((day * 24 + h + 8) * 60 + m) * 60 + s
    }

    // 網站的回應是「編號」或「編號/指令;簽章」
    function answer(s: string) {
        const slash = s.indexOf("/")
        if (waiting != null && (slash < 0 ? s : s.substr(0, slash)) == "" + liveSeq) {
            waiting = null
            answered = true
            sentAt = input.runningTime()
            tries = 0
            misses = 0
        }
        // 只收簽章正確的指令，內容沒有加密的連線也無法假造
        const text = slash >= 0 ? Auth.open(s.substr(slash + 1)) : ""
        if (text != "" && commands.length < 5) commands.push(text)
    }

    function received(line: string) {
        if (line.indexOf("@#$@STIP$") >= 0) joined = true
        const mark = line.indexOf("@#$@LIVE$=")
        if (mark >= 0) {
            answer(line.substr(mark + 10))
            return
        }
        if (step != Step.Timing || gotTime) return
        const t = parseTime(line)
        if (t < 0) return
        gotTime = onTime(t)
    }

    function listen() {
        if (listening) return
        listening = true
        serial.onDataReceived(serial.delimiters(Delimiters.NewLine), function () {
            let s = serial.readLine()
            while (s.length > 0 && s.charCodeAt(s.length - 1) <= 32) s = s.substr(0, s.length - 1)
            received(s)
        })
    }

    export function begin(handler: (seconds: number) => boolean) {
        onTime = handler
        if (WIFI_SSID != "") go(Step.PullUp)
    }

    export function online(): boolean {
        return step == Step.Ready || step == Step.Timing
    }

    // 排入一筆八個欄位的資料。離線太久時丟掉最舊的
    export function push(fields: number[]) {
        if (THINGSPEAK_KEY == "" || WIFI_SSID == "") return
        pushLive(fields)
        queue.push(fields)
        if (queue.length > 10) queue.shift()
    }

    // 直接送到網站，不受 ThingSpeak 的間隔限制。狀態只留最新一筆，離線時不排入
    export function pushLive(fields: number[]) {
        if (LIVE_URL == "" || CONTROL_SECRET.length != 16 || !online()) return
        if (fields[1] == 0) live = live.filter(f => f[1] != 0)
        live.push(fields)
        if (live.length > 5) live.splice(1, 1)  // 第一筆可能是網頁在等的結果，留著
    }

    // 設定與指令結果，網頁正在等，所以排到最前面。離線時留著，連上後再送
    export function report(fields: number[]) {
        if (LIVE_URL == "" || CONTROL_SECRET.length != 16) return
        const reports = live.filter(f => f[1] == REPORT)
        reports.push(fields)
        live = reports.concat(live.filter(f => f[1] != REPORT))
        if (live.length > 5) live.splice(1, 1)
    }

    // 取出一則網頁送來的指令，沒有時回傳空字串
    export function command(): string {
        return commands.length > 0 ? commands.shift() : ""
    }

    function send(url: string, key: string, fields: number[]) {
        let s = "AT+ThingSpeak?host=" + url + "&api_key=" + key
        for (let i = 0; i < 8; i++) s += "&field" + (i + 1) + "=" + fields[i]
        answered = false
        sentAt = input.runningTime()
        serial.writeLine(s + "=")
    }

    // 模組可以接下一個指令了嗎
    function idle(): boolean {
        if (waiting == null) return Clock.since(sentAt) >= (answered ? GAP_ANSWERED : GAP)
        if (Clock.since(sentAt) < ANSWER_MS) return false
        // 網站沒有回應。狀態很快會再送，指令結果要補送
        const lost = waiting
        waiting = null
        tries++
        if (lost[1] == REPORT && tries < REPORT_TRIES) live.unshift(lost)
        else tries = 0
        misses++
        if (misses >= MISS_LIMIT) {
            misses = 0
            syncAt = input.runningTime() - SYNC_EVERY
        }
        return true
    }

    function upload() {
        send("http://api.thingspeak.com/update", THINGSPEAK_KEY, queue.shift())
        uploadAt = input.runningTime()
    }

    // 格式和 ThingSpeak 相同，api_key 換成「編號.簽章」。編號只增不減，用來擋掉重送的舊資料
    function sendLive() {
        const fields = live.shift()
        waiting = fields
        liveSeq = Math.max(liveSeq + 1, Clock.seconds())
        let text = "s," + liveSeq
        for (let i = 0; i < 8; i++) text += "," + fields[i]
        send(LIVE_URL, liveSeq + "." + Auth.tag(text, CONTROL_SECRET), fields)
    }

    export function tick() {
        const waited = Clock.since(entered)
        if (step == Step.PullUp) {
            pins.setPull(DigitalPin.P8, PinPullMode.PullUp)
            go(Step.Open)
        } else if (step == Step.Open && waited >= 500) {
            serial.redirect(SerialPin.P15, SerialPin.P8, BaudRate.BaudRate115200)
            serial.setRxBufferSize(250)
            serial.setTxBufferSize(250)
            listen()
            go(Step.Restart)
        } else if (step == Step.Restart && waited >= 500) {
            joined = false
            serial.writeLine("AT+Restart=")
            go(Step.Join)
        } else if (step == Step.Join && waited >= 1500) {
            pins.setPull(DigitalPin.P8, PinPullMode.PullNone)
            serial.writeLine("AT+AP_SET?ssid=" + WIFI_SSID + "&pwd=" + WIFI_PASSWORD + "&AP=0=")
            go(Step.Joining)
        } else if (step == Step.Joining && joined) {
            failures = 0
            synced = false
            waiting = null
            syncAt = input.runningTime() - SYNC_RETRY
            go(Step.Ready)
        } else if (step == Step.Joining && waited >= 25000) {
            go(Step.Retry)
        } else if (step == Step.Retry && waited >= 60000) {
            go(Step.PullUp)
        } else if (step == Step.Ready && idle()) {
            // 網站用時間編號擋掉重送的資料，所以要先校時才能送
            const canLive = live.length > 0 && Clock.fromNetwork()
            if (Clock.since(syncAt) >= (synced ? SYNC_EVERY : SYNC_RETRY)) {
                gotTime = false
                go(Step.Timing)
                serial.writeString("AT+TCP_Client?host=" + HOSTS[failures % 2] + "&port=13&senddata=hi=\r\n")
            } else if (canLive && live[0][1] == REPORT) {
                sendLive()
            } else if (queue.length > 0 && Clock.since(uploadAt) >= UPLOAD_GAP) {
                upload()
            } else if (canLive) {
                sendLive()
            }
        } else if (step == Step.Timing && (gotTime || waited >= 10000)) {
            serial.writeLine("AT+TCP_Close=")
            sentAt = input.runningTime()
            synced = gotTime
            syncAt = input.runningTime()
            failures = gotTime ? 0 : failures + 1
            // 連續失敗代表網路可能斷了，重新連線
            if (failures >= 4) {
                failures = 0
                go(Step.PullUp)
            } else {
                go(Step.Ready)
            }
        }
    }
}
