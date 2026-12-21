// Compare decoded pixels and CSSOM state at the same times, independently
// of live delivery scheduling. No live capture or ACK changes here.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { colors } from '../reference-png.mjs';
const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS,'package.json'))('playwright-core');

async function sample(native,root,ref) {
  const host = spawn(native ? resolve(root,'out/ks-serve') : process.execPath,
    [...(native ? [] : ['host/ks-serve.mjs']),'--port','0','--engine',resolve(root,'out/ks-engine'),
      '--assets',resolve(root,'out/assets')], {stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const [line] = await once(host.stdout,'data',{signal:AbortSignal.timeout(10000)});
    browser = await chromium.connectOverCDP(/ws:\/\/\S+/.exec(String(line))[0]);
    const page = await browser.contexts()[0].newPage();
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
        const expected = (frame-1)*1000/60;
        for (const {a} of cards) a.currentTime = expected;
        for (const {a} of cards) {
          if (a.currentTime !== expected || a.playState !== 'paused') throw Error('changed held time');
        }
        for (let i=0;i<bits.length;i++) bits[i].style.background = frame & (1 << i) ? '#000' : '#fff';
        bar.style.width=(40+frame)+'px';
        return [bar.offsetWidth, cards[0].card.getBoundingClientRect().x,
          ...bits.map(el=>[el.getAttribute('style'),el.style.cssText])];
      };
    });
    const snapshots=[], xs=new Set();
    for (let i=1;i<=180;i++) {
      const state=await page.evaluate(i=>window.seek90(i),i);
      assert.equal(state[0],40+i); xs.add(state[1]);
      const rgb=colors(await page.screenshot(),640,360);
      for (let j=0;j<10;j++) assert.equal(rgb.readUIntBE(3*(12*640+24*j+12),3),i & 1<<j ? 0 : 0xffffff);
      assert.equal(rgb.readUIntBE(3*(28*640+40+i-2),3),0xff6500);
      assert.equal(rgb.readUIntBE(3*(28*640+40+i+2),3),0xffffff);
      if (ref) {
        assert.deepEqual(state,ref[i-1].state);
        assert(rgb.equals(ref[i-1].rgb), 'different RGB at frame '+i);
      } else snapshots.push({state,rgb});
    }
    assert(xs.size>10);
    assert.deepEqual(await page.evaluate(async () => {
      const raw = window.setTimeout, wall = Date.now;
      const order = [];
      try {
        Date.now = () => -1;
        window.setTimeout = () => { throw Error('unexpected use of public timer'); };
        await new Promise(resolve => {
          let other;
          requestAnimationFrame(t => {
            cancelAnimationFrame(other);
            order.push(t === document.timeline.currentTime);
            requestAnimationFrame(next => {
              order.push(next > t, next === document.timeline.currentTime, performance.now() >= next);
              resolve();
            });
          });
          other = requestAnimationFrame(() => order.push(false));
        });
      } finally {
        Date.now = wall;
        window.setTimeout = raw;
      }
      return order;
    }), [true,true,true,true]);
    assert.deepEqual(errors,[]);
    console.log(native?'native':'node',root,180,'complete frames',xs.size,'x positions');
    return snapshots;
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
  await sample(native,'.inline-serializer',ref);
  await sample(native,'.inline-candidate',ref);
}
