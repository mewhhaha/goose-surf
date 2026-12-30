// A live SVG chart as d3 or Recharts draw it: two paths of 1,000 points, their attribute "d" set anew each time.
const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 1000 200'); svg.setAttribute('width', 1000); svg.setAttribute('height', 200);
const paths = ['red', 'blue'].map(c => { const p = document.createElementNS(ns, 'path'); p.setAttribute('stroke', c); p.setAttribute('fill', 'none'); svg.append(p); return p; }); document.getElementById('app').append(svg);
window.act = async i => { paths.forEach((p, s) => { let d = 'M0,' + (i % 200); for (let x = 1; x < 1000; x++) d += 'L' + x + ',' + (100 + ((x * 7 + i * (s + 3)) % 91)).toFixed(1); p.setAttribute('d', d); }); await new Promise(r => setTimeout(r)); };
