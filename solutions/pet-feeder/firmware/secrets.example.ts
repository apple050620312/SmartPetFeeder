// 複製成 secrets.ts 再填寫。secrets.ts 和編譯出的 HEX 都含有密碼，不要分享。
const WIFI_SSID: string = ""        // Wi-Fi 名稱，必須是 2.4 GHz
const WIFI_PASSWORD: string = ""    // Wi-Fi 密碼
const THINGSPEAK_KEY: string = ""   // ThingSpeak 的 Write API Key，留空就跳過上傳
// 即時狀態與網頁控制用，兩個都要填，留空就只上傳 ThingSpeak
const CONTROL_SECRET: string = ""   // 指令簽章的金鑰，16 個小寫十六進位字，要和網站的 CONTROL_SECRET 相同
const LIVE_URL: string = ""         // 網站的網址，例如 http://名稱.帳號.workers.dev/u。只能用 http
