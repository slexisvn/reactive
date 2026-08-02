import type { TeraOptimizerPass } from "./types.js";
import { call, identifier, type TeraAstNode } from "./ast.js";
import { declarationNames, declareLexicalName, declareLexicalNames, forBindingNames, identifierName, isFunctionNode, paramsOf, predeclaredBlockNames, predeclaredFunctionNames, predeclaredScriptNames, propertyName, reactiveBinding, reactiveCallee } from "./bindings.js";
import { REACTIVE_INTRINSICS } from "./intrinsics.js";

type ReactiveKind = "signal" | "computed" | "resource";
type RewriteState = {
  reactive: Map<string, ReactiveKind>;
  lexical: Set<string>;
};

const reactiveKinds = new Set<ReactiveKind>(["signal", "computed", "resource"]);
const constructors = new Map<string, { intrinsic: string; kind: ReactiveKind }>([
  ["Signal", { intrinsic: REACTIVE_INTRINSICS.signal, kind: "signal" }],
  ["signal", { intrinsic: REACTIVE_INTRINSICS.signal, kind: "signal" }],
  ["computed", { intrinsic: REACTIVE_INTRINSICS.computed, kind: "computed" }],
  ["resource", { intrinsic: REACTIVE_INTRINSICS.resource, kind: "resource" }],
]);
const callIntrinsics = new Map<string, string>([
  ["effect", REACTIVE_INTRINSICS.effect],
  ["batch", REACTIVE_INTRINSICS.batch],
  ["untrack", REACTIVE_INTRINSICS.untrack],
  ["watch", REACTIVE_INTRINSICS.watch],
]);
const methodIntrinsics = new Map<string, string>([
  ["set", REACTIVE_INTRINSICS.write],
  ["update", REACTIVE_INTRINSICS.update],
  ["peek", REACTIVE_INTRINSICS.peek],
  ["mutate", REACTIVE_INTRINSICS.mutate],
  ["refetch", REACTIVE_INTRINSICS.refetch],
]);
const resourceProperties = new Set(["latest", "state", "loading", "error"]);

function isReactiveKind(value: unknown): value is ReactiveKind {
  return reactiveKinds.has(value as ReactiveKind);
}

function rewriteProgram(program: TeraAstNode): TeraAstNode {
  const body = (program as { body?: unknown }).body;
  if (program.type !== "Program" || !Array.isArray(body)) return program;
  const state: RewriteState = { reactive: new Map(), lexical: new Set() };
  declareLexicalNames(state, predeclaredScriptNames(body as TeraAstNode[]));
  return copyMeta({ ...program, body: rewriteStatements(body as TeraAstNode[], state) } as TeraAstNode, program);
}

function rewriteStatements(statements: TeraAstNode[], state: RewriteState): TeraAstNode[] {
  const out: TeraAstNode[] = [];
  for (const statement of statements) {
    const binding = reactiveBinding(statement, isReactiveKind) ?? inferBinding(statement);
    out.push(rewriteNode(statement, state, null));
    if (binding) activateReactiveBinding(state, binding.name, binding.kind);
  }
  return out;
}

function rewriteNode(node: TeraAstNode, state: RewriteState, parent: TeraAstNode | null): TeraAstNode {
  if (node.type === "Program") return rewriteProgram(node);
  if (node.type === "BlockStatement") return rewriteBlock(node, state);
  if (isFunctionNode(node)) return rewriteFunction(node, state);
  if (node.type === "CallExpression" || node.type === "OptionalCallExpression") return rewriteCall(node, state);
  if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") return rewriteMember(node, state, parent);
  if (node.type === "ForInStatement" || node.type === "ForOfStatement") return rewriteForEach(node, state);
  if (node.type === "ForStatement") return rewriteFor(node, state);
  if (node.type === "TryStatement") return rewriteTry(node, state);
  if (Array.isArray(node)) return node.map((item) => rewriteNode(item, state, parent)) as unknown as TeraAstNode;
  if (!node || typeof node !== "object") return node;
  const next = cloneNode(node);
  for (const [key, value] of Object.entries(next)) {
    if (key.startsWith("__")) continue;
    next[key] = rewriteValue(value, state, node);
  }
  return next as TeraAstNode;
}

