import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

/**
 * Push-driven prompt stream for the SDK's streaming-input mode. Messages pushed before or after iteration
 * starts are delivered in order; `end()` finishes iteration once the queue drains. Iterable once.
 */
export class InputChannel implements AsyncIterable<SDKUserMessage> {
  private readonly queue: SDKUserMessage[] = [];
  private waiter: ((r: IteratorResult<SDKUserMessage, undefined>) => void) | null = null;
  private ended = false;
  private iterated = false;

  push(m: SDKUserMessage): void {
    if (this.ended) throw new Error('InputChannel has ended');
    const waiter = this.waiter;
    if (waiter !== null) {
      this.waiter = null;
      waiter({ done: false, value: m });
    } else {
      this.queue.push(m);
    }
  }

  end(): void {
    this.ended = true;
    const waiter = this.waiter;
    if (waiter !== null) {
      this.waiter = null;
      waiter({ done: true, value: undefined });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage, undefined> {
    if (this.iterated) throw new Error('InputChannel can only be iterated once');
    this.iterated = true;
    return {
      next: () => {
        const m = this.queue.shift();
        if (m !== undefined) return Promise.resolve({ done: false, value: m });
        if (this.ended) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => {
          this.waiter = resolve;
        });
      },
      return: () => {
        this.queue.length = 0;
        this.end();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  }
}
