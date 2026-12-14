# 地圖嵌入頁 ↔ 北科盒子 App 契約 v1

北科盒子 App 用 WKWebView 顯示這個頁面。頁面只畫地圖；外殼、時間選擇、面板、樓層切換都是原生的。
這份是契約正本，以 2026-12-11 的開工草案為底，補上實作細節：bundle_version 規則、簽章格式、事件時序、錯誤碼。
改介面要兩端一起改；不相容的改動要升 `bridge_major`，並在同一網域的 `/v2/` 另開一條發布路徑。

程式：`embed/src/main.js`（頁面入口）、`embed/src/bridge.js`（Bridge，DOM-free，有單元測試）、
`embed/scripts/`（建置、簽章、驗證、上傳）。嵌入頁直接 import 本 repo 的 `src/`，不經 npm，**不進 npm 套件**。

## 1. 發布（CDN）

基底 `https://map-embed.ntutbox.com/v1/`（專屬 R2 bucket `ntutbox-map-embed` 的自訂網域；物件鍵 `v1/…`）。
嵌入頁不放在共用的 cdn.ntutbox.com bucket：R2 權杖只能限到 bucket、不能限到前綴，共用時其他服務任何一把權杖外洩都能改寫
App 執行的頁面（簽章仍會擋下，但不該讓那條路存在）：

```
current.json                          唯一會變的物件（Cache-Control: public, max-age=300），最後才寫
manifest.<sha256 前 12 碼>.json        不可變（max-age=31536000, immutable）
bundles/<bundle_version>/<path>       不可變；index.html、assets/…
```

`current.json`：

```json
{"schema_version":1,"manifest":"manifest.67bf2da893ac.json","manifest_sha256":"<64 hex>",
 "signature":"<base64>","key_id":"<16 hex>"}
```

`manifest.<hash>.json`（`files` 依 path 排序）：

```json
{"schema_version":1,"bundle_version":"1.20261211.50309","engine_version":"0.13.0","bridge_major":1,
 "entry":"index.html","published_at":"2026-12-11T05:03:20.120Z",
 "files":[{"path":"assets/index-BPmqIy71.js","sha256":"<64 hex>","bytes":651818}, …]}
```

- **bundle_version** ＝ `<bridge_major>.<UTC 日期 YYYYMMDD>.<UTC 時分秒 HHMMSS 當整數>`，取自建置那個 commit 的
  commit 時間（`git log -1 --format=%cI`）。例：2026-12-11 05:03:09Z → `1.20261211.50309`（時分秒去掉前導零，semver 不允許）。
  - 單調遞增：main 上每個新 commit 的時間都比前一個晚，版本就比較大。比較時三段都當整數比（semver 的 x.y.z 比較）。
  - 跟引擎版本的對應：manifest 的 `engine_version` 是建置時 `package.json` 的版本；要知道確切程式碼就看那個時間的 main。
  - 同一個 commit 重建，版本相同；上傳時已存在的檔案內容不同會直接失敗（見 §1 上傳）。
  - 本地可用 `EMBED_BUNDLE_VERSION=x.y.z` 覆寫（只給測試用）。
- **路徑規則**（App 與 `verify.mjs` 都檢查）：相對路徑、`/` 分隔、不得有 `..`、`.`、空段、開頭 `/`、反斜線、`%`、控制字元，
  且等於自己正規化後的結果。manifest 之外的檔案不得出現在 bundle 目錄。
- **簽章**：Ed25519，簽 manifest 檔的**原始位元組**（就是 CDN 上那個檔，不重新序列化），`signature` 是 64 位元組簽章的標準 base64。
  - `key_id` ＝ 原始 32 位元組公鑰的 SHA-256 前 8 位元組，hex（16 字元）。App 內建「key_id → 公鑰」清單，輪替時先在 App 加新公鑰。
  - CryptoKit：`Curve25519.Signing.PublicKey(rawRepresentation: base64 解出的 32 位元組).isValidSignature(sig, for: manifestBytes)`。
  - 私鑰（PKCS#8 PEM）只在 GitHub Environment `cdn-embed` 的 secret；`embed/scripts/keygen.mjs` 產生，見 `docs/RELEASING.md`。
  - 建置與簽章分開：`build.mjs`（Vite、Rollup、plugin 在這裡跑）永遠產出未簽章版本，環境裡有私鑰就直接失敗；
    `sign.mjs` 只用 node:crypto／node:fs 對完成的 dist 簽章。CI 裡私鑰只出現在簽章那一步的 env，安裝用 `npm ci --ignore-scripts`。
