import { describe, expect, it } from "vitest";
import { ReactiveDebugEvent, computed, effect, resource, setReactiveDebugSink, signal } from "../../src/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

async function tick(): Promise<void> {
  await Promise.resolve();
}

describe("Resource", () => {
  it("tracks synchronous reactive dependencies", () => {
    const count = signal(1);
    const doubled = resource(() => count.value * 2, { name: "doubled" });

    expect(doubled.state).toBe("ready");
    expect(doubled.loading).toBe(false);
    expect(doubled.value).toBe(2);

    count.set(2);

    expect(doubled.value).toBe(4);
    doubled.dispose();
  });

  it("ignores stale async results after the source changes", async () => {
    const id = signal(1);
    const first = deferred<string>();
    const second = deferred<string>();
    const requests: number[] = [];
    const data = resource(id, (value) => {
      requests.push(value);
      return value === 1 ? first.promise : second.promise;
    }, { name: "user" });

    expect(data.state).toBe("pending");
    expect(requests).toEqual([1]);

    id.set(2);
    expect(data.state).toBe("pending");
    expect(requests).toEqual([1, 2]);

    first.resolve("old");
    await tick();
    expect(data.value).toBeUndefined();
    expect(data.loading).toBe(true);

    second.resolve("new");
    await tick();
    expect(data.value).toBe("new");
    expect(data.state).toBe("ready");
    data.dispose();
  });

  it("supports optimistic mutation and manual refetch", async () => {
    let serverValue = 1;
    const data = resource(() => serverValue, { name: "counter" });

    expect(data.value).toBe(1);
    data.mutate((previous) => (previous ?? 0) + 10);
    expect(data.value).toBe(11);

    serverValue = 2;
    await data.refetch();

    expect(data.value).toBe(2);
    data.dispose();
  });

  it("flushes resource refreshes before dependent user effects", () => {
    const count = signal(1);
    const doubled = computed(() => count.value * 2);
    const tax = resource(() => doubled.value + 1, { name: "tax" });
    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(`${doubled.value}:${tax.value}`);
    });

    count.set(2);

    expect(seen).toEqual(["2:3", "4:5"]);
    stop();
    tax.dispose();
  });

  it("stores fetch errors without throwing from construction", () => {
    const error = new Error("boom");
    const data = resource(() => {
      throw error;
    }, { name: "broken" });

    expect(data.state).toBe("errored");
    expect(data.error).toBe(error);
    expect(data.value).toBeUndefined();
    data.dispose();
  });

  it("emits resource debug state transitions", async () => {
    const done = deferred<string>();
    const events: ReactiveDebugEvent[] = [];
    setReactiveDebugSink((event) => events.push(event));
    const data = resource(() => done.promise, { name: "profile" });

    try {
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "resource", name: "profile", state: "pending", requestId: 1 }),
      ]));

      done.resolve("ready");
      await tick();

      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "resource", name: "profile", state: "ready", requestId: 1 }),
      ]));
    } finally {
      setReactiveDebugSink(null);
      data.dispose();
    }
  });
});
