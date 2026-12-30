/**
 * 智慧寵物定時定量餵食器
 * 份量是用電子秤事前校正的估算值，不是即時秤重。
 */

// ---- 可以自行調整的設定 ----
const MEALS = [8 * 60, 18 * 60]  // 餵食時間：08:00、18:00
const GRACE_MINUTES = 30         // 時間到卻不能餵時，最多等多久
const MIN_GAP_MINUTES = 120      // 這段時間內餵過就不再餵
const SERVO_CLOSED = 10          // 閘門關閉角度
const SERVO_OPEN = 85            // 閘門開啟角度
const OPEN_MS = 500              // 每次開閘時間
const CLOSE_MS = 450             // 每次關閘後的等待時間
const DEFAULT_PULSES = 2         // 每餐開閘次數，可在機器上修改
const KNOCK_MG = 500             // 撞擊靈敏度，越小越敏感
const KNOCK_HOLD_MS = 3000       // 被碰撞或抓扒後，要穩定多久才出料
const WAIT_SAFE_MS = 10000       // 出料中途遇到異常，最多等多久

// ---- 腳位，與 README 的接線表一致 ----
const PIN_SERVO = AnalogPin.P0
const PIN_SERVO_OFF = DigitalPin.P0
const PIN_BOWL = DigitalPin.P1   // 食碗壓住開關 = 0
const PIN_FOOD = DigitalPin.P2   // 紅外線偵測到飼料 = 0
const PIN_TOUCH = DigitalPin.P8  // 觸摸模組被碰到 = 1，可不接
const PIN_LID = DigitalPin.P16   // 上蓋磁鐵靠近磁簧開關 = 0

const plan = new Planner.Plan(MEALS, GRACE_MINUTES, MIN_GAP_MINUTES)
let pulses = DEFAULT_PULSES
let pressedA = false
let pressedB = false
let pressedAB = false
let pressedLogo = false
let knockAt = -KNOCK_HOLD_MS
let lastAlarm = -60000
let shown = ""

function two(n: number): string {
    return (n < 10 ? "0" : "") + n
}

function hhmm(stamp: number): string {
    const m = stamp % 1440
    return two(Math.idiv(m, 60)) + ":" + two(m % 60)
}

function log(event: string) {
    serial.writeLine((Clock.isSet() ? hhmm(Clock.now()) : "--:--") + "," + event)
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
    settings.writeNumber("pulses", pulses)
}

function moveGate(angle: number, wait: number) {
    pins.servoWritePin(PIN_SERVO, angle)
    basic.pause(wait)
}

function closeGate() {
    moveGate(SERVO_CLOSED, CLOSE_MS)
    pins.digitalWritePin(PIN_SERVO_OFF, 0)  // 停止控制訊號，避免馬達抖動發熱
}

// 出料途中也要成立的條件。回傳空字串代表正常
function unsafe(): string {
    if (pins.digitalReadPin(PIN_LID) != 0) return "L"
    if (pins.digitalReadPin(PIN_BOWL) != 0) return "B"
    if (pins.digitalReadPin(PIN_TOUCH) == 1) knockAt = input.runningTime()
    if (Math.abs(input.runningTime() - knockAt) < KNOCK_HOLD_MS) return "K"
    return ""
}

// 開始出料前的完整檢查
function problem(): string {
    const p = unsafe()
    if (p != "") return p
    return pins.digitalReadPin(PIN_FOOD) != 0 ? "F" : ""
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
    while (done < pulses && waitSafe()) {
        show("" + (pulses - done) % 10)
        moveGate(SERVO_OPEN, OPEN_MS)
        closeGate()
        done++
    }
    return done
}

function report(done: number) {
    if (done == pulses) {
        basic.showIcon(IconNames.Yes)
        music.playTone(880, 150)
    } else {
        basic.showIcon(IconNames.No)
        music.playTone(262, 600)
    }
    basic.pause(1000)
    shown = "*"
}

function feed(why: string) {
    const done = dispense()
    if (done > 0) {
        plan.fed(Clock.now())
        save()
    }
    log(why + "," + done + "/" + pulses)
    report(done)
}

