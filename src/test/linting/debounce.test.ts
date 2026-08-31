import assert from 'node:assert/strict';
import test from 'node:test';
import { KeyedDebouncer } from '../../linting/debounce';

class ManualScheduler {
    readonly delays: number[] = [];
    cancelled = 0;
    private readonly pending = new Map<NodeJS.Timeout, () => void>();

    get pendingCount(): number {
        return this.pending.size;
    }

    setTimeout(callback: () => void, delayMilliseconds: number): NodeJS.Timeout {
        const timer = {} as NodeJS.Timeout;
        this.delays.push(delayMilliseconds);
        this.pending.set(timer, callback);
        return timer;
    }

    clearTimeout(timer: NodeJS.Timeout): void {
        if (this.pending.delete(timer)) {
            this.cancelled++;
        }
    }

    flush(): void {
        const callbacks = [...this.pending.values()];
        this.pending.clear();
        callbacks.forEach((callback) => callback());
    }
}

test('coalesces rapid events into one action per key', () => {
    const calls: string[] = [];
    const scheduler = new ManualScheduler();
    const debouncer = new KeyedDebouncer(25, (key) => calls.push(key), scheduler);

    debouncer.schedule('first');
    debouncer.schedule('first');
    debouncer.schedule('second');
    assert.deepEqual(calls, []);
    assert.equal(scheduler.pendingCount, 2);
    assert.equal(scheduler.cancelled, 1);

    scheduler.flush();
    assert.deepEqual([...calls].sort(), ['first', 'second']);
    debouncer.dispose();
});

test('restarts the delay when the same key is scheduled again', () => {
    const calls: string[] = [];
    const scheduler = new ManualScheduler();
    const debouncer = new KeyedDebouncer(60, (key) => calls.push(key), scheduler);

    debouncer.schedule('root');
    debouncer.schedule('root');
    assert.deepEqual(calls, []);
    assert.deepEqual(scheduler.delays, [60, 60]);
    assert.equal(scheduler.pendingCount, 1);
    assert.equal(scheduler.cancelled, 1);

    scheduler.flush();
    assert.deepEqual(calls, ['root']);
    debouncer.dispose();
});

test('dispose cancels pending actions', () => {
    const calls: string[] = [];
    const scheduler = new ManualScheduler();
    const debouncer = new KeyedDebouncer(20, (key) => calls.push(key), scheduler);

    debouncer.schedule('cancelled');
    debouncer.dispose();

    assert.equal(scheduler.pendingCount, 0);
    assert.equal(scheduler.cancelled, 1);
    scheduler.flush();
    assert.deepEqual(calls, []);
});
