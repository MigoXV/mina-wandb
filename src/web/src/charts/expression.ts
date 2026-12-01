type Expression =
  | { value: number }
  | { metric: string }
  | { operator: "+" | "-" | "*" | "/"; left: Expression; right: Expression };

export function parseExpression(source: string) {
  if (source.length > 400) throw new Error("表达式最多 400 个字符");
  const token = /\s*(?:(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|metric\s*\(\s*("(?:[^"\\]|\\.)*")\s*\)|([()+*/-]))/y;
  const matches: (string | number | { metric: string })[] = [];
  const metrics = new Set<string>();
  const input = source.trim();
  while (token.lastIndex < input.length) {
    const match = token.exec(input);
    if (!match || matches.length >= 120) throw new Error("表达式包含无效内容");
    if (match[2]) {
      const metric = JSON.parse(match[2]) as string;
      if (!metric || metric.length > 200) throw new Error("指标名称无效");
      metrics.add(metric);
      matches.push({ metric });
    } else if (match[3]) matches.push(match[3]);
    else matches.push(Number(match[0].trim()));
  }
  let position = 0;
  function readPrimary(): Expression {
    const current = matches[position++];
    if (typeof current === "number" && Number.isFinite(current)) return { value: current };
    if (typeof current === "object") return current;
    if (current === "-") return { operator: "-", left: { value: 0 }, right: readPrimary() };
    if (current === "(") {
      const value = readBinary(0);
      if (matches[position++] === ")") return value;
    }
    throw new Error("请检查括号、数字和指标引用");
  }
  function readBinary(priority: number): Expression {
    let left = readPrimary();
    while (position < matches.length) {
      const current = matches[position];
      if (current !== "+" && current !== "-" && current !== "*" && current !== "/") break;
      const next = current === "+" || current === "-" ? 1 : 2;
      if (next <= priority) break;
      position++;
      left = { operator: current, left, right: readBinary(next) };
    }
    return left;
  }
  const expression = readBinary(0);
  if (position !== matches.length || !metrics.size || metrics.size > 12) {
    throw new Error("表达式需要引用 1 至 12 项指标");
  }
  function evaluate(node: Expression, values: Map<string, number>): number {
    if ("value" in node) return node.value;
    if ("metric" in node) return values.get(node.metric) ?? NaN;
    const left = evaluate(node.left, values);
    const right = evaluate(node.right, values);
    switch (node.operator) {
      case "+": return left + right;
      case "-": return left - right;
      case "*": return left * right;
      case "/": return left / right;
    }
  }
  return {
    metrics: [...metrics],
    evaluate(values: Map<string, number>) {
      const result = evaluate(expression, values);
      return Number.isFinite(result) ? result : null;
    },
  };
}
