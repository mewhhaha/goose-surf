import assert from 'node:assert/strict';

// Compare the actual childNodes paths, including adjacent text nodes. Keep
// query results and resolved styles independent of the chosen wrappers.
export async function formattingSteps({page,reference}) {
  const first = '<p>abcd</p>';
  const fonts = '<p><font color="blue">ab<font color="brown">cd</font>ef</font></p>';
  const indent = '<blockquote style="margin: 0 0 0 40px; border: none; padding: 0px;"><p>abc</p></blockquote>';
  const cases = [
    ['legacy',1,3,[
      ['',first,'0.0:1','0.0:3','....'],
      ['bold','<p>a<b>bc</b>d</p>','0.1.0:0','0.1.0:2','.bb.',{bold:true}],
      ['italic','<p>a<b><i>bc</i></b>d</p>','0.1.0.0:0','0.1.0.0:2','.xx.',{bold:true,italic:true}],
    ]],
    ['mixed',1,3,[
      ['','<p><b>ab</b>cd</p>','0.0.0:1','0.1:1','bb..',{mixed:true}],
      ['bold','<p><b>abc</b>d</p>','0.0.1:0','0.0.2:1','bbb.',{bold:true}],
      ['removeFormat','<p><b>a</b>bcd</p>','0.1:0','0.2:1','b...'],
    ]],
    // Only the start needs splitting. A collapsed range here would leave
    // the markup after bold intact but turn italic into a pending style.
    ['mixed end',1,4,[
      ['','<p><b>ab</b>cd</p>','0.0.0:1','0.1:2','bb..',{mixed:true}],
      ['bold','<p><b>abcd</b></p>','0.0.1:0','0.0.2:2','bbbb',{bold:true}],
      ['italic','<p><b>a<i>bcd</i></b></p>','0.0.1.0:0','0.0.1.1:2','bxxx',{bold:true,italic:true}],
    ]],
    ['nested',1,5,[
      ['','<p><i>ab<b>cd</b>ef</i></p>','0.0.0:1','0.0.2:1','iixxii',{mixed:true,italic:true}],
      ['removeFormat','<p><i>a</i>bcde<i>f</i></p>','0.1:0','0.3:1','i....i'],
    ]],
    // WPT expects unstruck markup but an active state after this toggle.
    // Each engine's query must agree with what it actually applied.
    ['strike',5,7,[
      ['','foo<s>bar</s>baz','1.0:2','2:1','.........',{mixedStrike:true}],
      ['strikeThrough',reference ? 'foo<s>ba</s>rbaz' : 'foo<s>bar</s><strike>b</strike>az',
        reference ? '2:0' : '1.1:0',reference ? '3:1' : '2.0:1','.........',{strike:!reference}],
    ]],
    ['css',1,3,[
      ['',first,'0.0:1','0.0:3','....'],
      ['styleWithCSS true',first,'0.0:1','0.0:3','....',{css:true}],
      ['bold','<p>a<span style="font-weight: bold;">bc</span>d</p>','0.1.0:0','0.1.0:2','.bb.',{css:true,bold:true}],
      ['italic',reference ? '<p>a<span style="font-weight: bold; font-style: italic;">bc</span>d</p>'
        : '<p>a<span style="font-style: italic;"><span style="font-weight: bold;">bc</span></span>d</p>',
        reference ? '0.1.0:0' : '0.1.0.0:0',reference ? '0.1.0:2' : '0.1.0.0:2','.xx.',{css:true,bold:true,italic:true}],
    ]],
    ['color',2,4,[
      ['',fonts,'0.0.1.0:0','0.0.1.0:2','......',{brown:true}],
      ['styleWithCSS true',fonts,'0.0.1.0:0','0.0.1.0:2','......',{css:true,brown:true}],
      ['foreColor #0000ff',reference
        ? '<p><span style="color: blue;">ab</span><font style="color: rgb(0, 0, 255);">cd</font><span style="color: blue;">ef</span></p>'
        : '<p><font color="blue">ab</font><span style="color: rgb(0, 0, 255);">cd</span><font color="blue">ef</font></p>',
        '0.1.0:0','0.1.0:2','......',{css:true}],
    ]],
    ['block',1,2,[
      ['','<p>abc</p>','0.0:1','0.0:2','...'],
      ['formatBlock h2','<h2>abc</h2>','0.0:1','0.0:2','bbb',{heading:true,bold:true}],
      ['justifyCenter',reference ? '<h2 style="text-align: center;">abc</h2>' : '<div style="text-align: center"><h2>abc</h2></div>',
        reference ? '0.0:1' : '0.0.0:1',reference ? '0.0:2' : '0.0.0:2','bbb',{heading:true,bold:true,center:true}],
    ]],
    ['indent',0,3,[
      ['','<p>abc</p>','0.0:0','0.0:3','...'],
      ['styleWithCSS true','<p>abc</p>','0.0:0','0.0:3','...',{css:true}],
      ['indent',indent,'0.0.0:0','0.0.0:3','...',{css:true}],
      ['outdent','<p>abc</p>','0.0:0','0.0:3','...',{css:true}],
    ]],
    ['list tail',8,9,[
      ['','<ul><li>x</li><li>foo<ul><li>bar</li></ul>baz</li></ul>','0.1.2:1','0.1.2:2','..........'],
      ['indent','<ul><li>x</li><ul><li>foo<ul><li>bar</li></ul>baz</li></ul></ul>','0.1.0.2:1','0.1.0.2:2','..........'],
    ]],
  ];

  for (const [name,from,to,steps] of cases.filter(([name]) => ['mixed end','nested','css'].includes(name))) {
    cases.push([name+' backwards',from,to,steps.map(([op,html,a,f,...rest]) => [op,html,f,a,...rest]),true]);
  }
  const failures = [];
  for (const [name,from,to,steps,backward=false] of cases) {
    await page.setContent('<!doctype html><div contenteditable id="edit">'+steps[0][1]+'</div>');
    const rows = await page.evaluate(({from,to,commands,backward}) => {
      const host = document.querySelector('#edit'), sel = getSelection();
      const point = (offset,end) => {
        const walk = document.createTreeWalker(host,NodeFilter.SHOW_TEXT);
        for (let n; (n=walk.nextNode());) {
          if (offset < n.length || (end && offset === n.length)) return [n,offset];
          offset -= n.length;
        }
      };
      const path = (n,i) => {
        const parts = [];
        for (; n !== host; n=n.parentNode) parts.unshift([...n.parentNode.childNodes].indexOf(n));
        return parts.join('.')+':'+i;
      };
      host.focus();
      const start = point(from,false), end = point(to,true);
      if (backward) sel.setBaseAndExtent(...end,...start);
      else sel.setBaseAndExtent(...start,...end);
      document.execCommand('styleWithCSS',false,'false');
      const queries = ['bold','italic','styleWithCSS','formatBlock','justifyCenter','foreColor','indent','outdent','removeFormat','strikeThrough'];
      return [...commands,'undo','redo'].map(command => {
        const [op,arg=''] = command.split(' ');
        const ok = !op || document.execCommand(op,false,arg);
        const state = queries.map(q => [document.queryCommandState(q),document.queryCommandIndeterm(q),document.queryCommandValue(q)]);
        const walk = document.createTreeWalker(host,NodeFilter.SHOW_TEXT);
        let styles = '';
        const colors = [];
        for (let n; (n=walk.nextNode());) {
          const style = getComputedStyle(n.parentElement);
          const strong = Number(style.fontWeight) >= 600, italic = style.fontStyle === 'italic';
          styles += (strong ? italic ? 'x' : 'b' : italic ? 'i' : '.').repeat(n.length);
          colors.push(...Array(n.length).fill(style.color));
        }
        const quote = host.querySelector('blockquote');
        const margins = quote && ['Top','Right','Bottom','Left'].map(side => getComputedStyle(quote)['margin'+side]);
        return {op,ok,html:host.innerHTML,anchor:path(sel.anchorNode,sel.anchorOffset),focus:path(sel.focusNode,sel.focusOffset),
          text:sel.toString(),plain:host.textContent,state,styles,colors,margins};
      });
    },{from,to,commands:steps.map(row => row[0]),backward});
    console.log('format steps',name,JSON.stringify(rows));
    const expected = [...steps,steps.at(-2),steps.at(-1)];
    const black = 'rgb(0, 0, 0)', blue = 'rgb(0, 0, 255)', brown = 'rgb(165, 42, 42)';
    for (const [i,[,html,anchor,focus,styles,flags={}]] of expected.entries()) {
      const row = rows[i], label = name+' '+(row.op || 'initial');
      const color = name === 'color' ? flags.brown ? brown : blue : black;
      const value = state => reference ? String(!!state) : '';
      const plain = rows[0].plain;
      const state = [
        [!!flags.bold,!!flags.mixed,value(flags.bold)],[!!flags.italic,false,value(flags.italic)],
        [!!flags.css,false,''],[false,false,name === 'strike' || name === 'list tail' ? '' : flags.heading ? 'h2' : 'p'],
        [!!flags.center,false,flags.center ? 'center' : 'left'],[false,false,color],
        [false,false,''],[false,false,''],[false,false,''],[!!flags.strike,!!flags.mixedStrike,value(flags.strike)],
      ];
      const colors = name === 'color' ? [blue,blue,color,color,blue,blue] : Array(plain.length).fill(black);
      try {
        assert.deepEqual(row,{op:row.op,ok:true,html,anchor,focus,text:plain.slice(from,to),plain,state,styles,colors,
          margins:html === indent ? ['0px','0px','0px','40px'] : null},label);
      } catch (error) { failures.push(error.message); }
    }
  }
  assert.equal(failures.length,0,failures.join('\n'));

  // One bold slice rejects this range and another clips it. Neither
  // behavior may change the protected text or replace its nodes.
  const locked = '<span contenteditable="false">def</span>';
  await page.setContent('<!doctype html><div contenteditable>abc'+locked+'</div>');
  const boundary = await page.evaluate(() => {
    const host = document.querySelector('div'), span = host.lastChild, text = span.firstChild;
    host.focus();
    const sel = getSelection();
    sel.setBaseAndExtent(host.firstChild,2,text,1);
    document.execCommand('styleWithCSS',false,'false');
    const enabled = document.queryCommandEnabled('bold'), ok = document.execCommand('bold');
    return [enabled,ok,host.innerHTML,host.lastChild === span,span.firstChild === text,sel.getRangeAt(0).toString()];
  });
  console.log('format boundary',JSON.stringify(boundary));
  assert.deepEqual(boundary,reference ? [true,true,'ab<b>c</b>'+locked,true,true,'c']
    : [false,false,'abc'+locked,true,true,'cd']);

  // Decoration splits, CSS/legacy foreColor boundaries, and protected inline
  // spans under indent/justify commands (#501).
  await page.setContent('<!doctype html><div contenteditable id="edit"></div>');
  const f12 = await page.evaluate(() => {
    const host = document.getElementById('edit'), sel = getSelection();
    const run = (html, setup, cmds) => {
      host.innerHTML = html;
      host.focus();
      setup(host, sel);
      for (const [op, val = ''] of cmds) document.execCommand(op, false, val);
      return host.innerHTML;
    };
    const lockedLine = ' <span contenteditable="false">A</span> ; <span contenteditable="false">B</span> ; <span contenteditable="false">C</span> ';
    const all = (h, s) => s.setBaseAndExtent(h, 0, h, h.childNodes.length);
    return {
      underlineEmpty: run('<s><u>abc</u>def</s>', (h, s) => {
        const u = h.firstChild.firstChild;
        u.appendChild(document.createTextNode(''));
        u.nextSibling.splitText(1);
        s.setBaseAndExtent(u.firstChild, 2, u.nextSibling, 0);
      }, [['styleWithCSS', 'true'], ['underline']]),
      underlineEnd: run('foo<u>bar</u>baz', (h, s) => s.setBaseAndExtent(h.childNodes[1].firstChild, 2, h.childNodes[2], 0),
        [['styleWithCSS', 'true'], ['underline']]),
      foreColorLegacySplit: run('<span style="color:brown">foo</span><span style="color:#0000ff">bar</span>',
        (h, s) => s.setBaseAndExtent(h.firstChild.firstChild, 2, h.lastChild.firstChild, 1),
        [['styleWithCSS', 'false'], ['foreColor', '#0000FF']]),
      foreColorNestedSame: run('<span style="color: #00f">foo<span style="color: brown">bar</span>baz</span>',
        (h, s) => { const t = h.firstChild.childNodes[1].firstChild; s.setBaseAndExtent(t, 0, t, 3); },
        [['styleWithCSS', 'false'], ['foreColor', '#0000FF']]),
      sameFont: run('<font color="blue">ab<font color="blue">cd</font>ef</font>', (h, s) => {
        const t = h.firstChild.childNodes[1].firstChild;
        s.setBaseAndExtent(t, 0, t, 2);
      }, [['styleWithCSS', 'true'], ['foreColor', '#0000ff']]),
      removeColor: run('<span style="color:brown">foo</span><span style="color:#0000ff">bar</span>', (h, s) => {
        h.insertBefore(document.createTextNode(''), h.lastChild);
        s.setBaseAndExtent(h.firstChild.firstChild, 2, h.lastChild.firstChild, 1);
      }, [['styleWithCSS', 'false'], ['removeFormat']]),
      lockedBlock: run('a<div contenteditable="false"><span contenteditable="true">lock</span></div>b',
        all, [['styleWithCSS', 'false'], ['indent']]),
      lockedEditor: run('a<span contenteditable="false"><span contenteditable="true"><i style="text-align:center">lock</i></span></span>b',
        all, [['justifyRight']]),
      indentCss: run(lockedLine, all, [['styleWithCSS', 'true'], ['indent']]),
      indentLegacy: run(lockedLine, all, [['styleWithCSS', 'false'], ['indent']]),
      justifyCenter: run(lockedLine, all, [['styleWithCSS', 'true'], ['defaultParagraphSeparator', 'div'], ['justifyCenter']]),
      justifyFull: run(lockedLine, all, [['styleWithCSS', 'true'], ['defaultParagraphSeparator', 'div'], ['justifyFull']]),
      justifyRight: run(lockedLine, all, [['styleWithCSS', 'true'], ['defaultParagraphSeparator', 'div'], ['justifyRight']]),
    };
  });
  console.log('format f12',JSON.stringify(f12));
  const lockedSpans = '<span contenteditable="false">A</span> ; <span contenteditable="false">B</span> ; <span contenteditable="false">C</span> ';
  assert.equal(f12.underlineEnd, 'foo<u>ba</u>rbaz');
  assert.equal(f12.foreColorLegacySplit,
    '<span style="color:brown">fo</span><font color="#0000ff">ob</font><span style="color:#0000ff">ar</span>');
  assert.equal(f12.foreColorNestedSame,
    reference ? '<font color="#0000ff">foobarbaz</font>' : '<span style="color: #00f">foobarbaz</span>');
  if (!reference) {
    assert.equal(f12.underlineEmpty, '<s><u>ab</u>cdef</s>');
    assert.equal(f12.sameFont, '<font color="blue">abcdef</font>');
    assert.equal(f12.removeColor, '<span style="color:brown">fo</span>ob<span style="color:#0000ff">ar</span>');
    assert.equal(f12.lockedBlock, '<blockquote>a</blockquote><div contenteditable="false"><span contenteditable="true">lock</span></div><blockquote>b</blockquote>');
    assert.equal(f12.lockedEditor, '<div style="text-align: right">a<span contenteditable="false"><span contenteditable="true"><i style="text-align:center">lock</i></span></span>b</div>');
    assert.equal(f12.indentCss, '<blockquote style="margin: 0 0 0 40px; border: none; padding: 0px;"> ' + lockedSpans + '</blockquote>');
    assert.equal(f12.indentLegacy, '<blockquote> ' + lockedSpans + '</blockquote>');
    assert.equal(f12.justifyCenter, '<div style="text-align: center"> ' + lockedSpans + '</div>');
    assert.equal(f12.justifyFull, '<div style="text-align: justify"> ' + lockedSpans + '</div>');
    assert.equal(f12.justifyRight, '<div style="text-align: right"> ' + lockedSpans + '</div>');
    await typingStyles(page);
    await typingBoundaries(page);
  }
}

