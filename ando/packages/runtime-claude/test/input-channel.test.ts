import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { InputChannel } from '../src/index.js';

const user = (text: string): SDKUserMessage => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
const texts = (ms: SDKUserMessage[]): unknown[] => ms.map((m) => m.message.content);

describe('InputChannel', () => {
  it('delivers messages pushed before and after iteration starts, in order', async () => {
    const ch = new InputChannel();
    ch.push(user('one'));
    const got: SDKUserMessage[] = [];
    const done = (async () => {
      for await (const m of ch) got.push(m);
    })();
    await new Promise((r) => setImmediate(r));
    ch.push(user('two'));
    ch.push(user('three'));
    await new Promise((r) => setImmediate(r));
    expect(texts(got)).toEqual(['one', 'two', 'three']);
    ch.end();
    await done;
  });

  it('end() terminates iteration after draining queued messages', async () => {
    const ch = new InputChannel();
    ch.push(user('a'));
    ch.push(user('b'));
    ch.end();
    const got: SDKUserMessage[] = [];
    for await (const m of ch) got.push(m);
    expect(texts(got)).toEqual(['a', 'b']);
  });

  it('end() releases a waiting iterator', async () => {
    const ch = new InputChannel();
    const it = ch[Symbol.asyncIterator]();
    const next = it.next();
    ch.end();
    await expect(next).resolves.toEqual({ done: true, value: undefined });
  });

  it('rejects a second iteration and pushes after end', () => {
    const ch = new InputChannel();
    ch[Symbol.asyncIterator]();
    expect(() => ch[Symbol.asyncIterator]()).toThrow(/once/);
    ch.end();
    expect(() => ch.push(user('late'))).toThrow(/ended/);
  });
});
