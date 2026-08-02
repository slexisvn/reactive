import { ReactiveObserver, onCleanup, type Cleanup, type ReactivePriority, type ReactiveScheduler } from "./graph.js";

export type EffectCallback = () => void | Cleanup;
export type EffectOptions = {
  detached?: boolean;
  name?: string;
  priority?: ReactivePriority;
  scheduler?: ReactiveScheduler;
};

export function effect(run: EffectCallback, options: EffectOptions = {}): Cleanup {
  const observer = new ReactiveObserver(() => {
    const cleanup = run();
    if (typeof cleanup === "function") onCleanup(cleanup);
  }, {
    name: options.name,
    owner: options.detached ? null : undefined,
    priority: options.priority ?? "effect",
    scheduler: options.scheduler,
  });
  observer.run();
  return () => observer.dispose();
}
