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
export async function editingBlockJoins({page,reference}) {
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
  if (!reference) await beforeinputTargetRanges({page});
  await beforeinputDeletionSafety({page});
  await editingTreeF12({page, reference});
  if (!reference) await replacementStyles(page);
  if (!reference) await splitTyping(page);
}

// Regression checks for beforeinput getTargetRanges() across Backspace,
// Delete, list boundaries, <dl>/<dt>/<dd> joins, non-collapsed selections,
// and preventDefault() cancellation (issue #505).
export async function beforeinputTargetRanges({page}) {
  await editor(page);
  const cases = [
    // Horizontal rule deletion + adjacent collapsed whitespace + extraneous <br>
    {
      name: 'backspace <hr>',
      html: '<div>abc<hr>def</div>',
      key: 'Backspace',
      sel: ['0.2', 0, '0.2', 0],
      inputType: 'deleteContentBackward',
      range: ['0', 1, '0', 2],
      after: '<div>abcdef</div>',
    },
    {
      name: 'backspace <hr> with preceding space',
      html: '<div>abc <hr>def</div>',
      key: 'Backspace',
      sel: ['0.2', 0, '0.2', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '0', 2],
      after: '<div>abcdef</div>',
    },
    {
      name: 'backspace <hr> with following space',
      html: '<div>abc<hr> def</div>',
      key: 'Backspace',
      sel: ['0.2', 1, '0.2', 1],
      inputType: 'deleteContentBackward',
      range: ['0', 1, '0.2', 1],
      after: '<div>abcdef</div>',
    },
    {
      name: 'backspace <br><hr>',
      html: '<div>abc<br><hr>def</div>',
      key: 'Backspace',
      sel: ['0.3', 0, '0.3', 0],
      inputType: 'deleteContentBackward',
      range: ['0', 1, '0', 3],
      after: '<div>abcdef</div>',
    },
    {
      name: 'delete <hr>',
      html: '<div>abc<hr>def</div>',
      key: 'Delete',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentForward',
      range: ['0', 1, '0', 2],
      after: '<div>abcdef</div>',
    },
    {
      name: 'delete <hr> with following space',
      html: '<div>abc<hr> def</div>',
      key: 'Delete',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentForward',
      range: ['0', 1, '0.2', 1],
      after: '<div>abcdef</div>',
    },
    {
      name: 'delete <br><hr>',
      html: '<div>abc<br><hr>def</div>',
      key: 'Delete',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentForward',
      range: ['0', 1, '0', 3],
      after: '<div>abcdef</div>',
    },
    // Empty paragraphs & table boundaries
    {
      name: 'backspace empty paragraph after text',
      html: '<p>abc</p><p><br></p>',
      key: 'Backspace',
      sel: ['1', 0, '1', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '1', 1],
      after: '<p>abc</p>',
    },
    {
      name: 'backspace empty paragraph trimming trailing spaces',
      html: '<p>abc  </p><p><br></p>',
      key: 'Backspace',
      sel: ['1', 0, '1', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '1', 1],
      after: '<p>abc</p>',
    },
    {
      name: 'backspace empty paragraph after non-editable inline',
      html: '<p>abc<span contenteditable="false">def</span></p><p><br></p>',
      key: 'Backspace',
      sel: ['1', 0, '1', 0],
      inputType: 'deleteContentBackward',
      range: ['0', 2, '1', 1],
      after: '<p>abc<span contenteditable="false">def</span></p>',
    },
    {
      name: 'backspace empty paragraph skipping non-editable paragraph',
      html: '<p>abc</p><p contenteditable="false">def</p><p><br></p>',
      key: 'Backspace',
      sel: ['2', 0, '2', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '2', 1],
      after: '<p>abc</p>',
    },
    {
      name: 'delete empty paragraph trimming leading spaces',
      html: '<p><br></p><p>  abc</p>',
      key: 'Delete',
      sel: ['0', 0, '0', 0],
      inputType: 'deleteContentForward',
      range: ['0', 0, '1.0', 2],
      after: '<p>abc</p>',
    },
    {
      name: 'backspace empty paragraph after table is NOOP',
      html: '<table><tbody><tr><td>cell</td></tr></tbody></table><p><br></p>',
      key: 'Backspace',
      sel: ['1', 0, '1', 0],
      inputType: 'deleteContentBackward',
      range: ['1', 0, '1', 0],
      after: '<table><tbody><tr><td>cell</td></tr></tbody></table><p><br></p>',
      input: false,
    },
    {
      name: 'backspace empty table cell is NOOP',
      html: '<table><tbody><tr><td>cell1</td><td><br></td></tr></tbody></table>',
      key: 'Backspace',
      sel: ['0.0.0.1', 0, '0.0.0.1', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0.0.1', 0, '0.0.0.1', 0],
      after: '<table><tbody><tr><td>cell1</td><td><br></td></tr></tbody></table>',
      input: false,
    },
    {
      name: 'backspace empty caption is NOOP',
      html: '<p>abc</p><table><caption><br></caption><tbody><tr><td>cell</td></tr></tbody></table>',
      key: 'Backspace',
      sel: ['1.0', 0, '1.0', 0],
      inputType: 'deleteContentBackward',
      range: ['1.0', 0, '1.0', 0],
      after: '<p>abc</p><table><caption><br></caption><tbody><tr><td>cell</td></tr></tbody></table>',
      input: false,
    },
    {
      name: 'delete empty paragraph before table is NOOP',
      html: '<p><br></p><table><tbody><tr><td>cell</td></tr></tbody></table>',
      key: 'Delete',
      sel: ['0', 0, '0', 0],
      inputType: 'deleteContentForward',
      range: ['0', 0, '0', 0],
      after: '<p><br></p><table><tbody><tr><td>cell</td></tr></tbody></table>',
      input: false,
    },
    // <br> before block / collapsed space + edge invisible whitespace
    {
      name: 'backspace across trailing <br> in previous paragraph',
      html: '<p>abc<br></p><p>def</p>',
      key: 'Backspace',
      sel: ['1.0', 0, '1.0', 0],
      inputType: 'deleteContentBackward',
      range: ['0', 1, '1.0', 0],
      after: '<p>abcdef</p>',
    },
    {
      name: 'backspace across trailing <br> in previous list item',
      html: '<ul><li>list-item1<br></li><li>list-item2</li></ul>',
      key: 'Backspace',
      sel: ['0.1.0', 0, '0.1.0', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0', 1, '0.1.0', 0],
      after: '<ul><li>list-item1list-item2</li></ul>',
    },
    {
      name: 'delete across <br> before block',
      html: '<div>abc<br><p>def<br>ghi</p></div>',
      key: 'Delete',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentForward',
      range: ['0', 1, '0.2.0', 0],
      after: '<div>abcdef<p>ghi</p></div>',
    },
    {
      name: 'backspace after <br> + collapsed space',
      html: '<p>abc<br> def</p>',
      key: 'Backspace',
      sel: ['0.2', 1, '0.2', 1],
      inputType: 'deleteContentBackward',
      range: ['0', 1, '0.2', 1],
      after: '<p>abcdef</p>',
    },
    {
      name: 'backspace first visible char includes leading invisible space',
      html: '<p> abc</p>',
      key: 'Backspace',
      sel: ['0.0', 2, '0.0', 2],
      inputType: 'deleteContentBackward',
      range: ['0.0', 0, '0.0', 2],
      after: '<p>bc</p>',
    },
    {
      name: 'delete last visible char includes trailing invisible space',
      html: '<p>abc </p>',
      key: 'Delete',
      sel: ['0.0', 2, '0.0', 2],
      inputType: 'deleteContentForward',
      range: ['0.0', 2, '0.0', 4],
      after: '<p>ab</p>',
    },
    {
      name: 'backspace at outer collapsed leading spaces is NOOP',
      html: '<p>   abc</p>',
      key: 'Backspace',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '0.0', 3],
      after: '<p>   abc</p>',
      input: false,
    },
    {
      name: 'delete from element offset before text targets first char',
      html: '<p>def</p>',
      key: 'Delete',
      sel: ['0', 0, '0', 0],
      inputType: 'deleteContentForward',
      range: ['0.0', 0, '0.0', 1],
      after: '<p>ef</p>',
    },
    {
      name: 'Control+Delete word includes trailing invisible spaces',
      html: '<p>abc def   </p>',
      key: 'Control+Delete',
      sel: ['0.0', 4, '0.0', 4],
      inputType: 'deleteWordForward',
      range: ['0.0', 4, '0.0', 10],
      after: '<p>abc&nbsp;</p>',
    },
    // Inline text + list joins
    {
      name: 'backspace joins list item into preceding inline text',
      html: '<div>abc  <ul><li> def </li></ul>  ghi</div>',
      key: 'Backspace',
      sel: ['0.1.0.0', 1, '0.1.0.0', 1],
      inputType: 'deleteContentBackward',
      range: ['0.0', 3, '0.1.0.0', 1],
      after: '<div>abcdefghi</div>',
    },
    {
      name: 'delete joins list item into preceding inline text',
      html: '<div>abc  <ul><li> def </li></ul>  ghi</div>',
      key: 'Delete',
      sel: ['0.0', 3, '0.0', 3],
      inputType: 'deleteContentForward',
      range: ['0.0', 3, '0.1.0.0', 1],
      after: '<div>abcdefghi</div>',
    },
    {
      name: 'delete joins following text into list item',
      html: '<div>abc <ul><li>  def  </li></ul> ghi</div>',
      key: 'Delete',
      sel: ['0.1.0.0', 5, '0.1.0.0', 5],
      inputType: 'deleteContentForward',
      range: ['0.1.0.0', 5, '0.2', 1],
      after: '<div>abc <ul><li>  defghi</li></ul></div>',
    },
    // Non-collapsed list joins & boundaries
    {
      name: 'non-collapsed join across adjacent same-type lists',
      html: '<ol><li>list-item1</li></ol><ol><li>list-item2</li><li>list-item3</li></ol>',
      key: 'Backspace',
      sel: ['0.0.0', 10, '1.0', 0],
      inputType: 'deleteContentBackward',
      range: ['0.0.0', 10, '1.0', 0],
      after: '<ol><li>list-item1list-item2</li></ol><ol><li>list-item3</li></ol>',
    },
    {
      name: 'non-collapsed join into nested same-type list prunes wrappers',
      html: '<ol><li>list-item1</li></ol><ul><li><ol><li>list-item2</li></ol></li></ul>',
      key: 'Delete',
      sel: ['0.0.0', 10, '1.0.0.0', 0],
      inputType: 'deleteContentForward',
      range: ['0.0.0', 10, '1.0.0.0', 0],
      after: '<ol><li>list-item1list-item2</li></ol>',
    },
    {
      name: 'non-collapsed delete into nested sublist keeps sublist container',
      html: '<ol><li>list-item1</li><li><ul><li>list-item2</li></ul></li></ol>',
      key: 'Backspace',
      sel: ['0.0.0', 0, '0.1.0.0.0', 10],
      inputType: 'deleteContentBackward',
      range: ['0.0.0', 0, '0.1.0.0.0', 10],
      after: '<ol><li><ul><li><br></li></ul></li></ol>',
    },
    {
      name: 'selected list with middle non-editable empty item',
      html: '<div><ol><li><br></li><li contenteditable="false">list-item2</li><li><br></li></ol></div>',
      key: 'Delete',
      sel: ['0', 0, '0', 1],
      inputType: 'deleteContentForward',
      range: ['0.0.0.0', 0, '0.0.2', 1],
      after: '<div><ol><li><br></li></ol></div>',
    },
    {
      name: 'selected list with middle non-editable text items keeps wrapper div',
      html: '<div><ol><li>list-item1</li><li contenteditable="false">list-item2</li><li>list-item3</li></ol></div>',
      key: 'Backspace',
      sel: ['0', 0, '0', 1],
      inputType: 'deleteContentBackward',
      range: ['0.0.0.0', 0, '0.0.2.0', 10],
      after: '<div><ol><li><br></li></ol></div>',
    },
    {
      name: 'backspace selected empty list with surrounding spaces keeps wrapper div',
      html: '<div>  <ul><li><br></li></ul>  </div>',
      key: 'Backspace',
      sel: ['0', 0, '0', 3],
      inputType: 'deleteContentBackward',
      range: ['0', 0, '0', 3],
      after: '<div><br></div>',
    },
    // <dl>/<dt>/<dd> + <ul>/<ol> joins (corrected markup for malformed WPT IDs 159-160)
    {
      name: 'backspace joins ul item into preceding dl dd (corrected <dd}> case)',
      html: '<dl><dt>list-item1</dt><dd>list-item2</dd></dl><ul><li>list-item3</li></ul>',
      key: 'Backspace',
      sel: ['1.0.0', 0, '1.0.0', 0],
      inputType: 'deleteContentBackward',
      range: ['0.1.0', 10, '1.0.0', 0],
      after: '<dl><dt>list-item1</dt><dd>list-item2list-item3</dd></dl>',
    },
    {
      name: 'delete joins ol item into preceding dl dt',
      html: '<dl><dd>list-item1</dd><dt>list-item2</dt></dl><ol><li>list-item3</li></ol>',
      key: 'Delete',
      sel: ['0.1.0', 10, '0.1.0', 10],
      inputType: 'deleteContentForward',
      range: ['0.1.0', 10, '1.0.0', 0],
      after: '<dl><dd>list-item1</dd><dt>list-item2list-item3</dt></dl>',
    },
    {
      name: 'non-collapsed backspace across same-tag dl dt+dt and ul targets second dt',
      html: '<dl><dt>list-item1</dt><dt>list-item2</dt></dl><ul><li>list-item3</li></ul>',
      key: 'Backspace',
      sel: ['0.1.0', 0, '1.0.0', 10],
      inputType: 'deleteContentBackward',
      range: ['0.1.0', 0, '1.0.0', 10],
      after: '<dl><dt>list-item1</dt><dt><br></dt></dl>',
    },
    {
      name: 'non-collapsed delete across same-tag dl dd+dd and ol targets second dd',
      html: '<dl><dd>list-item1</dd><dd>list-item2</dd></dl><ol><li>list-item3</li></ol>',
      key: 'Delete',
      sel: ['0.1.0', 0, '1.0.0', 10],
      inputType: 'deleteContentForward',
      range: ['0.1.0', 0, '1.0.0', 10],
      after: '<dl><dd>list-item1</dd><dd><br></dd></dl>',
    },
  ];

  const table = '<table><tbody><tr><td>abc</td><td>def</td></tr></tbody></table>';
  const left = '0.0.0.0.0', right = '0.0.0.1.0';
  for (const [key, html, path, offset, range, after] of [
    ['Control+Delete', table, left, 3, [left, 3, left, 3]],
    ['Control+Backspace', table, right, 0, [right, 0, right, 0]],
    ['Control+Delete', table, left, 1, [left, 1, left, 3], table.replace('abc', 'a')],
    ['Control+Backspace', table, right, 2, [right, 0, right, 2], table.replace('def', 'f')],
    ['Control+Delete', 'abc' + table + 'def', '0', 1, ['0', 1, '0', 3], 'a' + table + 'def'],
    ['Control+Backspace', 'abc<table></table>def', '2', 0, ['2', 0, '2', 0]],
    ['Control+Delete', 'abc<hr>def', '0', 3, ['', 1, '', 2], 'abcdef'],
    ['Delete', 'abc<br><hr> def', '0', 3, ['', 1, '3', 1], 'abcdef'],
    ['Backspace', 'abc<div><br></div><br><hr>def', '4', 0, ['', 3, '', 4], 'abc<div><br></div><br>def'],
    ['Delete', 'abc<ol></ol>def', '0', 3, ['0', 3, '2', 0], 'abcdef'],
    ['Backspace', 'abc<ul></ul>def', '2', 0, ['0', 3, '2', 0], 'abcdef'],
    ['Delete', 'abc<ul><li></li></ul>def', '0', 3, ['0', 3, '1.0', 0], 'abcdef'],
    ['Backspace', 'abc<p></p>def', '2', 0, ['0', 3, '2', 0], 'abcdef'],
    ['Delete', 'abc<div></div>def', '0', 3, ['0', 3, '2', 0], 'abcdef'],
    ['Delete', '<div style="white-space: pre-line">abc <hr> def</div>', '0.0', 3,
      ['0.0', 3, '0.2', 1], '<div style="white-space: pre-line">abcdef</div>'],
    ['Delete', '<div style="white-space: pre">abc <hr>def</div>', '0.0', 3,
      ['0.0', 3, '0.0', 4], '<div style="white-space: pre">abc<hr>def</div>'],
    ['Backspace', '<div style="white-space: pre-wrap">abc<ul><li> def</li></ul></div>', '0.1.0.0', 1,
      ['0.1.0.0', 0, '0.1.0.0', 1], '<div style="white-space: pre-wrap">abc<ul><li>def</li></ul></div>'],
    ['Backspace', '<div style="white-space: pre-line">abc <ul><li> def</li></ul></div>', '0.1.0.0', 1,
      ['0.0', 3, '0.1.0.0', 1], '<div style="white-space: pre-line">abcdef</div>'],
  ]) {
    let inputType = 'deleteContent';
    if (key.startsWith('Control+')) inputType = 'deleteWord';
    if (key.endsWith('Delete')) inputType += 'Forward';
    else inputType += 'Backward';
    cases.push({name: key + ' ' + html, html, key, sel: [path, offset, path, offset],
      inputType, range, after, input: after !== undefined});
  }
  cases.push({
    name: 'selected list retains first editable marker attributes',
    html: '<ul><li class="lead" contenteditable="true">abc</li><li>def</li></ul>',
    key: 'Delete', sel: ['', 0, '', 1], inputType: 'deleteContentForward',
    range: ['0.0.0', 0, '0.1.0', 3],
    after: '<ul><li class="lead" contenteditable="true"><br></li></ul>',
  });

  for (const c of cases) {
    for (const cancel of [true, false]) {
      await page.evaluate(({html, sel, cancel}) => {
        const host = document.getElementById('editor');
        host.innerHTML = html;
        host.focus();
        const at = path => {
          let n = host;
          if (path) for (const step of path.split('.')) n = n.childNodes[Number(step)];
          return n;
        };
        const pathOf = node => {
          const steps = [];
          while (node !== host) {
            steps.unshift(Array.from(node.parentNode.childNodes).indexOf(node));
            node = node.parentNode;
          }
          return steps.join('.');
        };
        getSelection().setBaseAndExtent(at(sel[0]), sel[1], at(sel[2]), sel[3]);
        const live = getSelection().getRangeAt(0);
        const valid = (node, offset) => {
          let length = node.childNodes.length;
          if (node.nodeType === Node.TEXT_NODE) length = node.length;
          return host.contains(node) && Number.isInteger(offset) && offset >= 0 && offset <= length;
        };
        window.before = [];
        window.inputs = [];
        const observer = new MutationObserver(() => window.inputs.push('mutation'));
        if (cancel) observer.observe(host, {subtree: true, childList: true, attributes: true, characterData: true});
        window.finish = () => {
          observer.disconnect();
          if (cancel && getSelection().getRangeAt(0) !== live) window.inputs.push('selection replaced');
        };
        host.onbeforeinput = e => {
          if (cancel) e.preventDefault();
          for (const r of e.getTargetRanges()) {
            const collapsed = r.startContainer === r.endContainer && r.startOffset === r.endOffset;
            if (!(r instanceof StaticRange) || collapsed !== r.collapsed ||
                !valid(r.startContainer, r.startOffset) || !valid(r.endContainer, r.endOffset)) {
              window.before.push('invalid range');
            }
          }
          window.before.push([
            e.inputType,
            e.cancelable,
            e.getTargetRanges().map(r => [pathOf(r.startContainer), r.startOffset, pathOf(r.endContainer), r.endOffset]),
          ]);
        };
        host.oninput = e => {
          window.inputs.push([e.inputType, e.getTargetRanges().length]);
        };
      }, {html: c.html, sel: c.sel, cancel});
      await page.keyboard.press(c.key);
      const got = await page.evaluate(() => {
        const host = document.getElementById('editor');
        host.onbeforeinput = host.oninput = null;
        window.finish();
        return { before: window.before, inputs: window.inputs, html: host.innerHTML };
      });
      const label = `${c.name}${cancel ? ' (preventDefault)' : ''}`;
      assert.deepEqual(got.before, [[c.inputType, true, [c.range]]], label + ' beforeinput');
      if (cancel || c.input === false) {
        assert.deepEqual(got.inputs, [], label + ' input');
        assert.equal(got.html, c.html, label + ' innerHTML');
      } else {
        assert.deepEqual(got.inputs, [[c.inputType, 0]], label + ' input');
        assert.equal(got.html, c.after, label + ' innerHTML');
      }
    }
  }
}

// A StaticRange describes the original DOM, even if a listener replaces
// its text. The default action must consult the live selection again.
export async function beforeinputDeletionSafety({page}) {
  const html = 'abc<ul><li> def</li></ul>ghi';
  for (const [action, key, expected, inputs] of [
    ['detach', 'Backspace', html, 0],
    ['clear', 'Delete', html, 0],
    ['cancel', 'Delete', html, 0],
    ['replace', 'Delete', '<p>xz</p>', 1],
    ['remove', 'Backspace', 'abghi', 1],
    ['move', 'Delete', 'abc<ul><li> def</li></ul>gi', 1],
    ['collapse', 'Backspace', 'abc<ul><li> def</li></ul>hi', 1],
    ['lock', 'Backspace', 'abc<ul contenteditable="false"><li> def</li></ul>ghi', 0],
    ['empty', 'Delete', '', 0],
    ['cell', 'Control+Delete', '<table><tbody><tr><td>ab</td><td>keep</td></tr></tbody></table>', 0],
  ]) {
    await page.setContent('<!doctype html><div id="wrap"></div>');
    await page.evaluate(({action, key, html}) => {
      const root = document.getElementById('wrap').attachShadow({mode: 'open'});
      root.innerHTML = '<div contenteditable></div>';
      const host = root.firstChild, sel = getSelection();
      host.innerHTML = html;
      host.focus();
      const list = host.querySelector('ul');
      if (action === 'collapse') sel.setBaseAndExtent(host.firstChild, 0, list.firstChild.firstChild, 2);
      else if (key === 'Backspace') sel.collapse(list.firstChild.firstChild, 1);
      else sel.collapse(host.firstChild, 3);
      const events = [];
      const fields = ['startContainer', 'startOffset', 'endContainer', 'endOffset', 'collapsed'];
      let inputs = 0;
      host.onbeforeinput = e => {
        const ranges = e.getTargetRanges(), r = ranges.pop();
        const original = fields.map(k => r[k]);
        const same = range => fields.every((k, i) => range[k] === original[i]);
        const copy = e.getTargetRanges();
        const valid = (node, offset) => {
          let length = node.childNodes.length;
          if (node.nodeType === Node.TEXT_NODE) length = node.length;
          return offset >= 0 && offset <= length;
        };
        const intact = copy.length === 1 && same(copy[0]) &&
          valid(r.startContainer, r.startOffset) && valid(r.endContainer, r.endOffset);
        for (const field of fields) {
          try { r[field] = null; } catch {}
        }
        if (action === 'detach') host.remove();
        if (action === 'clear') sel.removeAllRanges();
        if (action === 'cancel') e.preventDefault();
        if (action === 'remove') list.remove();
        if (action === 'lock') list.contentEditable = 'false';
        if (action === 'move' || action === 'collapse') sel.collapse(host.lastChild, 1);
        if (action === 'empty') host.replaceChildren();
        if (action === 'replace') {
          host.innerHTML = '<p>xyz</p>';
          sel.collapse(host.firstChild.firstChild, 1);
        }
        if (action === 'cell') {
          host.innerHTML = '<table><tr><td>ab</td><td>keep</td></tr></table>';
          sel.collapse(host.querySelector('td').firstChild, 2);
        }
        // Each call snapshots the current live range. The earlier
        // objects must keep their original endpoints after mutation.
        const current = e.getTargetRanges();
        events.push(intact && r instanceof StaticRange && same(r) && same(copy[0]) &&
          current.every(t => valid(t.startContainer, t.startOffset) && valid(t.endContainer, t.endOffset)));
      };
      host.oninput = () => inputs++;
      document.onbeforeinput = e => events.push(e.getTargetRanges().length);
      window.readDeletion = () => [events, host.innerHTML, inputs];
    },{action, key, html});
    await page.keyboard.press(key);
    assert.deepEqual(await page.evaluate(() => readDeletion()), [[true, 0], expected, inputs], action);
  }
  await page.evaluate(() => { document.onbeforeinput = null; });
}

// Trailing space canonicalization with a following block sibling, table
// replacement insertParagraph, empty display:grid and white-space:nowrap
// forwardDelete, and insertHTML pre/placeholder cases (#501).
async function editingTreeF12({page, reference}) {
  await page.setContent('<!doctype html><div id="editor" contenteditable></div><p id="after">after</p>');
  const f12 = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection();
    const run = (html, setup, cmds) => {
      host.innerHTML = html;
      host.focus();
      setup(host, sel);
      for (const [op, val = ''] of cmds) document.execCommand(op, false, val);
      return host.innerHTML;
    };
    const pastePre = value => run('<pre>1234</pre>', (h, s) => s.collapse(h.firstChild.firstChild, 2), [['insertHTML', value]]);
    const pasteAfter = (html, value) => run('<p>' + html + '</p>', (h, s) => s.collapse(h.firstChild, 1), [['insertHTML', value]]);
    const forward = (mode, text) => run('<div style="white-space:' + mode + '">' + text + '</div>',
      (h, s) => s.collapse(h.firstChild.firstChild, 0), [['forwardDelete']]);
    return {
      spaceBeforeBlock: run('<i><b>x</b></i><p>&nbsp;y</p>', (h, s) => s.collapse(h, 1), [['insertText', ' ']]),
      spaceBeforeBreak: run('<b>x</b><br>&nbsp;y', (h, s) => s.collapse(h, 1), [['insertText', ' ']]),
      spaceAfterBold: run('<b>a@b</b>', (h, s) => s.collapse(h, 1), [['insertText', ' ']]),
      spaceAfterMulti: run('<b>a</b><i>@</i><u>b</u>', (h, s) => s.collapse(h, 3), [['insertText', ' ']]),
      deleteAfterBrNbsp: run(' <span contenteditable="false">A</span><br><br>\xa0; <span contenteditable="false">B</span> ; <span contenteditable="false">C</span> ',
        (h, s) => s.collapse(h.childNodes[4], 0), [['delete']]),
      paraTableDiv: run('<table><tbody><tr><td>foo</td></tr></tbody></table>',
        (h, s) => s.setBaseAndExtent(h, 0, h, 1), [['defaultParagraphSeparator', 'div'], ['insertParagraph']]),
      paraTableP: run('<table><tbody><tr><td>foo</td></tr></tbody></table>',
        (h, s) => s.setBaseAndExtent(h, 0, h, 1), [['defaultParagraphSeparator', 'p'], ['insertParagraph']]),
      paraBold: run('<b>abc</b>', (h, s) => s.selectAllChildren(h), [['defaultParagraphSeparator', 'div'], ['insertParagraph']]),
      paraCells: run('<table><tr><td>abc</td><td>def</td></tr></table>', (h, s) => {
        const cells = h.querySelectorAll('td');
        s.setBaseAndExtent(cells[0].firstChild, 1, cells[1].firstChild, 2);
      }, [['defaultParagraphSeparator', 'p'], ['insertParagraph']]),
      forwardNewlines: ['normal', 'nowrap', 'pre', 'pre-line', 'pre-wrap'].map(mode => forward(mode, 'f\n\nbar')),
      forwardEmpty: forward('nowrap', 'f\n\n'),
      forwardDeleteGrid: run('<div style="display:grid"><span><br></span></div><div>abc</div>',
        (h, s) => s.collapse(h.firstChild.firstChild, 0), [['forwardDelete']]),
      forwardDeleteNowrap: forward('nowrap', 'f\nbar'),
      insertHtmlPreNewline: run('<div style="white-space:pre">\n</div>',
        (h, s) => s.collapse(h.firstChild.firstChild, 0), [['insertHTML', 'X']]),
      insertHtmlPreLineNewline: run('<div style="white-space:pre-line">\n</div>',
        (h, s) => s.collapse(h.firstChild.firstChild, 0), [['insertHTML', 'X']]),
      insertHtmlPreCaret: pastePre('<pre>abc</pre>'),
      preInline: pastePre('<pre><b>abc</b></pre>'),
      preClass: pastePre('<pre class="x">abc</pre>'),
      preStyle: pastePre('<pre style="color:red">abc</pre>'),
      preEmpty: pastePre(''),
      nestedBreak: pasteAfter('<span><b><br></b></span>', 'X'),
      hiddenBreak: pasteAfter('<span style="display:none"><br></span>', 'X'),
      doubleBreak: pasteAfter('<span><br><br></span>', 'X'),
      emptySpan: pasteAfter('<span><br></span>', '<span></span>'),
      insertHtmlPreRange: run('<pre>1234</pre>',
        (h, s) => s.setBaseAndExtent(h.firstChild.firstChild, 1, h.firstChild.firstChild, 3), [['insertHTML', '<pre>abc</pre>']]),
      insertHtmlPreLocked: run('<pre contenteditable="false"><span contenteditable>1234</span></pre>',
        (h, s) => { const t = h.firstChild.firstChild.firstChild; s.setBaseAndExtent(t, 0, t, 4); }, [['insertHTML', '<pre>abc</pre>']]),
      insertHtmlInlineBrText: run('<p><!--foo--><span><br></span><!--bar--></p>',
        (h, s) => s.collapse(h.firstChild, 2), [['insertHTML', 'abc']]),
      insertHtmlInlineBrComment: run('<p><!--foo--><span><br></span><!--bar--></p>',
        (h, s) => s.collapse(h.firstChild, 2), [['insertHTML', '<!--abc-->']]),
      insertHtmlInlineBrNested: run('<p><span><!--foo--><br><!--bar--></span></p>',
        (h, s) => s.collapse(h.firstChild, 1), [['insertHTML', 'abc']]),
    };
  });
  console.log('edit tree f12',JSON.stringify(f12));
  assert.equal(f12.paraBold, '<br><div><br></div>');
  assert.equal(f12.forwardEmpty, '<div style="white-space:nowrap"><br></div>');
  assert.equal(f12.preEmpty, '<pre>1234</pre>');
  if (!reference) {
    assert.deepEqual(f12, {
      spaceBeforeBlock: '<i><b>x</b></i>&nbsp;<p>&nbsp;y</p>',
      spaceBeforeBreak: '<b>x</b>&nbsp;<br>&nbsp;y',
      spaceAfterBold: '<b>a@b</b>&nbsp;',
      spaceAfterMulti: '<b>a</b><i>@</i><u>b</u>&nbsp;',
      deleteAfterBrNbsp: ' <span contenteditable="false">A</span><br>&nbsp;; <span contenteditable="false">B</span> ; <span contenteditable="false">C</span> ',
      paraTableDiv: '<div><br></div><div><br></div>',
      paraTableP: '<p><br></p><p><br></p>',
      paraBold: '<br><div><br></div>',
      paraCells: '<table><tbody><tr><td><p>a</p><p><br></p></td><td>f</td></tr></tbody></table>',
      forwardNewlines: [
        '<div style="white-space:normal">bar</div>', '<div style="white-space:nowrap">bar</div>',
        '<div style="white-space:pre">\n\nbar</div>', '<div style="white-space:pre-line">\n\nbar</div>',
        '<div style="white-space:pre-wrap">\n\nbar</div>',
      ],
      forwardEmpty: '<div style="white-space:nowrap"><br></div>',
      forwardDeleteGrid: '<div>abc</div>',
      forwardDeleteNowrap: '<div style="white-space:nowrap">bar</div>',
      insertHtmlPreNewline: '<div style="white-space:pre">X</div>',
      insertHtmlPreLineNewline: '<div style="white-space:pre-line">X</div>',
      insertHtmlPreCaret: '<pre>12abc34</pre>',
      preInline: '<pre>12<b>abc</b>34</pre>',
      preClass: '<pre>12</pre><pre class="x">abc</pre><pre>34</pre>',
      preStyle: '<pre>12</pre><pre style="color:red">abc</pre><pre>34</pre>',
      preEmpty: '<pre>1234</pre>',
      nestedBreak: '<p><span><b>X</b></span></p>',
      hiddenBreak: '<p><span style="display:none"><br></span>X</p>',
      doubleBreak: '<p><span><br><br></span>X</p>',
      emptySpan: '<p><span><span></span><br></span></p>',
      insertHtmlPreRange: '<pre>1abc4</pre>',
      insertHtmlPreLocked: '<pre contenteditable="false"><span contenteditable="">abc</span></pre>',
      insertHtmlInlineBrText: '<p><!--foo--><span>abc</span><!--bar--></p>',
      insertHtmlInlineBrComment: '<p><!--foo--><span><!--abc--><br></span><!--bar--></p>',
      insertHtmlInlineBrNested: '<p><span><!--foo-->abc<!--bar--></span></p>',
    });
  }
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

