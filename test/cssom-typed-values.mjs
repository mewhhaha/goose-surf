import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// The pinned historical test requires CSSPositionValue to be absent.
// Chromium still converts two longhands to that interface on a map read.
export async function typedValues(page, reference) {
  const cases = [
    // Input, declaration, computed map, resolved origin on a 200 x 80 box.
    ['top', 'center top', '50% 0%', '100px 0px'],
    ['bottom right', 'right bottom', '100% 100%', '200px 80px'],
    ['10%', '10% center', '10% 50%', '20px 40px'],
    ['0', '0px center', '0px 50%', '0px 40px'],
    ['left 4px', 'left 4px', '0% 4px', '0px 4px'],
    ['12px 30%', '12px 30%', '12px 30%', '12px 24px'],
    ['calc(20% + 4px) top', 'calc(20% + 4px) top', 'calc(20% + 4px) 0%', '44px 0px'],
  ];
  const offsets = [
    ['top 3px right 4px', 'right 4px top 3px', 'calc(100% - 4px) 3px', '196px 3px'],
    ['left 2px top 3px', 'left 2px top 3px', '2px 3px', '2px 3px'],
  ];
  const properties = ['object-position','background-position','transform-origin','perspective-origin'];
  const inputs = [];
  for (const p of properties) {
    for (const row of cases) inputs.push([p,...row]);
    if (p !== 'transform-origin') for (const row of offsets) inputs.push([p,...row]);
  }
  inputs.push(
    ['background-position','top right 3px','right 3px top','calc(100% - 3px) 0%'],
    ['background-position','left, right','left center, right center','0% 50%, 100% 50%'],
    ['transform-origin','top right 3px','right top 3px','100% 0% 3px','200px 0px 3px'],
    ['transform-origin','1px 2px 3px','1px 2px 3px','1px 2px 3px','1px 2px 3px'],
  );
  await page.setContent(`<!doctype html><style>div { width:200px; height:80px } #rule {}</style>
    <div id="inline"></div><div id="rule"></div>`);
  const result = await page.evaluate(({inputs,properties}) => {
    const rows = [], errors = [], defaults = [], rejected = [];
    function reject(f) {
      try { f(); return 'accepted'; } catch (e) { return e.name; }
    }
    for (const id of ['inline','rule']) {
      const el = document.getElementById(id);
      const rule = id === 'rule' && document.styleSheets[0].cssRules[1];
      const style = rule ? rule.style : el.style;
      const map = rule ? rule.styleMap : el.attributeStyleMap;
      const computed = el.computedStyleMap(), used = getComputedStyle(el);
      for (const p of properties) {
        defaults.push([style.getPropertyValue(p),map.has(p),String(computed.get(p)),used.getPropertyValue(p)]);
        map.set(p,'center');
        const invalid = ['top bottom','1px right','top 1px'];
        if (p !== 'background-position') invalid.push('left, right');
        if (p === 'transform-origin') invalid.push('left 2px top 3px');
        if (p === 'perspective-origin' || p === 'object-position') invalid.push('left top 1px');
        for (const value of invalid) {
          const old = style.cssText;
          style.setProperty(p,value);
          errors.push([CSS.supports(p,value),reject(() => CSSStyleValue.parse(p,value)),
            reject(() => map.set(p,value)),style.cssText === old]);
        }
        for (const value of [CSS.px(4),new CSSKeywordValue('top')]) {
          const old = style.cssText;
          rejected.push([reject(() => map.set(p,value)),style.cssText === old]);
        }
      }
      for (const [p,input] of inputs) {
        style.setProperty(p,input);
        const specified = map.get(p), current = computed.get(p);
        const row = [style.getPropertyValue(p),specified.constructor.name,String(specified),
          current.constructor.name,String(current),used.getPropertyValue(p)];
        map.set(p,CSSStyleValue.parse(p,input));
        row.push(style.getPropertyValue(p),String(computed.get(p)));
        rows.push(row);
      }
    }
    return {rows,errors,defaults,rejected,position:typeof CSSPositionValue};
  }, {inputs:inputs.map(([p,v]) => [p,v]),properties});
  assert.equal(result.position,reference ? 'function' : 'undefined');
  assert.deepEqual(result.rejected,Array(16).fill(['TypeError',true]));
  assert.deepEqual(result.errors,Array(36).fill([false,'TypeError','TypeError',true]));
  if (reference) {
    const axes = await page.evaluate(() => {
      const value = new CSSPositionValue(CSS.px(4),CSS.percent(25));
      const map = document.createElement('div').attributeStyleMap;
      map.set('object-position',value);
      const errors = [];
      try { value.x = CSS.s(1); } catch (e) { errors.push(e.name); }
      try { value.y = CSS.number(1); } catch (e) { errors.push(e.name); }
      value.x = CSS.em(1);
      return [String(value.x),String(value.y),String(map.get('object-position')),errors];
    });
    assert.deepEqual(axes,['1em','25%','4px 25%',['TypeError','TypeError']]);
  }
  for (const id of ['inline','rule']) {
    for (const p of properties) {
      let initial = '50% 50%';
      if (p === 'background-position') initial = '0% 0%';
      const used = p.endsWith('-origin') ? '100px 40px' : initial;
      assert.deepEqual(result.defaults.shift(),['',false,initial,used],id+' '+p);
    }
    for (const [p,input,source,current,origin] of inputs) {
      const legacy = reference && (p === 'object-position' || p === 'perspective-origin');
      const kind = legacy ? 'CSSPositionValue' : 'CSSStyleValue';
      const typed = legacy ? current : source;
      const used = p.endsWith('-origin') ? origin : current;
      assert.deepEqual(result.rows.shift(),[source,kind,typed,kind,current,used,typed,current],id+' '+p+' '+input);
    }
  }
  await declarations(page);
  await mathDeclarations(page, reference);
  await sheetAccess(page);
}

