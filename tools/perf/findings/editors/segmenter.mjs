// Walk all graphemes and all words of a text of SIZE characters with Intl.Segmenter.
const N = Number(process.env.SIZE ?? 20000);
export default async ({ page, phase }) => {
  await page.setContent('<!doctype html><p>x');
  for (const granularity of ['grapheme', 'word']) await phase(granularity, () => page.evaluate(([g, n]) => {
    const text = 'The naïve fox said hello 👩‍👩‍👧 to 日本語の文章 today. '.repeat(n / 48 + 1).slice(0, n);
    return [...new Intl.Segmenter('en', { granularity: g }).segment(text)].length;
  }, [granularity, N]));
};
