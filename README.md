# 嶺南大學香港同學會小學｜臨時校務與簡單回條板 (`luaaps-emergency-helper`)

專為嶺南大學香港同學會小學（LUAAPS）於 eClass 停機期間設計的零個人私隱臨時校務、功課提醒與簡單回條系統。正式線上環境採用獨立 Firebase Hosting 站點（`https://luaaps-bcp-helper.web.app`）、香港區（`asia-east2`）Cloud Functions Gen 2 後端與獨立命名空間 Firestore 資料庫；本機開發則使用 Node.js 內置 `node:sqlite` 執行完整全端環境。

## 系統架構

- 前端靜態頁面（`dist/`）：零外部依賴原生 HTML、CSS 與 ES 模組，全程以 `textContent` 安全建立介面，不含任何明文密碼、班碼、學生手冊碼或底層專案識別字串。
- 後端 API（`src/worker.js`、`functions/index.mjs`、`src/firestore-d1-adapter.js`）：所有 `/api/*` 請求由同源轉發至香港區後端執行，密碼雜湊、權限驗證、伺服器截止時間鎖定、防撞碼限速、原子化回條更新與復常清空核實皆由伺服器處理；前端瀏覽器直連 Firestore 權限於 `firestore.rules` 一律封鎖（`allow read, write: if false`）。
- 資料庫（Firestore `luaaps_bcp_*` 獨立集合／本機 `migrations/0001_init.sql`）：零個人資料結構（僅存班別尾號、退學空號、加密雜湊憑證、通告、回條選項與操作紀錄，絕不儲存學生姓名、電話或電郵）。
- 共用領域模組（`dist/domain.js`）：前後端共用同一份純領域規則（學校官網連結白名單檢查、外部網址攔截、通告編輯選項鎖定、12 班完成度矩陣、零姓名催交句與乾淨 UTF-8 BOM 試算表匯出）。

## 常用指令

需求環境：Node.js 22+。

```bash
# 1. 啟動本機完整全端伺服器（自動套用 SQLite 結構並載入本機示範資料，預設 http://127.0.0.1:4188）
npm start

# 2. 執行領域邏輯與真實後端整合測試（node:test + node:sqlite，零模擬）
npm test

# 3. 寫入本機示範資料並將測試碼輸出至本機忽略檔案 DEMO-CODES.local.txt
npm run seed:local

# 4. 部署至獨立 Firebase Hosting 站點與香港區 Cloud Functions
npm run deploy:firebase

# 5. 初始化線上獨立 Firestore 示範資料並將評估碼寫入本機忽略檔案 DEMO-CODES.local.txt
npm run seed:firebase
```

## 三個核心畫面

1. **家長主頁（免登入查閱全部公告與功課，1 步 6 位手冊碼簽回條）**
   - 頂部永久紅色防騙條固定顯示「零姓名電話・絕不收費・校務處 2776 8453」，點按即可展開完整防騙聲明。
   - 一鍵選擇班別（`1A` 至 `6B` 或 `全校`），手機首屏即時顯示今日及下個上課日放學時間與校服安排（特別放學日高亮覆蓋，過日自動還原）。
   - 簽署回條只須輸入學生手冊上的 6 位獨立家庭碼即可完成綁定（支援同一部手機最多切換 5 名同校弟妹）。各學號彼此隔離，無法互看其他同學回覆；遺失手冊時可單獨重設該學號而不影響全班。
   - 回條提交全程等待伺服器真實確認，斷網或逾時均會誠實顯示錯誤提示，絕不偽報成功。

2. **班主任與校隊老師工作台（只限本班或本隊權限）**
   - 單一登入框自動辨識班主任、校隊老師或校務處身份，使用 `HttpOnly` 工作階段 Cookie 保持登入，並設 5 次錯誤鎖定 15 分鐘機制。
   - 可快速發佈本班功課、默書、帶備提醒或簡單回條，並可隨時修改或封存自己發佈的項目（已有家長回覆時自動鎖定選項文字，防止統計錯配）。
   - 內置本班回條點算總覽、多次改動核對標記（`曾改動 N 次，請核對`）、一鍵複製零姓名未交學號催交句、下載乾淨對號試算表（`.csv`），以及單獨重設本班遺失手冊碼與列印 1 頁 A4 無名手冊碼紙條。

3. **校務處控制台（日常運作與設定退場分頁）**
   - 日常運作分頁：全校 12 班完成度一屏矩陣（點按任一班格即時展開未交學號與選項統計）、支援發給全校、指定年級、單一班別或校隊的通告發佈及修改、可編輯常規時間與換季校服，以及同日覆蓋防重複的特別放學日管理。
   - 設定、派碼與復常退場分頁：12 班有效尾號與退學空號設定、整班 A4 無名手冊碼紙條列印、教職員崗位碼單獨重設、校徽與試用標示開關、最近 50 條零個資操作紀錄、不含明文密碼的校務處交接單列印、全校完整備份（`.json`）下載，以及須二次輸入管理碼核實歸零的 eClass 復常一鍵清空功能。

## 專案檔案結構

```text
luaaps-emergency-helper/
├── dist/
│   ├── index.html               # 三畫面介面結構與獨立列印輸出容器
│   ├── style.css                # 暖調嶺南配色、長者可讀排版與三種列印模式
│   ├── app.js                   # 安全 DOM 介面渲染與三畫面互動邏輯
│   ├── domain.js                # 前後端共用純領域規則與試算表匯出
│   ├── api-client.js            # 輕量後端 API 呼叫封裝
│   └── assets/                  # 官方嶺小校徽 SVG 與網站圖示
├── functions/
│   ├── index.mjs                # 香港區 Cloud Functions Gen 2 後端入口
│   └── package.json             # 後端執行環境依賴
├── migrations/
│   └── 0001_init.sql            # 零個資 SQLite 資料表結構
├── src/
│   ├── worker.js                # 核心後端 API、權限檢查與安全標頭
│   └── firestore-d1-adapter.js  # Firestore 獨立命名空間轉接層
├── scripts/
│   ├── serve.mjs                # 本機 node:sqlite 全端開發伺服器
│   ├── sync-functions.mjs       # 部署前自動同步共用核心模組至 functions/
│   ├── seed-firestore.mjs       # 線上獨立 Firestore 種子資料初始化工具
│   └── seed-d1.mjs              # 本機 SQLite 初始化與示範資料工具
├── tests/
│   ├── domain.test.js           # 純領域規則單元測試
│   └── api.test.js              # 真實 SQLite 及 Firestore 轉接層整合測試
├── firestore.rules              # 封鎖前端直連之獨立安全規則
├── firebase.json                # 獨立站點與獨立 Functions Codebase 部署設定
└── package.json                 # 專案測試與部署指令
```