async function replacementStyles(page) {
  await editor(page);
  const rows = await page.evaluate(() => {
    const host = document.getElementById('editor'), sel = getSelection();
    host.focus();
    document.execCommand('styleWithCSS', false, 'false');
    const rows = [];
    function edit(command, value = '') {
      if (!document.execCommand(command, false, value)) throw Error(command);
      rows.push([host.innerHTML, document.queryCommandState('bold'), document.queryCommandState('italic'),
        document.queryCommandValue('foreColor'), sel.anchorNode.parentNode.nodeName, sel.anchorOffset]);
    }
    host.innerHTML = '<div>abc<b><i>def</i></b></div>';
    sel.setBaseAndExtent(host.firstChild.firstChild, 2, host.querySelector('i').firstChild, 2);
    edit('insertParagraph');
    edit('insertText', 'c');
    edit('insertText', 'de');
    for (const command of ['delete', 'forwardDelete']) {
      host.innerHTML = '<table><tr><th><b>x</b><th><b>y</b></table>';
      const tags = host.querySelectorAll('b');
      sel.setBaseAndExtent(tags[0].firstChild, 0, tags[1].firstChild, 1);
      edit(command);
      edit('insertText', 'z');
    }
    host.innerHTML = '<blockquote><font color="blue">abc</font></blockquote>';
    const text = host.querySelector('font').firstChild;
    sel.setBaseAndExtent(text, 0, text, text.length);
    edit('delete');
    edit('insertText', 'z');
    // A new explicit choice must supersede the deleted wrapper.
    sel.setBaseAndExtent(sel.anchorNode, 0, sel.anchorNode, 1);
    edit('delete');
    edit('foreColor', 'red');
    edit('insertText', 'r');
    return rows;
  });
  const black = 'rgb(0, 0, 0)', blue = 'rgb(0, 0, 255)';
  const line = text => '<div>ab</div><div><b><i>'+text+'f</i></b></div>';
  const table = text => '<table><tbody><tr><th>'+text+'</th><th><br></th></tr></tbody></table>';
  const emptied = [table('<br>'),true,false,black,'TR',0];
  const filled = [table('<b>z</b>'),true,false,black,'B',1];
  assert.deepEqual(rows, [
    [line(''),true,true,black,'I',0],
    [line('c'),true,true,black,'I',1],
    [line('cde'),true,true,black,'I',3],
    emptied, filled, emptied, filled,
    ['<blockquote><br></blockquote>',false,false,blue,'DIV',0],
    ['<blockquote><font color="blue">z</font></blockquote>',false,false,blue,'FONT',1],
    ['<blockquote><br></blockquote>',false,false,blue,'DIV',0],
    ['<blockquote><br></blockquote>',false,false,'red','DIV',0],
    ['<blockquote><font color="#ff0000">r</font></blockquote>',false,false,'rgb(255, 0, 0)','FONT',1],
  ]);
}

