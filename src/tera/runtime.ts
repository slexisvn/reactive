import type { BuiltinRegistryMap, RuntimeFunctionPayload, TaggedValue, TeraConverters } from "./types.js";
import { batch, computed, effect, resource, untrack, watch, Computed, Resource, Signal } from "../index.js";
import { REACTIVE_INTRINSICS } from "./intrinsics.js";

type NativeFunction = (...args: unknown[]) => unknown;
type ReadableHandle = Signal<unknown> | Computed<unknown> | Resource<unknown, unknown> | { value: unknown };
type WritableHandle = Record<string, unknown> & { set?: NativeFunction; update?: NativeFunction; mutate?: NativeFunction; refetch?: NativeFunction };

type Bridge = {
  toNative(value: TaggedValue | undefined): unknown;
  toTagged(value: unknown): TaggedValue;
  callback(value: TaggedValue | undefined, name: string): NativeFunction;
  readable(value: TaggedValue | undefined, name: string): ReadableHandle;
  writable(value: TaggedValue | undefined, name: string): WritableHandle;
  readProperty(handle: TaggedValue | undefined, property: string): TaggedValue;
  watchReader(value: TaggedValue | undefined): () => unknown;
};

function runtimeFunction(name: string, call: RuntimeFunctionPayload["call"]): RuntimeFunctionPayload {
  return { name, call };
}

function createBridge(convert: TeraConverters): Bridge {
  const toNative = (value: TaggedValue | undefined): unknown => value === undefined ? undefined : convert.taggedToNative(value);
  const toTagged = (value: unknown): TaggedValue => convert.nativeToTagged(value);

  const callback = (value: TaggedValue | undefined, name: string): NativeFunction => {
    const fn = toNative(value);
    if (typeof fn !== "function") throw new TypeError(`${name} expects a function`);
    return fn as NativeFunction;
  };

  const readable = (value: TaggedValue | undefined, name: string): ReadableHandle => {
    const handle = toNative(value);
    if (handle instanceof Signal || handle instanceof Computed || handle instanceof Resource) return handle;
    if (handle && typeof handle === "object" && "value" in handle) return handle as ReadableHandle;
    throw new TypeError(`${name} expects a reactive handle`);
  };

  const writable = (value: TaggedValue | undefined, name: string): WritableHandle => {
    const handle = toNative(value);
    if (handle instanceof Signal || handle instanceof Resource) return handle as unknown as WritableHandle;
    if (handle && typeof handle === "object") return handle as WritableHandle;
    throw new TypeError(`${name} expects a writable reactive handle`);
  };

  const readProperty = (handle: TaggedValue | undefined, property: string): TaggedValue => {
    const target = readable(handle, property) as Record<string, unknown>;
    return toTagged(target[property]);
  };

  const watchReader = (value: TaggedValue | undefined): () => unknown => {
    const source = toNative(value);
    if (typeof source === "function") return source as () => unknown;
    if (source instanceof Signal || source instanceof Computed || source instanceof Resource) return () => source.value;
    if (source && typeof source === "object" && "value" in source) return () => (source as { value: unknown }).value;
    throw new TypeError("watch expects a function, signal, or computed source");
  };

  return { toNative, toTagged, callback, readable, writable, readProperty, watchReader };
}

export function createReactiveRuntimeBuiltins(converters: TeraConverters): BuiltinRegistryMap {
  const { toNative, toTagged, callback, readable, writable, readProperty, watchReader } = createBridge(converters);
  return {
    [REACTIVE_INTRINSICS.signal]: runtimeFunction(REACTIVE_INTRINSICS.signal, (args) => toTagged(new Signal(toNative(args[0])))),
    [REACTIVE_INTRINSICS.read]: runtimeFunction(REACTIVE_INTRINSICS.read, (args) => toTagged(readable(args[0], REACTIVE_INTRINSICS.read).value)),
    [REACTIVE_INTRINSICS.write]: runtimeFunction(REACTIVE_INTRINSICS.write, (args) => {
      const target = writable(args[0], REACTIVE_INTRINSICS.write);
      if (typeof target.set !== "function") throw new TypeError(`${REACTIVE_INTRINSICS.write} expects a signal handle`);
      target.set(toNative(args[1]));
      return args[0] ?? toTagged(undefined);
    }),
    [REACTIVE_INTRINSICS.update]: runtimeFunction(REACTIVE_INTRINSICS.update, (args) => {
      const target = writable(args[0], REACTIVE_INTRINSICS.update);
      if (typeof target.update !== "function") throw new TypeError(`${REACTIVE_INTRINSICS.update} expects a signal handle`);
      target.update(callback(args[1], REACTIVE_INTRINSICS.update));
      return args[0] ?? toTagged(undefined);
    }),
    [REACTIVE_INTRINSICS.computed]: runtimeFunction(REACTIVE_INTRINSICS.computed, (args) => toTagged(computed(callback(args[0], REACTIVE_INTRINSICS.computed)))),
    [REACTIVE_INTRINSICS.effect]: runtimeFunction(REACTIVE_INTRINSICS.effect, (args) => {
      const run = callback(args[0], REACTIVE_INTRINSICS.effect);
      return toTagged(effect(() => {
        const cleanup = run();
        return typeof cleanup === "function" ? cleanup as () => void : undefined;
      }));
    }),
    [REACTIVE_INTRINSICS.resource]: runtimeFunction(REACTIVE_INTRINSICS.resource, (args) => toTagged(resource(callback(args[0], REACTIVE_INTRINSICS.resource)))),
    [REACTIVE_INTRINSICS.batch]: runtimeFunction(REACTIVE_INTRINSICS.batch, (args) => toTagged(batch(callback(args[0], REACTIVE_INTRINSICS.batch)))),
    [REACTIVE_INTRINSICS.untrack]: runtimeFunction(REACTIVE_INTRINSICS.untrack, (args) => toTagged(untrack(callback(args[0], REACTIVE_INTRINSICS.untrack)))),
    [REACTIVE_INTRINSICS.watch]: runtimeFunction(REACTIVE_INTRINSICS.watch, (args) => {
      const run = callback(args[1], REACTIVE_INTRINSICS.watch);
      return toTagged(watch(watchReader(args[0]), (value, previous) => { run(value, previous); }));
    }),
    [REACTIVE_INTRINSICS.peek]: runtimeFunction(REACTIVE_INTRINSICS.peek, (args) => {
      const target = readable(args[0], REACTIVE_INTRINSICS.peek) as { peek?: NativeFunction; value: unknown };
      return toTagged(typeof target.peek === "function" ? target.peek() : target.value);
    }),
    [REACTIVE_INTRINSICS.get]: runtimeFunction(REACTIVE_INTRINSICS.get, (args) => readProperty(args[0], String(toNative(args[1])))),
    [REACTIVE_INTRINSICS.mutate]: runtimeFunction(REACTIVE_INTRINSICS.mutate, (args) => {
      const target = writable(args[0], REACTIVE_INTRINSICS.mutate);
      if (typeof target.mutate !== "function") throw new TypeError(`${REACTIVE_INTRINSICS.mutate} expects a resource handle`);
      target.mutate(toNative(args[1]));
      return args[0] ?? toTagged(undefined);
    }),
    [REACTIVE_INTRINSICS.refetch]: runtimeFunction(REACTIVE_INTRINSICS.refetch, (args) => {
      const target = writable(args[0], REACTIVE_INTRINSICS.refetch);
      if (typeof target.refetch !== "function") throw new TypeError(`${REACTIVE_INTRINSICS.refetch} expects a resource handle`);
      return toTagged(target.refetch());
    }),
  };
}
