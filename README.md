# Activity Diagram 自動排版與互動式編輯系統

UML Activity Diagram（含 Swimlanes）的三個成果：

| 成果 | 內容 | 主要檔案 |
| --- | --- | --- |
| 1. Smart Layout Engine | 泳道感知的 Sugiyama 排版：去除迴圈、分層、**泳道順序搜尋**、交叉最小化、座標指定、正交繞線 | `public/js/layout-engine.js` |
| 2. Interactive Diagram Editor | 拖曳節點、重排泳道、調整泳道寬度、移動箭頭路徑、新增 / 刪除節點、連線、泳道，以及復原 / 重做 | `public/js/editor.js` |
| 3. Layout Persistence | 以 JSON 儲存完整排版；重新開啟時**還原排版，不重新自動排版** | `public/js/model.js`、`public/js/storage.js`、`server.js` |

演算法的完整說明與實驗數據請見 **[docs/algorithm.md](docs/algorithm.md)** 與 **[docs/benchmark.md](docs/benchmark.md)**。

![編輯器畫面](docs/images/editor.png)

同一份輸入（泳道順序刻意打亂）：未最佳化的排版 vs. Smart Initial Placement

| 未最佳化（輸入順序，3 個交叉） | Smart layout（0 個交叉，跨泳道距離 19 → 15） |
| --- | --- |
| ![naive](docs/images/order-fulfilment-naive.svg) | ![smart](docs/images/order-fulfilment-smart.svg) |

本系統不需要任何第三方套件，只需要 Node.js 18 以上版本（執行伺服器、測試與工具時才需要）。

## 快速開始

```bash
npm start
```

開啟 <http://127.0.0.1:8080/>。儲存的圖會寫入 `data/<名稱>.json`。

也可以不啟動伺服器，直接用瀏覽器開啟 `public/index.html`。這時資料會存在瀏覽器的 localStorage，關掉瀏覽器再開仍然存在。

其他指令：

```bash
npm test
```

```bash
npm run bench
```

```bash
node tools/layout-cli.js samples/order-fulfilment.json -o out.json --svg out.svg
```

| 指令 | 用途 |
| --- | --- |
| `npm test` | 32 個自動測試（排版不變量、儲存 / 還原、編輯操作） |
| `npm run bench` | 比較三種排版變體，結果寫入 `docs/benchmark.md` |
| `tools/layout-cli.js` | 命令列排版：把其他組的 JSON 轉成已排版的文件（可同時輸出 SVG） |

## 編輯器操作

| 功能 | 操作方式 |
| --- | --- |
| Drag Node | 拖曳節點；拖到其他泳道會自動改變所屬泳道。拖曳時會自動對齊相連節點，按住 Shift 可關閉對齊 |
| Reorder Swimlanes | 拖曳泳道標題，或點標題上的 ◀ ▶ |
| 泳道寬度 | 拖曳泳道右邊界 |
| Move Edge | 點選連線，拖曳線段中間的方形把手：水平段可上下移動，垂直段可左右移動。端點仍然連在節點上（系統會自動插入短的引出線） |
| Add Node | 「＋節點」後點擊泳道，或在泳道空白處雙擊 |
| Add Edge | 從節點下方的圓點拖曳到另一個節點，或使用「＋連線」依序點擊起點與終點 |
| 編輯屬性 | 右側面板：文字、類型、泳道、座標、大小、連線標籤（guard） |
| Save / Load | 「儲存」（Ctrl+S）、「開啟」、「匯入 / 匯出 JSON」、「匯出 SVG」 |
| 其他 | 復原 Ctrl+Z、重做 Ctrl+Y、刪除 Delete、方向鍵微調、滾輪縮放、拖曳空白處平移 |

右側的**排版品質指標**會即時顯示交叉數、箭頭穿過節點數、重疊數、彎折數、總線長與跨泳道距離，並與「自動排版當時」的數值並排比較。

