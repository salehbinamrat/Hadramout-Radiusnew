import assert from 'node:assert/strict';
import test from 'node:test';
import { Channel } from 'node-routeros/dist/Channel.js';
import { Receiver } from 'node-routeros/dist/connector/Receiver.js';
import { RouterOSAPI } from 'node-routeros';

// Feed real tagged RouterOS API sentences to the installed driver, with no TCP
// socket or device. All fixture words are ASCII and shorter than 128 bytes.
function transport() {
  const rx = new Receiver({});
  const pending = new Set();
  const connector = {
    read(tag, cb) { rx.read(tag, cb); pending.add(tag); },
    stopRead(tag) { rx.stop(tag); pending.delete(tag); },
    write() {},
  };
  function query() {
    const channel = new Channel(connector);
    const result = channel.write(['/radius/print']);
    const send = (reply, ...fields) => {
      const words = [reply, '.tag=' + channel.Id, ...fields];
      rx.processRawData(Buffer.concat([...words.map(word => Buffer.concat([
        Buffer.from([word.length]), Buffer.from(word),
      ])), Buffer.of(0)]));
    };
    return { result, send };
  }
  return { query, pending };
}

test('RouterOS API accepts both an empty !done and tagged !empty followed by !done without mixing requests', async () => {
  const { query, pending } = transport();
  const old = query(), modern = query(), other = query();
  old.send('!done');
  assert.deepEqual(await old.result, []);
  modern.send('!empty');
  assert.equal(pending.size, 2);
  other.send('!re', '=name=second');
  other.send('!done');
  assert.deepEqual(await other.result, [{ name: 'second' }]);
  modern.send('!done');
  assert.deepEqual(await modern.result, []);
  assert.equal(pending.size, 0);
});

test('empty indication cannot confirm success before !done or mask a trap', async () => {
  const { query, pending } = transport();
  const { result, send } = query();
  send('!empty');
  send('!trap', '=message=not permitted');
  send('!done');
  await assert.rejects(result, /not permitted/);
  assert.equal(pending.size, 0);
});

test('RouterOS API supports both challenge and single-step login responses', async () => {
  for (const legacy of [true, false]) {
    const api = new RouterOSAPI({ host: 'localhost', user: 'lab', password: 'synthetic' });
    let calls = 0;
    api.write = async (command, args) => {
      assert.equal(command, '/login');
      if (++calls === 1) return legacy ? [{ ret: '10'.repeat(16) }] : [];
      assert.ok(args.some(arg => arg.startsWith('=response=')));
      return [];
    };
    assert.equal(await api.login(), api);
    assert.equal(calls, legacy ? 2 : 1);
  }
});
