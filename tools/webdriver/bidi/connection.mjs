// One WebSocket of a BiDi client. Commands may run at the same time; each is
// answered when it is done.
import { command as find } from './commands.mjs';
import { BidiError, isObject, object, told } from './protocol.mjs';

export class Connection {
  // `bidi` is the session, if there is one yet.
  constructor(socket, driver, bidi = null) {
    this.socket = socket;
    this.driver = driver;
    this.bidi = bidi;
    bidi?.connections.add(this);
    socket.onmessage = text => { this.#receive(text); };
    socket.onclose = () => this.bidi?.connections.delete(this);
  }
  join(bidi) { this.bidi = bidi; bidi.connections.add(this); }
  send(message) { this.socket.send(JSON.stringify(message)); }
  close() { this.socket.close(); }

  async #receive(text) {
    let id = null, after;
    try {
      let message;
      try { message = JSON.parse(text); } catch { throw new BidiError('invalid argument', 'the message is not JSON'); }
      if (isObject(message) && Number.isSafeInteger(message.id) && message.id >= 0) ({ id } = message);
      if (id === null) throw new BidiError('invalid argument', 'the message has no id');
      const { method, params } = message;
      if (typeof method !== 'string') throw new BidiError('invalid argument', 'method is not a string');
      if (!isObject(params)) throw new BidiError('invalid argument', 'params is not an object');
      const command = find(method);
      if (!command) throw new BidiError('unknown command', `there is no ${method}`);
      if (!command.free && !this.bidi) throw new BidiError('invalid session id', 'the connection has no session');
      const known = object(command.params ?? {})(params, 'params');
      if (this.bidi) await this.bidi.settled();
      let result;
      try { result = await command.run(this.bidi, known, this, then => { after = then; }); } finally { this.driver.accessibility?.changed(); }
      await this.bidi?.quiet();
      this.send({ type: 'success', id, result: result ?? {} });
    } catch (error) {
      const known = told(error);
      if (known.error === 'unknown error' && !(error instanceof BidiError)) this.driver.log?.(error);
      this.send({ type: 'error', id, ...known });
    }
    await after?.();
  }
}
