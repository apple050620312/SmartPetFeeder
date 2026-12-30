/**
 * 智慧寵物定時定量餵食器（KSB039 版）
 * 份量是用電子秤事前校正的估算值，不是即時秤重。
 */

// ---- 固定的設定，其他設定在 config.ts，可從網頁修改 ----
const KNOCK_HOLD_MS = 3000       // 被碰撞或抓扒後，要穩定多久才出料
const TOUCH_STUCK_MS = 30000     // 觸摸訊號持續這麼久就當作沒接或故障，不再理會
const WAIT_SAFE_MS = 10000       // 出料中途遇到異常，最多等多久
const MAX_DRIFT_MINUTES = 5      // 連網校時後，再次校時最多允許差多少
const STATUS_EVERY_MS = 600000   // 每 10 分鐘上傳一次狀態
const CHANGE_STABLE_MS = 2000    // 上蓋、食碗或飼料改變後，穩定多久才上傳
const CHANGE_GAP_MS = 20000      // 因狀態改變而上傳時，和上一筆至少隔多久
const LIVE_STABLE_MS = 300       // 狀態改變後，穩定多久就直接送到網站
const LIVE_EVERY_MS = 5000       // 每隔多久和網站連線一次，網頁的指令也在這時帶回來
const COMMAND_TTL_MINUTES = 3    // 網頁指令超過這個時間就不執行

// ---- 腳位，與 README 的接線表一致。P8、P15 由 Wi-Fi 模組使用 ----
const PIN_SERVO = AnalogPin.P0
const PIN_SERVO_OFF = DigitalPin.P0
const PIN_BOWL = DigitalPin.P1   // 食碗壓住按鈕 = 0
const PIN_FOOD = DigitalPin.P13  // 紅外線偵測到飼料 = 0
const PIN_TOUCH = DigitalPin.P14 // 觸摸模組被碰到 = 1
const PIN_LID = DigitalPin.P16   // 上蓋磁鐵靠近磁簧開關 = 0

// 上傳到 ThingSpeak 的事件代碼
enum Kind { Status, Meal, Manual, Skipped, Missed, Blocked, Refused, Knock, Test, Wifi, Report }

// 網頁指令的執行結果
enum Result { Ok, Expired, Invalid, Recent, Lid, Bowl, Knocked, Food }

const plan = new Planner.Plan(Config.meals, Config.grace(), Config.minGap())
let today = 0       // 今天累計開閘次數
let todayAt = 0     // 上面這個數字屬於哪一天
let pressedA = false
let pressedB = false
let pressedAB = false
let pressedLogo = false
let knockAt = -KNOCK_HOLD_MS
let knocks = 0      // 上次上傳後被碰撞或抓扒的次數
let touching = false
let touchAt = 0
let lastAlarm = -60000
let blockedSlot = -1
let statusAt = 0
let knockSentAt = -60000  // 上次上傳抓扒事件的時間
let sentSensors = -1      // 上次上傳時的上蓋、食碗、飼料狀態
let nowSensors = -1
let liveSensors = -1      // 上次直接送到網站的狀態
let liveAt = 0
let changedAt = 0
let fedAt = -1      // 這次開機後最近一次出料的 runningTime，-1 表示沒有
let shown = ""
let lastCommand = settings.exists("cmd") ? settings.readNumber("cmd") : 0  // 最後執行的網頁指令編號
let announced = false  // 第一次連上網時是否已上傳狀態

function two(n: number): string {
    return (n < 10 ? "0" : "") + n
}

function hhmm(stamp: number): string {
    const m = stamp % 1440
    return two(Math.idiv(m, 60)) + ":" + two(m % 60)
}

function show(s: string) {
    if (s == shown) return
    shown = s
    if (s == "") basic.clearScreen()
    else basic.showString(s)
}

function say(s: string) {
    basic.showString(s)
    basic.clearScreen()
    shown = ""
}

function save() {
    settings.writeNumber("feed", plan.lastFeed)
    settings.writeNumber("meal", plan.lastMeal)
    settings.writeNumber("today", today)
    settings.writeNumber("day", todayAt)
}

