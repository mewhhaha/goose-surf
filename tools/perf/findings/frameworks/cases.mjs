// Small cases that show what the apps in apps/ lose time on. Each page puts its
// time in milliseconds (or its count) in window.R. `all` runs before every script.
export const all = `const time = (f, n = 1) => { f(-1); const a = performance.now(); for (let i = 0; i < n; i++) f(i); return +((performance.now() - a) / n).toFixed(3); };
const rows = (n, inner = '') => Array.from({ length: n }, (_, i) => '<div class="row"><span>row ' + i + '</span><b>x</b>' + inner + '</div>').join('');`;
export const cases = {
  'focus-has': {
    what: 'one insertion while a field has the focus and a rule holds :has(input:focus-visible); size = rows, each declares 50 variables',
    unit: 'ms per insertion', sizes: [500, 1000, 2000],
    page: n => `<style>.row{${Array.from({ length: 50 }, (_, i) => `--v${i}:${i}px`).join(';')}}.field:has(input:focus-visible){outline:1px solid blue}</style><div class="field"><input id="i"></div><div id="list"></div><p id="p"></p>
<script>list.innerHTML=rows(${n});i.focus();R=time(()=>{p.append(document.createElement('i'));getComputedStyle(p).color},20)</script>`,
  },
  'focus-has-off': {
    what: 'the same page without the :has() rule', unit: 'ms per insertion', sizes: [500, 1000, 2000],
    page: n => `<style>.row{${Array.from({ length: 50 }, (_, i) => `--v${i}:${i}px`).join(';')}}</style><div class="field"><input id="i"></div><div id="list"></div><p id="p"></p>
<script>list.innerHTML=rows(${n});i.focus();R=time(()=>{p.append(document.createElement('i'));getComputedStyle(p).color},20)</script>`,
  },
  'own-variables': {
    what: 'frames of one running transition while 100 elements with a transition each declare the variables; size = variables',
    unit: 'ms per frame, 16.7 is the least', sizes: [225, 450, 900],
    page: n => `<style>.c{${Array.from({ length: n }, (_, i) => `--v${i}:${i}px`).join(';')};transition:color .2s}</style><div id="list"></div><p id="p">x</p>
<script>list.innerHTML=rows(100).replaceAll('class="row"','class="row c"');window.R=undefined;(async()=>{for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);let s=0;const a=[];
for(let i=0;i<10;i++){const t=performance.now();list.style.color=i&1?'red':'blue';getComputedStyle(p).color;await new Promise(requestAnimationFrame);a.push(performance.now()-t)}R=+a.sort((x,y)=>x-y)[5].toFixed(1)})()</script>`,
  },
  'letter-paint': {
    what: 'a new opacity on one element, then a size is read, in a page with an unused ::first-letter rule; size = rows',
    unit: 'ms per change', sizes: [500, 1000, 2000],
    page: n => `<style>.never::first-letter{color:red}.row{display:flex}</style><div id="list"></div><p id="p">x</p>
<script>list.innerHTML=rows(${n});R=time(i=>{p.style.opacity=.5+(i&1)/4;p.offsetHeight},20)</script>`,
  },
  'letter-paint-off': {
    what: 'the same page without the ::first-letter rule', unit: 'ms per change', sizes: [500, 1000, 2000],
    page: n => `<style>.row{display:flex}</style><div id="list"></div><p id="p">x</p>
<script>list.innerHTML=rows(${n});R=time(i=>{p.style.opacity=.5+(i&1)/4;p.offsetHeight},20)</script>`,
  },
  'shadow-change': {
    what: 'a class changes inside one shadow root; size = plain rows elsewhere on the page',
    unit: 'ms per change', sizes: [500, 1000, 2000],
    page: n => `<div id="list"></div><p id="p"></p>
<script>list.innerHTML=rows(${n});const s=p.attachShadow({mode:'open'});s.innerHTML='<style>.on{color:red}</style><b>x</b>';const b=s.querySelector('b');R=time(i=>{b.className=i&1?'on':'';getComputedStyle(b).color},20)</script>`,
  },
  'light-change': {
    what: 'the same change outside a shadow root', unit: 'ms per change', sizes: [500, 1000, 2000],
    page: n => `<style>.on{color:red}</style><div id="list"></div><p id="p"><b>x</b></p>
<script>list.innerHTML=rows(${n});const b=p.firstChild;R=time(i=>{b.className=i&1?'on':'';getComputedStyle(b).color},20)</script>`,
  },
  'animation-effect-null': {
    what: 'cancel() and then effect = null for each of a list of running animations, as Svelte does; size = animations',
    unit: 'ms for all', sizes: [100, 200, 400],
    page: n => `<div id="list"></div>
<script>list.innerHTML=rows(${n});const a=[...list.children].map(e=>e.animate([{opacity:0},{opacity:1}],{duration:9000,fill:'forwards'}));a[0].currentTime;const t=performance.now();for(const x of a){x.cancel();x.effect=null}R=+(performance.now()-t).toFixed(1)</script>`,
  },
  'event-unheard': {
    what: '1000 bubbling custom events that nobody listens to, as htmx sends for each element; size = depth in the page',
    unit: 'ms for 1000', sizes: [5, 10, 20],
    page: n => `<body><script>let n=document.body;for(let i=0;i<${n};i++)n=n.appendChild(document.createElement('div'));R=time(()=>{for(let i=0;i<1000;i++)n.dispatchEvent(new CustomEvent('app:thing',{bubbles:true}))})</script>`,
  },
  'event-wrong-handler': {
    what: 'how often the attribute onfoo runs for the event "foo"; it is no event handler, so never', unit: 'runs', sizes: [1],
    page: () => `<div id="d" onfoo="window.hits=(window.hits||0)+1"></div><script>d.dispatchEvent(new Event('foo'));R=window.hits||0</script>`,
  },
  'char-hash': {
    what: 'the hash that emotion (MUI) takes of each style it writes; size = characters', unit: 'ms', sizes: [100000, 200000, 400000],
    page: n => `<script>const s='color:rgba(0, 0, 0, 0.87);padding:16px;transition:box-shadow 300ms;'.repeat(9000).slice(0,${n});
function hash(str){var h=0,k,i=0,len=str.length;for(;len>=4;++i,len-=4){k=str.charCodeAt(i)&255|(str.charCodeAt(++i)&255)<<8|(str.charCodeAt(++i)&255)<<16|(str.charCodeAt(++i)&255)<<24;k=(k&65535)*1540483477+((k>>>16)*59797<<16);k^=k>>>24;h=(k&65535)*1540483477+((k>>>16)*59797<<16)^(h&65535)*1540483477+((h>>>16)*59797<<16)}return h}R=time(()=>hash(s))</script>`,
  },
  'invalid-type': {
    what: 'a field gets another type while a rule uses :invalid; size = rows', unit: 'ms per change', sizes: [500, 1000, 2000],
    page: n => `<style>input:invalid{color:red}</style><input id="i"><div id="list"></div><script>list.innerHTML=rows(${n});R=time(k=>{i.type=k&1?'text':'search';getComputedStyle(i).color},20)</script>`,
  },
  'checkbox-click': {
    what: 'el.click() on one checkbox with a :checked rule, then a style is read; size = checkboxes', unit: 'ms per click', sizes: [250, 500, 1000],
    page: n => `<style>input:checked+span{color:red}</style><div id="list"></div><script>list.innerHTML='<label><input type=checkbox><span>x</span></label>'.repeat(${n});const c=list.querySelector('input'),s=c.nextSibling;R=time(()=>{c.click();getComputedStyle(s).color},20)</script>`,
  },
  'radio-click': {
    what: 'the choice moves through a radio group; size = buttons in the group', unit: 'ms per click', sizes: [250, 500, 1000],
    page: n => `<style>input:checked+span{color:red}</style><div id="list"></div><script>list.innerHTML='<label><input type=radio name=g><span>x</span></label>'.repeat(${n});const c=[...list.querySelectorAll('input')];R=time(k=>{const x=c[k+1];x.click();getComputedStyle(x.nextSibling).color},20)</script>`,
  },
  'radio-required': {
    what: 'the same with required buttons and an :invalid rule', unit: 'ms per click', sizes: [250, 500, 1000],
    page: n => `<style>input:invalid+span{color:red}</style><form id="list"></form><script>list.innerHTML='<label><input type=radio name=g required><span>x</span></label>'.repeat(${n});const c=[...list.querySelectorAll('input')];R=time(k=>{const x=c[k+1];x.click();getComputedStyle(x.nextSibling).color},20)</script>`,
  },
};
