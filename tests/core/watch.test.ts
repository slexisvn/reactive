import { describe, expect, it } from "vitest";
import { effect, on, signal, watch } from "../../src/index.js";

describe("watch", () => {
  it("runs after source changes with previous values", () => {
    const count = signal(1);
    const seen: Array<[number, number | undefined]> = [];
    const stop = watch(count, (value, previous) => {
      seen.push([value, previous]);
    });

    count.set(2);
    count.set(3);
    stop();

    expect(seen).toEqual([[2, 1], [3, 2]]);
  });

  it("supports immediate watchers and cleanup", () => {
    const count = signal(1);
    const events: string[] = [];
    const stop = watch(count, (value, previous, cleanup) => {
      events.push(`${previous ?? "none"} -> ${value}`);
      cleanup(() => events.push(`cleanup ${value}`));
    }, { immediate: true });

    count.set(2);
    stop();

    expect(events).toEqual(["none -> 1", "cleanup 1", "1 -> 2", "cleanup 2"]);
  });

  it("does not track signals read inside the watch callback", () => {
    const source = signal(1);
    const incidental = signal(10);
    const seen: number[] = [];
    const stop = watch(source, (value) => {
      seen.push(value + incidental.value);
    }, { immediate: true });

    incidental.set(20);
    source.set(2);
    stop();

    expect(seen).toEqual([11, 22]);
  });

  it("respects custom equality for watch sources", () => {
    const source = signal({ count: 1 });
    const seen: number[] = [];
    const stop = watch(source, (value) => {
      seen.push(value.count);
    }, {
      equals: (previous, next) => previous.count === next.count,
    });

    source.set({ count: 1 });
    source.set({ count: 2 });
    source.set({ count: 2 });
    stop();

    expect(seen).toEqual([2]);
  });

  it("creates explicit dependencies with on", () => {
    const tracked = signal(1);
    const incidental = signal(10);
    const seen: number[] = [];
    const stop = effect(on(tracked, (value) => {
      seen.push(value + incidental.value);
    }));

    incidental.set(20);
    tracked.set(2);
    stop();

    expect(seen).toEqual([11, 22]);
  });

  it("passes previous values through explicit on dependencies", () => {
    const count = signal(1);
    const seen: Array<[number, number | undefined]> = [];
    const stop = effect(on(count, (value, previous) => {
      seen.push([value, previous]);
    }));

    count.set(2);
    count.set(3);
    stop();

    expect(seen).toEqual([[1, undefined], [2, 1], [3, 2]]);
  });

  it("can defer initial on callbacks", () => {
    const count = signal(1);
    const seen: number[] = [];
    const stop = effect(on(count, (value) => {
      seen.push(value);
    }, { defer: true }));

    count.set(2);
    stop();

    expect(seen).toEqual([2]);
  });
});
