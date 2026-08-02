import type { TeraAstNode } from "./types.js";

export type { TeraAstNode };

export function identifier(name: string): TeraAstNode {
  return { type: "Identifier", name };
}

export function call(callee: TeraAstNode, args: TeraAstNode[]): TeraAstNode {
  return { type: "CallExpression", callee, args };
}

export function member(object: TeraAstNode, property: string): TeraAstNode {
  return { type: "MemberExpression", object, property, computed: false };
}

export function assignment(target: string | TeraAstNode, value: TeraAstNode): TeraAstNode {
  return {
    type: "ExpressionStatement",
    expression: {
      type: "AssignmentExpression",
      target: typeof target === "string" ? identifier(target) : target,
      value,
    },
  };
}

export function arrowExpression(body: TeraAstNode): TeraAstNode {
  return { type: "ArrowFunctionExpression", params: [], body, isExpression: true };
}

export function arrowBlock(body: TeraAstNode): TeraAstNode {
  return { type: "ArrowFunctionExpression", params: [], body, isExpression: false };
}

export function expressionStatement(expression: TeraAstNode): TeraAstNode {
  return { type: "ExpressionStatement", expression };
}