async function declarations(page) {
  const result = await page.evaluate(() => {
    const el = document.getElementById('inline'), style = el.style, map = el.attributeStyleMap;
    const computed = el.computedStyleMap();
    const errors = [], names = [], logical = [];
    let calls = 0;
    const name = {toString() { calls++; return 'width'; }};
    const check = f => {
      try { f(); errors.push('accepted'); } catch (e) { errors.push(e.name); }
    };
    style.cssText = 'width: 20px';
    for (const receiver of [{},Object.create(map)]) {
      for (const method of ['get','getAll','has','entries','keys','values','forEach','set','append','delete','clear'])
        check(() => map[method].call(receiver,name,'3px'));
    }
    for (const method of ['set','append','delete','clear']) check(() => map[method].call(computed,name,'3px'));
    for (const receiver of [{},Object.create(style)])
      for (const method of ['getPropertyValue','getPropertyPriority','removeProperty','setProperty'])
        check(() => style[method].call(receiver,name,'3px'));
    for (const method of ['to','toSum']) check(() => CSSNumericValue.prototype[method].call({},name));
    const width = style.width;
    for (const value of ['\u1680tea','tea\ufeff','\u1680','\ufeff','茶','🌸']) {
      const p = '--'+value;
      style.setProperty(p,value);
      const copy = document.createElement('div');
      copy.style.cssText = style.cssText;
      names.push([style.getPropertyValue(p),String(map.get(p)),String(computed.get(p)),
        String(CSSStyleValue.parse(p,value)),copy.style.getPropertyValue(p)]);
    }
    for (const [physical,flow] of [['margin-left','margin-inline-start'],['left','inset-inline-start']]) {
      style.cssText = physical+': 1px; '+flow+': 2px;';
      const read = () => [style.cssText,String(computed.get(physical)),String(computed.get(flow))];
      const before = read();
      map.set(physical,'1px');
      const middle = read();
      map.set(flow,CSS.px(5));
      logical.push([before,middle,read()]);
    }
    style.cssText = 'outline-color: red';
    style.outlineColor = 'invert';
    check(() => map.set('outline-color','invert'));
    return {errors,calls,width,names,logical,outline:[CSS.supports('outline-color','invert'),
      style.outlineColor,String(map.get('outline-color')),String(computed.get('outline-color')),getComputedStyle(el).outlineColor]};
  });
  assert.deepEqual(result.errors,Array(37).fill('TypeError'));
  assert.equal(result.calls,0);
  assert.equal(result.width,'20px');
  assert.deepEqual(result.names,['\u1680tea','tea\ufeff','\u1680','\ufeff','茶','🌸'].map(v => Array(5).fill(v)));
  for (const [p,l] of [['margin-left','margin-inline-start'],['left','inset-inline-start']]) {
    assert.deepEqual(result.logical.shift(),[
      [p+': 1px; '+l+': 2px;','2px','2px'],[l+': 2px; '+p+': 1px;','1px','1px'],
      [p+': 1px; '+l+': 5px;','5px','5px']]);
  }
  assert.deepEqual(result.outline,[false,'red','red','rgb(255, 0, 0)','rgb(255, 0, 0)']);
}

