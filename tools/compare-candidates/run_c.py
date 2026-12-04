import json, sys, time
root, corpus_file, out, mode = sys.argv[1:5]
sys.path.insert(0, root)
from layout_api import auto_layout

corpus = json.load(open(corpus_file, encoding='utf-8'))
res = {}
for g in corpus:
    graph = {"lanes": [{"id": l["id"]} for l in g["lanes"]],
             "nodes": [{"id": n["id"], "laneId": n["laneId"], "width": n["width"], "height": n["height"]} for n in g["nodes"]],
             "edges": [{"id": e["id"], "source": e["source"], "target": e["target"]} for e in g["edges"]]}
    times = []
    o = None
    err = None
    for _ in range(1 if len(g["nodes"]) > 40 else 3):
        t = time.perf_counter()
        try:
            o = auto_layout(graph, mode=mode)
        except Exception as ex:  # record failures instead of aborting
            err = repr(ex)
            break
        times.append((time.perf_counter() - t) * 1000)
    if err:
        res[g["name"]] = {"error": err}
        print("ERR", g["name"], err, file=sys.stderr)
        continue
    times.sort()
    res[g["name"]] = {
        "nodes": [{k: n[k] for k in ("id", "laneId", "x", "y", "width", "height")} for n in o["nodes"]],
        "lanes": [{k: l[k] for k in ("id", "x", "y", "width", "height")} for l in o["lanes"]],
        "routes": [{"id": e["id"], "source": e["source"], "target": e["target"],
                    "pts": [e["sourcePort"]] + e["waypoints"] + [e["targetPort"]]} for e in o["edges"]],
        "timeMs": times[len(times) // 2],
    }
    print(".", end="", file=sys.stderr, flush=True)
json.dump(res, open(out, "w"))
print("C", mode, "done")
