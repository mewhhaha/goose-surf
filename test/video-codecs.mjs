// Exercise actual bitstreams in both directions. A private codec round trip
// alone cannot establish that the emitted packets work in other decoders.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

// Exercise the prelude parser without relying on a decoder accepting a
// synthetic frame. The first block is one tick before its cluster time.
function checkWebM() {
  const source = readFileSync(new URL('../src/web/3-m-video.js', import.meta.url), 'utf8');
  const parse = new Function('$', 'K', source + '\nreturn {videoWebM, webmTracks, budget: () => webmBudget};');
  const {videoWebM, webmTracks, budget} = parse({symbol:Symbol, videoCodec:() => 2}, {});
  const header = [0x1a,0x45,0xdf,0xa3,0x87,0x42,0x82,0x84,119,101,98,109];
  const info = [0x15,0x49,0xa9,0x66,0x80];
  const tracks = [0x16,0x54,0xae,0x6b,0x97,0xae,0x95,0x83,0x81,1,0xd7,0x81,1,
    0x86,0x85,86,95,86,80,56,0xe0,0x86,0xb0,0x81,16,0xba,0x81,16];
  const cluster = [0x1f,0x43,0xb6,0x75,0xff];
  const block = [0xa3,0x85,0x81,0xff,0xff,0x80,9], time = [0xe7,0x81,3];
  const film = (data, size = [0xff]) => Uint8Array.from([
    ...header,0x18,0x53,0x80,0x67,...size,...info,...tracks,...cluster,...data,
  ]);
  const unknown = [1,255,255,255,255,255,255,255];
  const regular = videoWebM(film([...time,...block], unknown));
  const remaining = budget();
  assert.deepEqual(regular.times, [0.002]);
  assert.deepEqual(videoWebM(film([...block,...time])).times, regular.times);
  assert.equal(budget(), remaining);
  assert.deepEqual(videoWebM(film([...time,...block,...cluster,...block,...time])).times, [0.002,0.002]);
  // One less than the unknown size, and a timestamp in the next element.
  assert.throws(() => webmTracks(film([...time,...block], [...unknown.slice(0,7),254])), TypeError);
  assert.throws(() => webmTracks(film([...time,0xa3,0x81,0x81,0x40,1,0x80])), TypeError);
  assert.throws(() => videoWebM(film([...time,0xa3,0xff,0x81,1,2,128,9])), TypeError);
  assert.throws(() => videoWebM(film([...time,0xa3,0x81,0x40])), TypeError);
  // An AV1 film can have its sequence header only in the track's description.
  const av1 = new Function('$', 'K', source + '\nreturn videoWebM;')({symbol:Symbol, videoCodec:() => 16}, {});
  const entry = [0xae,0x9c,0x83,0x81,1,0xd7,0x81,1,0x86,0x85,86,95,65,86,49,
    0x63,0xa2,0x86,0x81,0,0,0,10,7,0xe0,0x86,0xb0,0x81,16,0xba,0x81,16];
  entry[1] = 0x80+entry.length-2;
  const {codec, packet} = av1(Uint8Array.from([...header,0x18,0x53,0x80,0x67,0xff,...info,
    0x16,0x54,0xae,0x6b,0x80+entry.length,...entry,...cluster,...time,...block]));
  assert.equal(codec, 4);
  assert.deepEqual([...new Uint8Array(packet(0,true))], [10,7,9]);
  assert.deepEqual([...new Uint8Array(packet(0,false))], [9]);
}
checkWebM();

