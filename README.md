# Activity Diagram Studio v3（A＋B＋C 整合版）

UML Activity Diagram（含 Swimlanes）的 **Smart Initial Placement**、互動式編輯器與無損排版儲存。

本版本整合了三份專案的優點：以 **A**（Activity Diagram Studio v2）的泳道感知 Sugiyama 引擎與編輯器為基礎，加入 **B**（Activity Studio）「以路由後實際幾何消除交叉」的想法與 Naive vs Smart 對照，以及 **C**（Q 組）的排版模式、`layoutStatus` 與存檔驗證，並修正整合過程中發現的缺陷。

- 三份專案的完整比較、實測數據與取捨說明：**[docs/comparison.md](docs/comparison.md)**
- 演算法說明：**[docs/algorithm.md](docs/algorithm.md)**
- 排版變體實驗：**[docs/benchmark.md](docs/benchmark.md)**

![編輯器畫面](docs/images/editor.png)

## 比較結果摘要

35 張圖（三方的範例＋壓力圖＋隨機圖，相同節點尺寸、同一個獨立量測器）：

| 指標（越低越好） | A | B | C | **整合版** |
| --- | ---: | ---: | ---: | ---: |
| 箭頭交叉 | 221 | 10 | 424 | 207 |
| 不共端點的共線重疊（線疊在一起、無法分辨） | 7 | 308 | 6 | **5** |
| **交叉＋共線重疊** | 228 | 318 | 430 | **212** |
| 彎折 | 2,031 | 2,577 | 2,074 | 2,052 |
| 總耗時 | 0.1 s | 4.7 s | 351.8 s（1 張逾時） | 0.9 s |

B 的交叉數低，是因為把大量連線疊在同一條線上；整合版兩者合計最低，且仍然快速。

| B（交叉 0／共線重疊 62） | C（交叉 84） | 整合版（交叉 36／共線重疊 0） |
| --- | --- | --- |
| ![B](docs/images/compare-payment-recovery-B.png) | ![C](docs/images/compare-payment-recovery-C.png) | ![Final](docs/images/compare-payment-recovery-Final.png) |

同一份輸入（泳道順序刻意打亂）：未最佳化 vs. Smart Initial Placement

| 未最佳化（輸入順序） | Smart layout |
| --- | --- |
| ![naive](docs/images/order-fulfilment-naive.svg) | ![smart](docs/images/order-fulfilment-smart.svg) |
| ![naive](docs/images/b-payment-recovery-naive.svg) | ![smart](docs/images/b-payment-recovery-smart.svg) |

## 作業需求對照

| # | 需求 | 實作 |
| --- | --- | --- |
| 1 | 自動計算節點位置 | 泳道感知 Sugiyama（去迴圈、擁擠度感知分層、虛擬節點、PAV 座標） |
| 2 | 排列並對齊泳道 | `k ≤ 8` 窮舉泳道排列並與交叉數聯合評分；更多泳道用 2-opt／插入搜尋 |
| 3 | 減少交叉 | 重心＋中位數掃描、Transpose、Fenwick Tree 計數；**第 9 階段交叉感知重繞**（不以共線重疊換取） |
| 4 | 移動節點 | 拖曳（可跨泳道、自動對齊）、方向鍵微調；相連的線即時正交重繞 |
| 5 | 重排泳道 | 拖曳標題、◀ ▶ 按鈕、側欄 |
| 6 | 調整箭頭路徑與線段 | 方形線段把手、圓形轉折點（雙擊移除）；線段不會被拉回穿過節點 |
| 7 | 新增節點與連線 | ＋節點／＋連線、雙擊泳道、從節點圓點拖出連線；也可新增泳道 |
| 8 | 儲存完整排版 | 伺服器（Node／Python／PowerShell）＋瀏覽器 localStorage；伺服器端驗證圖的完整性 |
| 9 | 還原時不重排 | 有座標就完全還原；A、B、C 三種存檔格式皆可無損開啟 |

## 快速開始

只需要 Node.js 18 以上（或 Python 3.8 以上），不需要安裝任何套件。

```bash
npm start
```

開啟 <http://127.0.0.1:8080/>，存檔寫入 `data/<名稱>.json`。也可以改用：

```bash
python server.py --port 8080
```

```powershell
powershell -ExecutionPolicy Bypass -File .\start-server.ps1 -Port 8080
```

不啟動伺服器時，直接用瀏覽器開啟 `public/index.html` 即可，資料存在瀏覽器的 localStorage。