## 載入規則：什麼時候會自動排版？

`ActivityModel.prepare()` 會依照輸入內容決定處理方式：

| 輸入內容 | 處理方式 |
| --- | --- |
| 所有節點都有 `x`、`y`（儲存過的檔案） | **完全還原**，不執行自動排版 |
| 部分節點有座標（例如其他工具新增了節點） | 保留既有位置，只替沒有座標的節點找空位 |
| 完全沒有座標（其他組產生的邏輯資料） | 執行 Smart Initial Placement |

只有在使用者按下「自動排版」時才會重新排版。若圖已經手動調整過，系統會先詢問；排版後仍可用「復原」還原。

## 輸入格式（給其他組）

最少只需要這些欄位：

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

為了方便和其他組的資料整合，系統也接受常見的替代欄位名稱，例如 `swimlanes` / `partitions`、`activities`、`flows` / `transitions`、`source` / `target`、`swimlane` / `partition`、`name` / `text`、`guard`。其他未知的欄位會原封不動保留，例如對應到 ITG 的參考 id。

節點類型（`type`）：`action`（預設）、`initial`、`final`、`decision`、`merge`、`fork`、`join`。

範例輸入檔放在 `samples/`。

## 儲存格式

```json
{
  "format": "activity-diagram-layout",
  "version": 1,
  "meta": { "name": "order", "savedAt": "2026-11-27T08:00:00.000Z", "layoutState": "modified" },
  "lanes": [
    { "id": "customer", "name": "Customer", "order": 0, "x": 0, "width": 210, "height": 1270 }
  ],
  "nodes": [
    { "id": "order", "label": "Place order", "type": "action", "lane": "customer",
      "x": 255, "y": 254, "width": 110, "height": 46 }
  ],
  "edges": [
    { "id": "E3", "from": "order", "to": "receive",
      "sourcePort": { "side": "bottom", "ratio": 0.5 },
      "targetPort": { "side": "top", "ratio": 0.5 },
      "waypoints": [{ "x": 310, "y": 324 }, { "x": 505, "y": 324 }],
      "manual": false }
  ]
}
```

- `x`、`y` 是節點左上角座標，原點在第一條泳道的左上角。
- `order` 與 `width` 決定泳道的順序與尺寸；`x` 由兩者推導出來，僅供參考。
- 連線的實際路徑為 `[sourcePort 的位置, ...waypoints, targetPort 的位置]`，只會由水平與垂直線段組成。
- `manual: true` 表示使用者手動調整過這條連線的路徑。移動節點時會保留這些控制點，只調整緊鄰端點的那一個。
- 數值以原始精度儲存（不做四捨五入），重新開啟時保證和存檔前完全一致（有自動測試驗證）。

## 專案結構

```
public/
  index.html             編輯器頁面
  css/style.css
  js/layout-engine.js    成果 1：排版引擎、A* 避障繞線、品質指標（瀏覽器與 Node 共用）
  js/model.js            資料正規化、儲存 / 還原、所有編輯操作（純函式，可測試）
  js/storage.js          儲存後端：伺服器檔案與 localStorage
  js/editor.js           成果 2：SVG 互動式編輯器
  js/samples.js          範例圖與隨機圖產生器
server.js                零依賴靜態伺服器與 REST API（/api/diagrams）
tools/                   benchmark、命令列排版、SVG 輸出、匯出範例
tests/                   node:test 自動測試
samples/                 範例輸入（沒有座標的邏輯資料）
docs/                    演算法說明、實驗結果
data/                    伺服器存檔位置
```

## REST API（server.js）

| Method | Path | 說明 |
| --- | --- | --- |
| GET | `/api/diagrams` | 列出存檔 |
| GET | `/api/diagrams/:name` | 讀取 |
| PUT | `/api/diagrams/:name` | 儲存（以暫存檔加更名的方式寫入，確保不會寫到一半） |
| DELETE | `/api/diagrams/:name` | 刪除 |
