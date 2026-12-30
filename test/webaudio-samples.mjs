// Offline sound, sample for sample: each graph must give the bits it always gave.
// The checksums are those of the interpreted loops that the native ones replaced.
// Change one only when its sound is meant to change. `--print` shows the ones of
// this build. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples'), 'package.json'))('playwright-core');

// Runs in the page. Each graph gets a context, its destination and a buffer of noise.
const graphs = () => {
  const RATE = 44100, noise = (c, channels, length, rate = RATE, seed = 1) => {
    const b = c.createBuffer(channels, length, rate);
    for (let k = 0; k < channels; k++) { const d = b.getChannelData(k); for (let i = 0; i < length; i++) d[i] = (seed = seed * 48271 % 2147483647) / 1073741824 - 1; }
    return b;
  };
  const play = (c, b, o = {}, ...when) => { const s = new AudioBufferSourceNode(c, { buffer: b, ...o }); s.start(...when); return s; };
  const tone = (c, type, frequency, detune = 0, start = 0, stop) => { const o = new OscillatorNode(c, { type, frequency, detune }); o.start(start); if (stop !== undefined) o.stop(stop); return o; };
  const all = {};
  for (const type of ['sine', 'square', 'sawtooth', 'triangle']) {
    all[type] = c => tone(c, type, 440).connect(c.destination);
    all[type + ' detuned'] = c => tone(c, type, 311.1, 37.5, 10.4 / RATE, 700.6 / RATE).connect(c.destination);
    all[type + ' high'] = c => tone(c, type, -12345.6).connect(c.destination);
    all[type + ' swept'] = c => { const o = tone(c, type, 100); o.frequency.setValueAtTime(100, 0); o.frequency.exponentialRampToValueAtTime(9000, .02); o.detune.setValueAtTime(0, .01); o.detune.linearRampToValueAtTime(-900, .03); o.connect(c.destination); };
  }
  all['sine modulated'] = c => { const o = tone(c, 'sine', 700), m = tone(c, 'triangle', 90), g = new GainNode(c, { gain: 300 }); m.connect(g).connect(o.frequency); o.connect(c.destination); };
  all.wave = c => { const o = new OscillatorNode(c, { frequency: 333, detune: 5, periodicWave: c.createPeriodicWave([0, .3, 0, .2, -.1], [0, 1, .5, .25, .7]) }); o.start(); o.connect(c.destination); };
  all['wave as given'] = c => { const o = new OscillatorNode(c, { frequency: 2333, periodicWave: new PeriodicWave(c, { imag: [0, 0, 1, .1], disableNormalization: true }) }); o.start(); o.connect(c.destination); };
  all.sum = c => { for (let i = 0; i < 5; i++) tone(c, 'sine', 200 + i * 77).connect(new GainNode(c, { gain: .3 - i / 10 })).connect(c.destination); };
  all['gain ramp'] = c => { const g = new GainNode(c); g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(1.5, .02); g.gain.setTargetAtTime(.1, .02, .005); play(c, noise(c, 2, 2000)).connect(g).connect(c.destination); };
  all['gain by sound'] = c => { const g = new GainNode(c, { gain: .5 }); tone(c, 'sine', 50).connect(g.gain); play(c, noise(c, 2, 2000)).connect(g).connect(c.destination); };
  all['gain huge'] = c => play(c, noise(c, 1, 2000)).connect(new GainNode(c, { gain: 3e38 })).connect(new GainNode(c, { gain: 100 })).connect(new GainNode(c, { gain: 0 })).connect(c.destination);
  for (const [from, to] of [[1, 2], [2, 1], [4, 1], [6, 1], [4, 2], [6, 2], [1, 6], [2, 6], [4, 6], [6, 4], [3, 2]]) for (const how of ['speakers', 'discrete'])
    all[`mix ${from} to ${to} ${how}`] = c => { const g = new GainNode(c, { channelCount: to, channelCountMode: 'explicit', channelInterpretation: how }); play(c, noise(c, from, 900)).connect(g); g.connect(c.destination); };
  const buffers = { plain: [{}], late: [{}, 100.3 / RATE], offset: [{}, 0, 200.25 / RATE, 500 / RATE], slow: [{ playbackRate: .37 }], fast: [{ playbackRate: 2.71, detune: 50 }],
    loop: [{ loop: true }], 'loop part': [{ loop: true, loopStart: 100.5 / RATE, loopEnd: 333.25 / RATE, playbackRate: 1.5 }], back: [{ playbackRate: -1 }, 0, 900 / RATE],
    'back loop': [{ playbackRate: -.8, loop: true, loopStart: 50 / RATE, loopEnd: 400 / RATE }, 0, 300 / RATE], 'loop past the end': [{ loop: true, loopStart: 5, loopEnd: 6, playbackRate: .3 }],
    still: [{ playbackRate: 0 }], 'far too fast': [{ detune: 3e38 }], 'fast loop': [{ detune: 3e38, loop: true }], 'nothing times infinity': [{ playbackRate: 0, detune: 3e38 }], 'loop limited': [{ loop: true, playbackRate: 3.3 }, 0, .001, .02] };
  for (const [name, [o, ...when]] of Object.entries(buffers)) all['buffer ' + name] = c => play(c, noise(c, 2, 1000), o, ...when).connect(c.destination);
  all['buffer of another rate'] = c => play(c, noise(c, 1, 1000, 22050)).connect(c.destination);
  all['buffer sped up'] = c => { const s = play(c, noise(c, 1, 3000)); s.playbackRate.setValueAtTime(.5, 0); s.playbackRate.linearRampToValueAtTime(3, .03); s.connect(c.destination); };
  for (const type of ['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass'])
    all['filter ' + type] = c => play(c, noise(c, 2, 1500)).connect(new BiquadFilterNode(c, { type, frequency: 1800, Q: 2.5, gain: 7, detune: 30 })).connect(c.destination);
  all['filter swept'] = c => { const f = new BiquadFilterNode(c, { Q: 8 }); f.frequency.setValueAtTime(100, 0); f.frequency.exponentialRampToValueAtTime(12000, .03); play(c, noise(c, 2, 1500)).connect(f).connect(c.destination); };
  all['filter unstable'] = c => play(c, noise(c, 1, 1500)).connect(new BiquadFilterNode(c, { type: 'lowpass', frequency: 5000, Q: -400 })).connect(c.destination);
  all['filter ringing'] = c => play(c, noise(c, 1, 30)).connect(new BiquadFilterNode(c, { frequency: 3000, Q: 30 })).connect(c.destination);
  for (const [sound, response, length] of [[1, 1, 700], [2, 1, 1500], [1, 2, 3000], [2, 2, 9000], [2, 4, 1100]])
    all[`echo ${sound} ${response} ${length}`] = c => play(c, noise(c, sound, 1200)).connect(new ConvolverNode(c, { buffer: noise(c, response, length, RATE, 5), disableNormalization: length === 1500 })).connect(c.destination);
  all.delay = c => { const d = new DelayNode(c, { delayTime: .0031 }), g = new GainNode(c, { gain: .6 }); play(c, noise(c, 2, 700)).connect(d).connect(g).connect(d); d.connect(c.destination); };
  all.panner = c => play(c, noise(c, 2, 1500)).connect(new PannerNode(c, { positionX: 2, positionZ: -1 })).connect(c.destination);
  all.constant = c => { const s = new ConstantSourceNode(c, { offset: .7 }); s.start(20 / RATE); s.connect(c.destination); };
  return all;
};
const measure = async graphs => {
  const out = {};
  for (const [name, make] of Object.entries((0, eval)(`(${graphs})`)())) {
    const c = new OfflineAudioContext(/ to [46]/.test(name) ? 6 : 2, /9000/.test(name) ? 24001 : 3001, 44100);
    make(c);
    const b = await c.startRendering();
    let h = 2166136261;
    for (let k = 0; k < b.numberOfChannels; k++) for (const v of new Uint32Array(b.getChannelData(k).buffer)) h = Math.imul(h ^ ((v & 0x7fffffff) > 0x7f800000 ? 1 : v), 16777619) ^ h >>> 13;
    out[name] = (h >>> 0).toString(16);
  }
  return out;
};
const right = {
  'sine': '20f73c2d',
  'sine detuned': '644905b1',
  'sine high': '32680c0e',
  'sine swept': 'b5a62b41',
  'square': '75e710d7',
  'square detuned': 'cdb0f958',
  'square high': '76ec3976',
  'square swept': '81e3675f',
  'sawtooth': '88c93e97',
  'sawtooth detuned': '5a8dc451',
  'sawtooth high': '75dc8e1',
  'sawtooth swept': 'be74bdf3',
  'triangle': '3bfdf77',
  'triangle detuned': '1cd43d83',
  'triangle high': '8179480b',
  'triangle swept': '92b6b358',
  'sine modulated': 'c0007596',
  'wave': 'bea59d18',
  'wave as given': '50a3f4fa',
  'sum': 'e17058a1',
  'gain ramp': '421a804e',
  'gain by sound': '6880ca2e',
  'gain huge': '683f3279',
  'mix 1 to 2 speakers': 'a1f60db2',
  'mix 1 to 2 discrete': 'ae0817e3',
  'mix 2 to 1 speakers': 'e4140f25',
  'mix 2 to 1 discrete': 'a1f60db2',
  'mix 4 to 1 speakers': '2095e5ef',
  'mix 4 to 1 discrete': 'a1f60db2',
  'mix 6 to 1 speakers': 'cfd209c0',
  'mix 6 to 1 discrete': 'a1f60db2',
  'mix 4 to 2 speakers': 'aa7bc0a7',
  'mix 4 to 2 discrete': '9f48e53d',
  'mix 6 to 2 speakers': '54496e7e',
  'mix 6 to 2 discrete': '9f48e53d',
  'mix 1 to 6 speakers': '6a9d6484',
  'mix 1 to 6 discrete': '38ab8ca9',
  'mix 2 to 6 speakers': '528d8d8c',
  'mix 2 to 6 discrete': '528d8d8c',
  'mix 4 to 6 speakers': '417df824',
  'mix 4 to 6 discrete': '7d64ca5e',
  'mix 6 to 4 speakers': 'b5d15ff4',
  'mix 6 to 4 discrete': '417df824',
  'mix 3 to 2 speakers': '9f48e53d',
  'mix 3 to 2 discrete': '9f48e53d',
  'buffer plain': '9f0670a3',
  'buffer late': '705f03ca',
  'buffer offset': '38ac5755',
  'buffer slow': '229264f1',
  'buffer fast': '958f2e00',
  'buffer loop': 'f8fde2e9',
  'buffer loop part': 'b636d56',
  'buffer back': '9b09669e',
  'buffer back loop': '6c9bc96',
  'buffer loop past the end': '2bec9061',
  'buffer still': 'c52901b0',
  'buffer far too fast': 'd1be74dd',
  'buffer fast loop': 'd1be74dd',
  'buffer nothing times infinity': '4a2df3b6',
  'buffer loop limited': 'fdc4fc77',
  'buffer of another rate': 'a4897338',
  'buffer sped up': 'cb0dd6ab',
  'filter lowpass': 'd61b5a8f',
  'filter highpass': '22bf8183',
  'filter bandpass': 'a4a2cf7b',
  'filter lowshelf': 'd42279c8',
  'filter highshelf': 'a2f33e59',
  'filter peaking': 'fae76b90',
  'filter notch': 'e1c495d3',
  'filter allpass': '4d2de46b',
  'filter swept': '7a35d360',
  'filter unstable': 'f61730cb',
  'filter ringing': '2b3bf84',
  'echo 1 1 700': '3af3f937',
  'echo 2 1 1500': 'a70ac0c0',
  'echo 1 2 3000': 'c948a2aa',
  'echo 2 2 9000': '2b379550',
  'echo 2 4 1100': 'dccf2286',
  'delay': '9d9f6b04',
  'panner': '87097acb',
  'constant': 'f1b89a5f',
};

const server = createServer((_, reply) => reply.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')).listen(0, '127.0.0.1');
await once(server, 'listening');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const got = await page.evaluate(`(${measure})(${JSON.stringify(String(graphs))})`);
  if (process.argv.includes('--print')) console.log(Object.entries(got).map(([k, v]) => `  '${k}': '${v}',`).join('\n'));
  else { assert.deepEqual(got, right); console.log('ok', Object.keys(got).length, 'sounds', native ? 'native' : 'node'); }
} finally { host.kill(); server.close(); }
process.exit();
