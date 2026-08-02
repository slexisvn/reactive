import { describe, expect, it } from "vitest";
import { reactiveSyntaxPlugin } from "../../src/tera/index.js";
import type { ParserContext, Token, TeraAstNode, TokenTypeName, TokenValue } from "../../src/tera/types.js";

function token(type: TokenTypeName, value: TokenValue, line: number, column: number): Token {
  return { type, value, line, column };
}

function parseStatement(source: readonly Token[]): TeraAstNode {
  const tokens = [...source, token("EOF", "", 99, 1)];
  let index = 0;
  const context: ParserContext = {
    current: () => tokens[index],
    peek: (offset = 1) => tokens[index + offset] ?? tokens[tokens.length - 1],
    advance: () => tokens[index++],
    expect: (type, value) => {
      const current = tokens[index];
      if (current.type !== type || (value !== undefined && current.value !== value)) throw new Error("unexpected token");
      index++;
      return current;
    },
    tokenString: (current) => {
      if (typeof current.value !== "string") throw new Error("expected string token");
      return current.value;
    },
    parseExpression: () => ({ type: "Literal", value: 1, kind: "number" }),
    parseBlock: () => ({ type: "BlockStatement", body: [] }),
    withSpan: (node, current) => {
      if (!current) return node;
      Object.defineProperties(node, {
        __line: { value: current.line, configurable: true },
        __column: { value: current.column, configurable: true },
      });
      return node;
    },
  };
  const statement = reactiveSyntaxPlugin().parseStatement?.(context);
  if (!statement || Array.isArray(statement)) throw new Error("expected statement");
  return statement;
}

function targetOf(statement: TeraAstNode): TeraAstNode {
  return ((statement.expression as TeraAstNode).target as TeraAstNode);
}

describe("reactive syntax plugin spans", () => {
  it.each([
    ["signal", "count", 4, 8],
    ["computed", "total", 9, 10],
    ["resource", "tax", 10, 10],
  ])("preserves the %s binding target span", (kind, name, line, column) => {
    const statement = parseStatement([
      token("Identifier", kind, line, 1),
      token("Identifier", name, line, column),
      token("Punctuator", "=", line, column + name.length + 1),
    ]);
    const target = targetOf(statement);

    expect(target).toMatchObject({ type: "Identifier", name });
    expect(target.__line).toBe(line);
    expect(target.__column).toBe(column);
  });
});