- **未簽章版本**：沒有私鑰時（本地、App 內建版）`signature` 與 `key_id` 是 `null`，`dist/` 多一個 `UNSIGNED` 檔。
  App 對內建版不驗簽章（它在 App 簽章範圍內）；CDN 上的版本一律要驗，`null` 就是不合格。上傳腳本拒絕上傳未簽章的 dist。
- **上傳順序**：bundle 檔案 → manifest → `current.json`。已存在的不可變物件：內容相同（物件 metadata `sha256`）就略過，不同就中止。
  舊版本不刪（App 可能正在下載）。上傳前先讀線上的 `current.json`：線上版本比這次新就拒絕（在舊 commit 上 Re-run 不會把 pointer 指回舊版）。
- **已知限制**：`current.json` 本身沒有簽章，也沒有有效期限。能改 CDN 的人可以讓 App 停在某個舊的、但簽章合法的版本
  （凍結），簽章擋不下來。降版由 App 端擋：本機記錄接受過的最高版本（highestAccepted），比它舊的 CDN 版本一律不換。
  要擋凍結，得對 pointer 簽章並加 `expires`，App 過期就不信；目前先不做。

## 2. App 端選版與更新

- App bundle 內建一份完整嵌入頁（`embed/dist/` 整包，同上結構）當保底。
- 背景檢查（App 回前景或開地圖時，最多每 6 小時一次，ETag）：current.json → 驗 manifest sha256 與簽章 → `schema_version==1` 且
  `bridge_major` 是 App 支援的 → 下載所有檔案到暫存、逐檔驗 sha256 與大小、檢查路徑規則 → 原子搬到
  `Application Support/MapEmbed/<bundle_version>/` → 更新指標；保留前一版，更舊的刪掉。
- 開地圖時用：已下載且未被標壞、bridge 相容、版本高於內建的那份；否則內建版。開地圖不等網路。
- 退回：載入後 8 秒內沒收到 `ready`，或收到 `error{fatal:true}` → 該 `bundle_version` 標壞（持久化）、改用上一份或內建版重載、
  送一個統計訊號。`ready` 只代表頁面載入並畫出第一幀，**不等資料**，所以慢網路不會被當成版本壞掉。
  **只有 `fatal:true` 代表頁面本身壞了**；資料抓不到、WebGL 不可用都是 `fatal:false`（§4 錯誤碼）。

## 3. 載入與隔離

- 自訂 scheme `ntutbox-map`（WKURLSchemeHandler），頁面與資料都在 `ntutbox-map://app` 這一個 origin（不需要 CORS）：
  - `ntutbox-map://app/bundle/<path>` → 選定版本的檔案；入口頁是 `ntutbox-map://app/bundle/<entry>`（`index.html`，資源用相對路徑
    `./assets/…`）。拒絕 `..`、絕對路徑、manifest 沒列出的檔。
  - `ntutbox-map://app/data/campus/v1/<path>` → App 原生代抓 `https://cdn.ntutbox.com/campus/v1/<path>`（App 的 UA、ETag、本地快取，離線讀快取）。
  - 2026-12-11 修正：開工草案原本是 `ntutbox-map://bundle/` 與 `ntutbox-map://data/` 兩個 host，在 WebKit 是兩個 origin。
- 頁面判斷 `location.protocol === 'ntutbox-map:'` 時，資料基底固定是 `ntutbox-map://app/data/campus/v1`（`embed/src/main.js` 的 `DATA_BASE`），
  用 `campusCdnSource` 讀：每次開頁讀 `current.json` → 它指的 `manifest.<hash>.json` → `buildings.<hash>.json` → 用到的那棟各層
  `indoor/<棟>/<層>.<hash>.json`（格式 `docs/DATA-FORMAT.md`）。只有 `current.json` 會變，帶雜湊的檔可以永久快取。
  fetch 用預設設定（不帶 credentials）。
