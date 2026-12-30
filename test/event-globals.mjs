// Exercise event construction, dispatch and listener callbacks in different
// same-origin windows. Run through playwright-features on either host or Chromium.
import assert from 'node:assert/strict';

export async function nestedActivation({page}) {
  await page.setContent('<!doctype html><iframe></iframe><form><button id=outer type=submit></button></form>');
  const rows = await page.evaluate(() => {
    const outer = document.querySelector('button'), form = outer.form;
    const box = outer.appendChild(document.createElement('input'));
    box.type = 'checkbox';
    const rows = [];
    for (const w of [window, frames[0]]) {
      for (const [kind, cancel] of [['MouseEvent',false],['MouseEvent',true],['PointerEvent',false],['Event',false]]) {
        box.checked = false;
        box.indeterminate = true;
        const ev = new w[kind]('click', {bubbles:true, cancelable:true});
        const trace = [];
        const record = e => trace.push([e.currentTarget === box ? 'box' : 'outer',
          e.target === box, e.eventPhase, box.checked, e.defaultPrevented]);
        outer.addEventListener('click', record, {capture:true, once:true});
        box.onclick = e => { record(e); return !cancel; };
        outer.onclick = record;
        box.oninput = () => trace.push('input');
        box.onchange = () => trace.push('change');
        form.onsubmit = () => { trace.push('submit'); return false; };
        const accepted = box.dispatchEvent(ev);
        rows.push([w === window ? 'local' : 'frame',kind,cancel,trace,accepted,
          box.checked,box.indeterminate,ev.target === box,ev.currentTarget,ev.eventPhase,ev.composedPath().length]);
      }
    }
    return rows;
  });
  console.log('nested activation',JSON.stringify(rows));
  assert.equal(rows.length,8);
  for (const [realm,kind,cancel,trace,...after] of rows) {
    const activates = kind !== 'Event', checked = activates && !cancel;
    const expected = [['outer',true,1,activates,false],['box',true,2,activates,false],
                      ['outer',true,3,activates,cancel]];
    if (checked) expected.push('input','change');
    assert.deepEqual(trace,expected,realm+' '+kind+' propagation and activation');
    assert.deepEqual(after,[!cancel,checked,!checked,true,null,0,0],realm+' '+kind+' cleanup');
  }
}

export async function nestedEventGlobals({page}) {
  await page.setContent('<!doctype html><iframe></iframe>');
  const result = await page.evaluate(() => {
    const w = frames[0], target = new w.EventTarget();
    const outer = new Event('outer'), inner = new w.CustomEvent('inner', {detail:12});
    const log = [];
    w.record = (stage,e,ok) => log.push([stage,ok,window.event === outer,w.event === e]);
    w.addEventListener('error',w.Function('e', `
      e.preventDefault();
      record('error',e,e.target === window && e.error instanceof TypeError && e.error.message === 'test listener');
    `));
    const listener = w.eval(`({
      handleEvent(e) {
        record('object',e,this === window.listener && e instanceof CustomEvent && e.detail === 12);
        throw new TypeError('test listener');
      }
    })`);
    w.listener = listener;
    target.addEventListener('inner',listener,{once:true});
    target.addEventListener('inner',w.Function('e', "record('next',e,e.currentTarget === this)"));
    target.addEventListener('outer',function(e) {
      w.record('outer',undefined,e === outer && this === target);
      const accepted = target.dispatchEvent(inner);
      w.record('restored',undefined,accepted && inner.currentTarget === null && inner.eventPhase === 0);
    });
    const accepted = target.dispatchEvent(outer);
    return [log,accepted,window.event === undefined,w.event === undefined,
            inner instanceof CustomEvent,inner instanceof w.CustomEvent,outer.target === target];
  });
  console.log('nested event globals',JSON.stringify(result));
  assert.deepEqual(result,[['outer','object','error','next','restored'].map(stage => [stage,true,true,true]),
                           true,true,true,false,true,true]);
}