| 指令 | 用途 |
| --- | --- |
| `npm test` | 93 項 Node 自動測試（排版不變量、儲存／還原、編輯操作、跨格式相容、伺服器驗證） |
| `public/test-runner.html` | 26 項瀏覽器內測試 |
| `npm run bench` | 比較四種排版變體，結果寫入 `docs/benchmark.md` |
| `npm run samples` | 把內建範例匯出到 `samples/`（已存在的檔案不覆寫，加 `--force` 才覆寫） |
| `npm run images` | 重新產生 `docs/images/` 的 naive／smart SVG |
| `node tools/layout-cli.js in.json -o out.json --svg out.svg` | 命令列排版：把沒有座標的邏輯資料轉成已排版的文件 |
| `tools/compare-candidates/` | 三份專案的跨引擎比較腳本（見該資料夾的 README） |

## 編輯器操作

| 功能 | 操作方式 |
| --- | --- |
| 自動排版 | 「自動排版」按鈕；旁邊的下拉選單選擇 **快速／平衡／品質** 模式。圖已手動調整過時會先詢問，排版後仍可復原 |
| 移動節點 | 拖曳；拖到其他泳道會改變所屬泳道。拖曳時自動對齊相連節點，按住 Shift 可關閉 |
| 重排泳道 | 拖曳泳道標題，或點標題上的 ◀ ▶ |
| 泳道寬度 | 拖曳泳道右邊界 |
| 調整箭頭 | 點選連線，拖曳方形把手（水平段上下移、垂直段左右移）；雙擊圓形轉折點移除 |
| 新增節點 | 「＋節點」後點擊泳道，或在泳道空白處雙擊 |
| 新增連線 | 從節點下方的圓點拖到另一個節點，或「＋連線」後依序點起點、終點 |
| 屬性 | 右側面板：文字、類型、泳道、座標、大小、連線標籤（guard） |
| 儲存／開啟 | 「儲存」（Ctrl+S）、「開啟」、匯入／匯出 JSON、貼上 JSON、匯出 SVG |
| 其他 | 復原 Ctrl+Z（150 步）、重做 Ctrl+Y、Delete、方向鍵微調、滾輪縮放、拖曳空白處平移、UML／矩形圖形切換 |

右側的**排版品質指標**分三欄並列：**未最佳化**（輸入泳道順序、不做交叉最小化）、**自動排版**（排版當下）、**目前**（手動編輯後）。

## 排版模式

| 模式 | 泳道候選 | 掃描輪數 | 交叉感知重繞 | 用途 |
| --- | ---: | ---: | --- | --- |
| 快速 `fast` | 4 | 12 | 無 | 超大圖、即時預覽 |
| 平衡 `balanced`（預設） | 8 | 28 | 3 輪，上限 1.5 秒 | 一般使用 |
| 品質 `quality` | 24 | 60 | 5 輪，上限 6 秒 | 密集圖、最終輸出 |

同一份輸入、同一個模式，結果完全相同（有測試驗證）。

## 載入規則：什麼時候會自動排版？

| 輸入內容 | 處理方式 |
| --- | --- |
| 所有節點都有座標（任何一方的存檔） | **完全還原**，不執行自動排版 |
| `layoutStatus: "unlaid"`（C 的未排版文件） | 視為沒有座標，執行自動排版 |
| 部分節點有座標 | 保留既有位置，只替沒有座標的節點找空位 |
| 完全沒有座標 | 執行 Smart Initial Placement |

只有使用者按下「自動排版」才會重新排版。

## 輸入格式

最少只需要：

```json
{
  "lanes": [{ "id": "customer", "name": "Customer" }, { "id": "sales", "name": "Sales" }],
  "nodes": [
    { "id": "start", "lane": "customer", "type": "initial" },
    { "id": "order", "lane": "customer", "label": "Place order" },
    { "id": "check", "lane": "sales", "label": "In stock?", "type": "decision" }
  ],
  "edges": [
    { "from": "start", "to": "order" },
    { "from": "order", "to": "check", "label": "[submit]" }
  ]
}
```

也接受常見的替代欄位名稱：`swimlanes` / `partitions`、`activities`、`flows` / `transitions`、`source` / `target`、`laneId` / `swimlane` / `partition`、`name` / `text`、`guard`。未知欄位原封不動保留。節點引用不存在的泳道時會自動建立該泳道並給出警告。

節點類型：`action`（預設）、`initial`、`final`、`decision`、`merge`、`fork`、`join`。

