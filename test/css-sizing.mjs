import assert from 'node:assert/strict';

// Check stylesheet parsing separately from CSS.supports and style setters.
export async function cssSizing(page, reference) {
  await page.setContent('<!doctype html><body style="margin:0;width:300px;height:200px"><div></div>');
  const result = await page.evaluate(reference => {
    const box = document.querySelector('div');
    const invalid = ['bogus, size', 'auto,', 'any, size', '10bogus, size', 'auto, 10bogus',
      '10px, clamp(10px, none, 20px)', 'auto, size * x', 'auto, size * alpha', 'auto, size+ 10px', 'any, sign(size) * 1px'];
    // Chromium 1259 accepts trailing arguments. The grammar requires two.
    if (!reference) invalid.push('auto, size, 10px');
    const failures = [];
    const badWidths = invalid.map(args => 'calc-size(' + args + ')');
    badWidths.push('calc-size(auto, size),', 'calc-size(50px, size) / 2');
    for (const value of badWidths) {
      box.setAttribute('style', 'width:11px;width:' + value);
      if (CSS.supports('width', value) || box.offsetWidth !== 11) failures.push(value);
    }
    const valid = ['width', 'height', 'inline-size', 'block-size'].flatMap(p => [p, 'min-' + p, 'max-' + p]);
    valid.push('flex-basis');
    const other = ['margin', 'padding', 'border-width', 'font-size', 'gap', 'left'];
    for (const p of valid.concat(other)) {
      const value = 'calc-size(50%, size + 10px)';
      box.style.cssText = '';
      box.style.setProperty(p, value);
      if (CSS.supports(p, value) !== valid.includes(p) || !!box.style.getPropertyValue(p) !== valid.includes(p))
        failures.push(p);
    }
    const widths = ['auto, size + 10px', 'stretch, size + 2px', 'any, 22px', '100px, calc(size / 2)',
      'calc-size(50%, size - 10px), size / 2', '10px, size /**/+/**/ 10px',
      'calc(10px + 50%), clamp(20px, min(size, 80px), max(100px, size))'].map(args => {
      box.setAttribute('style', 'width:calc-size(' + args + ')');
      return box.offsetWidth;
    });
    const animation = box.animate({width: ['calc-size(auto, size)', 'calc-size(auto, size / 2)']}, 1000);
    animation.pause();
    animation.currentTime = 500;
    const midpoint = box.getBoundingClientRect().width;
    animation.cancel();
    return {failures, widths, midpoint};
  }, reference);
  assert.deepEqual(result, {failures: [], widths: [310, 302, 22, 50, 70, 20, 80], midpoint: 225});
}
