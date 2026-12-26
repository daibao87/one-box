# 給 AI 助手的專案說明

併一箱是離島湊免運的揪團平台：Cloudflare Workers + D1，前端是原生 JavaScript。

## 指令

- `npm run dev`：本機啟動，網址是 http://localhost:8787
- `npm test`：單元、API、e2e 全部測試。改完程式一定要通過才能提交

## 規則

- 金額一律用整數元，時間一律用毫秒整數。
- 運費與流程的規則只寫在 `public/rules.js`，前後端共用，不要複製第二份。
- 改變團或訂單狀態時，條件要寫進 SQL 的 `WHERE`，再檢查 `meta.changes`；不要只靠先讀後寫。
- 使用者輸入的內容用 `h()` 放進畫面，不可以用 `innerHTML`。
- 新增欄位時想清楚外人、團員、主揪各看得到什麼，並補進隱私測試。
- 改資料表要新增 `migrations/` 檔案，不要修改已經存在的。
- 不要提交 `.dev.vars`、金鑰或真實個資。