async function mathDeclarations(page, reference) {
  const values = await page.evaluate(() => {
    const el = document.getElementById('inline'), map = el.attributeStyleMap;
    const sum = new CSSMathSum(CSS.px(1),CSS.px(2));
    const product = new CSSMathProduct(sum,2);
    const rows = [];
    for (const value of [new CSSMathSum(sum,CSS.px(2)),new CSSMathProduct(product,3),
      new CSSMathNegate(sum),new CSSMathProduct(new CSSMathInvert(2),CSS.px(1)),
      new CSSMathSum(CSS.in(1),CSS.cm(2.54)), new CSSMathMin(product,CSS.px(4))]) {
      map.set('margin-left',value);
      rows.push([el.style.marginLeft,String(map.get('margin-left')),String(el.computedStyleMap().get('margin-left'))]);
    }
    const parsed = ['calc(4px / 2)','calc(1px - 2px)','calc(2 * (1em + 4px))',
      'calc(1px + min(2px, 3px))','clamp(1px, 40px, 10px)','max(10%, 20%)']
      .map(text => String(CSSNumericValue.parse(text)));
    return {rows,parsed};
  });
  // Surf retains the unary operator in the typed map. CSS declarations
  // serialize it as multiplication, as also covered by numericStages.
  let negation = ['calc(-1 * (1px + 2px))','calc(-(1px + 2px))','-3px'];
  if (reference) negation = ['calc(-3px)','calc(-3px)','-3px'];
  assert.deepEqual(values.rows,[
    ['calc(1px + 2px + 2px)','calc(1px + 2px + 2px)','5px'],
    ['calc(2 * 3 * (1px + 2px))','calc((1px + 2px) * 2 * 3)','18px'],
    negation,
    ['calc(0.5 * 1px)','calc(0.5 * 1px)','0.5px'],
    ['calc(96px + 96px)','calc(96px + 96px)','192px'],
    ['min(2 * (1px + 2px), 4px)','min((1px + 2px) * 2, 4px)','4px'],
  ]);
  assert.deepEqual(values.parsed,['calc(2px)','calc(-1px)','calc(2em + 8px)','calc(3px)','10px','max(10%, 20%)']);
}

// Replace the resource on one link. Access to an earlier CSSStyleSheet
// must stay the same even when the new resource has a different origin.
async function sheetAccess(page) {
  const server = createServer((req,res) => {
    if (req.url === '/allowed') res.setHeader('Access-Control-Allow-Origin','*');
    res.writeHead(200,{'content-type':'text/css'});
    res.end('div { top: 3px }');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const results = await page.evaluate(async remote => {
      function read(sheet) {
        if (!sheet) return null;
        function attempt(f) {
          try { return f(); } catch (e) { return e.name; }
        }
        return [attempt(() => sheet.cssRules.length),attempt(() => sheet.rules.length),
          attempt(() => sheet.insertRule('div { color:red }',1)),
          attempt(() => { sheet.deleteRule(1); return sheet.cssRules.length; })];
      }
      const link = document.createElement('link'), rows = [];
      link.rel = 'stylesheet';
      let last;
      for (const url of ['/timed.css',remote+'/sheet','/timed.css',remote+'/allowed','data:text/css,body{top:0}']) {
        const loaded = new Promise((resolve,reject) => {
          link.onload = () => resolve();
          link.onerror = () => reject(new Error('Cannot load '+url));
        });
        if (url.endsWith('/allowed')) link.crossOrigin = 'anonymous';
        else link.removeAttribute('crossorigin');
        link.href = url;
        if (!link.isConnected) document.head.appendChild(link);
        await loaded;
        const sheet = link.sheet;
        rows.push([sheet === last,read(sheet),read(last)]);
        last = sheet;
      }
      return rows;
    },'http://127.0.0.1:'+server.address().port);
    const allowed = [1,1,1,1], denied = Array(4).fill('SecurityError');
    assert.deepEqual(results,[[false,allowed,null],[false,denied,allowed],[false,allowed,denied],
      [false,allowed,allowed],[false,allowed,allowed]]);
  } finally { server.close(); }
}