### 與 B、C 的格式相容

| 來源 | 相容方式 | 驗證 |
| --- | --- | --- |
| B 的存檔（`route` 完整折線、畫布原點 42,24） | 折線首尾轉為連接埠、整體平移到原點、吸收泳道間隙 | 端點誤差 0 px（`tests/interop.test.js`） |
| C 的排版結果（絕對座標連接埠 `{x, y}`） | 轉為 `{side, ratio}`，以矩形模式開啟 | 像素完全一致，交叉數與 C 自己的量測相同 |
| C 的未排版文件（`layoutStatus: "unlaid"`） | 自動排版，匯出時附 `layoutStatus` 與 `route` | 同上 |

範例檔在 `samples/interop/`。

## 儲存格式

```json
{
  "format": "activity-diagram-layout",
  "version": 2,
  "has_saved_layout": true,
  "layoutStatus": "manual",
  "meta": { "name": "order", "shapeMode": "uml", "layoutState": "modified", "savedAt": "2026-12-04T08:00:00.000Z" },
  "lanes": [{ "id": "customer", "name": "Customer", "order": 0, "x": 0, "width": 210, "height": 1270 }],
  "nodes": [{ "id": "order", "label": "Place order", "type": "action", "lane": "customer",
              "x": 255, "y": 254, "width": 110, "height": 46 }],
  "edges": [{ "id": "E3", "from": "order", "to": "receive",
              "sourcePort": { "side": "bottom", "ratio": 0.5 }, "targetPort": { "side": "top", "ratio": 0.5 },
              "waypoints": [{ "x": 310, "y": 324 }, { "x": 505, "y": 324 }],
              "route": [{ "x": 310, "y": 300 }, { "x": 310, "y": 324 }, { "x": 505, "y": 324 }, { "x": 505, "y": 360 }],
              "manual": false }]
}
```

- 座標原點是第一條泳道的左上角；泳道的 `order` 與 `width` 決定順序與尺寸。
- 連線路徑為 `[sourcePort, ...waypoints, targetPort]`，只有水平與垂直線段；`route` 是同一條路徑的絕對座標，方便其他組直接畫。
- `manual: true` 表示使用者手動調整過這條線；移動節點時保留其控制點。
- `layoutStatus`：`auto`（自動排版後未修改）或 `manual`（手動修改過），與 C 的 API 相同。
- `meta.shapeMode` 記錄存檔時的圖形模式；重新開啟時一律使用它，連接埠位置不會改變。
- 數值以原始精度儲存，重新開啟後與存檔前完全一致（有自動測試驗證）。

## REST API

`server.js`、`server.py`、`start-server.ps1` 提供相同的 API：

| Method | Path | 說明 |
| --- | --- | --- |
| GET | `/api/diagrams` | 列出存檔 |
| GET | `/api/diagrams/:name` | 讀取 |
| PUT | `/api/diagrams/:name` | 儲存：驗證後以暫存檔＋更名寫入。重複節點 id、懸空連線、非有限座標回傳 400 |
| DELETE | `/api/diagrams/:name` | 刪除 |

檔名限文字、數字、`-`、`_`（最長 64 字元），路徑穿越回傳 400；大小上限 5 MB。

## 專案結構

```
public/
  index.html               編輯器頁面
  test-runner.html         瀏覽器內測試
  css/style.css
  js/layout-engine.js      排版引擎（9 階段）、A* 正交繞線、品質指標（瀏覽器與 Node 共用）
  js/model.js              正規化（A/B/C 格式）、儲存／還原、所有編輯操作（純函式）
  js/storage.js            儲存後端：伺服器檔案與 localStorage
  js/editor.js             SVG 互動式編輯器
  js/samples.js            15 個範例與隨機圖產生器
server.js / server.py / start-server.ps1   零相依伺服器與 REST API
tests/                     node:test 自動測試
tools/                     benchmark、命令列排版、SVG 輸出、匯出範例、跨專案比較
samples/                   範例輸入；samples/interop/ 為 B、C 的格式範例
docs/                      比較報告、演算法說明、實驗結果、圖片
data/                      伺服器存檔位置
```

## 已知限制

- 密集壓力圖仍有結構性交叉（節點必須留在指定泳道）；6 張壓力圖共 174 個（品質模式 166）。
- B 最密集的兩張壓力圖可能殘留至多 2 處很短的共線接觸。
- 交叉感知重繞只移動連線、不移動節點。

詳見 [docs/comparison.md](docs/comparison.md) 第 5 節。