const deps = resolve(process.env.KITESURF_TEST_DEPS ?? join(homedir(), '.cache/kitesurf-goose-deps'));
const { chromium } = createRequire(deps + '/')('playwright-core');
const server = createServer((req,res) => {
  res.setHeader('content-type','text/html');
  res.end('<!doctype html><title>Frame exchange</title>');
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const url = 'http://127.0.0.1:' + server.address().port;
const bin = process.env.KS_HOST || 'out/ks-serve';
const host = spawn(bin,['--port','0','--engine',resolve(bin,'../ks-engine'),'--assets',resolve(bin,'../assets')],{stdio:['ignore','pipe','inherit']});
const formats = [{codec:'vp8'},{codec:'vp09.00.10.08'},{codec:'av01.0.04M.08'},...['avc','annexb'].map(format => ({codec:'avc1.42001e',avc:{format}}))];

async function exchange(source,destination,format,relay) {
  let packets = await source.evaluate(async format => {
    const packets = [];
    let error;
    const encoder = new VideoEncoder({error:e => { error = e; },output(chunk,meta) {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      const desc = meta.decoderConfig?.description;
      packets.push({timestamp:chunk.timestamp,type:chunk.type,data:[...bytes],
        description:desc ? [...new Uint8Array(desc)] : null});
    }});
    encoder.configure({...format,width:64,height:48,bitrate:600000,framerate:25,latencyMode:'realtime'});
    for (let i=0;i<3;i++) {
      const bytes = new Uint8Array(64*48*4);
      for (let j=0;j<64*48;j++) {
        const channel = j%64 < 32 ? i : (i+1)%3;
        bytes[4*j+channel] = 255;
        bytes[4*j+3] = 255;
      }
      const frame = new VideoFrame(bytes,{format:'RGBA',codedWidth:64,codedHeight:48,timestamp:i*40000});
      encoder.encode(frame,{keyFrame:!i});
      frame.close();
    }
    await encoder.flush();
    if (error) throw error;
    encoder.close();
    return packets;
  },format);
  assert.equal(packets.length,3);
  assert.equal(packets[0].type,'key');
  assert.equal(!!packets[0].description,format.avc?.format === 'avc');
  if (relay) {
    // For formats with no Surf decoder, pass real packets
    // through its WebCodecs objects, then decode the returned bytes in Chromium.
    const copied = await relay.evaluate(packets => packets.map(p => {
      const chunk = new EncodedVideoChunk({...p,data:new Uint8Array(p.data)});
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      return {...p,type:chunk.type,timestamp:chunk.timestamp,data:[...data]};
    }),packets);
    assert.deepEqual(copied,packets);
    packets = copied;
  }
  const results = await destination.evaluate(async ({packets,codec}) => {
    const frames = [];
    let error;
    const decoder = new VideoDecoder({error:e => { error = e; },output:frame => frames.push(frame)});
    decoder.configure({codec,description:packets[0].description ? new Uint8Array(packets[0].description) : undefined});
    for (const p of packets) decoder.decode(new EncodedVideoChunk({...p,data:new Uint8Array(p.data)}));
    await decoder.flush();
    if (error) throw error;
    decoder.close();
    const results = [];
    for (const frame of frames) {
      const data = new Uint8Array(frame.allocationSize({format:'RGBA'}));
      const [plane] = await frame.copyTo(data,{format:'RGBA'});
      const pixel = x => [...data.slice(plane.offset+plane.stride*20+4*x,plane.offset+plane.stride*20+4*x+4)];
      results.push([frame.timestamp,frame.visibleRect.width,frame.visibleRect.height,pixel(16),pixel(48)]);
      frame.close();
    }
    return results;
  },{packets,codec:format.codec});
  assert.equal(results.length,3);
  for (const [i,row] of results.entries()) {
    assert.deepEqual(row.slice(0,3),[i*40000,64,48]);
    for (const [j,rgba] of row.slice(3).entries()) {
      assert.equal(rgba[3],255);
      for (let c=0;c<3;c++) assert.ok(c===(i+j)%3 ? rgba[c]>210 : rgba[c]<45,JSON.stringify(row));
    }
  }
}

// The two ports are cross-origin but same-site. A frame crosses the
// boundary only if both documents ask for site-keyed agent clusters.
async function checkCluster(browser,siteKeyed) {
  const serve = (req,res) => {
    res.setHeader('content-type','text/html');
    if (siteKeyed) res.setHeader('Origin-Agent-Cluster','?0');
    res.end(`<!doctype html><script>
    onmessageerror = e => parent.postMessage(['messageerror',originAgentCluster], '*');
    onmessage = e => parent.postMessage(['message',originAgentCluster,e.data.timestamp], '*');
    </script>`);
  };
  const servers = [createServer(serve),createServer(serve)];
  const page = await browser.newPage();
  try {
    for (const s of servers) await new Promise(resolve => s.listen(0,'127.0.0.1',resolve));
    const [main,remote] = servers.map(s => 'http://127.0.0.1:'+s.address().port);
    await page.goto(main);
    const result = await page.evaluate(async remote => {
      const iframe = document.createElement('iframe');
      const loaded = new Promise(resolve => iframe.onload = resolve);
      iframe.src = remote;
      document.body.appendChild(iframe);
      await loaded;
      const frame = new VideoFrame(new Uint8Array(16),{format:'RGBA',codedWidth:2,codedHeight:2,timestamp:123});
      const answer = new Promise((resolve,reject) => {
        onmessage = e => { if (e.origin === remote) resolve(e.data); };
        setTimeout(() => reject(new Error('Missing reply')),3000);
      });
      iframe.contentWindow.postMessage(frame,remote);
      frame.close();
      return [originAgentCluster,...await answer];
    },remote);
    assert.deepEqual(result,siteKeyed ? [false,'message',false,123] : [true,'messageerror',true]);
  } finally {
    await page.close();
    for (const s of servers) s.close();
  }
}

// Films with rare features: pictures that change size and refer to others of
// another size, hidden ones, tiles, segments, no loss. Each has the SHA-256
// of all its pictures as libvpx 1.12.0 decodes them. Some were made by changing
// headers, so bytes are left over in them, which Chromium refuses.
// The H.264 films are Annex B with a delimiter before each picture, and their
// pictures are those of FFmpeg in the order of the screen.
async function checkFilms(browser,file) {
  const films = JSON.parse(readFileSync(new URL('fixtures/'+file, import.meta.url), 'utf8'));
  const page = await browser.newPage();
  await page.goto(url);
  for (const {name,codec = 'vp09.00.10.08',film,sha256} of films) {
    const got = await page.evaluate(async ([film,codec]) => {
      const bytes = Uint8Array.from(atob(film), c => c.charCodeAt(0)), view = new DataView(bytes.buffer);
      const frames = [];
      let error;
      const decoder = new VideoDecoder({error:e => { error = e; },output:frame => frames.push(frame)});
      decoder.configure({codec});
      const packets = [];
      if (codec.startsWith('avc')) {
        const starts = [];
        for (let i=0;i+4<bytes.length;i++) if (view.getUint32(i) === 1 && bytes[i+4] === 9) starts.push(i);
        for (const [i,at] of starts.entries()) packets.push(bytes.subarray(at,starts[i+1]));
      } else {
        for (let at=32,size;at<bytes.length;at+=12+size) {
          size = view.getUint32(at,true);
          packets.push(bytes.subarray(at+12,at+12+size));
        }
      }
      for (const [n,data] of packets.entries())
        decoder.decode(new EncodedVideoChunk({type:n ? 'delta' : 'key',timestamp:n*40000,data}));
      await decoder.flush().catch(e => { error ??= e; });
      if (error) return error.name+': '+error.message;
      const parts = [];
      for (const frame of frames) {
        const data = new Uint8Array(frame.allocationSize());
        await frame.copyTo(data);
        frame.close();
        parts.push(data);
      }
      const hash = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
      return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
    },[film,codec]);
    assert.equal(got,sha256,name);
  }
  await page.close();
  return films.length;
}

let goose, chrome;
try {
  const lines = createInterface({input:host.stdout});
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
  if (!endpoint) throw Error('No browser endpoint from host');
  goose = await chromium.connectOverCDP(endpoint);
  const a = await goose.newPage();
  await a.goto(url);
  const disabled = process.argv.includes('--no-video');
  // The decoders are written in Goose. There are no encoders.
  const decodes = () => !disabled;
  for (const f of formats) {
    const support = await a.evaluate(async f => [
      (await VideoEncoder.isConfigSupported({...f,width:64,height:48})).supported,
      (await VideoDecoder.isConfigSupported(f)).supported
    ],f);
    assert.deepEqual(support,[false,decodes(f)],f.codec);
  }
  if (!disabled) {
    console.log('ok', await checkFilms(goose,'vp9.json'), 'VP9 films match libvpx');
    console.log('ok', await checkFilms(goose,'h264.json'), 'H.264 films match FFmpeg');
    console.log('ok', await checkFilms(goose,'av1.json'), 'AV1 films match dav1d');
  }
  if (!disabled || process.env.CHROMIUM) {
    chrome = await chromium.launch({executablePath:process.env.CHROMIUM});
    const b = await chrome.newPage();
    await b.goto(url);
    for (const br of [goose,chrome]) {
      await checkCluster(br,false);
      await checkCluster(br,true);
    }
    console.log('Both browsers agree on origin-keyed and site-keyed frame delivery');
    for (const f of formats) {
      if (decodes(f)) {
        await exchange(b,a,f);
        console.log('ok Chromium encode, Goose decode',f.codec,f.avc?.format ?? '');
      } else {
        await exchange(b,b,f,a);
        console.log('ok Chromium encode, Goose chunk copy, Chromium decode',f.codec);
      }
    }
  }
} finally {
  await chrome?.close();
  await goose?.close();
  host.kill();
  server.close();
}
