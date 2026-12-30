# 餵食器網頁控制台

<https://petfeeder.sange.ge>

顯示餵食器狀態、今日出料、近 7 天圖表和事件紀錄，每 15 秒更新。**任何人都能查看，輸入密碼登入後才能控制。**所有 Key 都留在後端，不會出現在網頁上。

| 檔案 | 用途 |
| --- | --- |
| `worker.js` | 後端：讀取 ThingSpeak、檢查登入、送出指令 |
| `auth.js` | 指令簽章，要和 `../firmware/auth.ts` 一致 |
| `public/control.js` | 控制按鈕、設定表單與登入 |
| `public/config.js` | 設定的範圍與格式，要和 `../firmware/config.ts` 一致 |
| `public/model.js` | 狀態與紀錄整理 |
| `public/preview.png` | 分享網址時的預覽圖 |
| `wrangler.jsonc` | 佈署設定與 Channel ID |

登入 30 天後失效，更換 `CONTROL_PASSWORD` 會讓所有人登出。每個 IP 每分鐘最多試 5 次密碼。

## 佈署

先建立 `.dev.vars`（已被 Git 忽略），本機測試也用這個檔案：

```
THINGSPEAK_KEY=主 Channel 的 Read API Key
CONTROL_READ_KEY=控制用 Channel 的 Read API Key
CONTROL_WRITE_KEY=控制用 Channel 的 Write API Key
CONTROL_PASSWORD=登入密碼
SESSION_SECRET=隨機的長字串
CONTROL_SECRET=和 firmware/secrets.ts 相同的簽章金鑰
```

再設定有 Workers 編輯權限的 Cloudflare API Token，不要寫進檔案：

```powershell
$env:CLOUDFLARE_API_TOKEN = "你的 Token"
$env:CLOUDFLARE_ACCOUNT_ID = "你的帳號 ID"
npx wrangler deploy --secrets-file .dev.vars
```

網址改變時，`public/index.html` 開頭的預覽網址也要一起改。

本機執行 `npx wrangler dev`，測試執行 `node --test ../tests/web.test.mjs`。
