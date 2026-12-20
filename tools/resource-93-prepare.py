"""Copy the release comparison driver. Preserve its page code and functional oracles."""
from pathlib import Path
import hashlib
src=Path('tools/bench-browser.mjs').read_text()
assert hashlib.sha256(src.encode()).hexdigest()=='fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3'
def edit(a,b,n=1):
    global src
    assert src.count(a)==n,(a,src.count(a))
    src=src.replace(a,b)
src="""import {startSeries} from './resource-93-sample.mjs';
"""+src
edit("const rows = 500;", """const rows = 500;
assert(!env.HEAP_STATS && !env.CPU_TIME);
assert(['goose','chromium','kitesurf'].includes(target));
if(target==='chromium')assert.equal(env.CHROMIUM_SANDBOX,'1');
if(target==='goose')assert.equal(env.KS_HOST,'out/ks-serve');
assert(['http','live','resources','lifetime'].includes(workload));
if(workload==='http' || workload==='live'){
  assert(target!=='kitesurf');
  assert.equal(env.KS_FIXTURE_ORIGINS,'http://127.0.0.1:37693');
}
assert(['fixed','background','pixels','image','http','lifetime','live'].includes(env.SERIES));
let reference;
async function startTab(kind,pid,context) {
  const series=await startSeries(pid,kind,reference);
  const page=await context.newPage();
  if(kind==='goose')series.attach(await heapSampler(context,page,'normal'));
  return {page,series};
}""")
edit("if (mode === 'forced') await session.send('Kitesurf.boaForceCollect',{targetId});","assert.equal(mode,'normal');")
edit("const session = await server.newBrowserCDPSession();","const session = reference = await server.newBrowserCDPSession();")
edit("const dir = cmd.arguments.find", "assert(!cmd.arguments.includes('--no-sandbox'));\n    const dir = cmd.arguments.find")
# Select just the requested four benchmark bodies. No removed-frame workload.
lo=src.index('async function measureLiveFrames(')
hi=src.index('function report({kind, data, peak})')
before,src,after=src[:lo],src[lo:hi],src[hi:]
lo=src.index('async function measureFrames(')
hi=src.index('// Exercise transport, decoding',lo)
src=src[:lo]+src[hi:]
edit("server.listen(0, '127.0.0.1');","server.listen(37693, '127.0.0.1');",2)
edit('const page = await context.newPage()', 'const {page,series} = await startTab(kind,pid,context)',4)
edit('await page.close();','await series.close(page);',4)
edit('count <= 80;', "count <= (target==='goose'?640:160);")
# Same normal request, same bytes. Vary just the loopback response header.
edit("response.end('<p id=x>' + request.url", """if(env.CONTROL==='no-store')response.setHeader('Cache-Control','no-store');
    response.end('<p id=x>' + request.url""")
# Change only the six fragment values. Never reset the saved first object.
edit("page.evaluate(async ([stage,i]) => {","page.evaluate(async ([stage,i,reuse]) => {")
edit("window.imageURL + '#' + (6*i+j)", "window.imageURL + '#' + (reuse?j:6*i+j)")
# Keep every URL unique but alternate between two distinct sets of four frame bodies.
edit('const id = Number(match[1]);',"""const requestId=Number(match[1]);
    const id=env.CONTROL==='body' && requestId>=8?8+(requestId-8)%8:requestId;""")
edit('const id = i<4 ? i : batch*4+i;',"""const requestId = i<4 ? i : batch*4+i;
        const id=env.CONTROL==='body' && requestId>=8?8+(requestId-8)%8:requestId;""",2)
edit('const interval = Math.ceil(navigations / 5);','const interval = 10;')
edit("""const sample = {replaced:batch*4,ms,pss:treeKiB(pid),host:processKiB('/proc/' + pid)};
      assert(sample.pss > 0);""","""const {pss,host}=await series.check('live',batch*4,batch%50===0);
      const sample = {replaced:batch*4,ms,pss,host};""")
edit("""const host = processKiB('/proc/' + pid);
        const pss = treeKiB(pid);
        assert(host > 0 && pss > 0);""","""const {host,pss}=await series.check('http',count);""")
edit("""const pss = treeKiB(pid);
          assert(pss > 0);""","""const {pss}=await series.check(stage,(i+1)*(stage==='image'?6:4));""")
edit("""const sample = (stage, count) => {
    const pss = treeKiB(pid);
    assert(pss > 0);""","""const sample = async (stage, count) => {
    const {pss}=await series.check(stage,count);""")
edit(") sample('paddedStrings'",") await sample('paddedStrings'")
edit(") sample('navigations'",") await sample('navigations'")
# Additional repeated-URL control only. Pass i=0 to the unmodified background payload.
edit('}, [stage,i]) : await page.evaluate', "}, [stage,env.SERIES==='fixed'?0:i,env.CONTROL==='reuse']) : await page.evaluate")
edit("console.log(JSON.stringify({kind, workload, stage, unavailable:true}));","assert.fail('Unavailable '+stage);")
edit("if (result === 'unavailable') break;","assert.notEqual(result,'unavailable');")
edit("console.log(JSON.stringify({kind, workload, stage, unit:'KiB', data}));","assert.equal(data.at(-1).batch,batches);\n      console.log(JSON.stringify({kind, workload, stage, unit:'KiB', data}));")
Path('tools/resource-93-run.mjs').write_text(before+src+after)
