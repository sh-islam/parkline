"""Render a portable Compose deployment from operator-owned paths and origins."""
import argparse
import json
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("--game", required=True, type=Path)
p.add_argument("--park", required=True, type=Path)
p.add_argument("--name", default="My park")
p.add_argument("--origin", action="append", required=True)
p.add_argument("--guests", type=int, default=2, choices=range(1, 17))
p.add_argument("--port", type=int, default=4198)
args = p.parse_args()
if not args.park.is_file() or not any(f.name.lower() == "g1.dat" for f in args.game.glob("*/*")):
    p.error("Supply a park file and a game installation containing Data/g1.dat.")
root = Path(__file__).resolve().parents[1]
networks = {"game": {"internal": True}, "entry": {}}
volumes = {"membership": {}}
services = {"gateway": {
    "build": "./server", "ports": [f"127.0.0.1:{args.port}:4198"],
    "restart": "unless-stopped", "security_opt": ["no-new-privileges:true"],
    "volumes": ["membership:/state", "./private/offline:/offline:ro"], "networks": ["entry"],
    "environment": {"ORIGINS": ",".join(args.origin), "GUEST_SEATS": str(args.guests), "PARK_NAME": args.name}}}
for i in range(args.guests+1):
    net, profile, alias = f"screen{i}", f"profile{i}", f"control{i}"
    networks[net] = {"internal": True}
    volumes[profile] = {}
    services["gateway"]["networks"].append(net)
    service = {
        "image": "parkline-runtime:local", "pull_policy": "never",
        "restart": "unless-stopped", "init": True, "cap_drop": ["ALL"], "tmpfs": ["/tmp:mode=1777"],
        "security_opt": ["no-new-privileges:true"],
        "environment": {"PARK_HOST": str(int(i == 0)), "CONTROL_ALIAS": alias},
        "volumes": [f"{profile}:/profile", {"type":"bind", "source":str(args.game.resolve()),
                                            "target":"/game", "read_only":True}],
        "networks": {net: {"aliases":[alias]}, "game": {"aliases":["park-host"]} if not i else {}}
    }
    if not i:
        service["build"] = "./runtime"
        service["volumes"].append({"type":"bind", "source":str(args.park.resolve()), "target":"/park/start.park",
                                   "read_only":True})
    services[f"seat{i}"] = service
(root / "compose.json").write_text(json.dumps({"name":"parkline", "services":services,
                                              "networks":networks, "volumes":volumes}, indent=2))

