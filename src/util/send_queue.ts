import { sleep } from './util.js';

/** Runs tasks in the order they were added, spaced out separately for each key.
 *
 * Tasks of different keys run at the same time. Use `waitForSlot` to limit how fast they
 * proceed altogether.
 */
export default class SendQueue {
  /** The end of the last task of every key that is in use, including the pause after it. */
  private tails: Map<string, Promise<void>> = new Map();
  /** The time at which the next slot is available. */
  private nextSlot = 0;

  /** Creates a new queue.
   *
   * @param slotInterval - The time between two slots in milliseconds.
   */
  constructor(private slotInterval: number) {}

  /** Runs the task once all earlier tasks of the same key are done.
   *
   * @param key - The key of the task, e.g. the ID of the channel to send a message to.
   * @param pause - The time to wait after this task before the next one, in milliseconds.
   * @param task - The task to run.
   * @returns The result of the task.
   */
  public run<T>(key: string, pause: number, task: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(task);

    const waitForPause = () => sleep(pause);
    const tail = result.then(waitForPause, waitForPause).then(() => {
      // Only clean up if no other task was added in the meantime
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    });
    this.tails.set(key, tail);

    return result;
  }

  /** Waits for the next free slot, across all keys. */
  public async waitForSlot(): Promise<void> {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.slotInterval;

    if (slot > now) {
      await sleep(slot - now);
    }
  }
}
