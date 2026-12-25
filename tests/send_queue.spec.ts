import SendQueue from 'src/util/send_queue.js';
import { sleep } from 'src/util/util.js';

describe('Send queue', () => {
  test('runs the tasks of a key in order, with a pause in between', async () => {
    const queue = new SendQueue(0);
    const starts: [number, number][] = [];
    const task = (id: number) => async () => {
      starts.push([id, Date.now()]);
      await sleep(5);
      return id;
    };

    const results = await Promise.all([1, 2, 3].map((id) => queue.run('a', 50, task(id))));

    expect(results).toEqual([1, 2, 3]);
    expect(starts.map(([id]) => id)).toEqual([1, 2, 3]);
    // Timers may fire slightly early
    expect(starts[1][1] - starts[0][1]).toBeGreaterThanOrEqual(50);
    expect(starts[2][1] - starts[1][1]).toBeGreaterThanOrEqual(50);
  });

  test('does not let a key wait for another one', async () => {
    const queue = new SendQueue(0);
    let release = () => {};
    const blocked = queue.run('a', 0, () => new Promise<void>((resolve) => (release = resolve)));

    expect(await queue.run('b', 0, async () => 'done')).toBe('done');

    release();
    await blocked;
  });

  test('goes on after a task failed', async () => {
    const queue = new SendQueue(0);
    const failed = queue.run('a', 0, () => Promise.reject(new Error('failed')));
    const next = queue.run('a', 0, async () => 'done');

    await expect(failed).rejects.toThrow('failed');
    expect(await next).toBe('done');
  });

  test('loses no tasks that are added around the end of a pause', async () => {
    const queue = new SendQueue(0);
    const tasks: Promise<number>[] = [];
    for (let i = 0; i < 300; i += 1) {
      tasks.push(queue.run(`${i % 30}`, 10, async () => i));
      if (i % 30 === 29) {
        await sleep(5 + (i % 11));
      }
    }

    expect(await Promise.all(tasks)).toHaveLength(300);
    await sleep(50);
    expect(queue['tails'].size).toBe(0);
  });

  test('spreads the slots across all keys', async () => {
    const queue = new SendQueue(20);
    const start = Date.now();

    await Promise.all(Array.from({ length: 6 }, () => queue.waitForSlot()));

    expect(Date.now() - start).toBeGreaterThanOrEqual(95);
  });
});
