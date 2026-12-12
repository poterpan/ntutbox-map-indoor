# 發布

版本號照 semver。0.x 期間：修正升最後一位，新功能或 API 變動升中間一位；排課站以 `~0.9.0` 這種範圍固定。

## 一般發布（第二版起）

```bash
npm version minor        # 或 patch；會改 package.json、commit、打 tag vX.Y.Z
git push --follow-tags   # tag 推上去後 .github/workflows/publish.yml 開始跑
```

1. workflow 跑測試、確認 tag 與 `package.json` 版本一致，再用 Trusted Publishing 執行 `npm stage publish --provenance`。
   這一步只會把版本送進**待核准區**，還沒公開。
2. 到 npmjs.com → 頭像選單 → **Staged Packages**，確認版本與內容後按 **Approve**，用 passkey／2FA 驗證。
   核准後才會公開，`latest` 也才會指到新版。不對就按 Reject，版本號仍可重用。

Trusted Publisher 只給了「stage」權限（不能直接 publish、不能改 dist-tag），所以 repo 或 CI 被入侵也無法自行發版。
**核准就是對外發布，核准出去的版本號不能重用。**

## 第一次發布（只做一次）

Trusted Publishing 要在 npm 上「已存在的套件」設定，所以第一版手動發。`@ntutbox/map` 在 2026-10-05 發過 0.9.0；
改名後的 `@ntutbox/map-indoor` 是新套件，2026-10-07 從 0.11.0 再走一次這段。手動發的版本之後補推同名 tag 留紀錄，
workflow 看到版本已在 npm 上會直接跳過：

1. `npm whoami` 確認登入，`npm org ls ntutbox` 確認是 owner。
2. `npm pack --dry-run` 檢查會上傳的檔案（只該有 `src/`、`docs/DATA-FORMAT.md`、`docs/DESIGN.md`、README、LICENSE、package.json）。
3. 在自己的終端機（不是 Claude Code 的 `!`，它不能互動）執行 `npm publish --auth-type=web`，用 passkey 在瀏覽器驗證。
   npm 會先放一個 `0.0.0-stage` 佔位版本，驗證後才發布真正的版本；之後把佔位版本 deprecate。
4. 到 npmjs.com → `@ntutbox/map-indoor` → Settings → Trusted Publisher → GitHub Actions：
   - Organization or user：`poterpan`
   - Repository：`ntutbox-map-indoor`
   - Workflow filename：`publish.yml`
   - Environment：`npm`
   - Allowed actions：**都不勾**（只保留 `npm stage publish`）
5. 同一頁的 Publishing access 改成「Require two-factor authentication and disallow tokens」，之後只能從 workflow 發布。
6. GitHub repo → Settings → Environments 建立 `npm`（可加 Required reviewers，發布前要你按核准）。

## 嵌入頁（北科盒子 App 的地圖）

`embed/` 是 App 用 WKWebView 顯示的地圖頁，跟 npm 套件分開發布：不打 tag、不經 npm，發到
`https://map-embed.ntutbox.com/v1/`（專屬 bucket `ntutbox-map-embed`）。App 背景下載、驗證簽章後下次開地圖生效，所以**網頁端合進 main 就是對外發布**
（經過 `cdn-embed` 的核准）。格式、版本規則與 Bridge 介面在 [embed/BRIDGE.md](../embed/BRIDGE.md)。

### 每次發布

1. `embed/` 或 `src/` 的變更合進 main → `.github/workflows/embed-publish.yml` 先跑測試，再等 `cdn-embed` 的核准。
2. 到 Actions 那次 run 按 **Review deployments → Approve**。核准後：建置（沒有私鑰）→ 另一步用私鑰簽 manifest → 照 App 的方式驗證 →
   上傳 R2（bundle 檔案 → manifest → `current.json` 最後；線上版本比較新就拒絕）。不想發就 Reject，CDN 不變。只有 main 會發布。
3. 只想看會上傳什麼：Actions → embed-publish → Run workflow，勾 `dry_run`（仍要核准，因為要用私鑰簽章）。
4. 出問題要退回：App 遇到 8 秒沒 `ready` 或 `fatal` 錯誤會自己退回上一版或內建版；要讓所有人退回，就在 main revert
   後再發一次（版本號取自 commit 時間，revert 的 commit 比較新，App 會換過去）。

App 內建版：在要送審的 commit 上跑 `npm run embed:build`（沒有私鑰，產出未簽章版本），把 `embed/dist/` 整個放進 App。

### 一次性設定（照順序）

1. **產生簽章金鑰**（自己的終端機）：
   `node embed/scripts/keygen.mjs --out ~/某個-repo-外面的路徑/map-embed-signing.pem`
   私鑰只會寫到 `--out`（權限 600；路徑在 repo 裡或檔案已存在就拒絕）。畫面會印出公鑰（base64）與 `key_id`。
2. **公鑰進 App**：把公鑰 base64 與 `key_id` 加進 App 的內建公鑰清單（原生端），隨 App 送審。
   App 還不認得這把公鑰之前就發布，已上架的 App 會把 CDN 版本當不合格、繼續用內建版（不會壞，只是不會更新）。
3. **專屬 bucket 與權杖**（Cloudflare 主控台）：
   - R2 → Create bucket：`ntutbox-map-embed`。嵌入頁不和 campus／排課站共用 bucket：R2 權杖只能限到 bucket、不能限到前綴，
     共用時那些服務任何一把權杖外洩都能改寫嵌入頁。
   - 該 bucket → Settings → Custom Domains → 接 `map-embed.ntutbox.com`（公開讀取只走這個網域，不開 r2.dev）。
   - R2 → Manage API tokens → 建 **Object Read & Write**、**只限 `ntutbox-map-embed`** 的權杖，記下 Access Key ID 與 Secret Access Key。
     發布只用到 HeadObject 與 PutObject，不刪任何物件。
4. **GitHub Environment**：repo → Settings → Environments → 新增 `cdn-embed`：
   - Required reviewers：加自己（不要勾 Prevent self-review，一人維護時會無法核准）；Deployment branches：只允許 `main`。
   - Environment secrets：
     - `MAP_EMBED_SIGNING_KEY`：私鑰 PEM 檔的完整內容（含 BEGIN/END 行）。用 `gh secret set MAP_EMBED_SIGNING_KEY --env cdn-embed < 私鑰路徑` 最不會貼錯。
     - `CLOUDFLARE_ACCOUNT_ID`、`R2_S3_ACCESS_KEY_ID`、`R2_S3_SECRET_ACCESS_KEY`：第 3 步的值。
   - Environment variables：
     - `R2_BUCKET`：`ntutbox-map-embed`。
     - `MAP_EMBED_PUBLIC_KEY`：第 1 步的公鑰 base64（輪替期間可用逗號列多把）。發布前用它驗簽章，確認簽的是 App 認得的鑰匙。
5. 私鑰檔留在本機安全的地方（或移進密碼管理器後刪除）。遺失只要重新做 1、2、4；外洩就產生新鑰、App 移除舊公鑰。
6. 第一次發布前先手動跑一次 `dry_run`，確認建置、簽章、驗證都過，再讓正式的 run 上傳。