async function splitTyping(page) {
  await editor(page);
  const rows = await page.evaluate(() => {
    let host = document.getElementById('editor');
    const sel = getSelection(), rows = [];
    function start(html) {
      host.innerHTML = html;
      host.focus();
      return document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode();
    }
    function edit(command, value = '') {
      if (!document.execCommand(command, false, value)) throw Error(command);
    }
    function type() {
      const styles = [document.queryCommandState('bold'), document.queryCommandState('italic'),
        document.queryCommandValue('foreColor')];
      edit('insertText', 'x');
      rows.push([host.innerHTML, ...styles, sel.anchorOffset]);
    }
    edit('styleWithCSS', 'false');
    edit('defaultParagraphSeparator', 'div');
    for (const offset of [0, 1]) {
      sel.collapse(start('<ul><li><b><i>ab</i></b></li></ul>'), offset);
      edit('insertParagraph');
      type();
    }
    let text = start('<div><b>abc</b></div>');
    sel.setBaseAndExtent(text, 1, text, 2);
    edit('bold');
    edit('insertLineBreak');
    type();
    text = start('<div><span style="color:red">abc</span></div>');
    sel.setBaseAndExtent(text, 0, text, 3);
    edit('insertParagraph');
    type();
    const colored = '<blockquote><font color="blue">abc</font></blockquote>';
    text = start(colored);
    sel.setBaseAndExtent(text, 0, text, 3);
    edit('delete');
    edit('insertLineBreak');
    type();
    text = start(colored);
    text.before(document.createTextNode(''));
    text.after(document.createTextNode(''));
    sel.setBaseAndExtent(text, 0, text, 3);
    edit('delete');
    type();
    const root = document.body.appendChild(document.createElement('div')).attachShadow({mode:'open'});
    host = root.appendChild(document.createElement('div'));
    host.contentEditable = 'true';
    text = start(colored);
    sel.setBaseAndExtent(text, 0, text, 3);
    edit('delete');
    type();
    host.remove();
    rows.push([document.execCommand('insertText', false, 'y'), host.textContent]);
    return rows;
  });
  const black = 'rgb(0, 0, 0)', blue = 'rgb(0, 0, 255)';
  const filled = ['<blockquote><font color="blue">x</font></blockquote>', false, false, blue, 1];
  assert.deepEqual(rows, [
    ['<ul><li><b><i><br></i></b></li><li><b><i>xab</i></b></li></ul>', true, true, black, 1],
    ['<ul><li><b><i>a</i></b></li><li><b><i>xb</i></b></li></ul>', true, true, black, 1],
    ['<div><b>a</b><br>x<b>c</b></div>', false, false, black, 1],
    ['<br><div><font color="#ff0000">x</font></div>', false, false, 'rgb(255, 0, 0)', 1],
    ['<blockquote><br><font color="#0000ff">x</font></blockquote>', false, false, blue, 1],
    filled, filled, [false, 'x'],
  ]);
}
