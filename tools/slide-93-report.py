"""Check each local series before emitting only aggregate fixture values."""
from pathlib import Path
import json,sys,math,statistics
root=Path('raw')
arm,build,rep,mode=sys.argv[1:]
assert arm=='rotating' and mode in ('trace','stock') and build in ('base','fix') and rep in ('1','2')
if mode=='trace':fields=json.loads((root/'fields.json').read_text())
if mode=='trace':assert len(fields)==len(set(f[0] for f in fields))==580
def read(n):
    return [json.loads(v) for v in (root/(n+'.jsonl')).read_text().splitlines()]
def vectors(q):
    assert len(q['v'])==len(fields)
    return {k:v for (k,t,off),v in zip(fields,q['v'])}
def measures(q):
    a=vectors(q)
    sn,sc,sw,ss,_=a['debug_scopes']; bn,bc,bw,bs,_=a['debug_binds']
    assert sw==33 and bw==16 and 0<=sn<=sc and 0<=bn<=bc
    code=a['code'][0]*2+a['src'][0]
    return dict(gc=q['seq'],scopes=sn,scopeCapacity=sc,bindings=bn,bindingCapacity=bc,
                logicalBytes=sn*sw+bn*bw,capacityBytes=sc*sw+bc*bw,
                scripts=a['scripts'][0],templates=a['tmpls'][0],debugTemplateKeys=a['debug_tmpl_scopes'][4],
                codeSourceBytes=code,liveRealms=a['realms'][0]-a['free_realms'][0])
def verify():
    done=json.loads((root/(arm+'.json')).read_text())
    output=[];last_gc=None
    assert done==dict(which=arm,held=2320,count=2896,tick=25,byteBatch=92,last=-1)
    checks=read(arm+'-checks')
    points=read(arm)
    assert [p['point'] for p in points]==['before']+24*['sample']+['closed250','closed2000']
    assert len(checks)==24
    ids=None
    last=-1;count=0;bb=0
    for i,(d,p) in enumerate(zip(checks,points[1:25])):
        stage=['open']+['keep']*18+['drop']+['released']*4
        n=([0,4,12]+[144]*16+[0]+[144]*4)[i]
        total=sum(s+s%7+3 for s in range(100000+count,100000+count+n))
        value=(1000+i)*1000+1 if arm=='rotating' else 1000000+i+1
        if i>=19:value=-1
        new=(1000+i)*1000 if i<19 else -1
        observed=[total,last,new,last,value,True,0]
        count+=n
        if i!=19:bb+=4
        capture=d.pop("captureMs"); ts=d.pop("stamps")
        assert 0<capture and math.isfinite(capture)
        assert d==dict(b=i,stage=stage[i],n=n,count=count,byteBatch=bb,mid=value,observed=observed,
                       state=[value,True,[[str(k)+'#'+str(i+2),20+k]for k in range(8)]],
                       tick=i+2,edges=8)
        last=value
        assert p['stage']=='live' and p['count']==count and p['denied']==0
        host,factory,page=p['processes']
        assert [x['role']for x in p['processes']]==['ks-serve','ks-engine','ks-engine']
        assert [x['depth']for x in p['processes']]==[0,1,2] and page['parent']==factory['pid'] and factory['parent']==host['pid']
        current=[x['pid']for x in p['processes']]
        if ids is None:ids=current
        assert ids==current
        h=p['heap']
        assert h['liveRealms']==9 and 'forced' not in h
        measured=3<=i<=18
        if measured:
            assert h['collections']-last_gc==1
            base=[count,round(capture*1000)]
        last_gc=h['collections']
        if mode=='stock':
            assert not ts and 'owner' not in h
            if measured:output.append(base)
            continue
        o=h['owner'];a=vectors(o['now'])
        m=measures(o['now'])
        assert m['gc']==h['collections'] and o['now']['used']==h['usedSize'] and 'forced' not in h
        assert m['liveRealms']==h['liveRealms']==9 and a['realms'][0]==h['realmSlots']
        assert m['codeSourceBytes']==h['scriptBytes'] and 2*a['units'][0]==h['textBytes'] and a['ipix'][0]==h['imageBytes']
        assert a['css_slot'][4]==h['cssSlotCount']
        guards=p['pageMaps']['guarded'];regions=o['regions']
        assert [v[0] for v in guards]==[v[3] for v in regions]
        pss={r[0]:g[1]for r,g in zip(regions,guards)}
        for key in ('debug_scopes','debug_binds'):
            assert [name for name,v in a.items()if v[3]==a[key][3]]==[key]
        sr,br=[pss[a[key][3]]for key in ('debug_scopes','debug_binds')]
        if not measured:continue
        assert len(ts)==11 and all(isinstance(t,int) for t in ts) and ts==sorted(ts)
        assert abs(ts[10]-ts[0]-capture*1000)<500
        # The existing first 16 disposable scripts only warm the live frames.
        # Every held sample that follows has exactly one successful full GC.
        (core,pack,gc,when),=o['gcNs']
        assert 0<pack<=core<=gc and when>0
        def intersect(a,b,l,r):return max(0,min(r,b)-max(l,a))
        overlap=intersect(when,when+gc/1000,ts[0],ts[-1])
        cmd=[];command_start=None
        paint=[]
        for tag,wall,cpu in o['phases']:
            if tag==1:command_start=(wall,cpu)
            elif tag==2 and command_start:
                cmd.append((*command_start,wall,cpu));command_start=None
            elif 10<=tag<=14 and ts[0]<=wall<=ts[-1]:
                paint.append((tag,wall,cpu))
        assert paint and len(paint)%5==0
        assert [x[0] for x in paint]==[10,11,12,13,14]*(len(paint)//5)
        assert ts[6]<=paint[0][1]<=paint[-1][1]<=ts[7]
        parts=[0]*4
        raster_cpu=0
        for j in range(0,len(paint),5):
            for z in range(4):parts[z]+=paint[j+z+1][1]-paint[j+z][1]
            raster_cpu+=paint[j+4][2]-paint[j][2]
        durations=[b-a for a,b in zip(ts,ts[1:])]
        assert all(v>=0 for v in parts) and sum(parts)<=durations[6]
        # All clipping is in Linux monotonic microseconds. The in-engine
        # paint phases are nested within the CDP request, never added twice.
        busy=[sum(intersect(l,r,a,b) for l,_,r,_ in cmd) for a,b in zip(ts,ts[1:])]
        full=[(l,x,r,y) for l,x,r,y in cmd if ts[0]<=l<=r<=ts[-1]]
        active=sum(y-x for l,x,r,y in full)
        assert 0<sum(busy)<=sum(durations) and all(0<=x<=n for x,n in zip(busy,durations))
        output.append(base+[round(gc/1000),round(core/1000),round(pack/1000),
            round(when+gc/1000-ts[0]),round(overlap),*durations,*parts,
            raster_cpu,len(paint)//5, sum(busy),active,len(full),*busy])
    for p in [points[0],*points[-2:]]:
        assert [x['pid'] for x in p['processes']]==ids[:2]
    assert len(output)==16 and [r[0] for r in output]==[16+144*i for i in range(1,17)]
    print("TAIL93",json.dumps([build,rep,mode,output],separators=(',',':')))
verify()
