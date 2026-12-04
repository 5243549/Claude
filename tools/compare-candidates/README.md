# 三專案統一基準測試工具（compare-candidates）

用同一批 35 張圖、同一套與引擎無關的幾何量測器，比較三份候選專案與整合版的排版品質。
`docs/comparison.md` 的所有數字都由這裡的腳本產生。

| 檔案 | 用途 |
| --- | --- |
| `build-corpus.js` | 從 A 的 `samples/`、B 的 `examples/`（含 `stress/`）、C 的 `stress_test.py` 案例與 A 的隨機圖產生器，建立中立格式語料 `corpus.json`；所有節點尺寸統一，以示公平 |
| `run-a.js` | 執行 A（或整合版）的 `public/js/layout-engine.js`（矩形模式） |
| `run-b.mjs` | 執行 B 的 `src/layout.js` `optimizeLayout` |
| `run_c.py` / `run_c_all.py` | 執行 C 的 `layout_api.auto_layout`；每張圖獨立子行程並限時 |
| `measure.js` | 統一量測：交叉、穿過節點、自身穿刺、節點重疊、**非共端點的共線重疊（shared run）**、共端點匯流、彎折、線長、耗時 |
| `render.js` | 將結果畫成 PNG 以目視比較（需 Playwright） |

```bash
node build-corpus.js <A-root> <B-root> <C-root> corpus.json
node run-a.js <A-root> corpus.json resA.json A
node run-a.js ../.. corpus.json resFinal.json Final
node run-b.mjs <B-root> corpus.json resB.json
python3 run_c_all.py <C-root> corpus.json resC.json balanced 90
node measure.js corpus.json A=resA.json B=resB.json C=resC.json Final=resFinal.json
```

C 的版面 API（`layout_api.py`）只用 Python 標準函式庫，執行本工具不需安裝 Flask。
