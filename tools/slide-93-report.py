"""Check each local series before emitting only aggregate fixture values."""
from pathlib import Path
import json,sys,math,statistics
root=Path('raw')
arm,build,rep=sys.argv[1:]
assert arm in ('fixed','rotating') and build in ('base','fix') and rep in ('1','2')
fields=json.loads((root/'fields.json').read_text())
assert len(fields)==len(set(f[0] for f in fields))==580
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
    samples=[];lifetime=[];times=[];outer=[];packs=[];captures=[];seen=0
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
        capture=d.pop("captureMs")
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
        h=p['heap'];o=h['owner'];a=vectors(o['now'])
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
        row=dict(arm=arm,stage=d['stage'],batch=i,scriptsInput=count,keeper=value)
        if 3<=i<=18:
            captures.append(capture)
            seen+=m['gc']-samples[-1]['gc']
            for duration,pack,whole in o['gcNs']:
                assert 0<=pack<=duration and duration>0
                times.append(duration/1e6)
                if whole:
                    assert whole>=duration
                    outer.append(whole/1e6)
                if pack:packs.append(pack/1e6)
        samples.append(dict(**row,**m,scopeKiB=sr,bindingKiB=br,debugKiB=sr+br,
                         pageAnon=page['Pss_Anon'],hostAnon=host['Pss_Anon'],factoryAnon=factory['Pss_Anon'],
                         pagePss=page['Pss'],hostPss=host['Pss'],factoryPss=factory['Pss'],treePss=p['pss']))
    for p in [points[0],*points[-2:]]:
        assert [x['pid']for x in p['processes']]==ids[:2]
        host,factory=p['processes']
        lifetime.append(dict(arm=arm,point=p['point'],hostAnon=host['Pss_Anon'],factoryAnon=factory['Pss_Anon'],hostPss=host['Pss'],factoryPss=factory['Pss'],treePss=p['pss']))
    def metrics(values):
        if not values:return []
        return [len(values),*[round(v,5) for v in (statistics.median(values),sorted(values)[math.ceil(.95*len(values))-1],max(values),statistics.mean(values))]]
    def snapshot(i):
        s=samples[i]
        return [i]+[s[k] for k in ('scopes','scopeCapacity','bindings','bindingCapacity','scopeKiB','bindingKiB','pageAnon','hostAnon','factoryAnon','gc','scripts','debugTemplateKeys')]
    def slope(key):
        return round(statistics.linear_regression([x['scriptsInput']/1000 for x in samples[10:19]],[x[key] for x in samples[10:19]]).slope,3)
    print("SLIDE93",json.dumps(dict(arm=arm,build=build,rep=rep,passed=len(samples),
        rows=[snapshot(i) for i in (0,3,10,18,19,20,23)],
        slopes=[slope(k) for k in ('debugKiB','pageAnon','hostAnon')],
        peak=[max(s[k] for s in samples) for k in ('debugKiB','pageAnon')],
        afterClose=[v['treePss'] for v in lifetime],
        outerMs=metrics(outer),outerUs=[round(t*1000) for t in outer],gcSeen=seen,gcMs=metrics(times),packMs=metrics(packs),captureMs=metrics(captures),
        gcUs=[round(t*1000) for t in times],packUs=[round(t*1000) for t in packs],shotUs=[round(t*1000) for t in captures]),separators=(',',':')))
    assert seen==len(times)>0 and (arm!='rotating' or len(packs)>0)
verify()