export async function eventTimeAndHandlers({page}) {
  await page.setContent('<!doctype html><iframe></iframe>');
  const rows = await page.evaluate(() => [window,frames[0]].map(w => {
    const start = w.performance.now(), ev = new w.GamepadEvent('test'), end = w.performance.now();
    const target = w.document.body, log = [];
    target.onclick = () => log.push('old');
    target.addEventListener('click',e => log.push(['listener',e.defaultPrevented]));
    const replacement = function(e) {
      log.push(['replacement',this === target,window.event === e]);
      return false;
    };
    target.onclick = replacement;
    const set = target.onclick === replacement;
    target.click();
    target.onclick = null;
    target.click();
    return [start <= ev.timeStamp && ev.timeStamp <= end,set,target.onclick === null,log];
  }));
  console.log('event time and handlers',JSON.stringify(rows));
  const expected = [true,true,true,[['replacement',true,true],['listener',true],['listener',false]]];
  assert.deepEqual(rows,[expected,expected]);
}

// Split the cases in relatedTarget.window.js so the first failed assertion
// cannot hide the remaining targets or the activation that follows dispatch.
// Keep the shadow target trace independent of navigation-timing observer state.
export async function shadowEventActivation({page}, chromium) {
  await page.setContent('<!doctype html><form><button type=submit><span></span></button></form><input type=checkbox>');
  const result = await page.evaluate(() => {
    const host = document.querySelector('span'), form = document.querySelector('form');
    const shadow = host.attachShadow({mode:'closed'}), slot = shadow.appendChild(document.createElement('slot'));
    const box = document.querySelector('input'), xhr = new XMLHttpRequest();
    const label = n => n === null ? null : n === host ? 'host' : n === shadow ? 'root' : n === slot ? 'slot'
      : n === box ? 'box' : n === xhr ? 'xhr' : n === window ? 'window' : 'other';
    const focus = [], clicks = [];
    for (const relatedTarget of [shadow,slot]) {
      for (const target of [xhr,window,host,box]) {
        const e = new FocusEvent('focus-probe',{relatedTarget}), seen = [];
        const record = () => seen.push(label(e.relatedTarget));
        target.addEventListener(e.type,record);
        target.dispatchEvent(e);
        target.removeEventListener(e.type,record);
        focus.push([label(target),seen,label(e.target),label(e.relatedTarget)]);
      }
    }
    for (const [target,relatedTarget] of [[host,shadow],[host,slot],[host,host],[host,null],[box,shadow]]) {
      const e = new MouseEvent('click',{bubbles:true,cancelable:true,relatedTarget}), seen = [];
      form.onsubmit = submit => { submit.preventDefault(); seen.push('submit'); };
      host.onclick = () => seen.push('host');
      box.oninput = () => seen.push(['input',label(e.target),label(e.relatedTarget),e.composedPath().length]);
      const accepted = target.dispatchEvent(e);
      clicks.push([accepted,seen,label(e.target),label(e.relatedTarget),e.currentTarget,e.eventPhase]);
    }
    return {focus,clicks};
  });
  console.log('shadow event activation',JSON.stringify(result));
  // Chromium retains the original related target for non-node targets and
  // on early return. Goose retargets to the host and clears a suppressed path.
  const focus = ['root','slot'].flatMap(source => {
    const related = chromium ? source : 'host';
    return [['xhr',[related],'xhr',related],['window',[related],'window',related],
            ['host',[],null,chromium ? source : null],['box',['host'],'box','host']];
  });
  assert.deepEqual(result.clicks,[
    [true,[],null,chromium ? 'root' : null,null,0],
    [true,[],null,chromium ? 'slot' : null,null,0],
    [true,['host','submit'],'host','host',null,0],
    [true,['host','submit'],'host',null,null,0],
    [true,[['input','box','host',0]],'box','host',null,0],
  ]);
  assert.deepEqual(result.focus,focus);
}

