// Insert into a disposable copy of the existing loopback test runner.
// URL fixups use a copy. The cached public text must stay relative.
T.inlineURLCache90 = async ({page}) => {
  await page.goto(base + '/');
  await page.setContent('<!doctype html><div></div>');
  const snapshots = await page.evaluate(()=>{
    const el = document.querySelector('div'), s = el.style;
    const read = () => [s.length,s.cssText,s.cssText,el.getAttribute('style'),
      s.backgroundImage,getComputedStyle(el).backgroundImage,el.offsetWidth];
    s.width = '20px';
    s.backgroundImage = 'url("one.svg")';
    const rows = [read()];
    s.width = '40px';
    rows.push(read());
    s.backgroundImage = 'url("two.svg")';
    rows.push(read());
    s.width = '20px';
    rows.push(read());
    return rows;
  });
  for (const [i,[size,text,again,attr,declared,computed,width]] of snapshots.entries()) {
    const path=i<2?'one.svg':'two.svg';
    assert.equal(size,2);
    assert.equal(text,again);
    assert.equal(text,attr);
    assert.equal(declared,'url("'+path+'")');
    assert(text.includes(declared) && !text.includes(base),text);
    assert.equal(computed,'url("'+base+'/'+path+'")');
    assert.equal(width,i===0 || i===3 ? 20 : 40);
  }
};
