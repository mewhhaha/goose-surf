// Each case: what is measured at three sizes. `page(n)` is the body of the
// page, `run(n)` a function that the page times. Without `run`, the time is a
// PNG screenshot after a change of the page's background, less that of an
// empty page.
const canvas = '<canvas id=c width=1200 height=700></canvas><script>const x = c.getContext("2d")</script>';
const svg = attr => n => `<svg width=1200 height=760><filter id=shadow><feDropShadow dx=2 dy=2 stdDeviation=3 /></filter>
  <clipPath id=clip><rect width=1200 height=760 /></clipPath>${Array.from({ length: n }, (_, i) =>
    `<circle cx=${i * 37 % 1200} cy=${i * 53 % 760} r=4 fill=red ${attr} />`).join('')}</svg>`;
const photo = `<script>
  window.photo = (w, type) => {
    const c = document.createElement('canvas'), x = c.getContext('2d'), h = c.height = w * 3 / 4;
    c.width = w;
    let s = 5;
    const r = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    x.fillStyle = '#da7'; x.fillRect(0, 0, w, h);
    for (let i = 0; i < 400; i++) { x.fillStyle = 'hsl(' + Math.floor(r() * 360) + ',50%,50%)'; x.beginPath(); x.arc(r() * w, r() * h, r() * w / 12, 0, 7); x.fill(); }
    return new Promise(done => c.toBlob(done, type, .85));
  }</script>`;

export default {
  'svg-filter': { sizes: [2, 4, 8], unit: 'circles with a drop shadow', page: svg('filter=url(#shadow)') },
  'svg-opacity': { sizes: [100, 200, 400], unit: 'circles with opacity', page: svg('opacity=.7') },
  'svg-clip': { sizes: [25, 50, 100], unit: 'circles with a clip path', page: svg('clip-path=url(#clip)') },
  'canvas-clip': { sizes: [50, 100, 200], unit: 'fills cut to 60x60', page: () => canvas, run: n => {
    x.save(); x.beginPath(); x.rect(40, 40, 60, 60); x.clip(); x.fillStyle = '#08f';
    for (let i = 0; i < n; i++) x.fillRect(.5, .5, 1100, 600);
    x.restore();
  } },
  'canvas-image': { sizes: [300, 600, 1200], unit: 'px wide canvas, drawn 5 times unscaled', page: () => canvas, before: n => {
    window.o = document.createElement('canvas'); o.width = n; o.height = n * 7 / 12; o.getContext('2d').fillRect(0, 0, n, n);
  }, run: () => { for (let i = 0; i < 5; i++) x.drawImage(o, 0, 0); } },
  'canvas-scroll': { sizes: [5, 10, 20], unit: 'times 1200x700 onto itself', page: () => canvas, run: n => { for (let i = 0; i < n; i++) x.drawImage(c, -2, 0); } },
  'canvas-gradient': { sizes: [300, 600, 1200], unit: 'px wide fill', page: () => canvas, run: n => {
    const h = n * 7 / 12, g = x.createLinearGradient(0, 0, n, h);
    g.addColorStop(0, '#123'); g.addColorStop(1, '#a57'); x.fillStyle = g; x.fillRect(0, 0, n, h);
  } },
  'canvas-shadow': { sizes: [20, 40, 80], unit: 'px shadowBlur, 400x300 box', page: () => canvas, run: n => {
    x.save(); x.shadowBlur = n; x.shadowColor = '#000'; x.fillStyle = '#fff'; x.fillRect(300, 200, 400, 300); x.restore();
  } },
  'canvas-text': { sizes: [250, 500, 1000], unit: 'fillText of short labels', page: () => canvas, run: n => {
    x.font = '12px Arial'; x.fillStyle = '#000';
    for (let i = 0; i < n; i++) x.fillText('Label ' + i % 50, i % 1100, i * 7 % 690);
  } },
  'canvas-measure': { sizes: [500, 1000, 2000], unit: 'measureText of 50 labels', page: () => canvas, run: n => { for (let i = 0; i < n; i++) x.measureText('Label ' + i % 50); } },
  'canvas-colour': { sizes: [500, 1000, 2000], unit: 'writes of rgba(…,.5)', page: () => canvas, run: n => { for (let i = 0; i < n; i++) x.fillStyle = i & 1 ? 'rgba(1,2,3,.5)' : 'rgba(4,5,6,.5)'; } },
  'canvas-named': { sizes: [500, 1000, 2000], unit: 'writes of a named colour', page: () => canvas, run: n => { for (let i = 0; i < n; i++) x.fillStyle = i & 1 ? 'red' : 'steelblue'; } },
  'canvas-hex': { sizes: [500, 1000, 2000], unit: 'writes of #rgb, to compare', page: () => canvas, run: n => { for (let i = 0; i < n; i++) x.fillStyle = i & 1 ? '#f00' : '#48b'; } },
  'canvas-arc': { sizes: [500, 1000, 2000], unit: 'arc() calls, not painted', page: () => canvas, run: n => { for (let i = 0; i < n; i++) { x.beginPath(); x.arc(i % 1200, 50, 4, 0, 7); } } },
  'css-gradient': { sizes: [320, 640, 1280], unit: 'px wide 135deg gradient', page: n => `<div style="width:${n}px;height:${n * 5 / 8}px;background:linear-gradient(135deg,#204060,#a06080)"></div>` },
  'css-radial': { sizes: [320, 640, 1280], unit: 'px wide radial gradient', page: n => `<div style="width:${n}px;height:${n * 5 / 8}px;background:radial-gradient(#204060,#a06080)"></div>` },
  'jpeg': { sizes: [1000, 2000, 3000], unit: 'px wide JPEG, decoded', page: () => photo, before: async n => { window.blob = await photo(n, 'image/jpeg'); }, run: async () => {
    // Drawn and read back, as Chromium may put off decoding.
    const b = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = c.height = 1;
    const x = c.getContext('2d'); x.drawImage(b, 0, 0); x.getImageData(0, 0, 1, 1);
  } },
  'image-shrink': { sizes: [500, 1000, 2000], unit: 'px wide source of 20 pictures 240 px wide', page: () => photo + '<style>img{width:240px;height:180px}</style><main></main>', before: async n => {
    const url = URL.createObjectURL(await photo(n, 'image/jpeg'));
    document.querySelector('main').innerHTML = `<img src="${url}">`.repeat(20);
    await Promise.all([...document.images].map(i => i.decode()));
  } },
  'image-bytes': { sizes: [1000, 2000, 4000], unit: 'KB file through fetch()', page: () => '', run: async n => { const r = await fetch('/bytes?' + n + '&' + Math.random()); if ((await r.arrayBuffer()).byteLength !== n * 1024) throw Error('short'); } },
};