- WebView 只允許 `ntutbox-map://` 導覽；其他一律取消。http(s) 子資源一律擋（content rule list）。頁面本身不載任何 http(s) 資源、不載 GLB（建置時把 three 的 GLTFLoader 換成空殼，bundle 裡沒有它）。

## 4. Bridge v1

### App → 頁面

`window.ntutboxMap.<method>(args)`，以 `callAsyncJavaScript` 呼叫。每個方法回傳 Promise：

- 成功 `{ok: true}`；做不到 `{ok: false, code}`（不丟例外，code 見下表）。
- **參數不合法才 reject**（`BridgeArgumentError`，`code: "invalid-argument"`，訊息說明哪個欄位）；那是 App 的 bug。
- 呼叫依序排隊執行（一次一個）。引擎飛行動畫中拒絕的指令會自動重試，最多約 2.5 秒，仍不行回 `busy`。
- 頁面還沒建好地圖（資料抓不到）時，導覽類方法會先重試載入；仍失敗回 `not-loaded`，並送一個 `error`。

| 方法 | 參數 | 行為 | `ok:false` 的 code |
|---|---|---|---|
| `configure` | `{colorScheme?:"light"\|"dark", locale?:"zh-Hant"\|"zh-Hans"\|"en", insets?:{top,right,bottom,left}, floorBadge?:"counts"\|"name", facilityStyle?:"full"\|"muted", selectable?:"classrooms"\|"named"\|"all"}` | 可重複呼叫，只改有給的欄位。`selectable`（v1 可選，`"classrooms"`｜`"named"`｜`"all"`，預設 classrooms）：點一下能選取哪些空間（空教室模式只有教室；找地點模式用 named＝有名稱的空間），不重建地圖、不改視角。`facilityStyle`（v1 可選，`"full"`｜`"muted"`，預設 full）：設施圖示的強調程度，muted 給空教室模式（標準取景時圖示縮成約 80%，顏色與不透明度不變，放大到 1.5 倍時漸變回完整大小），不重建地圖。`floorBadge`（v1 可選，預設 `counts`）：整棟圖的樓層徽章顯示「4F · 5/12 沒排課」或只有「4F」（面板已列數字時用 `name`；舊版頁面不認得這個欄位，會照常顯示數字）。insets（px，原生面板蓋住的範圍）只重新取景；色彩模式、語系或 `floorBadge` 改變會重建地圖，停在原本的視圖、樓層與選取（不送事件，App 已知道狀態） | `mount-failed` |
| `showCampus` | `{animated?=true, frame?: "building"\|"campus"}` | 校園層。`frame`（v1 可選）：`"building"`（預設）落在剛離開的那棟、拉近，跟手勢縮小退出一樣；`"campus"` 取景整個校園（扣 insets、留 16 px），給「‹ 全校」這類明確回全校的按鈕；已在校園層時給 `"campus"` 會重新取景全校 | `not-loaded` `busy` |
| `showBuilding` | `{building, floor?: string\|null, scrollTo?: string, animated?=true}` | `floor` 省略或 `null`＝整棟爆炸圖，否則單層。整棟圖以寬度取景（高樓超出部分上下捲動）；`scrollTo`（v1 可選，樓層 ID）把該層捲到可見區中央，沒給就是 1F（沒有 1F 時最低一層），捲動範圍會被兩端夾住；已在整棟圖時給 `scrollTo` 就只捲動 | `unknown-building` `unknown-floor` `not-loaded` `busy` |
| `focusRoom` | `{room, animated?=true}` | 飛到該層、選取該間，落地後把它平移到可見區正中央（扣掉 insets）。`room` 為 `棟/層/門牌` | `unknown-building` `unknown-floor` `unknown-room`（已飛到該層，但地圖上沒有這間的多邊形） `not-loaded` `busy` |
| `refit` | `{animated?=true}` | （v1 可選）以目前的 insets 把目前層級套回標準視角，面板高度改變（收起、展開）後呼叫：校園層整校入框；整棟圖依寬度取景，目前在可見區中央的樓層維持在中央；單層正門朝下、整層入框，有選取教室時讓它留在可見區內。`configure` 改 insets 只做最小的調整（選取的教室被蓋住才移），要重新置中用 `refit` | `not-loaded` `busy` |
| `resetHeading` | `{animated?=true}` | 使用者旋轉過（`view.rotated` 為 true）時轉回標準方向：單層正門朝下、校園北朝上，位置與縮放不變。落地後送 `view{rotated:false}`；沒旋轉時什麼都不做 | `not-loaded` |
| `setOccupancy` | `{rooms: {[room]: "free"\|"soon"\|"busy"\|"unknown"} \| null}` | 只重新上色（房間集合改變時重建該棟幾何，視圖不動）；`null` 清除。地圖重建（configure）後會沿用 | — |
| `setSelection` | `{room: string\|null}` 或 `{place: string\|null}`（二擇一） | 標示選取，不移動地圖；`null` 清除（教室與校園層的大樓都清）。`room`：只在目前顯示的那一層。`place`（v1 可選，地點 ID，與之後的 `focusPlace` 同一套）：棟 ID（`"A3T"`）在校園層把那棟標示成「點過一下」的樣子（再點一下就飛進去），教室 ID（`"A3T/4F/402"`）同 `room`；層 ID（`"A3T/4F"`）不能選。要移動用 `focusRoom`。指令設定的選取不回送 `select` | `not-visible`（不在對應的層級／樓層） `unknown-room` `unknown-building` `unsupported-place` `not-loaded` |
| `focusPlace` | `{place, animated?=true}` | （v1 可選，見下「地點」）棟→整棟、層→單層、空間→飛到該層並選取、置中（研究室等非教室空間也可以；不回送 select）；戶外點 `{at}`→校園層以它為中心；`{at, building, floor}`→該層 | `unknown-place`（附 `places`）`not-loaded` `busy` |
| `fitPlaces` | `{places:[…], animated?=true}` | （v1 可選）能容納全部地點的最小層級：同一層→單層；同一棟→整棟圖，捲到第一個地點的樓層；跨棟或有戶外點→校園層框住那幾棟與點（扣 insets） | `unknown-place`（附 `places` 列出是哪幾個）`not-loaded` `busy` |
| `setMarkers` | `{group?="default", markers:[{id, place, style, label?}] \| null}` | （v1 可選）整組取代該 group 的標記，`null` 清除；各 group 互相獨立，也獨立於 occupancy 與選取，configure 重建後沿用。`style`：`target`（大頭針，主要目標）、`sequence`（帶 `label` 的序號圓，我的課的第幾堂）、`result`（小圓點，其他搜尋結果）、`muted`（灰色序號圓，上過的課）。`label` 最多 3 字，只放序號，不放文字。每個層級標在地點所在處：校園層標在建築上（同一棟多個合併成一個，序號以 · 相接，否則顯示數量）或戶外點；整棟圖標在該空間／樓層上；單層標在該層的空間或點上；同一個地點被多個 group 標記時只畫最重要的一個（target＞sequence＞result＞muted）。不畫路線、不畫資訊卡 | `unknown-place`（附 `places`）`too-many`（全部 group 合計上限 200） |
| `dispose` | — | 停止繪圖、移除監聽、釋放 WebGL context。之後所有方法回 `{ok:false, code:"disposed"}` | — |

