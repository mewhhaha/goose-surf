// A driver decides what to do with each page and names the phases.
export default async function ({ page, phase }) {
  await phase('load', () => page.setContent(`<input id="q" autofocus><ul id="list"></ul><script>
    const items = Array.from({ length: 1500 }, (_, i) => 'Entry ' + i * 7919 % 10007);
    const show = () => { list.innerHTML = items.filter(t => t.includes(q.value)).map(t => '<li>' + t + '</li>').join(''); };
    q.addEventListener('input', show); show();
  </script>`));
  await phase('type', () => page.locator('#q').pressSequentially('12'));
  await phase('shot', () => page.screenshot());
}
