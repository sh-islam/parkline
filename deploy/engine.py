"""Fetch the existing version-33 WebAssembly engine into the operator's static site."""
import argparse
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

# The engine starts one worker thread per CPU core the browser reports, in pools, plus two of its
# own. It aborts if the page has not pre-created enough workers for them. Upstream pre-creates 40,
# which covers large desktops but is heavy on phones. Report at most CORES cores instead and size
# the worker pool for that: two threads of its own, two full pools at once, and two spare.
# Measured peak at CORES=4 is 6 threads during start-up and play; the rest is headroom.
CORES = 4
POOL = 2 + 2*CORES + 2
PATCHES = {
    b"var pthreadPoolSize = 40;": b"var pthreadPoolSize = %d;" % POOL,
    b'navigator["hardwareConcurrency"];': b'Math.min(navigator["hardwareConcurrency"], %d);' % CORES,
}

p=argparse.ArgumentParser()
p.add_argument("output", type=Path)
args=p.parse_args()
args.output.mkdir(exist_ok=True,parents=True)
for name, expected in {
 "openrct2.js":"db5340f53a1be95149ceb45ae3d369bd5ee297e5e1a5795f29086637d11778f8",
 "openrct2.wasm":"6071b7008c3c14a97b7e7fd45a261f3f20b3692ba5605f49d4742792438e58ff"}.items():
    with urlopen("https://orct2.csh.rit.edu/"+name,timeout=60) as response:
        data=response.read()
    if sha256(data).hexdigest()!=expected:
        raise RuntimeError("Upstream artifact changed: "+name)
    if name.endswith(".js"):
        for old, new in PATCHES.items():
            if data.count(old) != 1:
                raise RuntimeError("Engine patch no longer applies: "+old.decode())
            data=data.replace(old, new)
    (args.output/name).write_bytes(data)

