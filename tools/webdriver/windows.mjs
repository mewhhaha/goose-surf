// The states of a window: minimized, normal, maximized or fullscreen. The page
// in it is told, and has the size that a window of that state gives it.
import { SCREEN } from './session.mjs';

const show = (tab, name) => tab.race(tab.run(tab.main, `function () { return this.${name}(); }`, [], { awaitPromise: true, userGesture: true }));
export const rect = ({ rect: { x, y, width, height } }) => ({ x, y, width, height });
export const become = async (tab, state, size) => {
  const whole = state === 'maximized' || state === 'fullscreen';
  if (tab.state === 'fullscreen' && state !== 'fullscreen') await show(tab, 'windowed');
  if (tab.state === 'normal') tab.restored = { ...tab.rect };
  if ((tab.state === 'minimized') !== (state === 'minimized')) {
    const { windowId } = await tab.send('Browser.getWindowForTarget', { targetId: tab.id });
    await tab.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state === 'minimized' ? 'minimized' : 'normal' } });
  }
  await tab.session.resize(tab, whole ? { x: 0, y: 0, ...SCREEN } : size ?? tab.restored);
  tab.state = state;
  if (state === 'fullscreen') await show(tab, 'fullscreen');
};
