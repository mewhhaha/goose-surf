// setup(n) builds the page. run(n) is timed, up to the end of the next layout.
// With `resize`, the timed step is a window resize. The functions run in the page.
const list = (css, row) => `n => {
  document.head.innerHTML = \`<style>${css}</style>\`;
  document.body.innerHTML = '<main>' + Array.from({ length: n }, (_, i) => \`${row}\`).join('') + '</main>';
}`;
const text = 'the quick brown fox jumps over the lazy dog';
const rows = `<div class=row id=r\${i}>row \${i} ${text}</div>`;
const toggle = (sel, cls) => `() => { document.querySelector('${sel}').classList.toggle('${cls}'); }`;
const vars = `n => {
  const names = Array.from({ length: n }, (_, i) => \`--v\${i}: \${i}px\`).join(';');
  document.head.innerHTML = \`<style>:root { \${names} } body { -webkit-text-size-adjust: 100%; -webkit-tap-highlight-color: red; }
    .b { appearance: button; user-select: none; transition: color .15s, background-color .15s; color: #333; } .dark .c { color: #eee; }</style>\`;
  document.body.innerHTML = Array.from({ length: 400 }, (_, i) => \`<p><a class=b>button \${i}</a></p>\`).join('');
}`;

export const cases = {
  // CSS-in-JS in production mode: one style element, rules inserted one by one
  'insert-rule': { sizes: [200, 400, 800], setup: `() => { document.head.append(document.createElement('style')); }`,
    run: `n => { const s = document.styleSheets[0]; for (let i = 0; i < n; i++) s.insertRule(\`.c\${i}{display:flex;padding:\${i}px;color:hsl(\${i},50%,40%);}\`, s.cssRules.length); }` },
  'edit-rule': { sizes: [200, 400, 800], setup: `n => { document.head.innerHTML = '<style>' + Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px}\`).join('') + '</style>'; document.styleSheets[0].cssRules[0].style.color = 'blue'; }`,
    run: `() => { const r = document.styleSheets[0].cssRules[0]; for (let i = 0; i < 20; i++) r.style.color = i % 2 ? 'red' : 'blue'; }` },
  // A minified sheet, without and with the comment that names its source map
  'sheet': { sizes: [2000, 4000, 8000], run: `n => { const s = document.createElement('style'); s.textContent = Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px;color:rgb(0,0,0)}\`).join(''); document.head.append(s); }` },
  'sheet-with-map': { sizes: [2000, 4000, 8000], run: `n => { const s = document.createElement('style'); s.textContent = Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px;color:rgb(0,0,0)}\`).join('') + '/*# sourceMappingURL=x.css.map */'; document.head.append(s); }` },
  // 400 buttons with a transition; n custom properties on :root
  'variables-resize': { sizes: [150, 300, 600], setup: vars, resize: true },
  'variables-class': { sizes: [150, 300, 600], setup: vars, run: `() => { document.body.classList.toggle('dark'); getComputedStyle(document.body).color; }` },
  'computed-all': { sizes: [100, 200, 400], setup: vars, run: `() => { const c = getComputedStyle(document.body); let k = 0; for (let i = 0; i < c.length; i++) k += c.getPropertyValue(c[i]).length; }` },
  'theme-transitions': { sizes: [250, 500, 1000], setup: list('button { transition: color .2s, background-color .2s, border-color .2s; color: #222; background: #eee } .dark button { color: #eee; background: #222; border-color: #555 }', '<button>Go</button>'),
    run: `() => { document.body.classList.add('dark'); getComputedStyle(document.body).color; return new Promise(done => setTimeout(done, 0)); }` },
  // One element changes in a list
  'has-next': { sizes: [500, 1000, 2000], setup: list('.row:has(+ .sel) { color: red }', rows), run: toggle('#r5', 'sel') },
  'has-plain': { sizes: [500, 1000, 2000], setup: list('.sel { color: red }', rows), run: toggle('#r5', 'sel') },
  'later-siblings': { sizes: [500, 1000, 2000], setup: list('.sel ~ .row { color: red }', rows), run: toggle('#r5', 'sel') },
  'nth-of': { sizes: [500, 1000, 2000], setup: list('.row:nth-child(even of :not(.done)) { color: red }', rows), run: toggle('#r5', 'done') },
  'nth-plain': { sizes: [500, 1000, 2000], setup: list('.row:nth-child(even) { color: red }', rows), run: toggle('#r5', 'done') },
  'paint-background-color': { sizes: [600, 1200, 2400], setup: list('.hot { background-color: #fe9 }', rows), run: toggle('#r5', 'hot') },
  'paint-background': { sizes: [600, 1200, 2400], setup: list('.hot { background: #fe9 }', rows), run: toggle('#r5', 'hot') },
  'text-edit': { sizes: [600, 1200, 2400], setup: list('', rows), run: `() => { document.querySelector('#r5').firstChild.data = 'edited'; }` },
  'text-edit-one-flex': { sizes: [600, 1200, 2400], setup: list('#r0 { display: flex }', rows), run: `() => { document.querySelector('#r5').firstChild.data = 'edited'; }` },
  'text-edit-one-relative': { sizes: [600, 1200, 2400], setup: list('#r0 { position: relative }', rows), run: `() => { document.querySelector('#r5').firstChild.data = 'edited'; }` },
  'hide-one': { sizes: [600, 1200, 2400], setup: list('.gone { display: none }', rows), run: toggle('#r5', 'gone') },
  // CSS-in-JS in development mode: a style element for each rule
  'style-elements': { sizes: [200, 400, 800], run: `n => { for (let i = 0; i < n; i++) { const s = document.createElement('style'); s.append(\`.c\${i}{display:flex;padding:\${i}px;color:hsl(\${i},50%,40%);}\`); document.head.append(s); } }` },
  // ... or a text node for each rule
  'style-text-nodes': { sizes: [200, 400, 800], setup: `() => { document.head.append(document.createElement('style')); }`, run: `n => { const s = document.querySelector('style'); for (let i = 0; i < n; i++) s.append(\`.c\${i}{display:flex;padding:\${i}px;color:hsl(\${i},50%,40%);}\`); }` },
  // A component mounts: one new rule, then the layout is read. n rules are there already
  'insert-rule-and-read': { sizes: [500, 1000, 2000], setup: `n => { document.head.innerHTML = '<style>' + Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i % 9}px;color:hsl(\${i},50%,40%)}\`).join('') + '</style>'; document.body.innerHTML = '<div>text</div>'.repeat(1000); }`,
    run: `n => { const s = document.styleSheets[0]; for (let i = 0; i < 10; i++) { s.insertRule(\`.x\${i}{color:red}\`, s.cssRules.length); document.body.offsetHeight; } }` },
  // A linked sheet whose custom properties hold pictures, as in Bootstrap
  'linked-sheet': { sizes: [2000, 4000, 8000], run: `n => new Promise(done => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = done; l.href = URL.createObjectURL(new Blob([':root{--v:red}.i{background-image:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)}' + Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px;color:rgb(0,0,0)}\`).join('')], { type: 'text/css' })); document.head.append(l); })` },
  'linked-sheet-url-variable': { sizes: [2000, 4000, 8000], run: `n => new Promise(done => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = done; l.href = URL.createObjectURL(new Blob([':root{--v:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)}' + Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px;color:rgb(0,0,0)}\`).join('')], { type: 'text/css' })); document.head.append(l); })` },
  // Text with automatic hyphens; the first word changes, n paragraphs
  'hyphens-auto': { sizes: [50, 100, 200], setup: list('p { width: 300px; hyphens: auto }', '<p lang=en>paragraph number international communication understanding development administration ' + `${text} `.repeat(6) + '</p>'), run: `() => { document.querySelector('main').style.fontSize = '17px'; }` },
  'hyphens-manual': { sizes: [50, 100, 200], setup: list('p { width: 300px }', '<p lang=en>paragraph number international communication understanding development administration ' + `${text} `.repeat(6) + '</p>'), run: `() => { document.querySelector('main').style.fontSize = '17px'; }` },
  'set-many-variables': { sizes: [100, 200, 400], run: `n => { const s = document.documentElement.style; for (let i = 0; i < n; i++) s.setProperty('--v' + i, i + 'px'); }` },
  'grid-text-edit': { sizes: [100, 200, 400], setup: list('main { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px } .row { display: flex; flex-direction: column }', '<div class=row><b>title</b><span>' + text + '</span><i>x</i></div>'), run: `() => { document.querySelector('b').firstChild.data = 'edited'; }` },
  'container-flip': { sizes: [100, 200, 400], setup: list('.row { container-type: inline-size; width: 300px } .wide .row { width: 500px } @container (min-width: 400px) { b { color: red; font-size: 20px } }', '<div class=row><b>title</b> <span>' + text + '</span></div>'), run: `() => { document.body.classList.add('wide'); }` },
  // What recorders and picture tools do: read every rule of a sheet
  'read-rules': { sizes: [2000, 4000, 8000], setup: `n => { const s = document.createElement('style'); s.textContent = Array.from({ length: n }, (_, i) => \`.c\${i}{display:flex;padding:\${i}px;color:rgb(0,0,0)}\`).join(''); document.head.append(s); }`,
    run: `() => { window.count = document.styleSheets[0].cssRules.length; }` },
};
