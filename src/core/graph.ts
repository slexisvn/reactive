export type Cleanup = () => void;
export type ReactiveReader<T> = () => T;
export type Equality<T> = false | ((previous: T, next: T) => boolean);
export type ReactiveScheduler = (flush: () => void) => void;
export type ReactivePriority = "computed" | "effect";
export type ReactiveDebugEventKind = "track" | "notify" | "schedule" | "run:start" | "run:end" | "dispose" | "resource";
export type ReactiveDebugEvent = {
  kind: ReactiveDebugEventKind;
  timestamp: number;
  observer?: string;
  source?: string;
  name?: string;
  state?: string;
  requestId?: number;
  observerCount?: number;
};
export type ReactiveDebugSink = (event: ReactiveDebugEvent) => void;
export type Disposable = {
  dispose(): void;
};

let activeObserver: ReactiveObserver | null = null;
let activeOwner: ReactiveOwner | null = null;
let notifyingDerivation: ReactiveObserver | null = null;
let batchDepth = 0;
let flushing = false;
const pendingComputations = new Set<ReactiveObserver>();
const pendingEffects = new Set<ReactiveObserver>();
let debugSink: ReactiveDebugSink | null = null;

export function setReactiveDebugSink(sink: ReactiveDebugSink | null): void {
  debugSink = sink;
}

export function withReactiveDebugSink<T>(sink: ReactiveDebugSink | null, run: ReactiveReader<T>): T {
  const previous = debugSink;
  debugSink = sink;
  try {
    return run();
  } finally {
    debugSink = previous;
  }
}

export function emitReactiveDebugEvent(event: Omit<ReactiveDebugEvent, "timestamp">): void {
  debugSink?.({ ...event, timestamp: Date.now() });
}

export class ReactiveCycleError extends Error {
  constructor(name = "reactive computation") {
    super(`Reactive cycle detected in ${name}`);
    this.name = "ReactiveCycleError";
  }
}

export class ReactiveOwnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReactiveOwnerError";
  }
}

export class ReactiveOwner implements Disposable {
  private parent: ReactiveOwner | null;
  private readonly children = new Set<Disposable>();
  private readonly cleanups: Cleanup[] = [];
  protected disposedState = false;

  constructor(parent: ReactiveOwner | null = activeOwner) {
    this.parent = parent;
    parent?.own(this);
  }

  get disposed(): boolean {
    return this.disposedState;
  }

  own<T extends Disposable>(disposable: T): T {
    if (this.disposedState) {
      disposable.dispose();
      return disposable;
    }
    this.children.add(disposable);
    return disposable;
  }

  release(disposable: Disposable): void {
    this.children.delete(disposable);
  }

  addCleanup(cleanup: Cleanup): Cleanup {
    if (this.disposedState) {
      cleanup();
      return cleanup;
    }
    this.cleanups.push(cleanup);
    return cleanup;
  }

  dispose(): void {
    if (this.disposedState) return;
    this.disposedState = true;
    const parent = this.parent;
    this.parent = null;
    parent?.release(this);
    this.disposeOwned();
  }

  protected resetOwned(): void {
    this.disposeOwned();
  }

