"""Loopback-only WPT file server for pinned JS-shell (.any.js) variants."""
import os
import sys
from urllib.parse import unquote


def inside_root(doc_root, path):
    real = os.path.realpath(path)
    try:
        return os.path.commonpath([doc_root, real]) == doc_root and real != doc_root
    except ValueError:
        return False


def confine_path(doc_root, url_path):
    """Resolve a request URL path strictly to a regular file inside doc_root, or return None."""
    root = os.path.realpath(doc_root)
    raw_path = unquote(url_path)
    if (not raw_path.startswith('/') or raw_path.startswith('//')
            or '\x00' in raw_path or '\\' in raw_path):
        return None
    parts = [p for p in raw_path[1:].split('/') if p]
    if not parts or any(p in ('.', '..') for p in parts):
        return None
    candidate = os.path.join(root, *parts)
    if not inside_root(root, candidate) or not os.path.isfile(candidate):
        return None
    parent = os.path.dirname(candidate)
    for sidecar in (
        os.path.join(parent, '__dir__.headers'),
        os.path.join(parent, '__dir__.sub.headers'),
        candidate + '.headers',
        candidate + '.sub.headers',
    ):
        if os.path.lexists(sidecar) and not inside_root(root, sidecar):
            return None
    return candidate


def main():
    root = os.path.realpath(os.environ['WPT_SRC'])
    sys.path.insert(0, root)
    import tools.localpaths  # noqa: E402,F401 - WPT's package search path
    from tools.serve import serve

    file_handler = serve.handlers.FileHandler(base_path=root)

    def safe_file_handler(request, response):
        if confine_path(root, request.url_parts.path) is None:
            raise serve.wptserve.HTTPException(404)
        return file_handler(request, response)

    routes = [
        ('GET', '/*', safe_file_handler),
    ]
    server = serve.wptserve.WebTestHttpd(host='127.0.0.1', port=0, doc_root=root, routes=routes)
    server.start()
    try:
        print(server.port, flush=True)
        sys.stdin.read()
    finally:
        server.stop()


if __name__ == '__main__':
    main()