// 設定改變後，更新排程並保存
function configured() {
    plan.meals = Config.meals
    plan.grace = Config.grace()
    plan.minGap = Config.minGap()
    settings.writeString("cfg", Config.text())
}

function beep(frequency: number, ms: number) {
    if (Config.sound()) music.playTone(frequency, ms)
}

function countToday(n: number) {
    const day = Math.idiv(Clock.now(), 1440)
    if (day != todayAt) {
        todayAt = day
        today = 0
    }
    today += n
}

function lidOk(): boolean {
    return pins.digitalReadPin(PIN_LID) == 0
}

function bowlOk(): boolean {
    return pins.digitalReadPin(PIN_BOWL) == 0
}

function foodOk(): boolean {
    return pins.digitalReadPin(PIN_FOOD) == 0
}

function sensors(): number {
    return (lidOk() ? 1 : 0) + (bowlOk() ? 2 : 0) + (foodOk() ? 4 : 0)
}

function record(kind: Kind, done: number) {
    countToday(0)
    statusAt = input.runningTime()
    sentSensors = sensors()
    liveSensors = sentSensors
    liveAt = statusAt
    Net.push([done, kind, lidOk() ? 1 : 0, bowlOk() ? 1 : 0, foodOk() ? 1 : 0,
        knocks, today, input.temperature()])
    knocks = 0
}

// 上蓋、食碗或飼料改變時，不等 10 分鐘就上傳，讓網頁跟著變。
// 離線時不排入，免得擠掉還沒補傳的餵食紀錄
function watchSensors() {
    const s = sensors()
    if (s != nowSensors) {
        nowSensors = s
        changedAt = input.runningTime()
    }
    if (!announced || !Net.online()) return
    if ((s != liveSensors && Clock.since(changedAt) >= LIVE_STABLE_MS) || Clock.since(liveAt) >= LIVE_EVERY_MS) {
        liveSensors = s
        liveAt = input.runningTime()
        countToday(0)
        Net.pushLive([0, Kind.Status, s & 1, (s >> 1) & 1, (s >> 2) & 1, 0, today, input.temperature()])
    }
    if (s != sentSensors
        && Clock.since(changedAt) >= CHANGE_STABLE_MS && Clock.since(statusAt) >= CHANGE_GAP_MS) record(Kind.Status, 0)
}

// 回報目前設定，並回覆網頁指令。欄位意義和一般事件不同，見 README
function sendReport(id: number, result: Result, done: number) {
    const m = Config.meals
    const pair = (i: number) => (i < m.length ? m[i] : 9999) * 10000 + (i + 1 < m.length ? m[i + 1] : 9999)
    countToday(0)
    Net.report([Config.pulses() + (Config.paused() ? 100 : 0), Kind.Report, pair(0), pair(2),
        id, done * 10 + result, today, Config.checksum()])
}

function moveGate(angle: number, wait: number) {
    pins.servoWritePin(PIN_SERVO, angle)
    basic.pause(wait)
}

function closeGate() {
    moveGate(Config.closed(), Config.closeMs())
    pins.digitalWritePin(PIN_SERVO_OFF, 0)  // 停止控制訊號，避免馬達抖動發熱
}

function readTouch() {
    if (pins.digitalReadPin(PIN_TOUCH) == 0) {
        touching = false
        return
    }
    if (!touching) {
        touching = true
        touchAt = input.runningTime()
    }
    if (Clock.since(touchAt) < TOUCH_STUCK_MS) disturbed()
}

function disturbed() {
    const isNew = Clock.since(knockAt) >= KNOCK_HOLD_MS
    knockAt = input.runningTime()
    if (!isNew) return
    knocks++
    // 連續抓扒時合併成一筆，次數會累計在欄位 6
    if (knocks == 1 && Clock.since(knockSentAt) >= 60000) {
        knockSentAt = input.runningTime()
        record(Kind.Knock, 0)
    }
}

