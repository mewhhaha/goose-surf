#!/usr/bin/env python3
"""Compare Linux page engines, rotating the first engine in each round.

python3 tools/bench-task-gc.py ../baseline/out/ks-engine out/ks-engine
"""
import argparse
import json
from pathlib import Path
import signal
import subprocess
import time


def workload(kept, churn):
    return f"""(()=>{{
      let a=[],s=0;
      for(let i=0;i<{kept};i++) a.push({{x:i,y:i+7}});

      for(let i=0;i<{churn};i++) {{
        const o={{x:i,y:i+3}}; s+=o.x^o.y;
      }}
      for(let i=0;i<a.length;i++) {{
        const p=a[i]; if(p.x!==i||p.y!==p.x+7) throw Error('retained');
        s+=p.y;
      }}
      return [s,a.length]
    }})()"""


def exchange(page, **message):
    page.stdin.write(json.dumps(message, separators=(',', ':')) + '\n')
    page.stdin.flush()
    reply = None
    for line in page.stdout:
        event = json.loads(line)
        if 'idle' in event:
            return reply
        if 'id' in event:
            if (event['id'] != message['id'] or 'result' not in event
                    or 'exceptionDetails' in event['result']):
                raise RuntimeError(event)
            reply = event['result'], time.monotonic_ns()
    raise RuntimeError(f'engine stopped with status {page.wait()}')


def trial(engine, source, expected):
    page = subprocess.Popen([engine, engine.parent / 'assets'], env={}, text=True,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    signal.alarm(90)
    try:
        exchange(page, t='commit', url='https://fixture.invalid/', html='<!doctype html><body>',
                 metrics={'width': 640, 'height': 480})
        stats = 'Kitesurf.getMemoryStats'
        before, _ = exchange(page, t='cdp', id=1, method=stats, params={'resetPeak': True})
        start = time.monotonic_ns()
        reply, received = exchange(page, t='cdp', id=2, method='Runtime.evaluate',
                                   params={'expression': source, 'returnByValue': True})
        idle = time.monotonic_ns()
        status = Path(f'/proc/{page.pid}/status').read_text()
        peak = int(status.split('VmHWM:')[1].split()[0])
        if reply['result']['value'] != expected:
            raise ValueError((expected, reply))
        after, _ = exchange(page, t='cdp', id=3, method=stats, params={})
        page.stdin.close()
        if page.wait(timeout=5):
            raise RuntimeError(f'engine exited with status {page.returncode}')
        return dict(ms=(received-start)/1e6, idle_ms=(idle-start)/1e6, hwm_kib=peak,
                    peak_bytes=after['peakSize'], collections=after['collections']-before['collections'])
    finally:
        signal.alarm(0)
        if page.poll() is None:
            page.kill()
            page.wait()
        page.stdout.close()


def timeout(*_):
    raise TimeoutError('page took more than 90 seconds')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('engines', nargs='+', type=Path)
    parser.add_argument('--rounds', type=int, default=6)
    parser.add_argument('--kept', type=int, default=800000)
    parser.add_argument('--churn', type=int, default=3200000)
    args = parser.parse_args()
    if args.rounds < 1 or min(args.kept, args.churn) < 0:
        parser.error('expected positive rounds and nonnegative object counts')
    signal.signal(signal.SIGALRM, timeout)
    source = workload(args.kept, args.churn)
    expected = json.loads(subprocess.check_output(
        ['node', '-e', f'console.log(JSON.stringify({source}))'], timeout=60))
    for i in range(args.rounds):
        first = i % len(args.engines)
        for engine in args.engines[first:] + args.engines[:first]:
            sample = trial(engine.resolve(), source, expected)
            print(json.dumps(dict(engine=str(engine), round=i, kept=args.kept,
                                  churn=args.churn, **sample)), flush=True)
