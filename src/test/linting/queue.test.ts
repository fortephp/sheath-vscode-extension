import assert from 'node:assert/strict';
import test from 'node:test';
import { LatestRunQueue } from '../../linting/queue';

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((promiseResolve) => (resolve = promiseResolve));
    return { promise, resolve };
}

test('serializes work within a project and skips stale queued work', async () => {
    const queue = new LatestRunQueue();
    const started = deferred<void>();
    const gate = deferred<void>();
    let active = 0;
    let maximumActive = 0;

    const firstVersion = queue.invalidate('first');
    const first = queue.enqueue('project', 'first', firstVersion, async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        started.resolve();
        await gate.promise;
        active--;
        return 'first';
    });
    const staleVersion = queue.invalidate('second');
    const stale = queue.enqueue('project', 'second', staleVersion, async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        active--;
        return 'stale';
    });
    queue.invalidate('second');

    await started.promise;
    assert.equal(active, 1);
    gate.resolve();
    assert.equal(await first, 'first');
    assert.equal(await stale, undefined);
    assert.equal(maximumActive, 1);
});

test('invalidates queued work without breaking group serialization', async () => {
    const queue = new LatestRunQueue();
    const blocker = deferred<void>();
    const started = deferred<void>();
    const events: string[] = [];
    const firstVersion = queue.invalidate('first');
    const staleVersion = queue.invalidate('stale');
    const first = queue.enqueue('project', 'first', firstVersion, async () => {
        events.push('first');
        started.resolve();
        await blocker.promise;
    });
    const stale = queue.enqueue('project', 'stale', staleVersion, async () => events.push('stale'));

    await started.promise;
    assert.deepEqual(events, ['first']);
    queue.invalidateAll();
    const latestVersion = queue.invalidate('latest');
    const latest = queue.enqueue('project', 'latest', latestVersion, async () => events.push('latest'));
    blocker.resolve();
    await Promise.all([first, stale, latest]);

    assert.deepEqual(events, ['first', 'latest']);
});

test('does not block work in a different execution group', async () => {
    const queue = new LatestRunQueue();
    const blocker = deferred<void>();
    const scanVersion = queue.invalidate('project');
    const scan = queue.enqueue('command:project', 'project', scanVersion, () => blocker.promise);
    const documentVersion = queue.invalidate('document');
    const document = queue.enqueue('editor:project', 'document', documentVersion, async () => 'diagnosed');

    assert.equal(await document, 'diagnosed');
    blocker.resolve();
    await scan;
});