// 出料途中也要成立的條件。回傳空字串代表正常
function unsafe(): string {
    if (!lidOk()) return "L"
    if (!bowlOk()) return "B"
    readTouch()
    if (Clock.since(knockAt) < KNOCK_HOLD_MS) return "K"
    return ""
}

// 開始出料前的完整檢查
function problem(): string {
    const p = unsafe()
    if (p != "") return p
    return foodOk() ? "" : "F"
}

function waitSafe(): boolean {
    let waited = 0
    let p = unsafe()
    while (p != "") {
        if (waited >= WAIT_SAFE_MS) return false
        show(p)
        basic.pause(100)
        waited += 100
        p = unsafe()
    }
    return true
}

// 回傳實際開閘次數
function dispense(): number {
    let done = 0
    while (done < Config.pulses() && waitSafe()) {
        show("" + (Config.pulses() - done) % 10)
        moveGate(Config.open(), Config.openMs())
        closeGate()
        done++
    }
    return done
}

function report(done: number) {
    if (done == Config.pulses()) {
        basic.showIcon(IconNames.Yes)
        beep(880, 150)
    } else {
        basic.showIcon(IconNames.No)
        beep(262, 600)
    }
    basic.pause(1000)
    shown = "*"
}

function feed(kind: Kind): number {
    const done = dispense()
    if (done > 0) {
        plan.fed(Clock.now())
        fedAt = input.runningTime()
        countToday(done)
        save()
    }
    record(kind, done)
    report(done)
    return done
}

function manualFeed() {
    const now = Clock.now()
    if (plan.recentlyFed(now)) {
        record(Kind.Refused, 0)
        basic.showIcon(IconNames.No)
        basic.pause(500)
        say("FED " + (now - plan.lastFeed) + "m")
        return
    }
    if (problem() != "") {
        record(Kind.Blocked, 0)
        beep(262, 300)
        return
    }
    feed(Kind.Manual)
}

// 測試與校正用：不受防重複限制，也不列入餵食紀錄
function testFeed() {
    for (let i = 3; i > 0; i--) {
        show("" + i)
        basic.pause(1000)
    }
    if (problem() != "") {
        beep(262, 300)
        return
    }
    const done = dispense()
    record(Kind.Test, done)
    report(done)
}

function showStatus() {
    let s = hhmm(Clock.now()) + " " + (Config.paused() ? "PAUSED" : "NEXT " + hhmm(plan.next(Clock.now())))
    if (plan.lastFeed >= 0) s += " LAST " + hhmm(plan.lastFeed)
    say(s + (Net.online() ? " WIFI" : " OFFLINE"))
}

// A 加一、B 下一項。60 秒沒有操作就放棄，回傳 -1
function askDigit(label: string, value: number, low: number, high: number): number {
    say(label)
    pressedA = false
    pressedB = false
    let idle = 0
    while (idle < 60000) {
        basic.showNumber(value, value > 9 ? 80 : 0)
        basic.pause(100)
        idle += 100
        if (pressedB) {
            pressedB = false
            return value
        }
        if (pressedA) {
            pressedA = false
            idle = 0
            value = value >= high ? low : value + 1
        }
    }
    return -1
}

// 依序問時、分的十位、分的個位，回傳當天第幾分鐘，放棄時回傳 -1
function askTime(label: string, value: number): number {
    const hour = askDigit(label + " H", Math.idiv(value, 60), 0, 23)
    if (hour < 0) return -1
    const tens = askDigit("M", Math.idiv(value % 60, 10), 0, 5)
    if (tens < 0) return -1
    const ones = askDigit("m", value % 10, 0, 9)
    return ones < 0 ? -1 : hour * 60 + tens * 10 + ones
}

