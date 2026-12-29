"""Resolve packed engine files and verify the standalone pure-Goose runtime."""
import os
from pathlib import Path
import re
import subprocess
import sys


def readelf(binary, flags):
    return subprocess.check_output(["readelf", flags, binary], text=True,
                                   env={**os.environ, "LC_ALL": "C"})


def engine_files(root):
    binary = root / "ks-engine"
    dynamic = readelf(binary, "-Wd")
    sibling = root / "engine.so"
    if re.search(r"\(NEEDED\).*\[engine\.so\]", dynamic):
        if not sibling.is_file() or not sibling.stat().st_size or "[$ORIGIN]" not in dynamic:
            raise ValueError("AOT runtime requires engine.so beside ks-engine")
        return binary, sibling
    if sibling.exists():
        raise ValueError("Unexpected engine.so beside standalone engine")
    return (binary,)


def check_static(binary):
    # wtime emits sectionless ELF. Inspect the segments the kernel loads.
    headers = readelf(binary, "-Whl")
    if (not binary.is_file() or not os.access(binary, os.X_OK)
            or not re.search(r"Type:\s+EXEC\b", headers)
            or not re.search(r"Machine:\s+Advanced Micro Devices X86-64", headers)
            or not re.search(r"^\s*LOAD\s.* R E ", headers, re.M)
            or re.search(r"^\s*(INTERP|DYNAMIC)\s|^\s*(LOAD|GNU_STACK)\s.*WE\s", headers, re.M)):
        raise ValueError(f"Expected standalone static x86-64 executable: {binary}")


if __name__ == "__main__":
    directory, expected = sys.argv[1:]
    root = Path(directory)
    files = engine_files(root)
    if len(files) == 2:
        if expected != "aot":
            raise SystemExit(f"Expected {expected}, found shared AOT")
        print("Verified shared AOT", *files)
    else:
        if expected not in ("static", "pure-goose", "aot"):
            raise SystemExit(f"Expected {expected}, found static")
        for legacy in ("ks-modules", "ks-intl.node"):
            if (root / legacy).exists():
                raise SystemExit(f"Unexpected {legacy} in a static runtime")
        for name in ("ks-engine", "ks-serve"):
            check_static(root / name)
            print("Verified static", root / name)
