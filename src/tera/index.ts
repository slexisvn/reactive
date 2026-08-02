import type { CheckSourceOptions, EngineOptions, TeraConverters, TeraExtension, TypecheckMode } from "./types.js";
import { reactiveCompilerMetadata } from "./compiler.js";
import { reactiveCheckerBuiltins, reactiveCheckerMetadata, createReactiveHostBuiltins } from "./host.js";
import { createReactiveRuntimeBuiltins } from "./runtime.js";
import { reactiveSyntaxPlugin } from "./syntax.js";
import { REACTIVE_TERA_EXTENSION_NAME } from "./constants.js";

export { reactiveSyntaxPlugin, type ReactiveSyntaxPluginOptions } from "./syntax.js";
export { reactiveCompilerMetadata } from "./compiler.js";
export { REACTIVE_INTRINSICS } from "./intrinsics.js";
export { reactiveOptimizerPass } from "./optimizer.js";
export { createReactiveRuntimeBuiltins } from "./runtime.js";
export { createReactiveHostBuiltins, reactiveCheckerBuiltins, reactiveCheckerMetadata } from "./host.js";
export { REACTIVE_TERA_EXTENSION_NAME, REACTIVE_TERA_SYNTAX_PLUGIN_NAME } from "./constants.js";
export type { TeraConverters } from "./types.js";

export function createReactiveTeraExtension(converters: TeraConverters): TeraExtension {
  return {
    name: REACTIVE_TERA_EXTENSION_NAME,
    syntaxPlugins: [reactiveSyntaxPlugin()],
    hostBuiltins: createReactiveHostBuiltins(),
    runtimeBuiltins: createReactiveRuntimeBuiltins(converters),
    checker: reactiveCheckerMetadata,
    compiler: reactiveCompilerMetadata,
  };
}

export function createReactiveTeraOptions(converters: TeraConverters): Pick<EngineOptions, "extensions"> {
  return {
    extensions: [createReactiveTeraExtension(converters)],
  };
}

export function createReactiveCheckOptions(mode: TypecheckMode = "strict"): CheckSourceOptions {
  return {
    mode,
    syntaxPlugins: [reactiveSyntaxPlugin()],
    builtins: reactiveCheckerMetadata.builtins,
    aliases: reactiveCheckerMetadata.aliases,
    interfaces: reactiveCheckerMetadata.interfaces,
  };
}
