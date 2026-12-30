import assert from 'node:assert/strict';

// A path lists childNodes indices from the host, including text nodes. Two
// identical strings in different list items must have different endpoints.
async function editor(page) {
  await page.setContent('<!doctype html><div id="editor" contenteditable></div>');
  await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection();
    const endpoint = (node,offset) => {
      const path = [];
      while (node !== host) {
        path.unshift(Array.from(node.parentNode.childNodes).indexOf(node));
        node = node.parentNode;
      }
      return path.join('.') + ':' + offset;
    };
    window.snapshot = () => [host.innerHTML,endpoint(sel.anchorNode,sel.anchorOffset),
      endpoint(sel.focusNode,sel.focusOffset)];
  });
}

export async function editingTreeSteps({page}) {
  await editor(page);
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection();
    const rows = [];
    const start = (html,selector,offset) => {
      host.innerHTML = html;
      host.focus();
      sel.collapse(selector ? host.querySelector(selector).firstChild : host,offset);
    };
    const edit = (op,value='') => rows.push([op,document.execCommand(op,false,value),...snapshot()]);
    start('','',0);
    edit('insertText','abc'); edit('insertLineBreak'); edit('insertText','xyz'); edit('delete');
    start('<p>ab</p>','p',1);
    edit('insertParagraph'); edit('delete'); edit('insertText','X');
    start('<p data-k="a">ab</p><p data-k="b">cd</p>','p',2);
    edit('forwardDelete'); edit('insertText','X');
    start('<table><tbody><tr><td><ul><li>ab</li></ul></td></tr></tbody></table>','li',1);
    edit('insertParagraph'); edit('delete');
    for (const previous of ['','<li>a</li>']) {
      start('<table><tbody><tr><td><ol>'+previous+'<li></li></ol></td><td>b</td></tr></tbody></table>','',0);
      sel.collapse(host.querySelector('ol').lastChild,0);
      edit('delete'); edit('insertText','X');
    }
    start('<p>x</p>','p',1);
    edit('delete'); edit('insertText','Y');
    host.contentEditable = 'plaintext-only';
    host.style.whiteSpace = 'pre-wrap';
    start('ab','',0);
    sel.collapse(host.firstChild,1);
    edit('insertLineBreak'); edit('insertText','X');
    return rows;
  });
  console.log('edit tree steps',JSON.stringify(rows));
  const cell = html => '<table><tbody><tr><td><ul>'+html+'</ul></td></tr></tbody></table>';
  const pair = html => '<table><tbody><tr><td>'+html+'</td><td>b</td></tr></tbody></table>';
  assert.deepEqual(rows,[
    ['insertText','abc','0:3'],
    ['insertLineBreak','abc<br><br>',':2'],
    ['insertText','abc<br>xyz','2:3'],
    ['delete','abc<br>xy','2:2'],
    ['insertParagraph','<p>a</p><p>b</p>','1.0:0'],
    ['delete','<p>ab</p>','0.0:1'],
    ['insertText','<p>aXb</p>','0.0:2'],
    ['forwardDelete','<p data-k="a">abcd</p>','0.0:2'],
    ['insertText','<p data-k="a">abXcd</p>','0.0:3'],
    ['insertParagraph',cell('<li>a</li><li>b</li>'),'0.0.0.0.0.1.0:0'],
    ['delete',cell('<li>ab</li>'),'0.0.0.0.0.0.0:1'],
    ['delete',pair('<div><br></div>'),'0.0.0.0.0:0'],
    ['insertText',pair('<div>X</div>'),'0.0.0.0.0.0:1'],
    ['delete',pair('<ol><li>a</li></ol>'),'0.0.0.0.0.0.0:1'],
    ['insertText',pair('<ol><li>aX</li></ol>'),'0.0.0.0.0.0.0:2'],
    ['delete','<p><br></p>','0:0'],
    ['insertText','<p>Y</p>','0.0:1'],
    ['insertLineBreak','a\nb','2:0'],
    ['insertText','a\nXb','2:1'],
  ].map(([op,html,point]) => [op,true,html,point,point]));
}

