import { ReactiveObserver, ReactiveSource, equalityChanged, type Cleanup, type Equality } from "./graph.js";

export type SignalListener<T> = (value: T) => void;
export type SignalUpdater<T> = (value: T) => T;
export type SignalOptions<T> = {
  equals?: Equality<T>;
  name?: string;
};

export class Signal<T> extends ReactiveSource {
  private current: T;
  private readonly equals?: Equality<T>;
  readonly name?: string;

  constructor(value: T, options: SignalOptions<T> = {}) {
    super(options.name ? `${options.name}.signal` : "signal");
    this.current = value;
    this.equals = options.equals;
    this.name = options.name;
  }

  get value(): T {
    this.track();
    return this.current;
  }

  set value(next: T) {
    this.set(next);
  }

  peek(): T {
    return this.current;
  }

  set(next: T): this {
    if (!equalityChanged(this.current, next, this.equals)) return this;
    this.current = next;
    this.notifyObservers();
    return this;
  }

  update(update: SignalUpdater<T>): this {
    return this.set(update(this.current));
  }

  subscribe(listener: SignalListener<T>): Cleanup {
    const observer = new ReactiveObserver(() => listener(this.value), { name: this.name ? `${this.name}.subscribe` : "signal.subscribe" });
    observer.run();
    return () => observer.dispose();
  }

  dispose(): void {
    this.clearObservers();
  }

  toString(): string {
    return `Signal(${String(this.current)})`;
  }
}

export function signal<T>(value: T, options?: SignalOptions<T>): Signal<T> {
  return new Signal(value, options);
}
