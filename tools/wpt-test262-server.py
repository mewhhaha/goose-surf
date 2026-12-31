"""Loopback-only subset of the pinned WPT server, with its real wrapper handlers."""
import html
import json
import os
import re
import sys

import yaml

root = os.environ['WPT_SRC']
sys.path.insert(0, root)
import tools.localpaths  # noqa: E402,F401 - WPT's package search path
from tools.serve import serve

_YAML_RE = re.compile(r'/\*---(.*?)---\*/', re.S)
_CTRL_RE = re.compile(r'[\x7f-\x9f]')


def _frontmatter(path):
    with open(path, encoding='utf-8') as f:
        match = _YAML_RE.search(f.read())
    if not match:
        return [], [], None
    attrs = yaml.safe_load(_CTRL_RE.sub(' ', match.group(1).strip())) or {}
    return (
        attrs.get('flags') or [],
        attrs.get('includes') or [],
        attrs.get('negative'),
    )


def _raw_outer_html(iframe_path, negative):
    neg_json = json.dumps(negative, separators=(',', ':'))
    return f"""<!doctype html>
<meta charset=utf-8>
<title>Test</title>
<script src="/resources/testharness.js"></script>
<script src="/resources/testharnessreport.js"></script>
<script>
const t = async_test(document.title);
const trace = window.__surf262 = {{reports:[], completion:null}};
add_completion_callback((tests, harness) => {{
    trace.completion = {{status:harness.status, tests:tests.map(t => [t.name,t.status])}};
}});
window.test262HarnessDone = t.step_func_done(function(status, message) {{
    trace.reports.push(status);
    if (status === 1) {{
        throw new Error(message || "Test failed");
    }} else if (status === 2) {{
        throw new Error(message || "Harness Error");
    }}
}});
window.__surf262RawConfig = {{negative: {neg_json}}};
window.__surf262RawDone = function(errors) {{
    if (window.__surf262RawReported) return;
    window.__surf262RawReported = true;
    const neg = window.__surf262RawConfig.negative;
    if (neg) {{
        if (errors && errors.length > 0 && errors[0].type === neg.type) {{
            window.test262HarnessDone(0, "OK");
        }} else if (errors && errors.length > 0) {{
            window.test262HarnessDone(2, "Expected " + neg.type + " but got " + errors[0].type);
        }} else {{
            window.test262HarnessDone(1, "Expected " + neg.type + " but test completed without error.");
        }}
    }} else if (errors && errors.length > 0) {{
        window.test262HarnessDone(2, "Unexpected error: " + errors[0].type);
    }} else {{
        window.test262HarnessDone(0, "OK");
    }}
}};
</script>
<div id=log></div>
<iframe id="test262-iframe" src="{html.escape(iframe_path, quote=True)}"></iframe>"""


class SurfTest262WindowHandler(serve.Test262WindowHandler):
    def __call__(self, request, response):
        path = self._get_filesystem_path(request)
        flags, _, negative = _frontmatter(path)
        if 'raw' in flags:
            iframe_path = request.url_parts.path.replace('.test262.html', '.test262-test.html')
            response.headers.set('Content-Type', 'text/html; charset=utf-8')
            response.content = _raw_outer_html(iframe_path, negative)
            return
        return super().__call__(request, response)


class SurfTest262WindowModuleHandler(serve.Test262WindowModuleHandler):
    def __call__(self, request, response):
        path = self._get_filesystem_path(request)
        flags, _, negative = _frontmatter(path)
        if 'raw' in flags:
            iframe_path = request.url_parts.path.replace('.test262-module.html', '.test262-module-test.html')
            response.headers.set('Content-Type', 'text/html; charset=utf-8')
            response.content = _raw_outer_html(iframe_path, negative)
            return
        return super().__call__(request, response)


