# Hybrid Swimlane-Aware Sugiyama 智慧初始排版演算法說明

本文件說明 `public/js/layout-engine.js` 如何針對「含多條泳道、大量節點、分支與迴圈的有向活動圖」自動計算最佳泳道排列、節點座標與正交箭頭路徑。

## 1. 六大目標與量化指標對應

| 作業要求目標 | 量化診斷指標 (`computeMetrics`) | 負責演算法階段 |
| :--- | :--- | :--- |
| **流程方向**（由上往下） | `upwardEdges`（僅迴圈邊向上，正向邊 100% 向下） | Step 1–2（去迴圈與最長路徑分層） |
| **泳道順序**（減少長跨距與交叉） | `laneSpan`、`crossings` | Step 4（聯合泳道搜尋與左至右流向偏置） |
| **箭頭交叉**（盡可能減少） | `crossings`、`collinearOverlaps = 0` | Step 4、Step 5、Step 7、Step 9 |
| **節點位置**（相關節點靠近） | `totalEdgeLength` | Step 2（邊長平衡）、Step 6（PAV 保序迴歸） |
| **節點間距**（零重疊、不擁擠） | `nodeOverlaps = 0`、`nodesOutsideLane = 0` | Step 2（擁擠度平手決策）、Step 6 |
| **箭頭路徑**（少彎曲、不穿節點） | `bends`、`edgeNodeIntersections = 0` | Step 6（雙重拉直）、Step 7（拓撲軌道＋A\* 避障） |

---

## 2. 九階段演算法管線

1. **圖形分析與去除迴圈（Cycle Removal）**
   - 優先從 `type = initial` 起點出發，其次為入度 0 節點，若遇無起點強連通迴圈則採用 Eades–Lin–Smyth 啟發式（最小 `inDeg - outDeg`）挑選進入點執行 DFS，將指向堆疊中祖先的邊標記為回邊（`isBackEdge = true`）並於分層階段暫時反轉，確保主流程嚴格由上往下。
2. **擁擠度感知分層（Congestion-Aware Layer Assignment）**
   - 先以拓撲最長路徑取得可行初始層，再執行 24 輪類 Network-Simplex 局部最佳化縮短總邊跨度；當移動節點不影響總邊跨度（`inDeg == outDeg`）時，選擇該泳道單層節點數最少（最低 `congestion`）的層級，避免單一泳道橫向過度膨脹。
3. **長邊切割（Long-Edge Splitting）**
   - 跨越超過一層的正向邊於中間層插入虛擬節點（Dummy Nodes），並挑選起終點泳道中較不擁擠的一側放置虛擬鏈。
4. **泳道順序與交叉聯合最佳化（Joint Swimlane Ordering，`k ≥ 2`）**
   - 對 `2 ≤ k ≤ 8` 以 Heap's Algorithm 窮舉排列（鏡像剪枝並自動選取左至右最佳流向），對 `k > 8` 採用多起點貪婪＋Insertion Local Search＋**2-opt 區段反轉**。
   - 篩選前段候選排列，逐一執行完整交叉最小化，以綜合目標函數評分：
     `score(π) = crossings(π) + 0.45 · spanCost(π) + 0.12 · backwardFlow(π) + 0.06 · startBias(π) + 0.001 · inputInversions(π)`
   - 最後對最佳解進行 3 輪相鄰泳道交換爬山法微調。
5. **真實泳道座標帶交叉最小化（Lane-Band Crossing Reduction）**
   - 以每條泳道固定的水平座標帶計算 `0.7 × 重心 + 0.3 × 中位數`（消除空泳道造成的索引拉力失真），搭配 **Fenwick Tree `O(E log V)`** 反序數計算與同泳道相鄰交換（Transpose），交替上下掃描收斂。
6. **PAV 保序迴歸座標指定與雙重拉直（Coordinate Assignment & Straightening）**
   - 依中英文寬度自動斷行計算節點尺寸，並為含迴圈泳道預留側邊返回裕度。
   - 將每層同泳道群組轉為加權保序迴歸（Isotonic Regression），以 **Pool-Adjacent-Violators（PAV）** 在 `O(n)` 求得精確最佳解，最後執行 `straightenChains` 與 `straighten` 拉直長邊與相鄰節點。