function setup() {
    shown = "*"
    // 連過網路就不用手動設定現在時間
    const manual = !Clock.fromNetwork()
    const clock = manual ? askTime("NOW", Clock.now() % 1440) : 0
    const setAt = input.runningTime()
    if (clock < 0) return
    const times: number[] = []
    for (let i = 0; i < Config.meals.length; i++) {
        const t = askTime("" + (i + 1), Config.meals[i])
        if (t < 0) return
        if (times.indexOf(t) < 0) times.push(t)
    }
    const count = askDigit("P", Config.pulses(), 1, 20)
    if (count < 0) return
    // 1 自動餵食，0 暫停。在網頁按了暫停後斷網，也能在這裡恢復
    const on = askDigit("ON", Config.paused() ? 0 : 1, 0, 1)
    if (on < 0) return
    if (manual && !Clock.fromNetwork()) {
        Clock.setManual((clock + Math.idiv(Clock.since(setAt), 60000)) % 1440)
    }
    Config.meals = times
    Config.values[0] = 1 - on
    Config.values[1] = count
    configured()
    plan.restart(Clock.now())
    save()
    sendReport(0, Result.Ok, 0)
    basic.showIcon(IconNames.Yes)
    basic.pause(500)
}

function reason(p: string): Result {
    return p == "L" ? Result.Lid : p == "B" ? Result.Bowl : p == "K" ? Result.Knocked : p == "F" ? Result.Food : Result.Ok
}

// 執行網頁指令，格式是「編號,種類,參數…」。編號是 2000-01-01 起算的台灣時間秒數，用來擋掉過期和重複的指令
function runCommand(line: string) {
    const p = line.split(",")
    const id = parseInt(p[0])
    if (p.length < 2 || !(id > lastCommand)) return
    // 先保存再執行，過期的也算。重新開機後收到同一則指令也不會再做一次
    lastCommand = id
    settings.writeNumber("cmd", id)
    if (!Clock.fromNetwork() || Math.abs(Math.idiv(id, 60) - Clock.now()) > COMMAND_TTL_MINUTES) {
        sendReport(id, Result.Expired, 0)
        return
    }
    const kind = p[1]
    let result = Result.Ok
    let done = 0
    if (kind == "F" || kind == "T") {
        const before = problem()
        // F,1 是使用者在網頁上確認過要再餵一次
        if (kind == "F" && p[2] != "1" && plan.recentlyFed(Clock.now())) {
            result = Result.Recent
            record(Kind.Refused, 0)
        } else if (before != "") {
            result = reason(before)
            record(Kind.Blocked, 0)
            beep(262, 300)
        } else if (kind == "F") {
            done = feed(Kind.Manual)
        } else {
            done = dispense()
            record(Kind.Test, done)
            report(done)
        }
        if (result == Result.Ok && done < Config.pulses()) result = reason(unsafe())
    } else if (kind == "S") {
        const at = line.indexOf(",S,")
        if (Config.apply(line.substr(at + 3))) {
            configured()
            // 改設定不補餵已經過去的餐，但保留防重複紀錄
            plan.lastMeal = Clock.now()
            save()
            closeGate()
            basic.showIcon(IconNames.Yes)
            shown = "*"
        } else result = Result.Invalid
    } else if (kind == "A") {
        // 試轉角度，2 秒後回到關閉位置
        const angle = p.length == 3 ? parseInt(p[2]) : -1
        if (angle >= 0 && angle <= 180) {
            moveGate(angle, 2000)
            closeGate()
        } else result = Result.Invalid
    } else if (kind == "U") {
        record(Kind.Status, 0)
    } else if (kind == "R") {
        control.reset()
    } else result = Result.Invalid
    sendReport(id, result, done)
}

function runSchedule() {
    if (Config.paused()) {
        plan.lastMeal = Clock.now()  // 恢復後不補餵暫停期間的餐
        return
    }
    const action = plan.poll(Clock.now())
    if (action == Planner.Action.Skip) {
        save()
        record(Kind.Skipped, 0)
    } else if (action == Planner.Action.Missed) {
        save()
        record(Kind.Missed, 0)
        beep(262, 1000)
    } else if (action == Planner.Action.Feed) {
        if (problem() == "") {
            feed(Kind.Meal)
            return
        }
        if (blockedSlot != plan.slot) {
            blockedSlot = plan.slot
            record(Kind.Blocked, 0)
        }
        if (Clock.since(lastAlarm) >= 60000) {
            lastAlarm = input.runningTime()
            beep(523, 200)
            beep(392, 400)
        }
    }
}

