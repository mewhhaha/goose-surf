"""List the tests of wdspec files with the fixtures that each one uses.

Collects with WPT's own pytest and runs nothing.
usage: goose_surf_fixtures.py WPT OUTPUT FILE...
"""

import json
import os
from pathlib import Path
import sys


def main():
    wpt, output, *files = sys.argv[1:]
    sys.path.insert(0, os.path.join(wpt, 'tools'))
    import localpaths  # noqa: F401 - WPT's package search path
    import pytest

    found, errors = {}, []

    class Collector:
        def pytest_collection_modifyitems(self, items):
            for item in items:
                url = '/' + item.path.relative_to(wpt).as_posix()
                found.setdefault(url, []).append([item.name, sorted(item.fixturenames)])

        def pytest_collectreport(self, report):
            if report.failed:
                errors.append(f'{report.nodeid}: {report.longreprtext[-500:]}')

    os.chdir(wpt)
    pytest.main(['--collect-only', '-q', '-p', 'no:cacheprovider', '-p', 'no:mozlog', *files], plugins=[Collector()])
    if errors:
        sys.exit('\n'.join(errors))
    Path(output).write_text(json.dumps(found))


if __name__ == '__main__':
    main()
