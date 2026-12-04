"""Run candidate C's Python layout API on every corpus diagram, one subprocess
per diagram with a time limit (C needs minutes on 40+ node graphs).
usage: python run_c_all.py <C-root> corpus.json resC.json balanced 90"""
import json, os, subprocess, sys, tempfile
root, corpus_file, out, mode, limit = sys.argv[1:6]
here = os.path.dirname(os.path.abspath(__file__))
corpus = json.load(open(corpus_file, encoding='utf-8'))
res = {}
with tempfile.TemporaryDirectory() as tmp:
    for g in corpus:
        one, part = os.path.join(tmp, 'one.json'), os.path.join(tmp, 'part.json')
        json.dump([g], open(one, 'w'))
        try:
            subprocess.run([sys.executable, '-I', os.path.join(here, 'run_c.py'), root, one, part, mode],
                           timeout=float(limit), check=True, capture_output=True)
            res.update(json.load(open(part)))
        except subprocess.TimeoutExpired:
            res[g['name']] = {'error': 'timeout > %ss' % limit}
        except subprocess.CalledProcessError as e:
            res[g['name']] = {'error': e.stderr.decode()[-300:]}
        r = res[g['name']]
        print(g['name'], 'ERR ' + r['error'] if 'error' in r else '%.0fms' % r['timeMs'], flush=True)
json.dump(res, open(out, 'w'))
