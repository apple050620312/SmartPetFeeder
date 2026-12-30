// KSB039 背面的 Wi-Fi 模組：連線、校時、上傳 ThingSpeak、用 MQTT 接收網頁指令。
// 每次 tick 只做一小步，不會讓餵食停下來等網路。
// 指令格式取自 kaise-ksrobot/pxt-ksrobot-iot（MIT）。指撥開關 4（P8）與 7（P15）要在 ON。
namespace Net {
    const UPLOAD_GAP = 20000      // ThingSpeak 免費版至少間隔 15 秒
    const LIVE_GAP = 1500         // 每個指令之間留給模組處理的時間
    const SYNC_EVERY = 3600000    // 每小時校時，同時確認網路還通
    const SYNC_RETRY = 30000
    const LINK_EVERY = 600000     // 每 10 分鐘重新訂閱，斷線時能自動恢復
    const HOSTS = ["time.nist.gov", "time-a-wwv.nist.gov"]

    enum Step { Off, PullUp, Open, Restart, Join, Joining, Retry, Ready, Timing, Linking }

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
    let live: number[][] = []     // 等著直接送到網站的即時資料
    let liveSeq = 0
    let sentAt = 0
    let linkAt = 0
    let linked = false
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

    function received(line: string) {
        if (line.indexOf("@#$@STIP$") >= 0) joined = true
        if (line.indexOf("@#$@TOPIC$") >= 0) {
            const at = line.indexOf("=")
            // 只收簽章正確的指令，內容沒有加密的連線也無法假造
            const text = at > 0 ? Auth.open(line.substr(at + 1)) : ""
            if (text != "" && commands.length < 5) commands.push(text)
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
        return step == Step.Ready || step == Step.Timing || step == Step.Linking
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
        if (live.length > 5) live.shift()
    }

    // 網頁正在等的回覆，排到最前面
    export function pushFirst(fields: number[]) {
        push(fields)
        if (queue.length > 1) queue.unshift(queue.pop())
    }

    // 取出一則網頁送來的指令，沒有時回傳空字串
    export function command(): string {
        return commands.length > 0 ? commands.shift() : ""
    }

    function send(url: string, key: string, fields: number[]) {
        let s = "AT+ThingSpeak?host=" + url + "&api_key=" + key
        for (let i = 0; i < 8; i++) s += "&field" + (i + 1) + "=" + fields[i]
        serial.writeLine(s + "=")
        sentAt = input.runningTime()
    }

    function upload() {
        send("http://api.thingspeak.com/update", THINGSPEAK_KEY, queue.shift())
        uploadAt = input.runningTime()
    }

    // 格式和 ThingSpeak 相同，api_key 換成「編號.簽章」。編號只增不減，用來擋掉重送的舊資料
    function sendLive() {
        const fields = live.shift()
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
            linked = false
            syncAt = input.runningTime() - SYNC_RETRY
            go(Step.Ready)
        } else if (step == Step.Joining && waited >= 25000) {
            go(Step.Retry)
        } else if (step == Step.Retry && waited >= 60000) {
            go(Step.PullUp)
        } else if (step == Step.Ready && Clock.since(sentAt) >= LIVE_GAP) {
            if (Clock.since(syncAt) >= (synced ? SYNC_EVERY : SYNC_RETRY)) {
                gotTime = false
                go(Step.Timing)
                serial.writeString("AT+TCP_Client?host=" + HOSTS[failures % 2] + "&port=13&senddata=hi=\r\n")
            } else if (synced && MQTT_ID != "" && (!linked || Clock.since(linkAt) >= LINK_EVERY)) {
                serial.writeLine("AT+MQTT?host=mqtt3.thingspeak.com&port=1883&clientId=" + MQTT_ID
                    + "&username=" + MQTT_USER + "&password=" + MQTT_PASSWORD + "=")
                go(Step.Linking)
            } else if (live.length > 0) {
                sendLive()
            } else if (queue.length > 0 && Clock.since(uploadAt) >= UPLOAD_GAP) {
                upload()
            }
        } else if (step == Step.Linking && waited >= 3000) {
            serial.writeLine("AT+MQTT_Subscribe?topic=channels/" + CONTROL_CHANNEL + "/subscribe/fields/field1=")
            linked = true
            linkAt = input.runningTime()
            sentAt = linkAt
            go(Step.Ready)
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
