import type { ParserContext, SyntaxPlugin } from "./types.js";
import { arrowBlock, arrowExpression, assignment, call, expressionStatement, identifier, member, type TeraAstNode } from "./ast.js";
import { declarationNames, declareLexicalName, declareLexicalNames, forBindingNames, identifierName, isFunctionNode, markReactiveBinding, markReactiveCallee, paramsOf, predeclaredBlockNames, predeclaredFunctionNames, predeclaredScriptNames, reactiveBinding } from "./bindings.js";
import { REACTIVE_TERA_SYNTAX_PLUGIN_NAME } from "./constants.js";

type TokenLike = {
  type: string;
  value: unknown;
};
type ParserToken = ReturnType<ParserContext["advance"]>;
type ReactiveKind = "signal" | "computed" | "resource";
export type ReactiveSyntaxPluginOptions = {
  preserveHandleArgs?: Readonly<Record<string, readonly number[]>>;
};
type RewriteState = {
  reactive: Set<string>;
  lexical: Set<string>;
  preserveHandleArgs: ReadonlyMap<string, ReadonlySet<number>>;
};

const defaultPreserveHandleArgs = { watch: [0] } satisfies NonNullable<ReactiveSyntaxPluginOptions["preserveHandleArgs"]>;
const reactiveKinds = new Set<ReactiveKind>(["signal", "computed", "resource"]);

function hasValue(token: TokenLike, value: string): boolean {
  return token.value === value;
}

function isName(token: TokenLike): boolean {
  return token.type === "Identifier";
}

function isFormStart(context: ParserContext, name: string): boolean {
  const token = context.current();
  return (token.type === "Identifier" || token.type === "Keyword") && hasValue(token, name);
}

function isAssignmentForm(context: ParserContext, name: string): boolean {
  return isFormStart(context, name) &&
    isName(context.peek()) &&
    context.peek(2).type === "Punctuator" &&
    context.peek(2).value === "=";
}

function parseAssignmentName(context: ParserContext): { start: ParserToken; name: string; nameToken: ParserToken } {
  const start = context.advance();
  const nameToken = context.expect("Identifier");
  const name = context.tokenString(nameToken, "reactive binding");
  context.expect("Punctuator", "=");
  return { start, name, nameToken };
}

function reactiveAssignment(
  context: ParserContext,
  start: ParserToken,
  name: string,
  nameToken: ParserToken,
  value: TeraAstNode,
  callee: string,
  kind: ReactiveKind,
): TeraAstNode {
  const target = context.withSpan(identifier(name), nameToken);
  const expression = assignment(target, markReactiveCallee(call(identifier(callee), [value]), callee));
  return markReactiveBinding(context.withSpan(expression, start), name, kind);
}

function parseSignal(context: ParserContext): TeraAstNode | null {
  if (!isAssignmentForm(context, "signal")) return null;
  const { start, name, nameToken } = parseAssignmentName(context);
  const init = context.parseExpression();
  return reactiveAssignment(context, start, name, nameToken, init, "Signal", "signal");
}

function parseComputed(context: ParserContext): TeraAstNode | null {
  if (!isAssignmentForm(context, "computed")) return null;
  const { start, name, nameToken } = parseAssignmentName(context);
  const body = context.parseExpression();
  return reactiveAssignment(context, start, name, nameToken, arrowExpression(body), "computed", "computed");
}

function parseResource(context: ParserContext): TeraAstNode | null {
  if (!isAssignmentForm(context, "resource")) return null;
  const { start, name, nameToken } = parseAssignmentName(context);
  const body = context.parseExpression();
  return reactiveAssignment(context, start, name, nameToken, arrowExpression(body), "resource", "resource");
}

function parseEffect(context: ParserContext): TeraAstNode | null {
  if (!isFormStart(context, "effect")) return null;
  if (context.peek().type !== "Punctuator" || context.peek().value !== ":") return null;
  const start = context.advance();
  const body = context.parseBlock();
  return context.withSpan(expressionStatement(markReactiveCallee(call(identifier("effect"), [arrowBlock(body)]), "effect")), start);
}

const parsers = [parseSignal, parseComputed, parseResource, parseEffect];

function rewriteProgram(program: TeraAstNode, preserveHandleArgs: ReadonlyMap<string, ReadonlySet<number>>): TeraAstNode {
  const body = (program as { body?: unknown }).body;
  if (program.type !== "Program" || !Array.isArray(body)) return program;
  const state = { reactive: new Set<string>(), lexical: new Set<string>(), preserveHandleArgs };
  declareLexicalNames(state, predeclaredScriptNames(body as TeraAstNode[]));
  return copyMeta({ ...program, body: rewriteStatements(body as TeraAstNode[], state) } as TeraAstNode, program);
}

function rewriteStatements(statements: TeraAstNode[], state: RewriteState): TeraAstNode[] {
  const out: TeraAstNode[] = [];
  for (const statement of statements) {
    const binding = reactiveBinding(statement, isReactiveKind);
    out.push(rewriteNode(statement, state, null));
    if (binding) activateReactiveBinding(state, binding.name);
  }
  return out;
}

