"""Read-only timing calls in disposable builds of the locked driver and engine."""
from pathlib import Path
import hashlib, re

def once(s, needle, replacement):
    assert s.count(needle) == 1, (needle, s.count(needle))
    return s.replace(needle, replacement)

def instrument_driver():
    # Keep every original operation and await. No CDP body or URL is recorded.
    p=Path('examples/node_modules/playwright-core/lib/coreBundle.js')
    assert hashlib.sha256(p.read_bytes()).hexdigest()=='874451b4e7acf90cda4330be42db2259c9e5036c22150f18016f04768434234c'
    s=p.read_text()
    def trace(block, text, n, after=False):
        line,=[v for v in block.splitlines() if text in v]
        stamp=f'globalThis.__surf93Clock({n});'
        return once(block,line, line+'\n'+stamp if after else stamp+'\n'+line)
    page=s[s.index('      async screenshotPage(progress2, options)'):s.index('      async screenshotElement(progress2, handle, options, frameVisible)')]
    out=trace(page,'await this._preparePageForScreenshot(',1)
    out=trace(out,'await progress2.race(this._restorePageAfterScreenshot()',8)
    s=once(s,page,out)
    group=s[s.index('      async _preparePageForScreenshot(progress2, frame,'):s.index('      async _maskElements(progress2, options)')]
    out=trace(group,'progress2.log("waiting for fonts to load...',2)
    out=trace(out,'progress2.log("fonts loaded")',3,True)
    out=trace(out,'window.__pwCleanupScreenshot &&',9,True)
    s=once(s,group,out)
    shot=s[s.index('        const { visualViewport, contentSize, cssContentSize } = await progress2.race(this._mainFrameSession._client.send("Page.getLayoutMetrics"'):]
    shot=shot[:shot.index('      async getContentFrame(handle)')]
    out=trace(shot,'Page.getLayoutMetrics',4)
    out=trace(out,'Page.getLayoutMetrics',5,True)
    out=trace(out,'Page.captureScreenshot',6)
    out=trace(out,'Page.captureScreenshot',7,True)
    p.write_text(once(s,shot,out))

def instrument_engine(d):
    # Cross-check source and generated markers of the existing screenshot path.
    for name,digest in [
        ('src/ks_paint.goose','44adc271a54c46974cfad509e5a2ad49b34042340a1c22ee4ee3e767f7094833'),
        ('src/ks_page.goose','8283332485fe8123a847edc850db6baaf56efba64a810ffa92d80c1e6a4cb4b1')]:
        assert hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest
    def locate(pattern):
        found=[(p,body) for p in d.glob('unit-*.c') if re.search(pattern,body:=p.read_text())]
        assert len(found)==1, pattern
        return found[0]
    def enclosing(s,marker):
        assert s.count(marker)==1
        i=s.index(marker)
        return s[s.rindex('\nG_FN ',0,i)+1:s.index('\nG_FN ',i)]
    def bracket(k):
        return '\nextern void owner_stamp(int); owner_stamp('+str(k)+');\n'
    def symbol(body):
        return re.search(r'g_fn_[a-f0-9]{12}',body)[0]
    _,s=locate('Kitesurf.boaForceCollect')
    handle=symbol(enclosing(s,'"Kitesurf.boaForceCollect"'))
    pat=r'g_v\d+='+handle+r'\(g_base\+\d+,g_v\d+,g_v\d+\);'
    p,s=locate(pat)
    call,=re.findall(pat,s)
    p.write_text(once(s,call,bracket(1)+call+bracket(2)))
    _,s=locate('profileRepaint')
    capture=symbol(enclosing(s,'"profileRepaint"'))
    p,s=locate('"captureFlush"')
    dispatch=enclosing(s,'"captureFlush"')
    invoke,=re.findall(capture+r'\(g_base\+\d+,g_v\d+,g_v\d+,g_v\d+,g_v\d+\);',dispatch)
    target=dispatch[dispatch.rindex('"Page.captureScreenshot"',0,dispatch.index('"captureFlush"')):dispatch.index(invoke)]
    enter=re.search(r'if\(g_v\d+\)\{\n\{\n',target)[0]
    out=once(dispatch,target,target.replace(enter,enter+bracket(10),1))
    out=once(out,invoke,bracket(11)+invoke+bracket(14))
    p.write_text(once(s,dispatch,out))
    p,s=locate('"profileRepaint"')
    paint=enclosing(s,'"profileRepaint"')
    assert paint.index('"Unable to capture screenshot"') < paint.index('"reportRaster"')
    # The existing optional painted and encoded ticks are both guarded by
    # profile. Stamp OUTSIDE these guards. Never enable the profiling options.
    prefix=paint[:paint.index('"reportRaster"')]
    regions=list(re.finditer(r'\ng_t\d+ g_v\d+=g_l4;\ng_t\d+ g_v\d+=\{0\};\nif\(g_v\d+\)\{\n',prefix))
    assert len(regions)==3
    assert regions[0].start()<prefix.index('"profileRepaint"')
    assert regions[1].start()>prefix.index('"Unable to capture screenshot"')
    assert r'ks\137paint.goose",8457' in prefix[regions[1].start():regions[2].start()]
    a,b=regions[1].start(),regions[2].start()
    out=paint[:a]+bracket(12)+paint[a:b]+bracket(13)+paint[b:]
    p.write_text(once(s,paint,out))

if __name__=='__main__':instrument_driver()
