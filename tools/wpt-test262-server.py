"""Loopback-only subset of the pinned WPT server, with its real wrapper handlers."""
import os
import sys

root = os.environ['WPT_SRC']
sys.path.insert(0, root)
import tools.localpaths  # noqa: E402,F401 - WPT's package search path
from tools.serve import serve

wrappers = {
    '.test262.html': serve.Test262WindowHandler,
    '.test262-test.html': serve.Test262WindowTestHandler,
    '.test262.strict.html': serve.Test262StrictWindowHandler,
    '.test262-test.strict.html': serve.Test262StrictWindowTestHandler,
    '.test262.strict.js': serve.Test262StrictHandler,
    '.test262-module.html': serve.Test262WindowModuleHandler,
    '.test262-module-test.html': serve.Test262WindowModuleTestHandler,
}
routes = []
for prefix in ('/third_party/test262/', '/infrastructure/test262/'):
    routes.extend(('GET', prefix + '*' + suffix, handler()) for suffix, handler in wrappers.items())
    routes.append(('GET', prefix + '*', serve.handlers.file_handler))
routes.append(('GET', '/resources/*', serve.handlers.file_handler))
server = serve.wptserve.WebTestHttpd(host='127.0.0.1', port=0, doc_root=root, routes=routes)
server.start()
try:
    print(server.port, flush=True)
    sys.stdin.read()
finally:
    server.stop()