function rewriteNode(node: TeraAstNode, state: RewriteState, parent: TeraAstNode | null): TeraAstNode {
  if (node.type === "Identifier") return rewriteIdentifier(node, state, parent);
  if (node.type === "Program") return rewriteProgram(node, state.preserveHandleArgs);
  if (node.type === "BlockStatement") return rewriteBlock(node, state);
  if (isFunctionNode(node)) return rewriteFunction(node, state);
  if (node.type === "AssignmentExpression" || node.type === "CompoundAssignmentExpression") return rewriteAssignment(node, state);
  if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") return rewriteMember(node, state);
  if (node.type === "CallExpression" || node.type === "OptionalCallExpression") return rewriteCall(node, state);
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

function rewriteIdentifier(node: TeraAstNode, state: RewriteState, parent: TeraAstNode | null): TeraAstNode {
  const name = (node as { name?: unknown }).name;
  if (typeof name !== "string" || !state.reactive.has(name)) return node;
  if (isWriteTarget(node, parent) || isMemberObject(node, parent) || isCallCallee(node, parent)) return node;
  return copyMeta(member(node, "value"), node);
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

function rewriteAssignment(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const next = cloneNode(node);
  if ("value" in next && next.value) next.value = rewriteValue(next.value, state, node);
  if ("right" in next && next.right) next.right = rewriteValue(next.right, state, node);
  return next as TeraAstNode;
}

function rewriteMember(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const next = cloneNode(node);
  const object = (node as { object?: unknown }).object;
  if (object && typeof object === "object" && (object as { type?: unknown }).type !== "Identifier") next.object = rewriteValue(object, state, node);
  return next as TeraAstNode;
}

function rewriteCall(node: TeraAstNode, state: RewriteState): TeraAstNode {
  const next = cloneNode(node);
  const calleeName = callCalleeName((node as { callee?: unknown }).callee);
  if ("callee" in next && next.callee) next.callee = rewriteValue(next.callee, state, node);
  if (Array.isArray(next.args)) next.args = next.args.map((arg, index) =>
    shouldPreserveHandleArg(calleeName, index, state) ? rewritePreservedHandleArg(arg as TeraAstNode, state, node) : rewriteNode(arg as TeraAstNode, state, node),
  );
  return next as TeraAstNode;
}

function rewritePreservedHandleArg(node: TeraAstNode, state: RewriteState, parent: TeraAstNode): TeraAstNode {
  if (node.type !== "Identifier") return rewriteNode(node, state, parent);
  const name = (node as { name?: unknown }).name;
  return typeof name === "string" && state.reactive.has(name) ? node : rewriteNode(node, state, parent);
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

function rewriteValue(value: unknown, state: RewriteState, parent: TeraAstNode): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteValue(item, state, parent));
  if (value && typeof value === "object" && "type" in value) return rewriteNode(value as TeraAstNode, state, parent);
  return value;
}

function cloneNode(node: TeraAstNode): Record<string, unknown> {
  return copyMeta({ ...node } as TeraAstNode, node) as Record<string, unknown>;
}

function forkState(state: RewriteState): RewriteState {
  return { reactive: new Set(state.reactive), lexical: new Set(state.lexical), preserveHandleArgs: state.preserveHandleArgs };
}

function activateReactiveBinding(state: RewriteState, name: string): void {
  state.lexical.add(name);
  state.reactive.add(name);
}

function isReactiveKind(value: unknown): value is ReactiveKind {
  return reactiveKinds.has(value as ReactiveKind);
}

function isWriteTarget(node: TeraAstNode, parent: TeraAstNode | null): boolean {
  return !!parent && (parent.type === "AssignmentExpression" || parent.type === "CompoundAssignmentExpression") && (parent as { target?: unknown }).target === node;
}

function isMemberObject(node: TeraAstNode, parent: TeraAstNode | null): boolean {
  return !!parent && (parent.type === "MemberExpression" || parent.type === "OptionalMemberExpression") && (parent as { object?: unknown }).object === node;
}

function isCallCallee(node: TeraAstNode, parent: TeraAstNode | null): boolean {
  return !!parent && (parent.type === "CallExpression" || parent.type === "OptionalCallExpression") && (parent as { callee?: unknown }).callee === node;
}

function callCalleeName(value: unknown): string | null {
  return identifierName(value as TeraAstNode | undefined);
}

function shouldPreserveHandleArg(calleeName: string | null, index: number, state: RewriteState): boolean {
  return calleeName && !state.lexical.has(calleeName) ? state.preserveHandleArgs.get(calleeName)?.has(index) === true : false;
}

function normalizePreserveHandleArgs(options: ReactiveSyntaxPluginOptions): ReadonlyMap<string, ReadonlySet<number>> {
  const map = new Map<string, ReadonlySet<number>>();
  for (const [name, indexes] of Object.entries({ ...defaultPreserveHandleArgs, ...options.preserveHandleArgs })) {
    map.set(name, new Set(indexes.filter((index) => Number.isInteger(index) && index >= 0)));
  }
  return map;
}

function copyMeta<T extends TeraAstNode>(target: T, source: TeraAstNode): T {
  for (const key of Object.getOwnPropertyNames(source)) {
    if (!key.startsWith("__")) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor) Object.defineProperty(target, key, descriptor);
  }
  return target;
}

export function reactiveSyntaxPlugin(options: ReactiveSyntaxPluginOptions = {}): SyntaxPlugin {
  const preserveHandleArgs = normalizePreserveHandleArgs(options);
  return {
    name: REACTIVE_TERA_SYNTAX_PLUGIN_NAME,
    statementStarts: ["signal", "computed", "resource", "effect"],
    parseStatement(context: ParserContext) {
      for (const parse of parsers) {
        const result = parse(context);
        if (result) return result;
      }
      return null;
    },
    transform: (program: TeraAstNode) => rewriteProgram(program, preserveHandleArgs),
  };
}
