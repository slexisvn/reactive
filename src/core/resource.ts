import { effect } from "./effect.js";
import { Signal, signal } from "./signal.js";
import { watch, type WatchSource } from "./watch.js";
import { batch, emitReactiveDebugEvent, untrack, type Cleanup, type Disposable } from "./graph.js";

export type ResourceState = "unresolved" | "pending" | "ready" | "refreshing" | "errored";
export type ResourceContext = {
  requestId: number;
  signal?: AbortSignal;
  refetching: boolean;
};
export type ResourceFetcher<S, T> = (source: S, previous: T | undefined, context: ResourceContext) => T | PromiseLike<T>;
export type ResourceOptions<T> = {
  initialValue?: T;
  name?: string;
  onError?: (error: unknown) => void;
};

type ResourceSetup<S, T> = {
  source?: WatchSource<S>;
  fetcher: ResourceFetcher<S, T>;
  options: ResourceOptions<T>;
};

export class Resource<T, S = undefined> implements Disposable {
  private readonly valueSignal: Signal<T | undefined>;
  private readonly stateSignal: Signal<ResourceState>;
  private readonly errorSignal = signal<unknown | undefined>(undefined);
  private readonly fetcher: ResourceFetcher<S, T>;
  private readonly stop: Cleanup;
  private readonly name: string;
  private readonly onError?: (error: unknown) => void;
  private controller: AbortController | null = null;
  private requestId = 0;
  private lastSource: S | undefined;
  private disposed = false;

  constructor(setup: ResourceSetup<S, T>) {
    this.fetcher = setup.fetcher;
    this.name = setup.options.name ?? "resource";
    this.onError = setup.options.onError;
    this.valueSignal = signal<T | undefined>(setup.options.initialValue, { name: `${this.name}.value` });
    this.stateSignal = signal<ResourceState>(setup.options.initialValue === undefined ? "unresolved" : "ready", { name: `${this.name}.state` });
    if (setup.source === undefined) {
      this.stop = effect(() => {
        void this.load(undefined as S, false, true);
      }, { name: `${this.name}.resource`, priority: "computed" });
    } else {
      this.stop = watch(setup.source, (value) => {
        void this.load(value, false, false);
      }, { immediate: true, name: `${this.name}.source`, priority: "computed" });
    }
  }

  get value(): T | undefined {
    return this.valueSignal.value;
  }

  get latest(): T | undefined {
    return this.valueSignal.value;
  }

  get state(): ResourceState {
    return this.stateSignal.value;
  }

  get loading(): boolean {
    const state = this.stateSignal.value;
    return state === "pending" || state === "refreshing";
  }

  get error(): unknown | undefined {
    return this.errorSignal.value;
  }

  peek(): T | undefined {
    return this.valueSignal.peek();
  }

  refetch(source?: S): Promise<T | undefined> {
    const nextSource = arguments.length > 0 ? source as S : this.lastSource as S;
    return this.load(nextSource, true, false);
  }

  mutate(value: T | ((previous: T | undefined) => T)): this {
    const previous = this.valueSignal.peek();
    const next = typeof value === "function" ? (value as (previous: T | undefined) => T)(previous) : value;
    batch(() => {
      this.valueSignal.set(next);
      this.errorSignal.set(undefined);
      this.stateSignal.set("ready");
    });
    this.emit("ready");
    return this;
  }

  subscribe(listener: (value: T | undefined) => void): Cleanup {
    return effect(() => {
      listener(this.value);
    }, { name: `${this.name}.subscribe` });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.abort();
    this.valueSignal.dispose();
    this.stateSignal.dispose();
    this.errorSignal.dispose();
  }

  toString(): string {
    return `Resource(${this.stateSignal.peek()})`;
  }

  private load(source: S, refetching: boolean, tracked: boolean): Promise<T | undefined> {
    if (this.disposed) return Promise.resolve(this.valueSignal.peek());
    this.lastSource = source;
    const requestId = ++this.requestId;
    const previous = this.valueSignal.peek();
    this.abort();
    const controller = typeof AbortController === "undefined" ? null : new AbortController();
    this.controller = controller;
    this.setLoadingState(previous === undefined ? "pending" : "refreshing", requestId);
    let result: T | PromiseLike<T>;
    try {
      const context = { requestId, signal: controller?.signal, refetching };
      result = tracked ? this.fetcher(source, previous, context) : untrack(() => this.fetcher(source, previous, context));
    } catch (error) {
      this.reject(requestId, error);
      return Promise.resolve(undefined);
    }
    if (!isPromiseLike(result)) {
      this.fulfill(requestId, result);
      return Promise.resolve(result);
    }
    return Promise.resolve(result).then(
      (value) => {
        this.fulfill(requestId, value);
        return this.valueSignal.peek();
      },
      (error) => {
        this.reject(requestId, error);
        return this.valueSignal.peek();
      },
    );
  }

  private setLoadingState(state: "pending" | "refreshing", requestId: number): void {
    batch(() => {
      this.errorSignal.set(undefined);
      this.stateSignal.set(state);
    });
    this.emit(state, requestId);
  }

  private fulfill(requestId: number, value: T): void {
    if (!this.active(requestId)) return;
    batch(() => {
      this.valueSignal.set(value);
      this.errorSignal.set(undefined);
      this.stateSignal.set("ready");
    });
    this.emit("ready", requestId);
  }

  private reject(requestId: number, error: unknown): void {
    if (!this.active(requestId)) return;
    batch(() => {
      this.errorSignal.set(error);
      this.stateSignal.set("errored");
    });
    this.emit("errored", requestId);
    this.onError?.(error);
  }

  private active(requestId: number): boolean {
    return !this.disposed && requestId === this.requestId;
  }

  private abort(): void {
    this.controller?.abort();
    this.controller = null;
  }

  private emit(state: ResourceState, requestId = this.requestId): void {
    emitReactiveDebugEvent({ kind: "resource", name: this.name, state, requestId });
  }
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return !!value && (typeof value === "object" || typeof value === "function") && typeof (value as { then?: unknown }).then === "function";
}

export function resource<T>(fetcher: ResourceFetcher<undefined, T>, options?: ResourceOptions<T>): Resource<T, undefined>;
export function resource<S, T>(source: WatchSource<S>, fetcher: ResourceFetcher<S, T>, options?: ResourceOptions<T>): Resource<T, S>;
export function resource<S, T>(
  sourceOrFetcher: WatchSource<S> | ResourceFetcher<undefined, T>,
  fetcherOrOptions?: ResourceFetcher<S, T> | ResourceOptions<T>,
  maybeOptions: ResourceOptions<T> = {},
): Resource<T, S> | Resource<T, undefined> {
  if (typeof fetcherOrOptions === "function") {
    return new Resource<T, S>({ source: sourceOrFetcher as WatchSource<S>, fetcher: fetcherOrOptions, options: maybeOptions });
  }
  return new Resource<T, undefined>({
    fetcher: sourceOrFetcher as ResourceFetcher<undefined, T>,
    options: fetcherOrOptions ?? {},
  });
}