`room` 鍵：`棟/層/門牌`（`A3T/5F/501`）；排課系統有、GIS 找不到位置的教室用 `棟/層/?代碼`，可以放進 `setOccupancy`
（計入該層統計），但 `focusRoom` 會回 `unknown-room`。

可選：App 可在 document start 注入 `window.__NTUTBOX_MAP_CONFIG__ = {colorScheme, locale, insets}`（同 `configure` 的參數），
頁面第一次建地圖就用它，省掉一次重建。沒注入時用 WebView 自己的 `prefers-color-scheme` 與 `navigator.language`
（`zh-Hant`／`zh-TW`／`zh-HK` → `zh-Hant`，`zh-Hans`／`zh-CN`／`zh-SG` → `zh-Hans`，其他 → `en`）。
頁面不等 `configure` 就開始建地圖，所以 App 不必先呼叫 `configure` 才會收到 `ready`。`configure` 在地圖還在建時就呼叫，
會直接套用在建出來的地圖上（不重建）；所以 App 收到 `ready` 立刻 `configure`，通常也不會多一次重建。

### 頁面 → App

`webkit.messageHandlers.ntutboxMap.postMessage({type, …})`

| type | 欄位 | 時機 |
|---|---|---|
| `ready` | `bundleVersion, engineVersion, bridgeMajor, bridgeMinor, capabilities` | 頁面載入、畫出第一幀後一次，不等資料（見下）。`capabilities` 列出 v1 之後新增、本頁支援的方法與參數（見下「能力」） |
| `view` | `level:"campus"\|"building"\|"floor"`，`building`（非校園時），`floor`（單層時），`rotated: bool` | 層級、大樓、樓層或旋轉狀態改變，不論是使用者手勢（縮放進出、點樓層、點空白退回、雙指旋轉）還是指令造成；相同內容不重送。第一個 `view` 也代表資料已到齊、地圖畫好 |
| `select` | `room: string\|null, building: string\|null, place: string\|null` | 使用者造成的選取改變。使用者點到教室（`{room, building}`）；選取消失（`{room:null, building:null}`：點掉，或因換層、回整棟、回校園而清掉，不論是手勢還是指令造成）；校園層被標示的大樓改變（`{room:null, building}`：點一下、放大到「準備進入」、從大樓退回校園時落在原本那棟） |
| `error` | `code, message, fatal` | 見錯誤碼表 |

