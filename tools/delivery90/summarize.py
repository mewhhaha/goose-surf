"""Print per-stream observations as well as medians of individual ratios."""
import json
import sys
from statistics import median

for line in sys.stdin:
    print(line.strip(), flush=True)
    if not line.startswith('{"kind"'):
        continue
    lane = json.loads(line)
    rows = lane['data']
    assert len(rows) == 5 and all(row['callbacks'] == 180 for row in rows)
    for row in rows:
        for name in ['hostCpuMs', 'cpuMs']:
            row[name + 'PerImage'] = row[name] / row['distinct']
    for name in ['distinct','repeatedTime','deliveredFps','p50GapMs','p95GapMs',
                 'cpuMsPerImage','hostCpuMsPerImage','pss']:
        values = [row[name] for row in rows]
        print('STOCK90', lane['kind'], name, round(median(values), 5), [round(n, 5) for n in values])
    print('STOCK90', lane['kind'], 'peakSampleKiB', lane['peakSampleKiB'])