7. **雙模正交繞線（Forward Track Assignment ＋ Loop Side-Port A\* Routing）**
   - **正向邊**：於層間通道建立上下衝突有向圖，以拓撲排序配置水平軌道（`assignTracks`），保證不穿過任何節點且消除可避免的轉角交叉。
   - **迴圈邊（`isBackEdge`）**：配置未佔用的側邊連接埠（`left` / `right`），透過帶共線重疊懲罰的稀疏正交網格 **A\* 避障繞線器**向上繞回目標節點側邊，徹底解決傳統反轉點序列在決策菱形頂端產生的共線重疊問題。
8. **連接埠與座標整數化（整合版新增）**
   - 拉直後所有欄座標取整數；圓形、菱形、分叉／合併棒的連接埠位移一律取整數，垂直判定改為精確比較（原為「差 ≤ 0.5 px 視為垂直」）。這消除了以 B／C 壓力圖測出的 0.5 px 斜線。
   - 分叉／合併棒的連接埠比例限制在 `[0.08, 0.92]`，使繪製位置與繞線位置一致。
9. **交叉感知重繞（Crossing-Aware Rerouting，整合版新增，`refineCrossings`）**
   - 概念來自 B：以「實際繞線後的幾何」為準，而不是只看分層圖上的交叉估計。
   - 對每條仍有交叉或共線接觸的邊，固定兩端連接埠，以 A\* 在稀疏正交網格上重新繞線。網格除了節點邊界外，另外加入其他邊所在座標 ±12 px 的格線，提供「貼著別的線、但不重疊」的通道。
   - 步進成本 `makeStepCost`：
     - 與其他邊**平行且距離 < 6 px 並有重疊** → 成本無限大（禁止）。這是與 B 最大的不同：B 允許線疊在一起，因此交叉被「藏」成共線重疊。
     - 每垂直越過一條既有線段 → 加罰 `crossPenalty`。
   - 接受條件：新路徑不穿過任何節點，且「交叉變少、重疊不增加」或「重疊減少、交叉不增加」，且 `交叉 × 160 + 重疊 × 8 + 線長 + 彎折 × 24` 下降。
   - 以線段索引（依座標排序的水平／垂直線段表＋二分搜尋）加速，平衡模式最多 3 輪、1.5 秒。

### 互動編輯即時重繞

- 使用者拖曳節點或重排泳道時，未鎖定的連線（`manual = false`）即時以 A\* 正交重繞。整合版改用與第 9 階段相同的步進成本：避開其他邊、少交叉；找不到路徑時才退回原本的 A\*。
- 手動調整過的連線（`manual = true`）保留所有自訂控制點，只調整緊鄰端點的那一段，維持端點垂直銜接。
- 拖曳線段時，緊鄰連接埠的那一段至少保留 16 px，線段不會被拉回穿過節點本身。

## 3. 排版模式

`layout(diagram, { mode })` 支援三種模式（概念來自 C），以 `Object.assign({}, DEFAULTS, MODES[mode], options)` 合併，個別參數仍可覆寫：

| 模式 | `laneCandidates` | `maxSweeps` | `routeRefinePasses` | `routeRefineBudgetMs` |
| --- | ---: | ---: | ---: | ---: |
| `fast` | 4 | 12 | 0 | — |
| `balanced`（預設） | 8 | 28 | 3 | 1500 |
| `quality` | 24 | 60 | 5 | 6000 |

結果會在 `layout.mode` 與 `layout.crossingsRemovedByRouting` 回報。所有模式都是確定性的：同一輸入、同一模式，輸出完全相同。

## 4. Naive 基準（概念來自 B）

`model.autoLayout` 在替換泳道順序**之前**，先以 `{ mode: 'fast', laneOrder: 'keep', crossingReduction: false, routeRefinePasses: 0 }` 產生一次「未最佳化」排版，指標存在 `meta.naiveMetrics`，編輯器的品質面板以「未最佳化／自動排版／目前」三欄並列。整合測試驗證所有範例的 Smart 結果都不比 Naive 差。

## 5. 實測

35 張圖（A、B、C 三方的範例與壓力圖＋隨機圖）的跨專案比較見 [comparison.md](comparison.md)；四種變體（naive、只做交叉最小化、平衡、品質）的比較見 [benchmark.md](benchmark.md)。
