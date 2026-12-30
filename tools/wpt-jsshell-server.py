"""Loopback-only WPT file server for pinned JS-shell (.any.js) variants."""
import os
import sys

root = os.environ['WPT_SRC']
sys.path.insert(0, root)
import tools.localpaths  # noqa: E402,F401 - WPT's package search path
from tools.serve import serve

routes = [
    ('GET', '/*', serve.handlers.file_handler),
]
server = serve.wptserve.WebTestHttpd(host='127.0.0.1', port=0, doc_root=root, routes=routes)
server.start()
try:
    print(server.port, flush=True)
    sys.stdin.read()
finally:
    server.stop()