function manualFeed() {
    const now = Clock.now()
    if (plan.recentlyFed(now)) {
        log("manual,refused")
        basic.showIcon(IconNames.No)
        basic.pause(500)
        say("FED " + (now - plan.lastFeed) + "m")
        return
    }
    const p = problem()
    if (p != "") {
        log("manual,blocked " + p)
        music.playTone(262, 300)
        return
    }
    feed("manual")
}

// 測試與校正用：不受防重複限制，也不列入餵食紀錄
function testFeed() {
    for (let i = 3; i > 0; i--) {
        show("" + i)
        basic.pause(1000)
    }
    const p = problem()
    if (p != "") {
        log("test,blocked " + p)
        music.playTone(262, 300)
        return
    }
    const done = dispense()
    log("test," + done + "/" + pulses)
    report(done)
}

function showStatus() {
    let s = hhmm(Clock.now()) + " NEXT " + hhmm(plan.next(Clock.now()))
    if (plan.lastFeed >= 0) s += " LAST " + hhmm(plan.lastFeed)
    say(s)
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

function setup() {
    const m = Clock.now() % 1440
    const hour = askDigit("H", Math.idiv(m, 60), 0, 23)
    const tens = hour < 0 ? -1 : askDigit("M", Math.idiv(m % 60, 10), 0, 5)
    const ones = tens < 0 ? -1 : askDigit("m", m % 10, 0, 9)
    const count = ones < 0 ? -1 : askDigit("P", pulses, 1, 20)
    shown = "*"
    pressedAB = false
    if (count < 0) return
    pulses = count
    Clock.set(hour, tens * 10 + ones)
    plan.restart(Clock.now())
    save()
    log("setup,pulses " + pulses)
    basic.showIcon(IconNames.Yes)
    basic.pause(500)
}

function runSchedule() {
    const action = plan.poll(Clock.now())
    if (action == Planner.Action.Skip || action == Planner.Action.Missed) {
        save()
        log(action == Planner.Action.Skip ? "meal,skipped" : "meal,missed")
        if (action == Planner.Action.Missed) music.playTone(262, 1000)
        return
    }
    if (action != Planner.Action.Feed) return
    const p = problem()
    if (p == "") {
        feed("meal")
    } else if (Math.abs(input.runningTime() - lastAlarm) >= 60000) {
        lastAlarm = input.runningTime()
        log("meal,blocked " + p)
        music.playTone(523, 200)
        music.playTone(392, 400)
    }
}

pins.setAudioPinEnabled(false)  // V2 的聲音預設也會送到 P0，會干擾伺服馬達
pins.setPull(PIN_BOWL, PinPullMode.PullUp)
pins.setPull(PIN_FOOD, PinPullMode.PullUp)
pins.setPull(PIN_TOUCH, PinPullMode.PullDown)
pins.setPull(PIN_LID, PinPullMode.PullUp)
closeGate()

input.onButtonPressed(Button.A, function () { pressedA = true })
input.onButtonPressed(Button.B, function () { pressedB = true })
input.onButtonPressed(Button.AB, function () { pressedAB = true })
input.onLogoEvent(TouchButtonEvent.LongPressed, function () { pressedLogo = true })

Clock.begin()
if (settings.exists("pulses")) pulses = settings.readNumber("pulses")
if (Clock.isSet() && settings.exists("meal")) {
    plan.lastFeed = settings.readNumber("feed")
    plan.lastMeal = settings.readNumber("meal")
} else {
    plan.restart(Clock.now())
}
log("boot," + (Clock.hasRtc() ? "DS3231" : "no RTC"))

basic.forever(function () {
    Clock.tick()
    if (Math.abs(input.acceleration(Dimension.Strength) - 1023) > KNOCK_MG) {
        if (Math.abs(input.runningTime() - knockAt) >= KNOCK_HOLD_MS) log("knock")
        knockAt = input.runningTime()
    }

    if (pressedAB) setup()
    else if (pressedLogo) testFeed()
    else if (pressedA && Clock.isSet()) manualFeed()
    else if (pressedB && Clock.isSet()) showStatus()
    pressedA = false
    pressedB = false
    pressedLogo = false

    // 沒有可信的時間就不自動餵食
    if (Clock.isSet()) runSchedule()

    const p = problem()
    if (!Clock.isSet()) show("T")
    else if (p != "") show(p)
    else if (shown != "") {
        basic.showIcon(IconNames.SmallHeart)
        shown = ""
    }
    basic.pause(100)
})
