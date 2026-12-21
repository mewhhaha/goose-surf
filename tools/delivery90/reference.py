"""Use the repository's pinned, loopback-only reference without refreshing any docs."""
import json
import os
from pathlib import Path
import runpy
import subprocess

image = json.loads(Path("docs/layer-measurements.json").read_text())["references"]["kitesurf"]
assert image == "ghcr.io/cloudflare/kitesurf@sha256:a2933d7a4f7491203095d300c3dc4b7dff59fda7976df443aed0afc54381e503"
env = os.environ.copy()
references = runpy.run_path("tools/update-benchmarks.py")["references"]
subprocess.run(["podman", "pull", image], check=True, timeout=100)
with references(env, image) as (version, digest):
    print("Reference", version, digest, image, flush=True)
    subprocess.run(["node", "tools/bench-browser.mjs", "kitesurf", "stream"],
                   env=env, check=True, timeout=140)