export async function editingListJoin({page,reference}) {
  await editor(page);
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection(), rows = [];
    for (const [tag,cmd] of [['ol','insertOrderedList'],['ul','insertUnorderedList']]) {
      const list = '<'+tag+' style="color:blue"><li>bar</li></'+tag+'>';
      const span = '<span style="color:green">baz</span>';
      for (const content of [list+span,span+list]) {
        for (const attr of ['', ' data-keep="1"']) {
          host.innerHTML = '<div'+attr+'>'+content+'</div>';
          host.focus();
          const text = host.querySelector('span').firstChild;
          sel.setBaseAndExtent(text,0,text,3);
          rows.push([document.execCommand(cmd),...snapshot(),sel.anchorNode === host.querySelector('span').firstChild]);
        }
      }
    }
    return rows;
  });
  console.log('edit list joins',JSON.stringify(rows));
  assert.deepEqual(rows,['ol','ul'].flatMap(tag => {
    const bar = '<li>bar</li>', baz = '<li><span style="color:green">baz</span></li>';
    return [bar+baz,baz+bar].flatMap((items,i) => {
      const list = '<'+tag+' style="color:blue">'+items+'</'+tag+'>';
      const text = '0.'+(1-i)+'.0.0';
      return [[true,list,text+':0',text+':3',true],
        [true,'<div data-keep="1">'+list+'</div>','0.'+text+':0','0.'+text+':3',true]];
    });
  }));

  // The two formatted inline breaks in insert-list-items-in-table-cell
  // have a different result in Chromium 159. It duplicates "d" in the
  // first item. Keep the WPT tree and the original text on Goose.
  const lines = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection(), rows = [];
    for (const cmd of ['insertOrderedList','insertUnorderedList']) {
      for (const firstOnly of [false,true]) {
        host.innerHTML = '<table><tbody><tr><td>f<b>s<br>d</b>f</td><td>b</td></tr></tbody></table>';
        host.focus();
        const cell = host.querySelector('td');
        sel.setBaseAndExtent(cell.firstChild,0,firstOnly ? cell.querySelector('b').firstChild : cell.lastChild,1);
        rows.push([document.execCommand(cmd),...snapshot()]);
      }
    }
    return rows;
  });
  console.log('edit cell lines',JSON.stringify(lines));
  const table = html => '<table><tbody><tr><td>'+html+'</td><td>b</td></tr></tbody></table>';
  assert.deepEqual(lines,['ol','ul'].flatMap(tag => {
    const list = '<'+tag+'><li>f<b>s'+(reference ? '<br>d' : '')+'</b></li>';
    const end = '</'+tag+'>';
    return [
      [true,table(list+'<li><b>d</b>f</li>'+end),'0.0.0.0.0.0.0:0',reference ? '0.0.0.0.0.1:0' : '0.0.0.0.0.1.1:1'],
      [true,table(list+end+'<b>d</b>f'),'0.0.0.0.0.0.0:0','0.0.0.0.0.0.1.0:1'],
    ];
  }));
}