- **指令直接造成的選取不回送 `select`**（`focusRoom`、`setSelection` 的選取與清除、重建後恢復選取）：App 自己發的指令，它已經知道。
  但導覽指令（`showBuilding`、`showCampus`）順帶清掉選取時會送 `{room:null}`，App 的教室卡片要跟著收。
  `setOccupancy` 後選取仍在也不重送。
- `rotated`：單層偏離「正門朝下」、或校園偏離「北朝上」超過約 2°。整棟圖不能旋轉，永遠 false。飛行中維持原值，
  不會在換層時閃一下。App 照 Apple 地圖的做法，只在 `rotated` 為 true 時顯示指北針按鈕，按了呼叫 `resetHeading`。
- `select` 另帶 `place`：被點空間的 campus spaceId（教室以外的空間也有；`room` 只有教室才填，其他是 `null`）。App 一律改用 `place`。
- 校園層：第一次點大樓只標示（送 `select{building}`），再點同一棟才飛進去（送 `view{level:"building"}`）。

**啟動時序**

1. 頁面腳本載入、Bridge 裝好（`window.ntutboxMap`）、畫出第一幀（雙 `requestAnimationFrame`）→ 送 `ready`。同時開始讀資料、建地圖。
2. 地圖畫好 → 送第一個 `view`（預設 `{level:"campus"}`）。**App 的載入畫面收到第一個 `view` 再撤**。`ready` 之前不送 `view`。
3. `ready` 之後馬上呼叫的方法會排隊，等第一次建地圖結束才執行。
4. 建地圖失敗時（都在 `ready` 之後）：
   - 資料抓不到（離線又沒快取）→ `error{code:"data-unavailable", fatal:false}`。之後任何導覽方法或系統恢復連線
     （`online` 事件）會再試，成功就送 `view`。
   - WebGL 不可用 → `error{code:"webgl-unavailable", fatal:false}`。App 顯示自己的替代畫面。
   - 建立引擎時的例外（程式壞了）→ `error{code:"mount-failed", fatal:true}`，App 標壞該版本並退回。
   - 處理或繪製資料時的例外（資料格式異常，不是版本壞了）→ `error{code:"data-error", fatal:false}`。