// Boundary-crossing relatedTarget retargeting, clearing before activation, and
// composed/slotted click activation across open and closed shadow trees.
export async function shadowBoundaryRetargetAndActivation({page}, chromium) {
  await page.setContent('<!doctype html><div id="outer"></div><div id="sib"></div>');
  const result = await page.evaluate(() => {
    const outer = document.getElementById('outer'), sib = document.getElementById('sib');
    const osr = outer.attachShadow({mode:'closed'});
    const inner = osr.appendChild(document.createElement('div'));
    inner.id = 'inner';
    const outerPeer = osr.appendChild(document.createElement('span'));
    outerPeer.id = 'outerPeer';
    const isr = inner.attachShadow({mode:'closed'});
    const leaf1 = isr.appendChild(document.createElement('i'));
    leaf1.id = 'leaf1';
    const label = n => n === null ? null : n === window ? 'win' : n === document ? 'doc'
      : n === osr ? 'osr' : n === isr ? 'isr' : n.id || n.nodeName;

    const trace = [];
    for (const [el, name] of [[document,'doc'],[outer,'outer'],[osr,'osr'],[inner,'inner'],[isr,'isr'],[leaf1,'leaf1']]) {
      el.addEventListener('demo', e => trace.push(['cap',name,label(e.target),label(e.relatedTarget)]), true);
      el.addEventListener('demo', e => trace.push(['bub',name,label(e.target),label(e.relatedTarget)]), false);
    }
    const fire = (target, relatedTarget) => {
      const ev = new FocusEvent('demo', {bubbles:true, composed:true, relatedTarget});
      target.dispatchEvent(ev);
      return {trace:trace.splice(0), after:[ev.target === target ? label(target) : label(ev.target), label(ev.relatedTarget)]};
    };
    const sameOuter = fire(leaf1, outerPeer);
    const crossBoth = fire(leaf1, sib);
    const earlyNested = fire(outer, leaf1);
    const outsideNested = fire(sib, leaf1);
    const et = new EventTarget();
    const etEv = new FocusEvent('demo', {bubbles:true, composed:true, relatedTarget:leaf1});
    et.dispatchEvent(etEv);
    const nonNodeNested = [etEv.target === et, label(etEv.relatedTarget)];

    // Slotted light-DOM target with shadow-tree relatedTarget across capture/bubble/stopPropagation.
    const sh = document.body.appendChild(document.createElement('div'));
    sh.id = 'sh';
    const ssr = sh.attachShadow({mode:'closed'});
    const slot = ssr.appendChild(document.createElement('slot'));
    slot.id = 'slot';
    const shPeer = ssr.appendChild(document.createElement('span'));
    shPeer.id = 'shPeer';
    const light = sh.appendChild(document.createElement('p'));
    light.id = 'light';
    const sTrace = [];
    for (const [el, name] of [[sh,'sh'],[ssr,'ssr'],[slot,'slot'],[light,'light']]) {
      el.addEventListener('probe', e => sTrace.push(['cap',name,label(e.target),label(e.relatedTarget)]), true);
      el.addEventListener('probe', e => sTrace.push(['bub',name,label(e.target),label(e.relatedTarget)]), false);
    }
    const evNoBub = new FocusEvent('probe', {bubbles:false, composed:false, relatedTarget:shPeer});
    light.dispatchEvent(evNoBub);
    const slottedNoBub = {trace:sTrace.splice(0), after:[label(evNoBub.target), label(evNoBub.relatedTarget)]};
    const stop = e => e.stopPropagation();
    slot.addEventListener('probe', stop, true);
    const evStopped = new FocusEvent('probe', {bubbles:false, composed:false, relatedTarget:shPeer});
    light.dispatchEvent(evStopped);
    slot.removeEventListener('probe', stop, true);
    const slottedStopped = {trace:sTrace.splice(0), after:[label(evStopped.target), label(evStopped.relatedTarget)]};
    sh.remove();

    // Checkbox inside closed shadow root: clearTargets before activation behavior.
    const cbHost = document.body.appendChild(document.createElement('div'));
    cbHost.id = 'cbHost';
    const cbShadow = cbHost.attachShadow({mode:'closed'});
    const cb = cbShadow.appendChild(document.createElement('input'));
    cb.type = 'checkbox';
    const cbPeer = cbShadow.appendChild(document.createElement('span'));
    const cbSeen = [];
    let activeEv = null, cbHostHeard = 0;
    cbHost.addEventListener('click', () => { cbHostHeard++; });
    cb.oninput = () => cbSeen.push([
      activeEv.target === null ? null : activeEv.target === cbHost ? 'cbHost' : activeEv.target === cb ? 'cb' : 'other',
      activeEv.relatedTarget === null ? null : activeEv.relatedTarget === document.body ? 'body'
        : activeEv.relatedTarget === cbShadow ? 'sr' : activeEv.relatedTarget === cbPeer ? 'peer' : 'other',
      activeEv.composedPath().length, cb.checked,
    ]);
    for (const init of [
      {bubbles:true, cancelable:true, composed:false, relatedTarget:cbShadow},
      {bubbles:true, cancelable:true, composed:true, relatedTarget:cbPeer},
      {bubbles:true, cancelable:true, composed:true, relatedTarget:document.body},
    ]) {
      activeEv = new MouseEvent('click', init);
      cb.dispatchEvent(activeEv);
    }
    cbHost.remove();

    // Shadow-crossing click activation: button, slotted button, anchor, label, summary.
    const form = document.body.appendChild(document.createElement('form'));
    let submits = 0;
    form.onsubmit = e => { e.preventDefault(); submits++; };
    const btn = form.appendChild(document.createElement('button'));
    btn.type = 'submit';
    const bHost = btn.appendChild(document.createElement('span'));
    const bsr = bHost.attachShadow({mode:'open'});
    const bInner = bsr.appendChild(document.createElement('i'));
    const bPeer = bsr.appendChild(document.createElement('b'));
    bInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const afterComposed = submits;
    bInner.dispatchEvent(new MouseEvent('click', {bubbles:false, cancelable:true, composed:true}));
    const afterNonBubble = submits;
    bInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:false}));
    const afterNonComposed = submits;
    bInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true, relatedTarget:bPeer}));
    const afterSameShadowRelated = submits;
    form.remove();

    const slotHost = document.body.appendChild(document.createElement('div'));
    const slotSr = slotHost.attachShadow({mode:'open'});
    const innerForm = slotSr.appendChild(document.createElement('form'));
    let slotSubmits = 0;
    innerForm.onsubmit = e => { e.preventDefault(); slotSubmits++; };
    const slotBtn = innerForm.appendChild(document.createElement('button'));
    slotBtn.type = 'submit';
    slotBtn.appendChild(document.createElement('slot'));
    const slotLight = slotHost.appendChild(document.createElement('span'));
    slotLight.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const slottedComposed = slotSubmits;
    slotLight.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:false}));
    const slottedNonComposed = slotSubmits;
    slotLight.dispatchEvent(new MouseEvent('click', {bubbles:false, cancelable:true, composed:true}));
    const slottedNonBubble = slotSubmits;
    slotHost.remove();

    const anchor = document.body.appendChild(document.createElement('a'));
    anchor.href = '#shadow-click';
    const aHost = anchor.appendChild(document.createElement('span'));
    const aInner = aHost.attachShadow({mode:'open'}).appendChild(document.createElement('i'));
    aInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const anchorHash = location.hash;
    anchor.remove();

    const lab = document.body.appendChild(document.createElement('label'));
    const lcb = lab.appendChild(document.createElement('input'));
    lcb.type = 'checkbox';
    const lHost = lab.appendChild(document.createElement('span'));
    const lInner = lHost.attachShadow({mode:'open'}).appendChild(document.createElement('i'));
    lInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const labelDirect = lcb.checked;
    const blocker = lab.appendChild(document.createElement('button'));
    blocker.type = 'button';
    const bHost2 = blocker.appendChild(document.createElement('span'));
    const bInner2 = bHost2.attachShadow({mode:'open'}).appendChild(document.createElement('i'));
    bInner2.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const labelBlocked = lcb.checked;
    lab.remove();

    const det = document.body.appendChild(document.createElement('details'));
    const sum = det.appendChild(document.createElement('summary'));
    const sHost = sum.appendChild(document.createElement('span'));
    const sInner = sHost.attachShadow({mode:'open'}).appendChild(document.createElement('i'));
    sInner.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, composed:true}));
    const detailsOpened = det.open;
    det.remove();

    return {
      sameOuter, crossBoth, earlyNested, outsideNested, nonNodeNested,
      slottedNoBub, slottedStopped, cbSeen, cbHostHeard,
      buttonShadow:[afterComposed,afterNonBubble,afterNonComposed,afterSameShadowRelated],
      slottedButton:[slottedComposed,slottedNonComposed,slottedNonBubble],
      anchorHash, label:[labelDirect,labelBlocked], detailsOpened,
    };
  });
  console.log('shadow boundary retarget and activation', JSON.stringify(result));
  assert.deepEqual(result.sameOuter, {
    trace:[
      ['cap','osr','inner','outerPeer'],['cap','inner','inner','outerPeer'],
      ['cap','isr','leaf1','outerPeer'],['cap','leaf1','leaf1','outerPeer'],
      ['bub','leaf1','leaf1','outerPeer'],['bub','isr','leaf1','outerPeer'],
      ['bub','inner','inner','outerPeer'],['bub','osr','inner','outerPeer'],
    ],
    after:[null,null],
  });
  assert.deepEqual(result.crossBoth.after, ['outer','sib']);
  assert.equal(result.crossBoth.trace.length, 12);
  assert.deepEqual(result.earlyNested, {trace:[], after:[null, chromium ? 'leaf1' : null]});
  assert.deepEqual(result.outsideNested, {trace:[['cap','doc','sib','outer'],['bub','doc','sib','outer']], after:['sib','outer']});
  assert.deepEqual(result.nonNodeNested, [true, chromium ? 'leaf1' : 'outer']);
  assert.deepEqual(result.slottedNoBub, {
    trace:[['cap','sh','light','sh'],['cap','ssr','light','shPeer'],['cap','slot','light','shPeer'],['cap','light','light','sh'],['bub','light','light','sh']],
    after:['light','sh'],
  });
  assert.deepEqual(result.slottedStopped, {
    trace:[['cap','sh','light','sh'],['cap','ssr','light','shPeer'],['cap','slot','light','shPeer']],
    after:['light', chromium ? 'shPeer' : 'sh'],
  });
  assert.equal(result.cbHostHeard, 1);
  if (!chromium) {
    assert.deepEqual(result.cbSeen, [
      [null, null, 0, true],
      [null, null, 0, false],
      ['cbHost', 'body', 0, true],
    ]);
  } else {
    assert.deepEqual(result.cbSeen.map(row => row.slice(2)), [[0,true],[0,false],[0,true]]);
  }
  assert.deepEqual(result.buttonShadow, [1, 1, 1, 1]);
  assert.deepEqual(result.slottedButton, [1, 2, 2]);
  assert.equal(result.anchorHash, '#shadow-click');
  assert.deepEqual(result.label, [true, true]);
  assert.equal(result.detailsOpened, true);

  for (const mode of ['open', 'closed']) await shadowControls(page, mode);
}

