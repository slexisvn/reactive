import { describe, expect, it } from "vitest";
import { ReactiveCycleError, ReactiveDebugEvent, ReactiveOwnerError, batch, computed, createRoot, effect, getOwner, onCleanup, runWithOwner, signal, untrack, withReactiveDebugSink } from "../../src/index.js";

describe("reactive graph", () => {
  it("coalesces notifications inside a batch", () => {
    const count = signal(0);
    let runs = 0;
    let seen = 0;
    const stop = effect(() => {
      runs++;
      seen = count.value;
    });

    batch(() => {
      count.set(1);
      count.set(2);
      count.set(3);
    });

    expect(seen).toBe(3);
    expect(runs).toBe(2);
    stop();
  });

  it("flushes only after the outermost nested batch completes", () => {
    const count = signal(0);
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(count.value);
    });

    batch(() => {
      count.set(1);
      batch(() => {
        count.set(2);
        count.set(3);
      });
      expect(seen).toEqual([0]);
      count.set(4);
    });
    stop();

    expect(seen).toEqual([0, 4]);
  });

  it("can read without tracking", () => {
    const count = signal(1);
    let runs = 0;
    const stop = effect(() => {
      runs++;
      untrack(() => count.value);
    });

    count.set(2);
    expect(runs).toBe(1);
    stop();
  });

  it("reconciles stable dependencies without retracking them on every run", () => {
    const events: ReactiveDebugEvent[] = [];
    const seen: number[] = [];
    withReactiveDebugSink((event) => events.push(event), () => {
      const count = signal(0, { name: "count" });
      const stop = effect(() => {
        seen.push(count.value + count.value);
      }, { name: "render" });

      count.set(1);
      count.set(2);
      stop();
    });

    const tracks = events.filter((event) => event.kind === "track" && event.observer === "render" && event.source === "count.signal");
    expect(seen).toEqual([0, 2, 4]);
    expect(tracks).toHaveLength(1);
  });

  it("runs effect cleanups before rerun and dispose", () => {
    const count = signal(1);
    const events: string[] = [];
    const stop = effect(() => {
      events.push(`run ${count.value}`);
      onCleanup(() => events.push(`cleanup ${count.peek()}`));
    });

    count.set(2);
    stop();

    expect(events).toEqual(["run 1", "cleanup 2", "run 2", "cleanup 2"]);
  });

  it("runs owner cleanups in reverse registration order", () => {
    const events: string[] = [];
    const dispose = createRoot((disposeRoot) => {
      onCleanup(() => events.push("first"));
      onCleanup(() => events.push("second"));
      return disposeRoot;
    });

    dispose();

    expect(events).toEqual(["second", "first"]);
  });

  it("disposes nested effects owned by a root", () => {
    const count = signal(1);
    const seen: number[] = [];
    const dispose = createRoot((disposeRoot) => {
      effect(() => {
        seen.push(count.value);
      });
      return disposeRoot;
    });

    count.set(2);
    dispose();
    count.set(3);

    expect(seen).toEqual([1, 2]);
  });

  it("keeps detached effects alive after the current root is disposed", () => {
    const count = signal(1);
    const seen: number[] = [];
    let stopDetached = () => {};
    const dispose = createRoot((disposeRoot) => {
      stopDetached = effect(() => {
        seen.push(count.value);
      }, { detached: true });
      return disposeRoot;
    });

    count.set(2);
    dispose();
    count.set(3);
    stopDetached();
    count.set(4);

    expect(seen).toEqual([1, 2, 3]);
  });

  it("can run work under a captured owner", () => {
    const count = signal(1);
    const seen: number[] = [];
    const dispose = createRoot((disposeRoot) => {
      const owner = getOwner();
      runWithOwner(owner, () => {
        effect(() => {
          seen.push(count.value);
        });
      });
      return disposeRoot;
    });

    count.set(2);
    dispose();
    count.set(3);

    expect(seen).toEqual([1, 2]);
  });

  it("supports custom effect scheduling", () => {
    const count = signal(0);
    const jobs: Array<() => void> = [];
    let seen = 0;
    const stop = effect(() => {
      seen = count.value;
    }, {
      scheduler: (job) => jobs.push(job),
    });

    count.set(1);
    count.set(2);
    expect(seen).toBe(0);
    expect(jobs).toHaveLength(1);
    jobs.shift()?.();
    expect(seen).toBe(2);
    stop();
  });

  it("does not run a scheduled effect after it is disposed", () => {
    const count = signal(0);
    const jobs: Array<() => void> = [];
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(count.value);
    }, {
      scheduler: (job) => jobs.push(job),
    });

    count.set(1);
    stop();
    jobs.shift()?.();

    expect(seen).toEqual([0]);
  });

  it("flushes invalidated computed observers before dependent effects", () => {
    const count = signal(1);
    const doubled = computed(() => count.value * 2);
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(doubled.value);
    });

    batch(() => {
      count.set(2);
      count.set(3);
    });
    stop();

    expect(seen).toEqual([2, 6]);
  });

  it("throws when cleanup is registered outside an owner", () => {
    expect(() => onCleanup(() => {})).toThrow(ReactiveOwnerError);
  });

  it("detects direct self invalidation cycles", () => {
    const count = signal(0);

    expect(() => effect(() => {
      count.set(count.value + 1);
    })).toThrow(ReactiveCycleError);
  });

  it("emits debug events for dependency tracking, scheduling and disposal", () => {
    const events: ReactiveDebugEvent[] = [];
    withReactiveDebugSink((event) => events.push(event), () => {
      const count = signal(0, { name: "count" });
      const stop = effect(() => {
        count.value;
      }, { name: "render" });

      count.set(1);
      stop();
    });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "run:start", observer: "render" }),
      expect.objectContaining({ kind: "track", observer: "render", source: "count.signal" }),
      expect.objectContaining({ kind: "notify", source: "count.signal" }),
      expect.objectContaining({ kind: "schedule", observer: "render" }),
      expect.objectContaining({ kind: "dispose", observer: "render" }),
    ]));
  });

  it("invalidates every observer of a source before recomputing any of them", () => {
    const base = signal(1, { name: "base" });
    const doubled = computed(() => base.value * 2, { name: "doubled" });
    const sum = computed(() => base.value + doubled.value, { name: "sum" });
    const seen: number[] = [];

    const stop = effect(() => {
      seen.push(sum.value);
    });

    base.set(5);
    base.set(9);
    stop();

    expect(seen).toEqual([3, 15, 27]);
  });
});
