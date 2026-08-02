import { effect, type EffectOptions } from "./effect.js";
import { onCleanup, untrack, type Cleanup, type Equality, type ReactiveReader } from "./graph.js";

export type Readable<T> = {
  readonly value: T;
};
export type WatchSource<T> = ReactiveReader<T> | Readable<T>;
export type WatchCallback<T> = (value: T, previous: T | undefined, onCleanup: (cleanup: Cleanup) => Cleanup) => void | Cleanup;
export type WatchOptions<T> = EffectOptions & {
  equals?: Equality<T>;
  immediate?: boolean;
};
export type OnOptions = {
  defer?: boolean;
};

function readSource<T>(source: WatchSource<T>): T {
  return typeof source === "function" ? source() : source.value;
}

function changed<T>(previous: T, next: T, equals: Equality<T> | undefined): boolean {
  if (equals === false) return true;
  return !(equals ?? Object.is)(previous, next);
}

export function watch<T>(source: WatchSource<T>, callback: WatchCallback<T>, options: WatchOptions<T> = {}): Cleanup {
  let initialized = false;
  let previous: T | undefined;
  return effect(() => {
    const value = readSource(source);
    if (!initialized) {
      initialized = true;
      previous = value;
      if (!options.immediate) return;
      const cleanup = untrack(() => callback(value, undefined, onCleanup));
      if (typeof cleanup === "function") onCleanup(cleanup);
      return;
    }
    if (!changed(previous as T, value, options.equals)) return;
    const before = previous;
    previous = value;
    const cleanup = untrack(() => callback(value, before, onCleanup));
    if (typeof cleanup === "function") onCleanup(cleanup);
  }, options);
}

export function on<T, R>(source: WatchSource<T>, run: (value: T, previous: T | undefined) => R, options: OnOptions = {}): ReactiveReader<R | undefined> {
  let initialized = false;
  let previous: T | undefined;
  return () => {
    const value = readSource(source);
    if (!initialized) {
      initialized = true;
      previous = value;
      if (options.defer) return undefined;
      return untrack(() => run(value, undefined));
    }
    const before = previous;
    previous = value;
    return untrack(() => run(value, before));
  };
}
