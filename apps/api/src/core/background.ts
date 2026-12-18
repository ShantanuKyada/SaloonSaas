import { logger } from './logger.js';

// Small follow-up work a request starts but should not wait for (for example sending a salon's message wording to
// WhatsApp after it connects). Failures are logged, never thrown at the person who clicked. Tests call settleBackground()
// so they can check the outcome without guessing how long it takes.

const running = new Set<Promise<unknown>>();

export function runInBackground(name: string, task: () => Promise<unknown>): void {
  const promise: Promise<unknown> = Promise.resolve()
    .then(task)
    .catch((err) => logger.warn({ err, task: name }, 'background task failed'))
    .finally(() => running.delete(promise));
  running.add(promise);
}

/** Waits until every background task (including ones started meanwhile) has finished. */
export async function settleBackground(): Promise<void> {
  while (running.size) await Promise.allSettled([...running]);
}
