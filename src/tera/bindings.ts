import type { TeraAstNode } from "./ast.js";

export type ReactiveBinding<Kind extends string> = { name: string; kind: Kind };
export type LexicalState = {
  reactive: { delete(name: string): unknown };
  lexical: Set<string>;
};

export const reactiveBindingKey = "__reactiveBinding";
const reactiveCalleeKey = "__reactiveCallee";

const functionNodeTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "LazyFunctionDeclaration",
]);

const nestedScopeTypes = new Set([
  ...functionNodeTypes,
  "ClassDeclaration",
  "ModelDeclaration",
]);

export function markReactiveBinding<Kind extends string>(node: TeraAstNode, name: string, kind: Kind): TeraAstNode {
  Object.defineProperty(node, reactiveBindingKey, { value: { name, kind }, configurable: true });
  return node;
}

export function markReactiveCallee(node: TeraAstNode, name: string): TeraAstNode {
  Object.defineProperty(node, reactiveCalleeKey, { value: name, configurable: true });
  return node;
}

export function reactiveCallee(node: TeraAstNode): string | null {
  const value = (node as Record<string, unknown>)[reactiveCalleeKey];
  return typeof value === "string" ? value : null;
}

export function reactiveBinding<Kind extends string>(node: TeraAstNode, isKind: (kind: unknown) => kind is Kind): ReactiveBinding<Kind> | null {
  const value = (node as Record<string, unknown>)[reactiveBindingKey];
  if (!value || typeof value !== "object") return null;
  const record = value as { name?: unknown; kind?: unknown };
  return typeof record.name === "string" && isKind(record.kind) ? { name: record.name, kind: record.kind } : null;
}

export function declareLexicalName<TState extends LexicalState>(state: TState, name: string): void {
  state.lexical.add(name);
  state.reactive.delete(name);
}

export function declareLexicalNames<TState extends LexicalState>(state: TState, names: Iterable<string>): void {
  for (const name of names) declareLexicalName(state, name);
}

export function isFunctionNode(node: TeraAstNode): boolean {
  return functionNodeTypes.has(node.type);
}

export function identifierName(node: TeraAstNode | undefined): string | null {
  return node?.type === "Identifier" && typeof (node as { name?: unknown }).name === "string" ? (node as unknown as { name: string }).name : null;
}

export function propertyName(node: TeraAstNode): string | null {
  const property = (node as { property?: unknown }).property;
  return typeof property === "string" ? property : null;
}

export function bindingNames(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) bindingNames(item, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  const record = value as Record<string, unknown>;
  if (record.kind === "id") {
    if (typeof record.name === "string") out.push(record.name);
    return out;
  }
  if (record.kind === "array") {
    for (const item of asArray(record.elements)) bindingNames(item, out);
    bindingNames(record.rest, out);
    return out;
  }
  if (record.kind === "object") {
    for (const prop of asArray(record.props)) {
      if (prop && typeof prop === "object") bindingNames((prop as { value?: unknown }).value, out);
    }
    bindingNames(record.rest, out);
    return out;
  }
  if (record.pattern) {
    bindingNames(record.pattern, out);
    return out;
  }
  if (record.type === "Identifier" && typeof record.name === "string") out.push(record.name);
  else if (typeof record.name === "string" && ("default" in record || "rest" in record)) out.push(record.name);
  return out;
}

export function paramsOf(node: TeraAstNode): string[] {
  return bindingNames((node as { params?: unknown }).params);
}

export function predeclaredScriptNames(statements: readonly TeraAstNode[]): string[] {
  return unique([...blockScopedNames(statements), ...hoistedVarNames(statements)]);
}

export function predeclaredBlockNames(statements: readonly TeraAstNode[]): string[] {
  return blockScopedNames(statements);
}

export function predeclaredFunctionNames(statements: readonly TeraAstNode[]): string[] {
  return unique([...hoistedVarNames(statements), ...blockScopedNames(statements), ...implicitLocalNames(statements)]);
}

export function declarationNames(node: TeraAstNode): string[] {
  switch (node.type) {
    case "LetDeclaration":
    case "ConstDeclaration":
    case "VarDeclaration":
      return bindingNames((node as { name?: unknown }).name);
    case "ObjectDestructuring":
    case "ArrayDestructuring":
      return bindingNames((node as { pattern?: unknown }).pattern);
    case "FunctionDeclaration":
    case "LazyFunctionDeclaration":
    case "ClassDeclaration":
    case "ModelDeclaration": {
      const name = (node as { name?: unknown }).name;
      return typeof name === "string" ? [name] : [];
    }
    default:
      return [];
  }
}

export function forBindingNames(node: TeraAstNode): string[] {
  return bindingNames((node as { variable?: unknown }).variable);
}

function blockScopedNames(statements: readonly TeraAstNode[]): string[] {
  const out: string[] = [];
  for (const statement of statements) {
    if (statement.type === "VarDeclaration") continue;
    if ((statement.type === "ObjectDestructuring" || statement.type === "ArrayDestructuring") && (statement as { kind?: unknown }).kind === "var") continue;
    out.push(...declarationNames(statement));
  }
  return unique(out);
}

function hoistedVarNames(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) hoistedVarNames(item, out);
    return unique(out);
  }
  if (!isAstNode(value) || nestedScopeTypes.has(value.type)) return unique(out);
  if (value.type === "VarDeclaration") out.push(...bindingNames((value as { name?: unknown }).name));
  if ((value.type === "ObjectDestructuring" || value.type === "ArrayDestructuring") && (value as { kind?: unknown }).kind === "var") {
    out.push(...bindingNames((value as { pattern?: unknown }).pattern));
  }
  if (value.type === "ForInStatement" || value.type === "ForOfStatement") {
    if ((value as { kind?: unknown }).kind === "var") out.push(...forBindingNames(value));
    hoistedVarNames((value as { body?: unknown }).body, out);
    return unique(out);
  }
  for (const [key, item] of Object.entries(value)) {
    if (key.startsWith("__") || key === "type") continue;
    hoistedVarNames(item, out);
  }
  return unique(out);
}

function implicitLocalNames(statements: readonly TeraAstNode[]): string[] {
  const scan = { assigned: new Set<string>(), escaped: new Set<string>() };
  scanImplicitBindings(statements, scan);
  return [...scan.assigned];
}

function scanImplicitBindings(value: unknown, scan: { assigned: Set<string>; escaped: Set<string> }): void {
  if (Array.isArray(value)) {
    for (const item of value) scanImplicitBindings(item, scan);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (!isAstNode(value)) {
    for (const item of Object.values(value)) scanImplicitBindings(item, scan);
    return;
  }
  if (nestedScopeTypes.has(value.type)) return;
  if (value.type === "Identifier") {
    const name = (value as { name?: unknown }).name;
    if (typeof name === "string" && !scan.assigned.has(name)) scan.escaped.add(name);
    return;
  }
  const target = (value as { target?: unknown }).target;
  const writesIdentifier = value.type === "AssignmentExpression" && isAstNode(target) && target.type === "Identifier" && typeof (target as { name?: unknown }).name === "string";
  for (const [key, item] of Object.entries(value)) {
    if (key.startsWith("__") || key === "type" || (writesIdentifier && key === "target")) continue;
    scanImplicitBindings(item, scan);
  }
  if (writesIdentifier) {
    const name = (target as unknown as { name: string }).name;
    if (!scan.escaped.has(name)) scan.assigned.add(name);
  }
}

function isAstNode(value: unknown): value is TeraAstNode {
  return !!value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string";
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}