async function shadowControls(page, mode) {
  await page.setContent('<!doctype html><body style="margin:0">');
  const boundary = await page.evaluate(mode => {
    const add = (parent, tag) => parent.appendChild(document.createElement(tag));
    const host = add(document.body, 'div');
    const root = host.attachShadow({mode});
    const label = add(root, 'label'), outside = add(document.body, 'label');
    const box = add(root, 'input'), other = add(document.body, 'input');
    box.type = other.type = 'checkbox';
    box.id = outside.htmlFor = 'inside';
    other.id = label.htmlFor = 'outside';
    outside.click();
    label.click();
    const scope = [outside.control === null, label.control === null, box.checked, other.checked];
    box.id = other.id;
    label.click();
    scope.push(label.control === box, box.checked, other.checked);

    // Reparenting during dispatch must not hide an interactive ancestor from the label.
    const tree = add(label, 'span').attachShadow({mode});
    const blocker = add(tree, 'button');
    blocker.type = 'button';
    const moved = add(blocker, 'span');
    moved.onclick = () => tree.append(moved);
    moved.click();
    scope.push(box.checked);
    host.remove();
    moved.click();
    scope.push(box.checked);
    other.remove();

    // Input children are not rendered, but synthetic clicks can start there.
    const toggles = [];
    for (const type of ['checkbox', 'radio']) {
      const control = add(root, 'input');
      control.type = type;
      const sr = add(control, 'span').attachShadow({mode});
      const leaf = add(sr, 'i'), peer = add(sr, 'b');
      const log = [];
      control.oninput = () => log.push('input');
      control.onclick = e => { log.push(control.checked); e.preventDefault(); };
      leaf.dispatchEvent(new MouseEvent('click', {bubbles:true, composed:true, relatedTarget:peer}));
      leaf.click();
      log.push(control.checked);
      control.onclick = null;
      leaf.click();
      log.push(control.checked);
      toggles.push(log);
    }
    return {scope, toggles};
  }, mode);
  assert.deepEqual(boundary.scope, [true,true,false,false, true,true,false, true,false], mode);
  assert.deepEqual(boundary.toggles, [[true,false,true], [true,false,true]], mode);

  // The same click targets, first via pointer input, then via dispatchEvent.
  const kinds = ['submit','disabled','fieldset','input','label','summary','link','slots','radio','checkbox'];
  await page.evaluate(({mode, kinds}) => {
    const add = (p, tag) => p.appendChild(document.createElement(tag));
    window.controls = kinds.map((kind, i) => {
      const row = add(document.body, 'div');
      row.style = 'position:absolute;left:0;top:' + i * 40 + 'px;width:160px';
      const root = row.attachShadow({mode});
      const form = add(root, 'form'), field = add(form, 'fieldset');
      field.style = 'padding:0;border:0;margin:0';
      field.disabled = kind === 'fieldset';
      const log = [];
      form.onsubmit = e => { e.preventDefault(); log.push('submit'); };
      const tags = {input:'input', radio:'input', checkbox:'input', label:'label', summary:'details', link:'a', slots:'div'};
      let control = add(field, tags[kind] || 'button');
      const state = control;
      if (kind === 'summary') control = add(control, 'summary');
      if (kind === 'link') control.href = '#' + mode;
      if (kind === 'label') {
        const cb = add(form, 'input');
        cb.type = 'checkbox';
        cb.id = control.htmlFor = 'check';
        cb.onclick = () => log.push('forward');
      }
      if (kind === 'slots') {
        const inner = add(control.attachShadow({mode}), 'div');
        add(inner, 'slot');
        const nested = add(inner.attachShadow({mode}), 'form');
        nested.onsubmit = form.onsubmit;
        const button = add(nested, 'button');
        button.style = 'border:0;padding:0';
        add(button, 'slot');
      }
      control.style = 'display:block;width:100px;height:30px;padding:0;border:0;margin:0;list-style:none';
      control.disabled = kind === 'disabled' || kind === 'input';
      control.onclick = e => log.push(e.isTrusted);
      let leaf = control;
      if (control.localName === 'input') {
        control.type = 'checkbox';
        if (kind === 'radio') control.type = 'radio';
        control.oninput = () => log.push('input');
      } else {
        leaf = add(add(control, 'span').attachShadow({mode}), 'div');
        leaf.style = 'width:100px;height:30px';
        leaf.onclick = () => log.push('leaf');
      }
      return {leaf, log, state, kind};
    });
  }, {mode, kinds});
  for (let i = 0; i < kinds.length; i++) await page.mouse.click(10, i * 40 + 15);
  const read = synthetic => page.evaluate(synthetic => {
    if (synthetic) {
      for (const {leaf} of controls) leaf.dispatchEvent(new MouseEvent('click', {bubbles:true, composed:true}));
    }
    const result = controls.map(({log, state, kind}) => {
      if (kind === 'summary') log.push(state.open);
      if (kind === 'link') { log.push(location.hash); state.href = '#again'; }
      return log.splice(0);
    });
    return result;
  }, synthetic);
  assert.deepEqual(await read(false), [
    ['leaf',true,'submit'], ['leaf'], ['leaf'], [], ['leaf',true,'forward'],
    ['leaf',true,true], ['leaf',true,'#' + mode], ['leaf',true,'submit'], [true,'input'], [true,'input'],
  ], mode + ' trusted');
  assert.deepEqual(await read(true), [
    ['leaf',false,'submit'], ['leaf',false], ['leaf',false], [false,'input'], ['leaf',false,'forward'],
    ['leaf',false,false], ['leaf',false,'#again'], ['leaf',false,'submit'], [false], [false,'input'],
  ], mode + ' synthetic');
}
