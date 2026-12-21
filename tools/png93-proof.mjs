import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { colors } from './reference-png.mjs';
import { inlineImageLifetime } from '../test/inline-image-lifetime.mjs';
const digest=raw=>createHash('sha256').update(raw).digest('hex');

export async function controls(page,context){
  await inlineImageLifetime({page,context,reference:true});
  const image=digest(colors(await page.screenshot(),96,32));
  assert.equal(image,'101e0770c687321bdb78c1240a5edc89b365a33c72edffda43fbd5223a302060');
  await page.goto('data:text/html,<!doctype html><body></body>');
  await page.setContent('<!doctype html><style>body{margin:0}img{float:left;width:32px;height:32px}</style><body></body>');
  await page.evaluate(async ()=>{
    const source='<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 64 32">'+
      '<view id="a" viewBox="0 0 32 32"/><view id="b" viewBox="32 0 32 32"/>'+
      '<rect width="32" height="32" fill="#13579b"/><rect x="32" width="32" height="32" fill="#28ac51"/></svg>';
    window.svg='data:image/svg+xml,'+encodeURIComponent(source);
    window.eventCount=0;
    window.assignAndDecode=async (node,url)=>{
      const loaded=new Promise((resolve,reject)=>{
        node.onload=()=>{ eventCount++;resolve(); };
        node.onerror=()=>reject(new Error('image did not load'));
      });
      node.src=url;
      await Promise.all([node.decode(),loaded]);
      if(!node.complete || node.currentSrc!==url)throw new Error('wrong URL or incomplete image');
    };
    window.pics=Array.from({length:3},()=>document.body.appendChild(new Image()));
    for(const [i,fragment] of ['a','b','a'].entries()) await assignAndDecode(pics[i],svg+'#'+fragment);
  });
  const read=async()=>{
    const rgb=colors(await page.screenshot(),96,32);
    const row=await page.evaluate(()=>[eventCount,...pics.map(n=>[n.currentSrc.slice(-2),n.naturalWidth,n.naturalHeight])]);
    return {state:row,hash:digest(rgb),center:[16,48,80].map(x=>rgb.readUIntBE(3*(x+16*96),3))};
  };
  const before=await read();
  await page.evaluate(async ()=>{
    const tile=document.createElement('canvas');
    tile.width=320;tile.height=200;
    const ink=tile.getContext('2d');
    ink.fillStyle='#13579b';ink.fillRect(0,0,320,200);
    const png=tile.toDataURL();
    for(let n=0;n<12;n++)await assignAndDecode(new Image(),png+'#'+n);
    await Promise.all(pics.map(n=>n.decode()));
  });
  const retained=await read();
  await page.evaluate(()=>assignAndDecode(pics[2],svg+'#b'));
  const reloaded=await read();
  console.log(JSON.stringify({image,before,retained,reloaded}));
  for (const [data,events,fragment]of [[before,3,'a'],[retained,15,'a'],[reloaded,16,'b']]){
    assert.deepEqual(data.state,[events,['#a',32,32],['#b',32,32],['#'+fragment,32,32]]);
    assert.deepEqual(data.center,[0x13579b,0x28ac51,fragment==='a'?0x13579b:0x28ac51]);
  }
  assert.equal(before.hash,retained.hash);
}
