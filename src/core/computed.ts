import { ReactiveObserver, ReactiveSource, equalityChanged, type Cleanup, type Equality, type ReactiveReader } from "./graph.js";

export type ComputedOptions<T> = {
  equals?: Equality<T>;
  name?: string;
};

export class Computed<T> extends ReactiveSource {
  private cached: T | undefined;
  private dirty = true;
  private initialized = false;
  private disposed = false;
  private readonly observer: ReactiveObserver;
  private readonly equals?: Equality<T>;
  readonly name?: string;

  constructor(private readonly compute: ReactiveReader<T>, options: ComputedOptions<T> = {}) {
    super(options.name ? `${options.name}.computed` : "computed");
    this.equals = options.equals;
    this.name = options.name;
    this.observer = new ReactiveObserver(
      () => this.recomputeAndNotify(),
      {
        name: this.name ? `${this.name}.computed` : "computed",
        notify: () => this.invalidate(),
        priority: "computed",
        shouldRun: () => !this.disposed && this.dirty,
      },
    );
  }

  protected override get derivationFrame(): ReactiveObserver | null {
    return this.observer;
  }

  get value(): T {
    if (this.dirty) this.observer.run();
    this.track();
    return this.cached as T;
  }

  peek(): T {
    if (this.dirty) this.observer.run();
    return this.cached as T;
  }

  subscribe(listener: (value: T) => void): Cleanup {
    const observer = new ReactiveObserver(() => listener(this.value), { name: this.name ? `${this.name}.subscribe` : "computed.subscribe" });
    observer.run();
    return () => observer.dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer.dispose();
    this.clearObservers();
  }

  toString(): string {
    return `Computed(${String(this.peek())})`;
  }

  private invalidate(): void {
    if (this.disposed || !this.initialized || this.dirty) return;
    this.dirty = true;
    if (this.observerCount > 0) {
      this.observer.schedule();
      return;
    }
    this.observer.detachDependencies();
  }

  private recomputeAndNotify(): void {
    if (this.disposed || !this.dirty) return;
    const changed = this.recompute();
    if (changed && this.observerCount > 0) this.notifyObservers();
  }

  private recompute(): boolean {
    const previous = this.cached as T;
    const wasInitialized = this.initialized;
    const next = this.compute();
    const changed = !wasInitialized || equalityChanged(previous, next, this.equals);
    if (changed || !wasInitialized) this.cached = next;
    this.initialized = true;
    this.dirty = false;
    return wasInitialized && changed;
  }
}

export function computed<T>(compute: ReactiveReader<T>, options?: ComputedOptions<T>): Computed<T> {
  return new Computed(compute, options);
}
