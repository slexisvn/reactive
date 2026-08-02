import type { BindOptions, NativeHostBuiltinRegistry } from "./types.js";
import { batch, computed, createRoot, effect, onCleanup, resource, signal, untrack, watch } from "../index.js";

const cleanupType = "() -> void";
const signalFields = {
  value: { type: "T" },
  peek: { type: "() -> T" },
  set: { type: "(value: T) -> ReactiveSignal<T>" },
  update: { type: "(update: (T) -> T) -> ReactiveSignal<T>" },
  subscribe: { type: `(listener: (T) -> void) -> ${cleanupType}` },
  dispose: { type: cleanupType },
};
const computedFields = {
  value: { type: "T" },
  peek: { type: "() -> T" },
  subscribe: { type: `(listener: (T) -> void) -> ${cleanupType}` },
  dispose: { type: cleanupType },
};
const resourceFields = {
  value: { type: "T | undefined" },
  latest: { type: "T | undefined" },
  state: { type: "string" },
  loading: { type: "bool" },
  error: { type: "any" },
  peek: { type: "() -> T | undefined" },
  refetch: { type: "() -> Promise<T | undefined>" },
  mutate: { type: "(value: T) -> ReactiveResource<T>" },
  subscribe: { type: `(listener: (T | undefined) -> void) -> ${cleanupType}` },
  dispose: { type: cleanupType },
};
const reactiveBuiltins = [
  { name: "Signal", typeParams: ["T"], params: [{ name: "value", type: "T" }], returns: "ReactiveSignal<T>" },
  { name: "signal", typeParams: ["T"], params: [{ name: "value", type: "T" }], returns: "ReactiveSignal<T>" },
  { name: "computed", typeParams: ["T"], params: [{ name: "compute", type: "() -> T" }], returns: "ReactiveComputed<T>" },
  { name: "resource", typeParams: ["T"], params: [{ name: "fetch", type: "() -> T" }], returns: "ReactiveResource<T>" },
  { name: "effect", params: [{ name: "run", type: "() -> any" }], returns: cleanupType },
  { name: "batch", typeParams: ["T"], params: [{ name: "run", type: "() -> T" }], returns: "T" },
  { name: "untrack", typeParams: ["T"], params: [{ name: "run", type: "() -> T" }], returns: "T" },
  { name: "watch", params: [{ name: "source", type: "any" }, { name: "run", type: "(any, any) -> any" }], returns: cleanupType },
  { name: "root", params: [{ name: "run", type: "Function" }], returns: "any" },
  { name: "cleanup", params: [{ name: "run", type: "() -> any" }], returns: "void" },
] satisfies NonNullable<BindOptions["builtins"]>;

function callback(value: unknown, name: string): (...args: unknown[]) => unknown {
  if (typeof value !== "function") throw new TypeError(`${name} expects a function`);
  return value as (...args: unknown[]) => unknown;
}

function watchReader(value: unknown): () => unknown {
  if (typeof value === "function") return value as () => unknown;
  if (value && typeof value === "object" && "value" in value) return () => (value as { value: unknown }).value;
  throw new TypeError("watch expects a function, signal, or computed source");
}

export function createReactiveHostBuiltins(): NativeHostBuiltinRegistry {
  return {
    Signal: (value) => signal(value),
    signal: (value) => signal(value),
    computed: (run) => computed(callback(run, "computed")),
    resource: (run) => resource(callback(run, "resource")),
    effect: (run) => {
      const fn = callback(run, "effect");
      return effect(() => {
        const cleanup = fn();
        return typeof cleanup === "function" ? cleanup as () => void : undefined;
      });
    },
    batch: (run) => batch(callback(run, "batch")),
    untrack: (run) => untrack(callback(run, "untrack")),
    watch: (source, run) => {
      const fn = callback(run, "watch");
      return watch(watchReader(source), (value, previous) => { fn(value, previous); });
    },
    root: (run) => createRoot((dispose) => callback(run, "root")(dispose)),
    cleanup: (run) => {
      const fn = callback(run, "cleanup");
      onCleanup(() => { fn(); });
    },
  };
}

export const reactiveCheckerMetadata: BindOptions = {
  interfaces: [
    {
      name: "ReactiveSignal",
      typeParams: ["T"],
      fields: signalFields,
    },
    {
      name: "ReactiveComputed",
      typeParams: ["T"],
      fields: computedFields,
    },
    {
      name: "ReactiveResource",
      typeParams: ["T"],
      fields: resourceFields,
    },
  ],
  builtins: reactiveBuiltins,
};

export const reactiveCheckerBuiltins = reactiveCheckerMetadata.builtins ?? [];