5. `ready` 之前任何未捕捉的例外 → `error{code:"script-error", fatal:true}`；之後的 → `fatal:false`。
   腳本根本沒載入（檔案壞、語法錯）→ 什麼都不送，8 秒逾時退回。

### 地點（focusPlace、fitPlaces、setMarkers 的 `place`）

與 places.json 同一套 ID（PLACES-DESIGN §3.2）：
- 棟 `"A3T"`、層 `"A3T/4F"`、空間＝campus spaceId 原樣（`"A3T/4F/402"`、`"CB/3F/301#2"`、`"GH/1F/~…"`）。
- 點 `{at:[x, y], building?, floor?}`：**EPSG:3826（TWD97）相對 buildings.json `frame.origin` 的公分**，x 向東、y 向北，
  跟 `indoor/*.json` 幾何的 `g`、places.json 的位置同一套（campus/v1 一律整數公分；頁面也接受小數）。例：原點東 1130 m、北 200 m＝`[113000, 20000]`。
- `poi:…` 由 App 查 places.json 換成空間或點再傳進來；頁面不讀 places.json，直接給 `poi:` 會回 `unknown-place`。

### 能力（ready 的 `capabilities`、`bridgeMinor`）

`bridgeMinor` 目前是 2。`capabilities`：`focusPlace` `fitPlaces` `markers` `markers.target` `markers.sequence` `markers.result`
`markers.muted` `selectable` `select.place` `refit` `resetHeading` `showBuilding.scrollTo` `showCampus.frame` `setSelection.place`
`configure.floorBadge` `configure.facilityStyle`。App 呼叫前先查；沒有的就退回 v1 的做法（focusPlace → focusRoom／showBuilding），
不把該版本標壞。舊頁面沒有這兩個欄位，視為 `[]`。

### 錯誤碼

| code | fatal | 意思 | App 建議處理 |
|---|---|---|---|
| `script-error` | `ready` 前 true，之後 false | 未捕捉的例外 | true：標壞該版本並退回 |
| `mount-failed` | true | 建立引擎時的非預期例外（啟動或 configure 重建時），資料還沒交給引擎 | 標壞該版本並退回 |
| `data-error` | false | 資料到了之後，整理或繪製時的例外（多半是資料格式異常） | 「地圖資料有問題」，不標壞版本 |
| `webgl-unavailable` | false | 裝置或 WebView 不能建立 WebGL | 原生替代畫面（清單） |
| `data-unavailable` | false | campus 資料（current.json／manifest／buildings.json）抓不到 | 「地圖資料暫時載入不了」，可重試 |
| `building-unavailable` | false | 某棟的樓層資料抓不到（`message` 前綴棟代號）；原本的畫面還在 | 短暫提示 |
| `floor-missing` | false | 某層檔案不存在（`message`：`棟/層: HTTP 狀態`） | 不用處理（記錄） |
| `engine-error` | false | 引擎回報的其他錯誤 | 記錄 |

## 5. 畫面原則

- 頁面**只畫地圖**：沒有任何自己的 HTML UI（按鈕、圖例、HUD、說明文字、載入動畫）。引擎的樓層列與指北針關掉
  （`createIndoorMap({chrome:false})`），樓層切換由原生呼叫 `showBuilding`。
- 地圖上的文字只留做決定用的：房號（不翻譯）、整棟圖的樓層徽章、1F 的正門標記、校園層的大樓簡稱。
  「xF–yF 沒有教室」跳層標記不畫。

  | | zh-Hant | zh-Hans | en |
  |---|---|---|---|
  | 樓層徽章（有 occupancy） | `3F · 5/12 沒排課` | `3F · 5/12 没排课` | `3F · 5/12 free` |
  | 樓層徽章（沒有 occupancy，或 `floorBadge:"name"`） | `3F` | `3F` | `3F` |
  | 正門 | 正門 | 正门 | Entrance |
  | 大樓 | 資料的 `short`（三教） | `short` 逐字轉簡體（`embed/src/strings.js`，缺字保留繁體） | 資料的 `shortEn`；該棟沒有時退回 `short` |