export async function editingSelectionChange({page}) {
  await editor(page);
  await page.evaluate(() => {
    const host = document.getElementById('editor');
    host.innerHTML = '<p>ab</p><p>cd</p>';
    host.focus();
    getSelection().collapse(host.firstChild.firstChild,1);
    window.changes = [];
    host.onbeforeinput = e => {
      const [range] = e.getTargetRanges();
      changes.push([e.type,e.target === host,e.inputType,range.startContainer === host.firstChild.firstChild,
        range.startOffset,range.endOffset]);
      getSelection().collapse(host.lastChild.firstChild,1);
    };
    host.oninput = e => changes.push([e.type,e.target === host,e.inputType]);
  });
  await page.keyboard.press('X');
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor');
    host.onbeforeinput = host.oninput = null;
    const rows = [changes,snapshot()];
    const first = host.firstChild;
    first.title = 'later';
    rows.push(snapshot());
    for (const action of ['undo','redo']) rows.push([document.execCommand(action),first === host.firstChild,...snapshot()]);
    return rows;
  });
  console.log('edit event history',JSON.stringify(rows));
  const changed = '<p title="later">ab</p><p>cXd</p>';
  assert.deepEqual(rows,[
    [['beforeinput',true,'insertText',true,1,1],['input',true,'insertText']],
    ['<p>ab</p><p>cXd</p>','1.0:2','1.0:2'],
    [changed,'1.0:2','1.0:2'],
    [true,true,'<p title="later">ab</p><p>cd</p>','1.0:1','1.0:1'],
    [true,true,changed,'1.0:2','1.0:2'],
  ]);

  // event.html expects a different final target but installs no handler
  // that changes the selection. Actually move it during a keyboard edit.
  for (const [key,type,offset,html,point,cancel=false] of [
    ['X','insertText',2,'baXr','0:3'],
    ['X','insertText',2,'bar','0:2',true],
    ['Backspace','deleteContentBackward',2,'br','0:1'],
    ['Enter','insertParagraph',0,'<div><br></div>bar','1:0'],
    ['Enter','insertParagraph',2,'ba<div>r</div>','1.0:0'],
    ['Enter','insertParagraph',3,'bar<div><br></div>','1:0'],
  ]) {
    await editor(page);
    await page.evaluate(({offset,cancel}) => {
      const from = document.createElement('div'), to = document.getElementById('editor');
      from.id = 'source';
      from.contentEditable = 'true';
      from.textContent = 'foo';
      to.textContent = 'bar';
      document.body.appendChild(from);
      from.focus();
      getSelection().collapse(from.firstChild,1);
      window.changes = [];
      document.onbeforeinput = e => {
        const [range] = e.getTargetRanges();
        changes.push([e.type,e.target.id,e.inputType,range.startContainer === from.firstChild,range.endOffset]);
        to.focus();
        getSelection().collapse(to.firstChild,offset);
        if (cancel) e.preventDefault();
      };
      document.oninput = e => changes.push([e.type,e.target.id,e.inputType]);
    },{offset,cancel});
    await page.keyboard.press(key);
    const observed = await page.evaluate(() => [changes,document.getElementById('source').innerHTML,...snapshot()]);
    console.log('edit target',key,JSON.stringify(observed));
    const events = [['beforeinput','source',type,true,1]];
    if (!cancel) events.push(['input','editor',type]);
    assert.deepEqual(observed,[events,'foo',html,point,point]);
  }
}

// Joining blocks that treat white space differently keeps each line's own
// style, and deleting a whole line leaves a nested block after it alone.
export async function editingBlockJoins({page}) {
  await editor(page);
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection(), rows = [];
    const text = (root,data) => {
      const walk = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) if (walk.currentNode.data.includes(data)) return walk.currentNode;
    };
    const run = (html,from,to,op,value) => {
      host.innerHTML = html;
      host.focus();
      const a = text(host,from), b = text(host,to);
      if (from === to) sel.collapse(a,op === 'delete' ? 0 : a.length);
      else sel.setBaseAndExtent(a,0,b,0);
      rows.push([document.execCommand(op,false,value),host.innerHTML]);
    };
    run('<div>abc</div><pre>def\nghi</pre>','abc','abc','forwardDelete');
    run('<pre>abc\ndef</pre><div>ghi</div>','ghi','ghi','delete');
    run('abc<br>def<br><div>ghi<br>jkl</div>','def','ghi','delete');
    run('<div>abc</div>','abc','abc','insertHTML','<b style="color: red;">x</b>');
    return rows;
  });
  console.log('edit block joins',JSON.stringify(rows));
  assert.deepEqual(rows,[
    '<div>abcdef</div><pre>ghi</pre>',
    '<pre>abc\ndefghi</pre>',
    'abc<br><div>ghi<br>jkl</div>',
    '<div>abc<b style="color: red;">x</b></div>',
  ].map(html => [true,html]));
}

