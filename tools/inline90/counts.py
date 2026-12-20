"""Fresh captures with only two external reads of the built-in GC count.
The separate timing benchmark runs the original file unchanged.
"""
from pathlib import Path
src=Path('tools/bench-browser.mjs').read_text()
def patch(old,new):
    global src
    assert src.count(old)==1,old
    src=src.replace(old,new)
snap=src[src.index('async function measureStream'):src.index('async function measureRows',src.index('async function measureStream'))]
patch('        events, send:call,', '''        events, send:call,
        memory:()=>send('Kitesurf.getMemoryStats',{targetId}),''')
line="    if (cpu && workload !== 'startup') treeSample(pid, cpu);"
patch(line,"    const before = await page.memory();\n"+line)
line='    const times = lane.stream ? measured() : measured;'
patch(line,"    const after = await page.memory();\n"+line+"\n    times.collections = after.collections-before.collections;")
patch("  if (workload === 'startup') {\n    // The upstream endpoint", "  if (workload === 'stream') {\n    // The upstream endpoint")
assert snap in src
Path('tools/inline90-counts.mjs').write_text(src)
