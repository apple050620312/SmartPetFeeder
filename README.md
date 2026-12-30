# 智慧寵物定時定量餵食器

用 micro:bit V2 和 KSB039 做的餵食器：上網校時、定時定量出料，並把紀錄傳到 ThingSpeak，也能從網頁控制。上蓋沒關、食碗不在、沒有飼料或機身被抓扒時不出料。

**網頁控制台：<https://smartpetfeeder.apple050620312.workers.dev>**

任何人都能查看狀態與紀錄，輸入密碼登入後可以遠端餵食、調整時間與份量。

接線、燒錄、操作與測試結果都在 [`solutions/pet-feeder/`](solutions/pet-feeder/)。

![接線圖](solutions/pet-feeder/wiring.svg)

## 這個專案怎麼運作

你給目標和材料，agent 給整套方案：接線、程式碼、可燒錄的 HEX、組裝與測試步驟。

## 使用方式

1. 在 [`goals/`](goals/) 新增一個檔案，寫下想做的東西。可以複製 [`_template.md`](goals/_template.md)，只寫一句話也行。
2. 在 [`inventory/items.md`](inventory/items.md) 列出手邊的東西。懶得打字就把照片放進 `inventory/photos/`。
3. 在這個資料夾開啟 Claude Code 或 Codex，說「做 goals/檔名」。
4. 成品會在 `solutions/<名稱>/`，照裡面的 `README.md` 接線和燒錄。

| 資料夾 | 內容 | 誰來寫 |
| --- | --- | --- |
| `goals/` | 想達成的目標 | 你 |
| `inventory/` | 手邊有的東西 | 你，agent 可從照片補上 |
| `solutions/` | 做好的整套方案 | agent |

## 第一次使用

需要 Node.js。在專案根目錄執行：

```powershell
npm install
```