// Regression checks for #500: ordered/unordered list insertion, toggling,
// nesting, splitting, merging, selection restoration, and command state.
export async function editingListCommandState({page,reference}) {
  await editor(page);
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection();
    const state = () => [
      document.queryCommandIndeterm('insertOrderedList'),
      document.queryCommandState('insertOrderedList'),
      document.queryCommandValue('insertOrderedList'),
      document.queryCommandIndeterm('insertUnorderedList'),
      document.queryCommandState('insertUnorderedList'),
      document.queryCommandValue('insertUnorderedList'),
    ];
    const setRange = (n1,o1,n2,o2) => {
      const r = document.createRange();
      r.setStart(n1,o1); r.setEnd(n2,o2);
      sel.removeAllRanges(); sel.addRange(r);
    };
    const out = {};

    // 1. Collapsed carets before and after a nested opposite-type sublist
    // must report the outer item's active list state consistently with toggle.
    out.collapsedNested = [];
    for (const [outer,inner,cmd,other] of [
      ['ol','ul','insertOrderedList','insertUnorderedList'],
      ['ul','ol','insertUnorderedList','insertOrderedList'],
    ]) {
      host.innerHTML = `<${outer}><li>foo<${inner}><li>bar</li></${inner}>baz</li></${outer}>`;
      host.focus();
      const li = host.querySelector('li');
      setRange(li.firstChild,1,li.firstChild,1);
      const beforeStart = state();
      setRange(li.lastChild,1,li.lastChild,1);
      const beforeEnd = state();
      const innerLi = host.querySelector(inner + ' > li');
      setRange(innerLi.firstChild,1,innerLi.firstChild,1);
      const insideInner = state();
      setRange(host.querySelector(inner),0,host.querySelector(inner),0);
      const onInnerList = state();
      // Switching outer list type from a collapsed caret in the parent item
      // keeps the nested list intact and updates state.
      setRange(li.firstChild,1,li.firstChild,1);
      const switched = document.execCommand(other);
      const afterSwitch = [switched,host.innerHTML,state(),sel.isCollapsed,sel.anchorOffset];
      // Toggling the outer list off from a collapsed caret in foo unwraps it.
      host.innerHTML = `<${outer}><li>foo<${inner}><li>bar</li></${inner}></li></${outer}>`;
      host.focus();
      const li2 = host.querySelector('li');
      setRange(li2.firstChild,1,li2.firstChild,1);
      const toggledOff = document.execCommand(cmd);
      const afterToggle = [toggledOff,host.innerHTML,state(),sel.isCollapsed,sel.anchorOffset];
      out.collapsedNested.push({outer,beforeStart,beforeEnd,insideInner,onInnerList,afterSwitch,afterToggle});
    }

    // 2. Non-collapsed selections ending at offset 0 of a subsequent <li> do
    // not enter or convert that untouched list item.
    out.endAtZero = [];
    for (const [from,to,cmd] of [['ul','ol','insertOrderedList'],['ol','ul','insertUnorderedList']]) {
      host.innerHTML = `<${from}><li>one</li><li>two</li></${from}>`;
      host.focus();
      const lis = host.querySelectorAll('li');
      setRange(lis[0].firstChild,0,lis[1].firstChild,0);
      const ok = document.execCommand(cmd);
      out.endAtZero.push({kind:'flat',from,to,ok,html:host.innerHTML,sel:sel.toString(),state:state()});

      host.innerHTML = `<${to}><li>one</li></${to}><${from}><li>two</li></${from}>`;
      host.focus();
      const clis = host.querySelectorAll('li');
      setRange(clis[0].firstChild,0,clis[1].firstChild,0);
      const before = state();
      const off = document.execCommand(cmd);
      out.endAtZero.push({kind:'cross',from,to,before,off,html:host.innerHTML,sel:sel.toString(),state:state()});

      host.innerHTML = `<${from}><li>top<${from}><li>one</li><li>two</li></${from}></li></${from}>`;
      host.focus();
      const nlis = host.querySelectorAll('li');
      setRange(nlis[0].firstChild,0,nlis[1].firstChild,0);
      document.execCommand(cmd);
      out.endAtZero.push({kind:'sublist-first',from,to,html:host.innerHTML,sel:sel.toString()});

      host.innerHTML = `<${from}><li>top<${from}><li>one</li><li>two</li></${from}></li></${from}>`;
      host.focus();
      const nlis2 = host.querySelectorAll('li');
      setRange(nlis2[0].firstChild,0,nlis2[2].firstChild,0);
      document.execCommand(cmd);
      out.endAtZero.push({kind:'sublist-second',from,to,html:host.innerHTML,sel:sel.toString(),state:state()});
    }

    // 3. Converting a completely selected trailing multi-item sublist keeps
    // it as a single list and merges with an adjacent sibling of the new type.
    out.fullTrailing = [];
    for (const [from,to,cmd] of [['ul','ol','insertOrderedList'],['ol','ul','insertUnorderedList']]) {
      host.innerHTML = `<${from}><li>top<${from}><li>one</li><li>two</li></${from}></li></${from}>`;
      host.focus();
      const lis = host.querySelectorAll('li');
      setRange(lis[0].firstChild,0,lis[2].firstChild,3);
      document.execCommand(cmd);
      out.fullTrailing.push({kind:'single',from,to,html:host.innerHTML,sel:sel.toString(),state:state()});

      host.innerHTML = `<${from}><li>top<${to}><li>zero</li></${to}><${from}><li>one</li><li>two</li></${from}></li></${from}>`;
      host.focus();
      const mlis = host.querySelectorAll('li');
      setRange(mlis[0].firstChild,0,mlis[3].firstChild,3);
      document.execCommand(cmd);
      out.fullTrailing.push({kind:'merge-sibling',from,to,html:host.innerHTML,sel:sel.toString(),state:state()});
    }

    // 4. An unselected preceding opposite-type sublist does not mark a
    // same-type outer+nested selection as mixed.
    out.precedingUnselected = [];
    for (const [from,to,cmd] of [['ul','ol','insertOrderedList'],['ol','ul','insertUnorderedList']]) {
      host.innerHTML = `<${from}><li><${from}><li>one</li></${from}>foo<${from}><li>two</li></${from}></li></${from}>`;
      host.focus();
      const outerLi = host.querySelector('li');
      setRange(outerLi.childNodes[1],0,outerLi.childNodes[2].querySelector('li').firstChild,3);
      document.execCommand(cmd);
      out.precedingUnselected.push({from,to,html:host.innerHTML,sel:sel.toString(),state:state()});
    }

    // Check both the rendered boundary and the live direction after moving items.
    out.boundaries = [];
    const load = html => {
      host.innerHTML = html;
      host.focus();
      return host.querySelectorAll('li');
    };
    const convert = () => {
      if (!document.execCommand('insertOrderedList')) throw Error('List conversion refused');
    };
    for (const nested of [false,true]) {
      for (const boundary of ['empty','comment','commentOffset','element','inline']) {
        let start = '<ul><li>one</li><li>';
        if (nested) start = '<ul><li>top' + start;
        const items = load(start + '<b><span>two</span></b></li></ul>');
        const last = items[items.length-1], text = last.querySelector('span').firstChild;
        let end = text, offset = 0;
        if (boundary === 'empty') last.insertBefore(document.createTextNode(''),last.firstChild);
        if (boundary === 'comment' || boundary === 'commentOffset') {
          const comment = last.insertBefore(document.createComment('next'),last.firstChild);
          if (boundary === 'commentOffset') end = comment;
        }
        if (boundary === 'element') {
          last.insertBefore(document.createTextNode(''),last.firstChild);
          end = last;
          offset = 1;
        }
        sel.setBaseAndExtent(end,offset,items[0].firstChild,0);
        convert();
        out.boundaries.push([nested,boundary,host.querySelector('ul').textContent,host.querySelectorAll('ol').length,
          sel.toString(),sel.direction,document.queryCommandState('insertOrderedList')]);
      }
    }

    load('<ul><li>one</li>\n<li>two</li></ul>');
    sel.collapse(host.firstChild,1);
    const active = document.queryCommandState('insertUnorderedList');
    convert();
    out.between = [active,host.innerHTML,sel.isCollapsed,document.queryCommandState('insertOrderedList')];

    const deep = load('<ul><li><b>top</b><ol><li>one<ul><li>two</li></ul></li><li>three</li></ol><span>end</span></li></ul>');
    const inline = [];
    for (const node of [host.querySelector('b'),host.querySelector('span'),deep[2]]) {
      sel.collapse(node.firstChild,1);
      inline.push(document.queryCommandState('insertUnorderedList'));
    }
    convert();
    out.deep = [inline,host.innerHTML,sel.anchorOffset];

    out.splits = {};
    for (const kind of ['partial','padded','styled','styledSplit','protected','locked','listOffset']) {
      let prefix = '', attrs = '', middle = '', padding = '';
      if (kind === 'styled') prefix = '<ol><li>zero</li></ol>';
      if (kind.startsWith('styled')) attrs = ' id="items" class="rows" style="color:red"';
      if (kind === 'protected') prefix = '<ul contenteditable="false"><li>keep</li></ul>';
      if (kind === 'locked') middle = '<li contenteditable="false">keep</li>';
      if (kind === 'padded') padding = '\n';
      const items = load('<ul><li>top' + prefix + '<ul' + attrs + '><li>one</li>' + middle +
        '<li>two</li>' + padding + '</ul>' + padding + '</li>' + padding + '</ul>');
      const last = items[items.length-1], locked = host.querySelector('[contenteditable=false]');
      let end = last.firstChild, offset = 3;
      if (kind === 'partial') offset = 1;
      if (kind === 'styledSplit' || kind === 'locked') offset = 0;
      if (kind === 'listOffset') { end = last.parentNode; offset = 1; }
      setRange(items[0].firstChild,0,end,offset);
      convert();
      out.splits[kind] = [host.innerHTML.replaceAll('\n',''),sel.toString(),state(),
        !locked || locked === host.querySelector('[contenteditable=false]')];
    }

    // 5. Adjacent list merge and middle-item split preserve selection and state.
    document.execCommand('defaultParagraphSeparator',false,'div');
    host.innerHTML = '<ol><li>foo</li></ol><p>bar</p><ol><li>baz</li></ol>';
    host.focus();
    setRange(host.querySelector('p').firstChild,0,host.querySelector('p').firstChild,3);
    const mergeBefore = state();
    document.execCommand('insertOrderedList');
    const mergeAfter = [host.innerHTML,sel.toString(),state()];
    document.execCommand('insertOrderedList');
    const splitAfter = [host.innerHTML,sel.toString(),state()];
    out.mergeSplit = {mergeBefore,mergeAfter,splitAfter};

    return out;
  });
  console.log('edit list command state',JSON.stringify(rows));

  const olOn = [false,true,'true',false,false,'false'];
  const ulOn = [false,false,'false',false,true,'true'];
  const none = [false,false,'false',false,false,'false'];

  for (const row of rows.collapsedNested) {
    const outerOn = row.outer === 'ol' ? olOn : ulOn;
    const innerOn = row.outer === 'ol' ? ulOn : olOn;
    const inner = row.outer === 'ol' ? 'ul' : 'ol';
    assert.deepEqual(row.beforeStart,outerOn,'collapsed before nested ' + row.outer);
    assert.deepEqual(row.beforeEnd,outerOn,'collapsed after nested ' + row.outer);
    assert.deepEqual(row.insideInner,reference ? [false,true,'true',false,true,'true'] : innerOn,'collapsed inside nested ' + inner);
    if (!reference) assert.deepEqual(row.onInnerList,none,'caret directly on nested list element');
    assert.equal(row.afterSwitch[0],true);
    assert.equal(row.afterSwitch[1],`<${inner}><li>foo<${inner}><li>bar</li></${inner}>baz</li></${inner}>`);
    assert.deepEqual(row.afterSwitch[2],innerOn);
    assert.deepEqual(row.afterSwitch.slice(3),[true,1]);
    assert.equal(row.afterToggle[0],true);
    if (!reference) {
      assert.equal(row.afterToggle[1],`<div>foo</div><${row.outer}><${inner}><li>bar</li></${inner}></${row.outer}>`);
      assert.deepEqual(row.afterToggle.slice(3),[true,1]);
    }
    assert.deepEqual(row.afterToggle[2],none);
  }

  for (const row of rows.endAtZero) {
    const toOn = row.to === 'ol' ? olOn : ulOn;
    if (row.kind === 'flat') {
      assert.equal(row.ok,true);
      assert.equal(row.html,`<${row.to}><li>one</li></${row.to}><${row.from}><li>two</li></${row.from}>`);
      assert.equal(row.sel,'one');
      assert.deepEqual(row.state,toOn);
    } else if (row.kind === 'cross') {
      if (!reference) assert.deepEqual(row.before,toOn);
      assert.equal(row.off,true);
      assert.equal(row.html,reference ? `one<br><${row.from}><li>two</li></${row.from}>`
        : `<div>one</div><${row.from}><li>two</li></${row.from}>`);
      assert.equal(row.sel,'one');
      assert.deepEqual(row.state,none);
    } else if (row.kind === 'sublist-first') {
      assert.equal(row.html,`<${row.to}><li>top<${row.from}><li>one</li><li>two</li></${row.from}></li></${row.to}>`);
      assert.equal(row.sel,'top');
    } else if (row.kind === 'sublist-second') {
      assert.equal(row.html,`<${row.to}><li>top<${row.to}><li>one</li></${row.to}><${row.from}><li>two</li></${row.from}></li></${row.to}>`);
      assert.equal(row.sel,'top\none');
      if (!reference) assert.deepEqual(row.state,toOn);
    }
  }

  for (const row of rows.fullTrailing) {
    const toOn = row.to === 'ol' ? olOn : ulOn;
    if (row.kind === 'single') {
      assert.equal(row.html,`<${row.to}><li>top<${row.to}><li>one</li><li>two</li></${row.to}></li></${row.to}>`);
      assert.equal(row.sel,'top\none\ntwo');
      if (!reference) assert.deepEqual(row.state,toOn);
    } else if (row.kind === 'merge-sibling') {
      assert.equal(row.html,`<${row.to}><li>top<${row.to}><li>zero</li><li>one</li><li>two</li></${row.to}></li></${row.to}>`);
      assert.equal(row.sel,'top\nzero\none\ntwo');
      if (!reference) assert.deepEqual(row.state,toOn);
    }
  }

  if (!reference) {
    for (const row of rows.precedingUnselected) {
      const toOn = row.to === 'ol' ? olOn : ulOn;
      assert.equal(row.html,`<${row.to}><li><${row.from}><li>one</li></${row.from}>foo<${row.to}><li>two</li></${row.to}></li></${row.to}>`);
      assert.equal(row.sel,'foo\ntwo');
      assert.deepEqual(row.state,toOn);
    }
  }

  for (const [nested,boundary,untouched,count,selected,direction,on] of rows.boundaries) {
    let expected = ['two',1,'one'];
    if (nested) expected = ['two',2,'top\none'];
    assert.deepEqual([untouched,count,selected],expected,boundary);
    if (!reference) assert.deepEqual([direction,on],['backward',true],boundary);
  }
  assert.deepEqual(rows.between,[true,'<ul><li>one</li>\n</ul><ol><li>two</li></ol>',true,true]);
  assert.deepEqual(rows.deep,[[true,true,true],
    '<ul><li><b>top</b><ol><li>one<ol><li>two</li></ol></li><li>three</li></ol><span>end</span></li></ul>',1]);
  const outer = inner => '<ol><li>top' + inner + '</li></ol>';
  const one = '<ol><li>one</li></ol>', two = '<ul><li>two</li></ul>';
  const both = '<ol><li>one</li><li>two</li></ol>';
  const splits = rows.splits;
  assert.deepEqual(splits.partial.slice(0,2),[outer(one + '<ol><li>two</li></ol>'),'top\none\nt']);
  assert.deepEqual(splits.padded.slice(0,2),[outer(both),'top\none\ntwo']);
  assert.deepEqual(splits.listOffset.slice(0,2),[outer(one + two),'top\none']);
  assert.equal(splits.locked[0],outer(one + '<ul><li contenteditable="false">keep</li><li>two</li></ul>'));
  assert.equal(splits.protected[0],outer('<ul contenteditable="false"><li>keep</li></ul>' + both));
  if (!reference) {
    // Blink discards list attributes and resets the selection direction.
    const attrs = ' class="rows" style="color:red"';
    assert.equal(splits.styled[0],outer('<ol><li>zero</li></ol><ol id="items"' + attrs + '><li>one</li><li>two</li></ol>'));
    assert.equal(splits.styledSplit[0],outer('<ol' + attrs + '><li>one</li></ol><ul id="items"' + attrs + '><li>two</li></ul>'));
    for (const [kind,row] of Object.entries(splits)) assert.deepEqual(row.slice(2),[olOn,true],kind);
  }

  assert.deepEqual(rows.mergeSplit.mergeBefore,none);
  assert.deepEqual(rows.mergeSplit.mergeAfter,['<ol><li>foo</li><li>bar</li><li>baz</li></ol>','bar',olOn]);
  assert.deepEqual(rows.mergeSplit.splitAfter,[
    reference ? '<ol><li>foo</li></ol>bar<br><ol><li>baz</li></ol>' : '<ol><li>foo</li></ol><div>bar</div><ol><li>baz</li></ol>',
    'bar', none,
  ]);
}
