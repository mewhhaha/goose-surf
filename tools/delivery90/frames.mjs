// Compare decoded pixels and CSSOM state at the same times, independently
// of live delivery scheduling. No live capture or ACK changes here.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { colors } from '../reference-png.mjs';
const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS,'package.json'))('playwright-core');

// Change the frame three times while a single picture is outstanding.
// A late ack for the previous picture must never release the latest one.
async function heldFrames(page, expected) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  cdp.on('Page.screencastFrame', frame => frames.push(frame));
  const ack = sessionId => cdp.send('Page.screencastFrameAck', {sessionId});
  const status = () => cdp.send('Kitesurf.getScreencastStatus');
  const seek = i => page.evaluate(i=>window.seek90(i),i);
  await seek(1);
  await cdp.send('Page.startScreencast',{format:'png',maxWidth:640,maxHeight:360,minFrameIntervalMs:16});
  const ids = [1, 17, 33, 49, 65, 81, 97, 113, 129];
  for (const [index,id] of ids.entries()) {
    const end = Date.now()+5000;
    while (!frames[index] && Date.now()<end) await wait(10);
    const current = frames[index];
    assert(current && current.data.length >= 4096, 'missing large image at '+id);
    assert(colors(Buffer.from(current.data,'base64'),640,360).equals(expected[id-1].rgb),
      'unexpected slow-client image at '+id);
    if (index) assert(current.sessionId > frames[index-1].sessionId);
    if (index+1 < ids.length) {
      await seek(id+4);
      await seek(id+8);
      await seek(ids[index+1]);
      await ack(index ? frames[index-1].sessionId : current.sessionId+1);
      await wait(75);
      assert.equal(frames.length, index+1);
      assert.equal((await status()).inFlight,1);
    }
    await ack(current.sessionId);
  }
  await wait(300);
  assert.equal(frames.length,ids.length);
  assert.equal((await status()).inFlight,0);
  await cdp.send('Page.stopScreencast');
  assert.equal((await status()).active,false);
  await cdp.detach();
  return frames.map(frame=>frame.data);
}

async function messages(page) {
  const word = 'x'.repeat(12288);
  const mixed = 'à漢😀"\n\\';
  for (const value of [word.slice(0,2000),word,word+mixed,mixed+word,word+mixed+word])
    assert.equal(await page.evaluate(s=>s,value),value);
}

async function sample(native,root,ref) {
  const host = spawn(native ? resolve(root,'out/ks-serve') : process.execPath,
    [...(native ? [] : ['host/ks-serve.mjs']),'--port','0','--engine',resolve(root,'out/ks-engine'),
      '--assets',resolve(root,'out/assets')], {stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const [line] = await once(host.stdout,'data',{signal:AbortSignal.timeout(10000)});
    browser = await chromium.connectOverCDP(/ws:\/\/\S+/.exec(String(line))[0]);
    const page = await browser.contexts()[0].newPage();
    const pss = () => Number(/^Pss:\s+(\d+)/m.exec(readFileSync('/proc/'+host.pid+'/smaps_rollup','utf8'))[1]);
    const errors = [];
    page.on('pageerror', e=>errors.push(e.message));
    await page.setViewportSize({width:640,height:360});
    await page.setContent(`<!doctype html><style>
      body{margin:0;overflow:hidden;background:#fff}
      header{display:flex;height:24px}
      i{display:block;width:24px;height:24px}
      section{height:8px;background:#ff6500}
      b{position:absolute;width:50px;height:30px;background:#3a40ed}
    </style><header>${'<i></i>'.repeat(10)}</header><section></section>`);
    await page.evaluate(()=>{
      const bits = [...document.querySelectorAll('i')], bar = document.querySelector('section');
      const cards = Array.from({length:48}, (_,i)=>{
        const card=document.createElement('b');
        card.style.left=(8 + i%8*80)+'px';
        card.style.top=(44 + Math.floor(i/8)*52)+'px';
        document.body.append(card);
        const a=card.animate({transform:['translateX(0px)','translateX(20px)'],opacity:[.3,1]},
          {duration:1000,iterations:Infinity,direction:'alternate',delay:-31*i});
        a.pause();
        return {card,a};
      });
      window.seek90 = frame => {
        for (const {a} of cards) a.currentTime = (frame-1)*1000/60;
        for (let i=0;i<bits.length;i++) bits[i].style.background = frame & (1 << i) ? '#000' : '#fff';
        bar.style.width=(40+frame)+'px';
        return [bar.offsetWidth, cards[0].card.getBoundingClientRect().x,
          ...bits.map(el=>[el.getAttribute('style'),el.style.cssText])];
      };
    });
    await messages(page);
    const snapshots=[], xs=new Set(), hostKiB = [pss()];
    for (let i=1;i<=180;i++) {
      const state=await page.evaluate(i=>window.seek90(i),i);
      assert.equal(state[0],40+i); xs.add(state[1]);
      const rgb=colors(await page.screenshot(),640,360);
      for (let j=0;j<10;j++) assert.equal(rgb.readUIntBE(3*(12*640+24*j+12),3),i & 1<<j ? 0 : 0xffffff);
      assert.equal(rgb.readUIntBE(3*(28*640+40+i-2),3),0xff6500);
      assert.equal(rgb.readUIntBE(3*(28*640+40+i+2),3),0xffffff);
      if (i % 45 === 0) hostKiB.push(pss());
      if (ref) {
        assert.deepEqual(state,ref.snapshots[i-1].state);
        assert(rgb.equals(ref.snapshots[i-1].rgb), 'different RGB at frame '+i);
      } else snapshots.push({state,rgb});
    }
    assert(xs.size>10);
    const data=await heldFrames(page,ref?.snapshots ?? snapshots);
    if (ref) assert(data.every((s,i)=>s===ref.data[i]),'changed PNG payloads');
    assert.deepEqual(errors,[]);
    await page.close();
    await new Promise(resolve=>setTimeout(resolve,250));
    hostKiB.push(pss());
    console.log('Checked mixed Unicode, delayed and stale ACKs,',data.length,'distinct held PNGs, bytes',
      data.map(s=>s.length).join(','),'host KiB before/45/90/135/180/closed',hostKiB.join(','));
    console.log(native?'native':'node',root,180,'complete frames',xs.size,'x positions');
    return {snapshots,data};
  } finally {
    await browser?.close();
    if (host.exitCode===null && host.signalCode===null) {
      const exited=once(host,'exit');
      host.kill(); await exited;
    }
  }
}
for (const native of [false,true]) {
  const ref = await sample(native,'.inline-base');
  await sample(native,'.inline-candidate',ref);
}
