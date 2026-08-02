import { describe, expect, it } from "vitest";
import { effect, signal } from "../../src/index.js";

describe("Signal", () => {
  it("notifies effects when the value changes", () => {
    const count = signal(1);
    let seen = 0;
    const stop = effect(() => {
      seen = count.value;
    });

    expect(seen).toBe(1);
    count.set(2);
    expect(seen).toBe(2);
    stop();
    count.set(3);
    expect(seen).toBe(2);
  });

  it("supports subscriptions and updates", () => {
    const count = signal(1);
    const seen: number[] = [];
    const stop = count.subscribe((value) => seen.push(value));

    count.update((value) => value + 2);
    expect(count.update((value) => value + 1)).toBe(count);
    stop();
    count.set(9);

    expect(seen).toEqual([1, 3, 4]);
    expect(count.peek()).toBe(9);
  });

  it("supports property assignment and fluent set", () => {
    const count = signal(1);
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(count.value);
    });

    expect(count.set(2)).toBe(count);
    count.value = 3;
    stop();

    expect(seen).toEqual([1, 2, 3]);
  });

  it("supports custom equality", () => {
    const state = signal({ count: 1 }, {
      equals: (left, right) => left.count === right.count,
    });
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(state.value.count);
    });

    state.set({ count: 1 });
    state.set({ count: 2 });
    stop();

    expect(seen).toEqual([1, 2]);
  });

  it("can force notifications when equality is disabled", () => {
    const count = signal(1, { equals: false });
    let runs = 0;
    const stop = effect(() => {
      count.value;
      runs++;
    });

    count.set(1);
    stop();

    expect(runs).toBe(2);
  });

  it("can clear subscribers through dispose", () => {
    const count = signal(1);
    let seen = 0;
    effect(() => {
      seen = count.value;
    });

    count.dispose();
    count.set(2);

    expect(seen).toBe(1);
  });

  it("allows subscription cleanup to be called repeatedly", () => {
    const count = signal(1);
    const seen: number[] = [];
    const stop = count.subscribe((value) => seen.push(value));

    stop();
    stop();
    count.set(2);

    expect(seen).toEqual([1]);
  });

});