class SurfTest262WindowTestHandler(serve.Test262WindowTestHandler):
    def __call__(self, request, response):
        path = self._get_filesystem_path(request)
        flags, _, _ = _frontmatter(path)
        if 'raw' in flags:
            script_path = request.url_parts.path.replace('.test262-test.html', '.js')
            for k, v in self.headers:
                response.headers.set(k, v)
            response.headers.set('Content-Type', 'text/html; charset=utf-8')
            response.content = (
                '<!doctype html>\n<meta charset=utf-8>\n<title>Test</title>\n'
                f'<body><script src="{html.escape(script_path, quote=True)}"></script></body>'
            )
            return
        if 'CanBlockIsTrue' in flags:
            worker_path = request.url_parts.path.replace('.test262-test.html', '.test262-worker.js')
            for k, v in self.headers:
                response.headers.set(k, v)
            response.headers.set('Content-Type', 'text/html; charset=utf-8')
            response.content = f"""<!doctype html>
<meta charset=utf-8>
<title>Test</title>
<script src="/resources/test262/test262-reporter.js"></script>
<script src="/resources/test262/test262-provider.js"></script>
<script>test262IsAsync(true);</script>
<body><script>
window.Test262Error = function Test262Error(m) {{ this.message = m || ""; }};
test262Setup();
(function() {{
    const w = new Worker({json.dumps(worker_path)});
    w.onmessage = function(ev) {{
        const msg = ev.data;
        w.terminate();
        if (msg && msg.ok) {{
            test262Done();
            return;
        }}
        let err;
        if (msg && msg.isTest262Error) {{
            err = new Test262Error(msg.message || "");
        }} else if (msg && msg.name && typeof window[msg.name] === "function") {{
            err = new window[msg.name](msg.message || "");
        }} else {{
            err = new Error((msg && msg.message) || "Worker test failed");
        }}
        setTimeout(function() {{ throw err; }}, 0);
    }};
    w.onerror = function(ev) {{
        w.terminate();
        const err = (ev && ev.error) || new Error((ev && ev.message) || "Worker error");
        setTimeout(function() {{ throw err; }}, 0);
    }};
}})();
</script></body>"""
            return
        return super().__call__(request, response)


class SurfTest262WindowModuleTestHandler(serve.Test262WindowModuleTestHandler):
    def __call__(self, request, response):
        path = self._get_filesystem_path(request)
        flags, _, _ = _frontmatter(path)
        if 'raw' in flags:
            script_path = request.url_parts.path.replace('.test262-module-test.html', '.js')
            for k, v in self.headers:
                response.headers.set(k, v)
            response.headers.set('Content-Type', 'text/html; charset=utf-8')
            response.content = (
                '<!doctype html>\n<meta charset=utf-8>\n<title>Test</title>\n'
                f'<body><script type="module" src="{html.escape(script_path, quote=True)}"></script></body>'
            )
            return
        return super().__call__(request, response)


class SurfTest262WorkerHandler(serve.Test262StrictHandler):
    path_replace = [('.test262-worker.js', '.js')]

    def __call__(self, request, response):
        path = self._get_filesystem_path(request)
        flags, includes, _ = _frontmatter(path)
        script_path = request.url_parts.path.replace('.test262-worker.js', '.js')
        harness_urls = ['/third_party/test262/harness/assert.js', '/third_party/test262/harness/sta.js']
        harness_urls.extend('/third_party/test262/harness/' + name for name in includes)
        if 'async' in flags:
            harness_urls.append('/third_party/test262/harness/doneprintHandle.js')
        urls = [*harness_urls, script_path]
        response.headers.set('Content-Type', 'text/javascript; charset=utf-8')
        response.headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
        response.headers.set('Cross-Origin-Resource-Policy', 'same-origin')
        response.content = f"""try {{
  importScripts({', '.join(json.dumps(u) for u in urls)});
  postMessage({{ok: true}});
}} catch (e) {{
  postMessage({{
    ok: false,
    name: e && e.constructor && typeof e.constructor.name === "string" ? e.constructor.name : null,
    isTest262Error: typeof Test262Error === "function" && e instanceof Test262Error,
    message: String(e && e.message !== undefined ? e.message : e),
  }});
}}
"""


wrappers = {
    '.test262.html': SurfTest262WindowHandler,
    '.test262-test.html': SurfTest262WindowTestHandler,
    '.test262-worker.js': SurfTest262WorkerHandler,
    '.test262.strict.html': serve.Test262StrictWindowHandler,
    '.test262-test.strict.html': serve.Test262StrictWindowTestHandler,
    '.test262.strict.js': serve.Test262StrictHandler,
    '.test262-module.html': SurfTest262WindowModuleHandler,
    '.test262-module-test.html': SurfTest262WindowModuleTestHandler,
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