function rewriteBlock(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const body = (node as { body?: unknown }).body;
  if (!Array.isArray(body)) return node;
  const child = forkState(state);
  declareLexicalNames(child, predeclaredBlockNames(body as TeraAstNode[]));
  return copyMeta({ ...node, body: rewriteStatements(body as TeraAstNode[], child) } as TeraAstNode, node);
}

function rewriteFunction(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const child = forkState(state);
  const name = (node as { name?: unknown }).name;
  if (typeof name === "string") declareLexicalName(child, name);
  declareLexicalNames(child, paramsOf(node));
  const next = cloneNode(node);
  if (Array.isArray(next.body)) {
    declareLexicalNames(child, predeclaredFunctionNames(next.body as TeraAstNode[]));
    next.body = rewriteStatements(next.body as TeraAstNode[], child);
  } else if (next.body && typeof next.body === "object" && (next.body as { type?: unknown }).type === "BlockStatement") {
    const bodyNode = next.body as TeraAstNode;
    const body = (bodyNode as { body?: unknown }).body;
    if (Array.isArray(body)) {
      declareLexicalNames(child, predeclaredFunctionNames(body as TeraAstNode[]));
      next.body = copyMeta({ ...bodyNode, body: rewriteStatements(body as TeraAstNode[], child) } as TeraAstNode, bodyNode);
    } else {
      next.body = rewriteValue(next.body, child, node);
    }
  } else if ("body" in next && next.body) next.body = rewriteValue(next.body, child, node);
  return next as TeraAstNode;
}

function rewriteCall(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const callee = (node as { callee?: unknown }).callee as TeraAstNode | undefined;
  const args = Array.isArray((node as { args?: unknown }).args) ? (node as unknown as { args: TeraAstNode[] }).args : [];
  const method = methodCall(callee, state);
  if (method) {
    const update = method.property === "update" ? rewriteSimpleUpdate(method.receiver, args, state, node) : null;
    if (update) return update;
    const rewrittenArgs = args.map((arg) => rewriteNode(arg, state, node));
    return copyMeta(call(identifier(method.intrinsic), [identifier(method.receiver), ...rewrittenArgs]), node);
  }
  const calleeName = identifierName(callee);
  const forcedCallee = reactiveCallee(node);
  const canUseGlobalCallee = calleeName ? forcedCallee === calleeName || !state.lexical.has(calleeName) : false;
  const constructor = calleeName && canUseGlobalCallee ? constructors.get(calleeName) : undefined;
  if (constructor) {
    return copyMeta(call(identifier(constructor.intrinsic), args.map((arg) => rewriteNode(arg, state, node))), node);
  }
  const intrinsic = calleeName && canUseGlobalCallee ? callIntrinsics.get(calleeName) : undefined;
  if (intrinsic) {
    return copyMeta(call(identifier(intrinsic), args.map((arg) => rewriteNode(arg, state, node))), node);
  }
  const next = cloneNode(node);
  if (callee) next.callee = rewriteNode(callee, state, node);
  next.args = args.map((arg) => rewriteNode(arg, state, node));
  return next as TeraAstNode;
}

function rewriteMember(node: TeraAstNode, state: RewriteState, parent: TeraAstNode | null): TeraAstNode {
  if (isCallCallee(node, parent)) return node;
  const object = (node as { object?: unknown }).object as TeraAstNode | undefined;
  const property = propertyName(node);
  const name = identifierName(object);
  const kind = name ? state.reactive.get(name) : undefined;
  if (kind && name && property === "value") return copyMeta(call(identifier(REACTIVE_INTRINSICS.read), [identifier(name)]), node);
  if (kind && name && property && kind === "resource" && resourceProperties.has(property)) {
    return copyMeta(call(identifier(REACTIVE_INTRINSICS.get), [identifier(name), literal(property)]), node);
  }
  const next = cloneNode(node);
  if (object) next.object = rewriteNode(object, state, node);
  if (typeof (node as { property?: unknown }).property === "object") next.property = rewriteNode((node as unknown as { property: TeraAstNode }).property, state, node);
  return next as TeraAstNode;
}

