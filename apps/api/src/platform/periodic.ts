import type { Logger } from 'pino';

export interface PeriodicTask {
  name: string;
  everyMs: number;
  /** Must be idempotent and safe to run concurrently with itself on another worker. */
  run(): Promise<unknown>;
}

/**
 * Runs DB-driven maintenance tasks on a fixed delay (next run starts `everyMs` after the previous
 * one finished). Deliberately not in Redis: recovery must not depend on Redis state.
 */
export function startPeriodicTasks(tasks: readonly PeriodicTask[], log: Logger) {
  let stopping = false;
  const timers = new Set<NodeJS.Timeout>();
  const running = new Set<Promise<void>>();

  const schedule = (task: PeriodicTask, delay: number) => {
    if (stopping) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      const p = task
        .run()
        .then((result) => {
          if (result) log.debug({ task: task.name, result }, 'periodic task ran');
        })
        .catch((err: unknown) => {
          log.error({ err, task: task.name }, 'periodic task failed');
        })
        .finally(() => {
          running.delete(p);
          schedule(task, task.everyMs);
        });
      running.add(p);
    }, delay);
    timers.add(timer);
  };

  for (const t of tasks) schedule(t, 0);

  return {
    async stop() {
      stopping = true;
      for (const t of timers) clearTimeout(t);
      await Promise.allSettled([...running]);
    },
  };
}