// 開機後第一次取得時間，接回斷電前的紀錄。
// 兩天以上的舊紀錄，或沒連網時留下、沒有真實日期的紀錄，都不採用
function restore(now: number) {
    const meal = settings.exists("meal") ? settings.readNumber("meal") : -1
    if (meal > now - 2880 && meal <= now) {
        plan.lastFeed = settings.readNumber("feed")
        plan.lastMeal = meal
        today = settings.readNumber("today")
        todayAt = settings.readNumber("day")
    } else {
        plan.restart(now)
        // 紀錄比現在還晚，可能是這次的時間有錯，先不覆蓋
        if (meal <= now) save()
    }
}

// 每次從網路取得時間時執行。NIST 的回應沒有加密驗證，時間突然跳太多就不採用
function networkTime(seconds: number): boolean {
    if (Clock.fromNetwork() && Math.abs(Math.idiv(seconds, 60) - Clock.now()) > MAX_DRIFT_MINUTES) return false
    const first = !Clock.isSet()
    const by = Clock.setNetwork(seconds)
    const now = Clock.now()
    if (first) {
        restore(now)
    } else {
        plan.shift(by)
        // 用實際經過的時間重算，時鐘改變不會讓防重複失效
        if (fedAt != -1 && plan.lastFeed >= 0) plan.lastFeed = now - Math.idiv(Clock.since(fedAt), 60000)
        todayAt += Math.idiv(by, 1440)
    }
    if (!announced) {
        announced = true
        record(Kind.Status, 0)
        sendReport(0, Result.Ok, 0)
    }
    return true
}

if (settings.exists("cfg") && Config.apply(settings.readString("cfg"))) configured()
pins.setAudioPinEnabled(false)  // V2 的聲音預設也會送到 P0，會干擾伺服馬達
pins.setPull(PIN_BOWL, PinPullMode.PullUp)
pins.setPull(PIN_FOOD, PinPullMode.PullUp)
pins.setPull(PIN_LID, PinPullMode.PullUp)
pins.setPull(PIN_TOUCH, PinPullMode.PullNone)
closeGate()

input.onButtonPressed(Button.A, function () { pressedA = true })
input.onButtonPressed(Button.B, function () { pressedB = true })
input.onButtonPressed(Button.AB, function () { pressedAB = true })
input.onLogoEvent(TouchButtonEvent.LongPressed, function () { pressedLogo = true })

Net.begin(networkTime)

basic.forever(function () {
    Clock.tick()
    Net.tick()
    readTouch()
    if (Math.abs(input.acceleration(Dimension.Strength) - 1023) > Config.knock()) disturbed()

    if (pressedAB) setup()
    else if (pressedLogo) testFeed()
    else if (pressedA && Clock.isSet()) manualFeed()
    else if (pressedB && Clock.isSet()) showStatus()
    else if (pressedA || pressedB) say("A+B")  // 還沒有時間，提示先按 A+B 設定
    pressedA = false
    pressedB = false
    pressedAB = false
    pressedLogo = false

    const line = Net.command()
    if (line != "") runCommand(line)

    // 沒有可信的時間就不自動餵食
    if (Clock.isSet()) {
        Clock.tick()
        runSchedule()
    }
    watchSensors()
    if (Clock.since(statusAt) >= STATUS_EVERY_MS) record(Kind.Status, 0)

    const p = problem()
    if (!Clock.isSet()) show("T")
    else if (p != "") show(p)
    else if (Config.paused()) show("P")
    else if (shown != (Net.online() ? "online" : "offline")) {
        // 大愛心代表已連網，小愛心代表離線但照常餵食
        shown = Net.online() ? "online" : "offline"
        basic.showIcon(Net.online() ? IconNames.Heart : IconNames.SmallHeart)
    }
    basic.pause(100)
})
