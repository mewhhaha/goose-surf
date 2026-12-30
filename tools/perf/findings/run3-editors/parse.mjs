// CodeMirror's JavaScript parser alone: 300 lines (31 KB) from scratch, and again after one letter with the old tree at hand.
import type from './type.mjs';
export default async o => {
  process.env.ED = 'cm'; process.env.ONLY = 'load';
  await type(o);
  await o.page.waitForTimeout(1000);
  await o.phase('parse all', () => o.page.evaluate(() => { window.doc = ed.state.doc.toString(); window.t1 = P.parse(doc); }));
  await o.phase('parse after a letter', () => o.page.evaluate(() => {
    const doc2 = doc.slice(0, 200) + 'x' + doc.slice(200);
    P.parse(doc2, [{ from: 0, to: 72, tree: t1, offset: 0, openStart: false, openEnd: true }, { from: 329, to: doc2.length, tree: t1, offset: -1, openStart: true, openEnd: false }]);
  }));
};
