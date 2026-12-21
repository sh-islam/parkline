"""Prepare the private graphics pack for a club whose players may use these assets."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

p = argparse.ArgumentParser()
p.add_argument("--game", type=Path, required=True)
p.add_argument("--engine-data", type=Path, required=True)
p.add_argument("--out", type=Path, required=True)
args = p.parse_args()
args.out.mkdir(exist_ok=True, parents=True)
inputs = []
for name in ("object", "language", "sequence", "g2.dat"):
    source = args.engine_data/name
    for file in sorted(source.rglob("*")) if source.is_dir() else [source]:
        if file.is_file():
            inputs.append((file, "engine/"+file.relative_to(args.engine_data).as_posix()))
for file in sorted((args.game/"ObjData").glob("*")):
    if file.is_file():
        inputs.append((file, "game/ObjData/"+file.name))
inputs.append((args.game/"Data"/"g1.dat", "game/Data/g1.dat"))
parts = []
batch = []
size = 0
def flush():
    path = args.out / ("graphics-%03d.zip" % len(parts))
    with ZipFile(path,"w",ZIP_DEFLATED,compresslevel=4) as archive:
        for file, name in batch:
            archive.write(file, name)
    parts.append({"file":path.name, "size":path.stat().st_size,
                  "sha256":hashlib.sha256(path.read_bytes()).hexdigest()})
for file, name in inputs:
    if batch and size + file.stat().st_size > 8*1024*1024:
        flush()
        batch.clear()
        size = 0
    batch.append((file,name))
    size += file.stat().st_size
if batch:
    flush()
(args.out/"index.json").write_text(json.dumps(parts))

