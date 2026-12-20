"""Check the prelude template IDs against this build, independently of duration."""
from pathlib import Path
import json,re
root=Path('out/residual90')
src=b'(() => {\n'+Path('out/assets/web.js').read_bytes()
sites={int(t):int(offset) for _,t,offset in map(str.split,(root/'templates.txt').read_text().splitlines())}
for name,t in json.loads(Path(__file__).with_name('stages.json').read_text()).values():
    if t is None: continue
    i=sites[t]
    left=src[i-60:i].decode('utf-8','replace').split('\n')[-1].strip()
    right=src[i:i+55].decode('utf-8','replace').split('\n')[0]
    print('VM',t,i,name,left,right)
    if name=='inlineSave': assert left.endswith('return [load,') and right.startswith('(m, hint) =>')
    else: assert left.endswith(' '+name+' =') or left=='K.'+name+' ='