// A collapsed selection stores the formatting until text is inserted.
// Check the pending queries as well as the wrappers they produce.
async function typingStyles(page) {
  await page.setContent('<!doctype html><div contenteditable></div>');
  const rows = await page.evaluate(() => {
    const host = document.querySelector('div'), sel = getSelection();
    function run(html, commands) {
      host.innerHTML = html;
      host.focus();
      const text = document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode();
      sel.collapse(text, 1);
      const steps = [];
      for (const [command, value = ''] of commands) {
        if (!document.execCommand(command, false, value)) throw Error(command);
        steps.push([document.queryCommandState('bold'), document.queryCommandState('italic'),
          document.queryCommandState('subscript'), document.queryCommandValue('fontSize')]);
      }
      return [steps, host.innerHTML];
    }
    document.execCommand('styleWithCSS', false, 'true');
    const size = ['fontSize', '2'], sub = ['subscript'], type = ['insertText', 'x'];
    const rows = [run('ab', [size, sub, type]), run('ab', [sub, size, type]),
      run('ab', [sub, ['fontSize', '3'], type]),
      run('ab', [['fontSize', '4'], ['insertHTML', 'c<b>d</b>e'], type])];
    document.execCommand('styleWithCSS', false, 'false');
    for (const [first, second] of [['bold', 'italic'], ['italic', 'bold']]) {
      rows.push(run('ab', [[first], [second], ['insertLineBreak'], type]));
    }
    for (const tail of ['<br></i>', '</i><br>', '<br></i><br>']) {
      rows.push(run('<div><b><i>a' + tail + '</b></div>', [['bold'], type]));
    }
    return rows;
  });
  const small = [false,false,false,'2'], sub = [false,false,true,'3'], smallSub = [false,false,true,'2'];
  const bold = [true,false,false,'3'], italic = [false,true,false,'3'], both = [true,true,false,'3'];
  const large = [false,false,false,'4'];
  const cleared = '<div><b><i>a</i></b><i>x</i></div>';
  assert.deepEqual(rows, [
    [[small,smallSub,smallSub], 'a<sub>x</sub>b'],
    [[sub,smallSub,smallSub], 'a<sub>x</sub>b'],
    [[sub,sub,sub], 'a<sub><span style="font-size: medium;">x</span></sub>b'],
    [[large,large,large], 'ac<b>d</b>e<span style="font-size: large;">x</span>b'],
    [[bold,both,both,both], 'a<br><b><i>x</i></b>b'],
    [[italic,both,both,both], 'a<br><i><b>x</b></i>b'],
    [[italic,italic], cleared],
    [[italic,italic], cleared],
    [[italic,italic], '<div><b><i>a</i></b><i>x<br></i><b><br></b></div>'],
  ]);
}

