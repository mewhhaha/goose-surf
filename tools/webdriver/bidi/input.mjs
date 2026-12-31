// The input module: actions, files for an input, and the file dialogs that a
// page opens.
// https://w3c.github.io/webdriver-bidi/#module-input
import { access, constants } from 'node:fs/promises';
import { InputState, Player, bidi as reference } from '../actions.mjs';
import { any, fail, list, object, string } from './protocol.mjs';
import { sharedId } from './values.mjs';

export class InputModule {
  constructor(bidi) { this.bidi = bidi; }

  // ---------------------------------------------------------------- actions
  // Actions count from the frame that they are for.
  #player(context) {
    const { bidi } = this, { tab } = bidi.frame(context);
    return new Player({
      get tab() { return bidi.frame(context).tab; },
      get frame() { return bidi.frame(context); },
      ask: (name, { id }) => this.#centre(bidi.frame(context), id),
    }, tab.input);
  }
  async #centre(frame, id) {
    const objectId = await this.bidi.script.object(this.bidi.script.main(frame) ?? fail('no such node', `no node ${id}`), { sharedId: id });
    const { value } = await frame.tab.run(frame, 'function (element) { return this.centre(element); }', [{ objectId }]);
    return value === false ? fail('no such element', `the node ${id} is not an element`) : value;
  }
  async perform({ context, actions }) {
    const { tab } = this.bidi.frame(context), ticks = tab.input.read(actions, reference);
    await this.#player(context).play(ticks);
  }
  async release({ context }) {
    const { tab } = this.bidi.frame(context);
    await this.#player(context).release();
    tab.input = new InputState();
  }

  // ------------------------------------------------------------------ files
  async setFiles({ context, element, files }) {
    const frame = this.bidi.frame(context), { tab } = frame, realm = await this.bidi.script.realm({ context });
    const objectId = await this.bidi.script.object(realm, element);
    const { value: { is, disabled, multiple } } = await tab.run(frame, 'function (element) { return this.takesFiles(element); }', [{ objectId }]);
    if (!is) fail('no such element', 'the node is not an element');
    if (is !== 'file' || disabled || files.length > 1 && !multiple) fail('unable to set file input', `the element does not take ${files.length} files`);
    for (const path of files) if (!await access(path, constants.R_OK).then(() => true, () => false)) fail('unsupported operation', `the file ${path} cannot be read`);
    await tab.race(tab.send('DOM.setFileInputFiles', { files, objectId }));
  }
  // No dialog is ever shown. What a prompt handler does with one is to close it.
  prepare(tab) { return tab.send('Page.setInterceptFileChooserDialog', { enabled: true, cancel: this.bidi.browser.handler(tab, 'file') !== 'ignore' }); }
  heard(tab, method, { frameId, backendNodeId, mode }) {
    if (method !== 'Page.fileChooserOpened') return;
    const frame = tab.frames.get(frameId);
    this.bidi.emit('input.fileDialogOpened', {
      context: frameId, userContext: tab.userContext, multiple: mode === 'selectMultiple', element: { sharedId: sharedId({ frameId, loaderId: frame.loader, backendNodeId }) },
    }, tab);
  }
}

const context = { context: string };
export default {
  'input.performActions': { params: { ...context, actions: list(any) }, run: (bidi, params) => bidi.input.perform(params) },
  'input.releaseActions': { params: context, run: (bidi, params) => bidi.input.release(params) },
  'input.setFiles': { params: { ...context, element: object({ sharedId: string }), files: list(string) }, run: (bidi, params) => bidi.input.setFiles(params) },
};
