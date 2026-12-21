"""Local static test host with the isolation headers required by the threaded engine."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse
class Static(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy","same-origin")
        self.send_header("Cross-Origin-Embedder-Policy","require-corp")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Cache-Control","no-cache")
        super().end_headers()
    def list_directory(self, path):
        self.send_error(404)
p=argparse.ArgumentParser()
p.add_argument("directory",type=Path)
p.add_argument("--port",type=int,default=4173)
args=p.parse_args()
ThreadingHTTPServer(("127.0.0.1",args.port),partial(Static,directory=args.directory)).serve_forever()