function rewriteForEach(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const next = cloneNode(node);
  if (node.type === "ForInStatement" && next.object) next.object = rewriteValue(next.object, state, node);
  if (node.type === "ForOfStatement" && next.iterable) next.iterable = rewriteValue(next.iterable, state, node);
  const child = forkState(state);
  declareLexicalNames(child, forBindingNames(node));
  if (next.body) next.body = rewriteValue(next.body, child, node);
  return next as TeraAstNode;
}

function rewriteFor(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const child = forkState(state);
  const init = (node as { init?: unknown }).init;
  if (init) declareLexicalNames(child, Array.isArray(init) ? init.flatMap((item) => declarationNames(item as TeraAstNode)) : declarationNames(init as TeraAstNode));
  const next = cloneNode(node);
  if (next.init) next.init = Array.isArray(next.init) ? next.init.map((item) => rewriteNode(item as TeraAstNode, child, node)) : rewriteNode(next.init as TeraAstNode, child, node);
  if (next.test) next.test = rewriteValue(next.test, child, node);
  if (next.update) next.update = rewriteValue(next.update, child, node);
  if (next.body) next.body = rewriteValue(next.body, child, node);
  return next as TeraAstNode;
}

function rewriteTry(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const next = cloneNode(node);
  if (next.block) next.block = rewriteValue(next.block, state, node);
  if (next.handler && typeof next.handler === "object") {
    const handler = { ...(next.handler as Record<string, unknown>) };
    const child = forkState(state);
    if (typeof handler.param === "string") declareLexicalName(child, handler.param);
    if (handler.body) handler.body = rewriteValue(handler.body, child, node);
    next.handler = handler;
  }
  if (next.finalizer) next.finalizer = rewriteValue(next.finalizer, state, node);
  return next as TeraAstNode;
}

function methodCall(callee: TeraAstNode | undefined, state: RewriteState): { receiver: string; property: string; intrinsic: string } | null {
  if (!callee || callee.type !== "MemberExpression") return null;
  const receiver = identifierName((callee as { object?: unknown }).object as TeraAstNode | undefined);
  if (!receiver || !state.reactive.has(receiver)) return null;
  const property = propertyName(callee);
  if (!property) return null;
  const intrinsic = methodIntrinsics.get(property);
  return intrinsic ? { receiver, property, intrinsic } : null;
}

function rewriteSimpleUpdate(receiver: string, args: TeraAstNode[], state: RewriteState, source: TeraAstNode): TeraAstNode | null {
  if (args.length !== 1) return null;
  const updater = args[0];
  if (!updater || updater.type !== "ArrowFunctionExpression") return null;
  const param = singleSimpleParam(updater);
  if (!param) return null;
  const body = (updater as { body?: unknown }).body as TeraAstNode | undefined;
  if (!body || Array.isArray(body) || body.type === "BlockStatement") return null;
  if (containsFunctionNode(body)) return null;

  const child = forkState(state);
  declareLexicalName(child, param);
  const rewrittenBody = rewriteNode(body, child, updater);
  const uses = countIdentifierUses(rewrittenBody, param);
  if (uses > 1 || hasInvalidParamAssignment(rewrittenBody, param)) return null;
  const value = uses === 0 ? rewrittenBody : replaceIdentifier(rewrittenBody, param, call(identifier(REACTIVE_INTRINSICS.peek), [identifier(receiver)]));
  return copyMeta(call(identifier(REACTIVE_INTRINSICS.write), [identifier(receiver), value]), source);
}

function singleSimpleParam(node: TeraAstNode): string | null {
  const params = (node as { params?: unknown }).params;
  if (!Array.isArray(params) || params.length !== 1) return null;
  const param = params[0];
  return typeof param === "string" ? param : null;
}

function containsFunctionNode(node: TeraAstNode): boolean {
  if (isFunctionNode(node)) return true;
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && "type" in item && containsFunctionNode(item as TeraAstNode)) return true;
      }
    } else if (value && typeof value === "object" && "type" in value && containsFunctionNode(value as TeraAstNode)) {
      return true;
    }
  }
  return false;
}

function countIdentifierUses(node: TeraAstNode, name: string): number {
  if (node.type === "Identifier") return identifierName(node) === name ? 1 : 0;
  if (isFunctionNode(node)) return 0;
  let count = 0;
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && "type" in item) count += countIdentifierUses(item as TeraAstNode, name);
      }
    } else if (value && typeof value === "object" && "type" in value) {
      count += countIdentifierUses(value as TeraAstNode, name);
    }
  }
  return count;
}

