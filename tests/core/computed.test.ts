import { describe, expect, it } from "vitest";
import { ReactiveCycleError, computed, effect, signal, withReactiveDebugSink, type ReactiveDebugEvent } from "../../src/index.js";

describe("Computed", () => {
  it("is lazy and recalculates after dependencies change", () => {
    const count = signal(2);
    let calls = 0;
    const doubled = computed(() => {
      calls++;
      return count.value * 2;
    });

    expect(calls).toBe(0);
    expect(doubled.value).toBe(4);
    expect(calls).toBe(1);
    expect(doubled.value).toBe(4);
    expect(calls).toBe(1);

    count.set(3);
    expect(calls).toBe(1);
    expect(doubled.value).toBe(6);
    expect(calls).toBe(2);
  });

  it("can drive effects", () => {
    const count = signal(2);
    const doubled = computed(() => count.value * 2);
    let seen = 0;
    const stop = effect(() => {
      seen = doubled.value;
    });

    count.set(4);
    expect(seen).toBe(8);
    stop();
  });

  it("updates dynamic dependencies without retaining stale branches", () => {
    const flag = signal(true);
    const left = signal(1);
    const right = signal(10);
    const selected = computed(() => flag.value ? left.value : right.value);
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(selected.value);
    });

    left.set(2);
    flag.set(false);
    left.set(3);
    right.set(11);
    stop();

    expect(seen).toEqual([1, 2, 10, 11]);
  });

  it("suppresses downstream effects when computed equality says unchanged", () => {
    const count = signal(0);
    const parity = computed(() => count.value % 2, { equals: Object.is });
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(parity.value);
    });

    count.set(2);
    count.set(4);
    count.set(5);
    stop();

    expect(seen).toEqual([0, 1]);
  });

  it("can force downstream updates when computed equality is disabled", () => {
    const count = signal(0);
    const constant = computed(() => {
      count.value;
      return 1;
    }, { equals: false });
    let runs = 0;
    const stop = effect(() => {
      constant.value;
      runs++;
    });

    count.set(1);
    stop();

    expect(runs).toBe(2);
  });

  it("subscribes immediately and stops after cleanup", () => {
    const count = signal(1);
    const doubled = computed(() => count.value * 2);
    const seen: number[] = [];
    const stop = doubled.subscribe((value) => seen.push(value));

    count.set(2);
    stop();
    count.set(3);

    expect(seen).toEqual([2, 4]);
  });

  it("keeps chained computed values consistent for one effect pass", () => {
    const count = signal(1);
    const doubled = computed(() => count.value * 2);
    const label = computed(() => `value:${doubled.value}`);
    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(label.value);
    });

    count.set(2);
    count.set(3);
    stop();

    expect(seen).toEqual(["value:2", "value:4", "value:6"]);
  });

  it("keeps dependencies after a queued computed was already read lazily", () => {
    const subtotal = signal(25);
    const coupon = signal(0);
    const discount = computed(() => subtotal.value * coupon.value);
    const total = computed(() => subtotal.value - discount.value);
    const seen: number[] = [];
    const stop = effect(() => {
      seen.push(total.value);
    });

    subtotal.set(37.5);
    coupon.set(0.1);
    stop();

    expect(seen).toEqual([25, 37.5, 33.75]);
  });

  it("does not recompute disposed computed values through stale dependencies", () => {
    const count = signal(1);
    let calls = 0;
    const doubled = computed(() => {
      calls++;
      return count.value * 2;
    });

    expect(doubled.value).toBe(2);
    doubled.dispose();
    count.set(2);

    expect(calls).toBe(1);
  });

  it("detaches unobserved dirty computed values from upstream sources", () => {
    const events: ReactiveDebugEvent[] = [];
    let calls = 0;

    withReactiveDebugSink((event) => events.push(event), () => {
      const count = signal(1, { name: "count" });
      const doubled = computed(() => {
        calls++;
        return count.value * 2;
      }, { name: "doubled" });

      expect(doubled.value).toBe(2);
      count.set(2);
      count.set(3);
      expect(doubled.value).toBe(6);
    });

    const countNotifications = events
      .filter((event) => event.kind === "notify" && event.source === "count.signal")
      .map((event) => event.observerCount);
    expect(calls).toBe(2);
    expect(countNotifications).toEqual([1, 0]);
  });

  it("detects recursive computed reads", () => {
    let self!: ReturnType<typeof computed<number>>;
    self = computed(() => self.value + 1, { name: "self" });

    expect(() => self.value).toThrow(ReactiveCycleError);
  });

  it("pulls a stale sibling from a diamond without reporting a cycle", () => {
    const price = signal(12.5, { name: "price" });
    const quantity = signal(2, { name: "quantity" });
    const coupon = signal(0, { name: "coupon" });
    const subtotal = computed(() => price.value * quantity.value, { name: "subtotal" });
    const discount = computed(() => subtotal.value * coupon.value, { name: "discount" });
    const total = computed(() => subtotal.value - discount.value, { name: "total" });
    const seen: number[] = [];

    total.subscribe(() => {});
    const stop = effect(() => {
      seen.push(total.value);
    });

    quantity.set(3);
    coupon.set(0.1);
    price.update((value) => value + 2.5);

    expect(seen).toEqual([25, 37.5, 33.75, 40.5]);
    expect(total.value).toBe(40.5);
    expect(discount.value).toBe(4.5);
    stop();
  });

  it("still reports a cycle when a computed writes one of its own dependencies", () => {
    const count = signal(0, { name: "count" });
    const looping = computed(() => {
      const next = count.value + 1;
      count.set(next);
      return next;
    }, { name: "looping" });

    count.subscribe(() => {});

    expect(() => looping.value).toThrow(ReactiveCycleError);
  });

});