  private disposeOwned(): void {
    const errors: unknown[] = [];
    const children = [...this.children];
    this.children.clear();
    for (const child of children) {
      try {
        child.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    const cleanups = this.cleanups.splice(0);
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Reactive cleanup failed");
  }
}

export type ReactiveObserverOptions = {
  name?: string;
  notify?: () => void;
  owner?: ReactiveOwner | null;
  priority?: ReactivePriority;
  scheduler?: ReactiveScheduler;
  shouldRun?: () => boolean;
};

export abstract class ReactiveSource {
  private readonly observers = new Set<ReactiveObserver>();

  constructor(readonly debugName = "source") {}

  addObserver(observer: ReactiveObserver): void {
    this.observers.add(observer);
  }

  removeObserver(observer: ReactiveObserver): void {
    this.observers.delete(observer);
  }

  protected get observerCount(): number {
    return this.observers.size;
  }

  protected get derivationFrame(): ReactiveObserver | null {
    return null;
  }

  protected track(): void {
    activeObserver?.dependOn(this);
  }

  protected notifyObservers(): void {
    emitReactiveDebugEvent({ kind: "notify", source: this.debugName, observerCount: this.observers.size });
    const previousDerivation = notifyingDerivation;
    notifyingDerivation = this.derivationFrame;
    beginBatch();
    try {
      for (const observer of [...this.observers]) observer.notify();
    } finally {
      notifyingDerivation = previousDerivation;
      endBatch();
    }
  }

  protected clearObservers(): void {
    this.observers.clear();
  }
}

export class ReactiveObserver extends ReactiveOwner {
  private readonly dependencies = new Map<ReactiveSource, number>();
  private readonly runBody: () => void;
  private readonly notifyBody?: () => void;
  private readonly priority: ReactivePriority;
  private readonly scheduler?: ReactiveScheduler;
  private readonly shouldRun?: () => boolean;
  private readonly label: string;
  private trackingEpoch = 0;
  private running = false;
  private queued = false;
  private schedulerPending = false;

  constructor(runBody: () => void, options: ReactiveObserverOptions = {}) {
    super(options.owner === undefined ? activeOwner : options.owner);
    this.runBody = runBody;
    this.notifyBody = options.notify;
    this.priority = options.priority ?? "effect";
    this.scheduler = options.scheduler;
    this.shouldRun = options.shouldRun;
    this.label = options.name ?? this.priority;
  }

  dependOn(source: ReactiveSource): void {
    const trackedAt = this.dependencies.get(source);
    if (trackedAt === this.trackingEpoch) return;
    this.dependencies.set(source, this.trackingEpoch);
    if (trackedAt !== undefined) return;
    source.addObserver(this);
    emitReactiveDebugEvent({ kind: "track", observer: this.label, source: source.debugName });
  }

  notify(): void {
    if (this.disposedState) return;
    if (this.running && !this.notifiedByPull()) throw new ReactiveCycleError(this.label);
    if (this.notifyBody) {
      this.notifyBody();
      return;
    }
    this.schedule();
  }

  schedule(): void {
    if (this.disposedState || this.queued || this.schedulerPending) return;
    emitReactiveDebugEvent({ kind: "schedule", observer: this.label });
    if (!this.scheduler) {
      enqueueObserver(this);
      return;
    }
    this.schedulerPending = true;
    this.scheduler(() => {
      this.schedulerPending = false;
      enqueueObserver(this);
    });
  }

  markQueued(): boolean {
    if (this.disposedState || this.queued) return false;
    this.queued = true;
    return true;
  }

  flush(): void {
    if (this.disposedState) return;
    this.queued = false;
    this.run();
  }

  run(): void {
    if (this.disposedState) return;
    if (this.shouldRun && !this.shouldRun()) return;
    if (this.running) throw new ReactiveCycleError(this.label);
    this.resetOwned();
    this.beginTracking();
    const previousObserver = activeObserver;
    const previousOwner = activeOwner;
    activeObserver = this;
    activeOwner = this;
    this.running = true;
    emitReactiveDebugEvent({ kind: "run:start", observer: this.label });
    try {
      this.runBody();
    } finally {
      this.running = false;
      activeObserver = previousObserver;
      activeOwner = previousOwner;
      this.pruneDependencies();
      emitReactiveDebugEvent({ kind: "run:end", observer: this.label });
    }
  }

  dispose(): void {
    if (this.disposedState) return;
    this.queued = false;
    this.schedulerPending = false;
    emitReactiveDebugEvent({ kind: "dispose", observer: this.label });
    pendingComputations.delete(this);
    pendingEffects.delete(this);
    this.clearDependencies();
    super.dispose();
  }

  queueTarget(): Set<ReactiveObserver> {
    return this.priority === "computed" ? pendingComputations : pendingEffects;
  }

  detachDependencies(): void {
    this.clearDependencies();
  }

  private notifiedByPull(): boolean {
    return notifyingDerivation !== null && notifyingDerivation !== this;
  }

  private beginTracking(): void {
    this.trackingEpoch++;
    if (this.trackingEpoch <= Number.MAX_SAFE_INTEGER) return;
    this.trackingEpoch = 1;
    for (const source of this.dependencies.keys()) {
      this.dependencies.set(source, 0);
    }
  }

  private pruneDependencies(): void {
    for (const [source, trackedAt] of this.dependencies) {
      if (trackedAt === this.trackingEpoch) continue;
      this.dependencies.delete(source);
      source.removeObserver(this);
    }
  }

  private clearDependencies(): void {
    for (const source of this.dependencies.keys()) source.removeObserver(this);
    this.dependencies.clear();
  }
}

function enqueueObserver(observer: ReactiveObserver): void {
  if (!observer.markQueued()) return;
  observer.queueTarget().add(observer);
  if (batchDepth === 0) flushReactiveUpdates();
}

function shiftObserver(queue: Set<ReactiveObserver>): ReactiveObserver | null {
  const next = queue.values().next();
  if (next.done) return null;
  queue.delete(next.value);
  return next.value;
}

export function flushReactiveUpdates(): void {
  if (flushing) return;
  flushing = true;
  try {
    while (pendingComputations.size > 0 || pendingEffects.size > 0) {
      const observer = shiftObserver(pendingComputations) ?? shiftObserver(pendingEffects);
      observer?.flush();
    }
  } finally {
    flushing = false;
  }
}

function beginBatch(): void {
  batchDepth++;
}

function endBatch(): void {
  batchDepth--;
  if (batchDepth === 0) flushReactiveUpdates();
}

export function batch<T>(run: ReactiveReader<T>): T {
  beginBatch();
  try {
    return run();
  } finally {
    endBatch();
  }
}

export function untrack<T>(run: ReactiveReader<T>): T {
  const previous = activeObserver;
  activeObserver = null;
  try {
    return run();
  } finally {
    activeObserver = previous;
  }
}

export function createRoot<T>(run: (dispose: Cleanup) => T): T {
  const owner = new ReactiveOwner(activeOwner);
  const previous = activeOwner;
  activeOwner = owner;
  try {
    return run(() => owner.dispose());
  } finally {
    activeOwner = previous;
  }
}

export function getOwner(): ReactiveOwner | null {
  return activeOwner;
}

export function runWithOwner<T>(owner: ReactiveOwner | null, run: ReactiveReader<T>): T {
  const previous = activeOwner;
  activeOwner = owner;
  try {
    return run();
  } finally {
    activeOwner = previous;
  }
}

export function onCleanup(cleanup: Cleanup): Cleanup {
  if (!activeOwner) throw new ReactiveOwnerError("onCleanup requires an active reactive owner");
  return activeOwner.addCleanup(cleanup);
}

export function equalityChanged<T>(previous: T, next: T, equals: Equality<T> | undefined): boolean {
  if (equals === false) return true;
  return !(equals ?? Object.is)(previous, next);
}
