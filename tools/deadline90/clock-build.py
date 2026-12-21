"""Build a standalone test engine with a deterministic input clock.

Only the private, disposable copy accepts fixture timestamps. The browser
builds never see this source, object or binary. Link the same sandbox.
"""
import os
from pathlib import Path
import shutil, subprocess, sys

out=Path('out/clock-test')
out.mkdir(parents=True,exist_ok=True)
src=out/'src'
shutil.copytree('src',src,dirs_exist_ok=True)
def replace(file,old,new):
    p=src/file
    s=p.read_text()
    assert s.count(old)==1,old
    p.write_text(s.replace(old,new))

replace('ks_web.goose','extern fn ks_clock_ticks() -> i64;',
        'extern fn ks_clock_ticks() -> i64;\nvar fixture_ticks: i64 = 0;')
replace('ks_web.goose','    return ks_clock_ticks() - es.start_ticks;', '    return fixture_ticks;')
replace('ks_engine.goose','    let msg = parse_line(es, line);','''    let msg = parse_line(es, line);
    let tick = param_num(es, msg, "fixtureTicks", 0.0) as! i64;
    if tick < fixture_ticks { write_stderr("clock moved backwards"); }
    fixture_ticks = tick;
    clock_tick(es);''')
subprocess.run([sys.argv[1],src/'ks_engine.goose','--target','native','-O2','--stack-reserve','64G','-o',out/'engine.c'],check=True)
subprocess.run([os.environ.get('CC','cc'),'-O0','-w','-fstack-protector-strong','-fPIE','-pie','-Wl,-s,-z,relro,-z,now',
                out/'engine.c','src/native/sandbox.c','src/native/prelude.c','-o',out/'ks-engine','-lm','-ldl'],check=True)