async function typingBoundaries(page) {
  await page.setContent('<!doctype html><div contenteditable></div>');
  const results = await page.evaluate(() => {
    const host = document.querySelector('div'), sel = getSelection();
    host.focus();
    function edit(command, value = '') {
      if (!document.execCommand(command, false, value)) throw Error(command);
    }
    function start(html) {
      host.innerHTML = html;
      sel.collapse(document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode(), 1);
    }
    const sizes = [];
    for (const css of ['true', 'false']) {
      edit('styleWithCSS', css);
      for (const tag of ['sub', 'sup']) {
        const open = '<' + tag + '><b><i>' + '<span>'.repeat(12);
        const close = '</span>'.repeat(12) + '</i></b></' + tag + '>';
        for (const html of [open + 'ab' + close, '<' + tag + '><font size="4"><b>ab</b></font></' + tag + '>',
          '<' + tag + '><span style="font-size:20px"><i>ab</i></span></' + tag + '>']) {
          start(html);
          edit('fontSize', '2');
          const pending = document.queryCommandValue('fontSize');
          edit('insertText', 'x');
          sizes.push([pending, document.queryCommandValue('fontSize'), host.innerHTML === html.replace('ab', 'axb'),
            document.queryCommandState('subscript'), document.queryCommandState('superscript')]);
        }
      }
    }
    const neighbors = [];
    const locked = '<span contenteditable="false" style="display:none">c</span><b>d</b>';
    for (const tail of ['<b><i>c</i></b>', '<i><b>c</b></i>', '<b><i class="c">c</i></b>',
      '<span style="font-style:italic;color:red">c</span>', locked]) {
      start('a' + tail);
      edit('bold');
      edit('italic');
      edit('insertText', 'x');
      neighbors.push([host.innerHTML, sel.anchorOffset, sel.anchorNode.parentNode.nodeName]);
    }
    start('a<i>c</i>');
    try {
      Object.prototype.bold = true;
      Object.prototype.fontsize = 'xx-large';
      Object.prototype.typingWrapper = {};
      Array.prototype.italic = true;
      edit('bold');
      edit('italic');
      edit('insertText', 'x');
      return {sizes, neighbors, inherited: [host.innerHTML, document.queryCommandValue('fontSize'),
        document.queryCommandSupported('constructor')]};
    } finally {
      delete Object.prototype.bold;
      delete Object.prototype.fontsize;
      delete Object.prototype.typingWrapper;
      delete Array.prototype.italic;
    }
  });
  const expected = [];
  for (const sub of [true, false, true, false]) {
    for (const unchanged of [true, false, false]) expected.push(['2', '2', unchanged, sub, !sub]);
  }
  assert.deepEqual(results.sizes, expected);
  const typed = 'a<b><i>x</i></b>';
  assert.deepEqual(results.neighbors, [
    ['a<b><i>xc</i></b>', 1, 'I'],
    [typed + '<i><b>c</b></i>', 1, 'I'],
    ['a<b><i>x</i><i class="c">c</i></b>', 1, 'I'],
    [typed + '<span style="font-style:italic;color:red">c</span>', 1, 'I'],
    [typed + '<span contenteditable="false" style="display:none">c</span><b>d</b>', 1, 'I'],
  ]);
  assert.deepEqual(results.inherited, [typed + '<i>c</i>', '3', false]);
}
