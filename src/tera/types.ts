type ValueTag =
  | "smi"
  | "double"
  | "bool"
  | "string"
  | "object"
  | "function"
  | "array"
  | "promise"
  | "iterator"
  | "generator"
  | "regex"
  | "symbol"
  | "undefined"
  | "null";

type TaggedValueBrand<Tag extends ValueTag> = number & { readonly __taggedValueBrand?: Tag };

export type TaggedValue =
  | TaggedValueBrand<"smi">
  | TaggedValueBrand<"double">
  | TaggedValueBrand<"bool">
  | TaggedValueBrand<"string">
  | TaggedValueBrand<"object">
  | TaggedValueBrand<"function">
  | TaggedValueBrand<"array">
  | TaggedValueBrand<"promise">
  | TaggedValueBrand<"iterator">
  | TaggedValueBrand<"generator">
  | TaggedValueBrand<"regex">
  | TaggedValueBrand<"symbol">
  | TaggedValueBrand<"undefined">
  | TaggedValueBrand<"null">;

export type TeraConverters = {
  nativeToTagged: (value: unknown) => TaggedValue;
  taggedToNative: (value: TaggedValue) => unknown;
};

export type RuntimeFunctionPayload = {
  name?: string;
  call?: (args: TaggedValue[], thisValue?: TaggedValue, interpreter?: object) => TaggedValue;
};

export type BuiltinRegistryMap = Record<string, RuntimeFunctionPayload>;

export type TeraAstNode = { type: string; [key: string]: unknown };

export type TokenTypeName =
  | "Number"
  | "String"
  | "Identifier"
  | "Keyword"
  | "Punctuator"
  | "Newline"
  | "Indent"
  | "Dedent"
  | "RegExp"
  | "TemplateLiteral"
  | "EOF";

export type TokenValue = string | { pattern: string; flags: string } | { parts: string[]; expressions: string[] };

export type Token = { type: TokenTypeName; value: TokenValue; line: number; column: number };

export type ParserContext = {
  current(): Token;
  peek(offset?: number): Token;
  advance(): Token;
  expect(type: TokenTypeName, value?: TokenValue): Token;
  tokenString(token: Token, context?: string): string;
  parseExpression(minPrecedence?: number): TeraAstNode;
  parseBlock(): TeraAstNode;
  withSpan<T extends TeraAstNode>(node: T, token: Token | null | undefined): T;
};

export type SyntaxPlugin = {
  name: string;
  statementStarts?: readonly string[];
  parseStatement?: (context: any) => any;
  transform?: (program: any, context?: any) => any;
};

export type ExternalBuiltinParam = { name: string; type?: string; optional?: boolean };

export type ExternalBuiltinSignature = {
  name: string;
  typeParams?: string[];
  params?: ExternalBuiltinParam[];
  returns?: string;
};

export type ExternalTypeAlias = { name: string; typeParams?: string[]; type: string };

export type ExternalInterfaceField = { type: string; optional?: boolean };

export type ExternalInterface = {
  name: string;
  typeParams?: string[];
  fields: Record<string, ExternalInterfaceField>;
};

export type BindOptions = {
  builtins?: readonly ExternalBuiltinSignature[];
  aliases?: readonly ExternalTypeAlias[];
  interfaces?: readonly ExternalInterface[];
};

export type NativeHostBuiltin = (...args: unknown[]) => unknown;

export type NativeHostBuiltinRegistry = Record<string, NativeHostBuiltin>;

export type TypecheckMode = "off" | "warn" | "strict";

export type TeraCompilerPhase = "ast" | "semantic" | "bytecode" | "ir";

export type TeraCompilerEffect =
  | "pure"
  | "read"
  | "write"
  | "io"
  | "reactive-read"
  | "reactive-write"
  | "schedule"
  | "allocate"
  | "unknown";

export type TeraGuardKind = "type" | "shape" | "brand" | "bounds" | "effect" | "intrinsic" | "custom";

export type TeraDeoptSpec = {
  name: string;
  reason: string;
  phase?: TeraCompilerPhase;
  fallback?: string;
  recoverable?: boolean;
  description?: string;
};

export type TeraGuardSpec = {
  name: string;
  kind: TeraGuardKind;
  target?: string;
  effects?: readonly TeraCompilerEffect[];
  deoptsTo?: string;
  description?: string;
};

export type TeraIntrinsicSpec = {
  name: string;
  phase?: TeraCompilerPhase;
  lowering?: "global" | "runtime";
  parameters?: readonly string[];
  returns?: string;
  effects?: readonly TeraCompilerEffect[];
  reads?: readonly string[];
  writes?: readonly string[];
  allocates?: readonly string[];
  guards?: readonly string[];
  deopts?: readonly string[];
  fallback?: string;
  description?: string;
};

export type TeraEffectMetadata = {
  name: string;
  purity?: "pure" | "readonly" | "impure";
  reads?: readonly string[];
  writes?: readonly string[];
  allocates?: readonly string[];
  effects?: readonly TeraCompilerEffect[];
  schedules?: boolean;
  async?: boolean;
  canThrow?: boolean;
  deopt?: "never" | "guarded" | "always";
  guards?: readonly string[];
  deopts?: readonly string[];
  description?: string;
};

export type TeraOptimizerPassContext = {
  phase: TeraCompilerPhase;
  intrinsics: readonly TeraIntrinsicSpec[];
  effects: readonly TeraEffectMetadata[];
  guards: readonly TeraGuardSpec[];
  deopts: readonly TeraDeoptSpec[];
};

export type TeraOptimizerPass = {
  name: string;
  phase: TeraCompilerPhase;
  order?: "early" | "normal" | "late";
  run(target: unknown, context: TeraOptimizerPassContext): unknown | void;
};

export type TeraCompilerExtension = {
  intrinsics?: readonly TeraIntrinsicSpec[];
  effects?: readonly TeraEffectMetadata[];
  guards?: readonly TeraGuardSpec[];
  deopts?: readonly TeraDeoptSpec[];
  optimizerPasses?: readonly TeraOptimizerPass[];
};

export type TeraExtension = {
  name: string;
  syntaxPlugins?: readonly SyntaxPlugin[];
  checker?: BindOptions;
  hostBuiltins?: NativeHostBuiltinRegistry;
  runtimeBuiltins?: BuiltinRegistryMap;
  compiler?: TeraCompilerExtension;
};

export type EngineOptions = {
  extensions?: readonly TeraExtension[];
};

export type CheckSourceOptions = {
  mode?: TypecheckMode;
  syntaxPlugins?: readonly SyntaxPlugin[];
  builtins?: readonly ExternalBuiltinSignature[];
  aliases?: BindOptions["aliases"];
  interfaces?: BindOptions["interfaces"];
};