function hasInvalidParamAssignment(node: TeraAstNode, name: string): boolean {
  if (node.type === "AssignmentExpression" || node.type === "CompoundAssignmentExpression") {
    const target = (node as { target?: unknown; left?: unknown }).target ?? (node as { left?: unknown }).left;
    if (target && typeof target === "object" && "type" in target && countIdentifierUses(target as TeraAstNode, name) > 0) return true;
  }
  if (isFunctionNode(node)) return false;
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && "type" in item && hasInvalidParamAssignment(item as TeraAstNode, name)) return true;
      }
    } else if (value && typeof value === "object" && "type" in value && hasInvalidParamAssignment(value as TeraAstNode, name)) {
      return true;
    }
  }
  return false;
}

function replaceIdentifier(node: TeraAstNode, name: string, replacement: TeraAstNode): TeraAstNode {
  if (node.type === "Identifier" && identifierName(node) === name) return copyMeta(replacement, node);
  if (isFunctionNode(node)) return node;
  const next = cloneNode(node);
  for (const [key, value] of Object.entries(next)) {
    if (key.startsWith("__")) continue;
    if (Array.isArray(value)) {
      next[key] = value.map((item) => item && typeof item === "object" && "type" in item ? replaceIdentifier(item as TeraAstNode, name, replacement) : item);
    } else if (value && typeof value === "object" && "type" in value) {
      next[key] = replaceIdentifier(value as TeraAstNode, name, replacement);
    }
  }
  return next as TeraAstNode;
}

function inferBinding(node: TeraAstNode): { name: string; kind: ReactiveKind } | null {
  const expression = node.type === "ExpressionStatement" ? (node as { expression?: unknown }).expression as TeraAstNode | undefined : undefined;
  if (!expression || expression.type !== "AssignmentExpression") return null;
  const target = (expression as { target?: unknown }).target as TeraAstNode | undefined;
  const value = (expression as { value?: unknown }).value as TeraAstNode | undefined;
  const name = identifierName(target);
  const callee = value?.type === "CallExpression" ? identifierName((value as { callee?: unknown }).callee as TeraAstNode | undefined) : null;
  if (!name || !callee) return null;
  if (callee === REACTIVE_INTRINSICS.signal) return { name, kind: "signal" };
  if (callee === REACTIVE_INTRINSICS.computed) return { name, kind: "computed" };
  if (callee === REACTIVE_INTRINSICS.resource) return { name, kind: "resource" };
  const constructor = constructors.get(callee);
  return constructor ? { name, kind: constructor.kind } : null;
}

function rewriteValue(value: unknown, state: RewriteState, parent: TeraAstNode): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteValue(item, state, parent));
  if (value && typeof value === "object" && "type" in value) return rewriteNode(value as TeraAstNode, state, parent);
  return value;
}

function literal(value: string): TeraAstNode {
  return { type: "Literal", value, kind: "string" };
}

function cloneNode(node: TeraAstNode): Record<string, unknown> {
  return copyMeta({ ...node } as TeraAstNode, node) as Record<string, unknown>;
}

function forkState(state: RewriteState): RewriteState {
  return { reactive: new Map(state.reactive), lexical: new Set(state.lexical) };
}

function activateReactiveBinding(state: RewriteState, name: string, kind: ReactiveKind): void {
  state.lexical.add(name);
  state.reactive.set(name, kind);
}

function isCallCallee(node: TeraAstNode, parent: TeraAstNode | null): boolean {
  return !!parent && (parent.type === "CallExpression" || parent.type === "OptionalCallExpression") && (parent as { callee?: unknown }).callee === node;
}

function copyMeta<T extends TeraAstNode>(target: T, source: TeraAstNode): T {
  for (const key of Object.getOwnPropertyNames(source)) {
    if (!key.startsWith("__")) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor) Object.defineProperty(target, key, descriptor);
  }
  return target;
}

export const reactiveOptimizerPass: TeraOptimizerPass = {
  name: "reactive-lower-to-intrinsics",
  phase: "ast",
  order: "late",
  run(target) {
    return target && typeof target === "object" && (target as { type?: unknown }).type === "Program"
      ? rewriteProgram(target as TeraAstNode)
      : target;
  },
};