- 校園層沒有矩形底座：只畫建築陰影，落在頁面背景上（`ground:'shadow'`，淺色與深色都一樣）。
- 整棟圖只能上下捲動與縮放，不能左右拖（它是一列樓層；縮放時保持水平置中，只有垂直跟著捏合點）：`overviewPan:'vertical'`。
  以寬度取景（`overviewFit:'width'`），高樓不再縮成一小疊；捲動範圍扣掉 insets：最低層能捲到底部面板之上、最高層能捲到上緣之下。
  進入整棟一律以該棟重新取景，不沿用它在校園層的位置。
- 取景（校園、整棟、單層）都扣掉 insets 再留 16 px（`fitMargin`）；單層開場就是整層（`floorOverscan:1`）。
  單層以「該層自己的空間」取景（`floorFit:'spaces'`）：樓板常是整棟的建物輪廓（綜科上層樓遠小於它），只當背景參考。
- 研究室、辦公室等只標門牌，不標名稱（使用者的隱私決定）：頁面上的房號只來自 GIS 的門牌 `n`，空間名稱 `t` 不會畫到任何層級
  （只用來分設施類別與 `selectable:"named"` 的判斷）。e2e 檢查綜科 4F 畫面上沒有門牌以外的文字。
- 單層的設施只畫小圖示、沒有文字（不用翻譯）：樓梯、電梯、廁所、飲水、餐飲與商店五類，其他設施不標。
  無障礙電梯與無障礙／親子廁所在圖示右上角加一個輪椅小記號。歸類靠 GIS 代碼加名稱關鍵字（`embed/src/facilities.js`；
  `node embed/scripts/facilities-report.mjs` 列出每類實際比對到的名稱）。同一層、同一類、中心相距 8 m 內（連鎖）的設施合併成一個圖示，放在群組中心，群組裡有一處無障礙就帶記號
  （男女廁並排、成對的電梯只剩一個）；同名的飲水點或店家（一間餐廳被切成多塊）不論距離都算一組。門檻是 `MERGE_DISTANCE_M`。
  淡入以「目前層級的標準取景」（showBuilding／refit 開場的縮放）為基準：標準取景下一定完整顯示（不論大樓多大，
  CB 整層在 402×430 只有每公尺約 2.5 px），只有比它再縮小（0.95→0.7 倍）才淡出（`FADE_IN_RELATIVE`）。密度靠鄰近合併與讓位給房號控制（重疊時房號優先，設施之間 廁所＞電梯＞樓梯＞店家＞飲水）。
  校園層與整棟圖不顯示。
- 標籤避讓（`stickyLabels`）：已經在畫面上的標籤，不會被剛浮現的標籤擠掉；放大過程中標籤只會出現、不會「出現→消失→再出現」。
  房號（`roomLabels:'available-first'`）：沒排課／快有課的房號優先於有課的；放不下時先縮到 80%，仍放不下才藏。
- 狀態配色與排課站 `/rooms/` 一致：free 綠、soon 黃、busy 灰、unknown 淡灰。深色模式是另一組同語意的色
  （`embed/src/theme.js`、`embed/src/embed.css`），深色時頁面底色是 `#121316`，載入前也不會閃白。
- 不載 3D 模型（GLB）。

## 6. 本地開發與驗證

```bash
npm run snapshot:campus                 # 一次：campus 資料快照到 .cache/（用一般應用程式 UA）
CAMPUS_DATA=cache npm run dev           # 開發台 http://localhost:3000/dev/embed.html：按鈕模擬 App 呼叫每個方法，列出事件
npm run visual:embed                    # Playwright：iPhone 尺寸截圖到 /tmp/embed-shots，並端到端檢查方法與事件
npm run embed:build                     # 產出 embed/dist/（沒有 MAP_EMBED_SIGNING_KEY 時是未簽章版本）
npm run embed:verify                    # 照 App 的檢查驗 embed/dist；MAP_EMBED_PUBLIC_KEY 有給就驗簽章
```

在桌面瀏覽器裡（不是 `ntutbox-map:`）頁面讀 `/campus-data`（Vite proxy），或 `?data=<base>`；事件 post 給外框頁面。
