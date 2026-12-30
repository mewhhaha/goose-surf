# layouts-compare.py OLD.json NEW.json CHROMIUM.json FROM: seeds where the builds differ, by who agrees with Chromium.
import json,re,sys
m,n,c=[json.load(open(f)) for f in sys.argv[1:4]]; a0=int(sys.argv[4]); num=lambda s:[float(x) for x in re.findall(r'-?\d+\.?\d*',s)]
near=lambda a,b:len(num(a))==len(num(b)) and all(abs(x-y)<=1 for x,y in zip(num(a),num(b)))
R={'new wrong':[],'old wrong':[],'mixed':[],'both wrong':[]}
for i,(x,y,z) in enumerate(zip(m,n,c)):
    if not all('out' in q for q in (x,y,z)): continue
    g=b=0; d=False
    for k in range(len(x['out'])):
        for j in range(len(x['out'][k])):
            p,q,r=x['out'][k][j],y['out'][k][j],(z['out'][k][j] if k<len(z['out']) and j<len(z['out'][k]) else '')
            if p!=q: d=True; g+=near(q,r) and not near(p,r); b+=near(p,r) and not near(q,r)
    if d: R['mixed' if g and b else 'old wrong' if g else 'new wrong' if b else 'both wrong'].append(i+a0)
for k,v in R.items(): print(k,len(v),v)
