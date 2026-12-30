# KSB039 Wi-Fi 測試

> 狀態：編譯與電腦模擬通過，待實機測試

依序測試：連上 Wi-Fi → 抓時間 → 上傳到 ThingSpeak。只需要 micro:bit、KSB039 和 USB 線，不用接任何感測器。

## 準備 ThingSpeak

1. 登入 <https://thingspeak.mathworks.com>，按 **New Channel**。
2. 8 個欄位依序填 `portions`、`event`、`lid`、`bowl`、`food`、`knocks`、`today`、`temperature`，全部勾選後存檔。餵食器共用這個 Channel。
3. 到 **API Keys** 頁籤，複製 **Write API Key**。

模組的官方指令使用未加密的 HTTP，同一個網路上的人可能看到這組 Key，並寫入假資料。因此請開一個專用的 Channel，只用 **Write API Key**，不要填帳號密碼或其他 Key。專題結束或懷疑外洩時，在 API Keys 頁籤重新產生一組。

## 燒錄

1. 複製 `secrets.example.ts` 成 `secrets.ts`，填入 Wi-Fi 名稱、密碼和 Write API Key。
   - Wi-Fi 必須是 2.4 GHz，不能是要用網頁登入的那種。iPhone 熱點要開啟「最大化相容性」。
   - 名稱和密碼避免 `&`、`=`、`?`、空白和中文，模組可能解析錯誤。
2. 在這個資料夾執行 `npx makecode build`。
3. USB 線接 **micro:bit**，把 `built/binary.hex` 拖進 `MICROBIT` 磁碟。

`secrets.ts` 和 `binary.hex` 都含有密碼，不要傳給別人。

## 執行

1. 拔掉 USB 線。micro:bit 的 LED 面朝上、A 鍵在左，插進 KSB039。
2. 指撥開關 **4、7 撥到 ON**，其他 OFF。
3. USB 線改接 **KSB039** 上方的 Micro USB 孔。只接 micro:bit 的 USB，Wi-Fi 模組可能沒有電。

| 螢幕 | 意思 | 處理方式 |
| --- | --- | --- |
| `1` | 正在連 Wi-Fi，最多約 30 秒 | |
| `2`，接著顯示時間 | Wi-Fi 成功，抓到台灣時間 | |
| `3`，最後打勾 | 資料已送出 | 到 ThingSpeak 確認有新的點，`event` 是 9、`temperature` 是晶片溫度 |
| `E0` | 沒填 Wi-Fi 名稱 | 檢查 `secrets.ts` |
| `E1` | 模組完全沒回應 | 檢查指撥開關 4、7 和 KSB039 供電 |
| `E2` | 模組有回應，但連不上 Wi-Fi | 檢查名稱、密碼、2.4 GHz |
| `E3` | 連上了，但抓不到時間 | 按 B 看原始文字；網路可能擋了連接埠 13 |
| `E4` | 時間成功，但沒填 API Key | 填好再燒錄一次 |

按 A 重測，按 B 捲動顯示模組傳回的原始文字。打勾只代表已送出，有沒有收到要以 ThingSpeak 網頁為準。兩次上傳至少間隔 15 秒。

## 資料來源

- [pxt-ksrobot-iot](https://github.com/kaise-ksrobot/pxt-ksrobot-iot)：模組指令與腳位
- [KSB039 IOT 官方說明](https://kaise-ksrobot.github.io/docs/ch/KSB/microbit/KSB039_IOT.html)：指撥開關與供電
- [ThingSpeak 授權說明](https://thingspeak.mathworks.com/pages/license_faq)：免費版限制
