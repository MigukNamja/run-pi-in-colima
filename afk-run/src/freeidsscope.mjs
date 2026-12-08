import { KNOWN_GLOBALS } from "./freeidsglobals.mjs";

class Scope {
  constructor(parent) {
    this.parent = parent;
    this.names = new Set();
  }

  add(name) {
    this.names.add(name);
  }

  addAll(names) {
    for (const name of names) this.names.add(name);
  }

  resolves(name) {
    for (let s = this; s; s = s.parent) if (s.names.has(name)) return true;
    return false;
  }
}

const isNode = (v) => v !== null && typeof v === "object" && typeof v.type === "string";
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function* children(node) {
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) yield* v.filter(isNode);
    else if (isNode(v)) yield v;
  }
}

const PATTERN_NAMES = {
  Identifier: (p, out) => out.push(p.name),
  ObjectPattern: (p, out) => p.properties.forEach((x) => patternNames(x.type === "Property" ? x.value : x, out)),
  ArrayPattern: (p, out) => p.elements.forEach((x) => patternNames(x, out)),
  AssignmentPattern: (p, out) => patternNames(p.left, out),
  RestElement: (p, out) => patternNames(p.argument, out),
};

export function patternNames(pattern, out = []) {
  if (isNode(pattern)) PATTERN_NAMES[pattern.type]?.(pattern, out);
  return out;
}

function unwrapExport(statement) {
  const exported = statement.declaration !== undefined && statement.type.startsWith("Export");
  return exported ? statement.declaration : statement;
}

function namedDeclaration(d) {
  const named = d.type === "ClassDeclaration" || FUNCTIONS.has(d.type);
  return named && d.id ? [d.id.name] : [];
}

function declaredNames(statement) {
  const d = unwrapExport(statement);
  if (!isNode(d)) return [];
  if (d.type !== "VariableDeclaration") return namedDeclaration(d);
  return d.kind === "var" ? [] : d.declarations.flatMap((x) => patternNames(x.id));
}

export function lexicalNames(statements) {
  return statements.flatMap(declaredNames);
}

function varNames(node, out = []) {
  if (FUNCTIONS.has(node.type) || node.type === "ClassBody") return out;
  if (node.type === "VariableDeclaration" && node.kind === "var") node.declarations.forEach((x) => patternNames(x.id, out));
  for (const child of children(node)) varNames(child, out);
  return out;
}

function importNames(body) {
  return body.filter((s) => s.type === "ImportDeclaration").flatMap((s) => s.specifiers.map((sp) => sp.local.name));
}

function objectPatternExprs(pattern, scope, c) {
  for (const p of pattern.properties) {
    if (p.type === "Property" && p.computed) c.visit(p.key, scope);
    patternExprs(p.type === "Property" ? p.value : p, scope, c);
  }
}

const PATTERN_EXPRS = {
  AssignmentPattern: (p, scope, c) => {
    patternExprs(p.left, scope, c);
    c.visit(p.right, scope);
  },
  ObjectPattern: objectPatternExprs,
  ArrayPattern: (p, scope, c) => p.elements.forEach((e) => patternExprs(e, scope, c)),
  RestElement: (p, scope, c) => patternExprs(p.argument, scope, c),
  MemberExpression: (p, scope, c) => c.visit(p, scope),
};

function patternExprs(pattern, scope, c) {
  if (isNode(pattern)) PATTERN_EXPRS[pattern.type]?.(pattern, scope, c);
}

function visitChildren(n, s, c) {
  for (const child of children(n)) c.visit(child, s);
}

function visitBody(statements, scope, c) {
  scope.addAll(lexicalNames(statements));
  for (const st of statements) c.visit(st, scope);
}

function visitFunction(n, s, c) {
  const inner = new Scope(s);
  if (n.type === "FunctionExpression" && n.id) inner.add(n.id.name);
  if (n.type !== "ArrowFunctionExpression") inner.add("arguments");
  for (const p of n.params) {
    inner.addAll(patternNames(p));
    patternExprs(p, inner, c);
  }
  if (n.body.type !== "BlockStatement") return c.visit(n.body, inner);
  inner.addAll(varNames(n.body));
  visitBody(n.body.body, inner, c);
}

function visitClass(n, s, c) {
  const inner = new Scope(s);
  if (n.type === "ClassExpression" && n.id) inner.add(n.id.name);
  c.visit(n.superClass, inner);
  for (const member of n.body.body) c.visit(member, inner);
}

function visitFor(n, s, c) {
  const inner = new Scope(s);
  const d = n.init ?? n.left;
  if (d?.type === "VariableDeclaration" && d.kind !== "var") d.declarations.forEach((x) => inner.addAll(patternNames(x.id)));
  visitChildren(n, inner, c);
}

function visitCatch(n, s, c) {
  const inner = new Scope(s);
  inner.addAll(patternNames(n.param));
  patternExprs(n.param, inner, c);
  c.visit(n.body, inner);
}

function visitSwitch(n, s, c) {
  c.visit(n.discriminant, s);
  const inner = new Scope(s);
  inner.addAll(lexicalNames(n.cases.flatMap((k) => k.consequent)));
  for (const k of n.cases) visitChildren(k, inner, c);
}

function visitProgram(n, s, c) {
  const top = new Scope(null);
  top.addAll(importNames(n.body));
  top.addAll(varNames(n));
  visitBody(n.body, top, c);
}

function visitExport(n, s, c) {
  if (n.declaration) c.visit(n.declaration, s);
  else if (!n.source) n.specifiers.forEach((sp) => c.visit(sp.local, s));
}

const startLine = ({ start }) => start.line;

function visitReference(n, s, c) {
  if (s.resolves(n.name) || KNOWN_GLOBALS.has(n.name)) return;
  c.free.push({ name: n.name, line: startLine(n.loc) });
}

function visitStaticBlock(n, s, c) {
  const inner = new Scope(s);
  inner.addAll(n.body.flatMap((st) => varNames(st)));
  visitBody(n.body, inner, c);
}

const skip = () => {};

const HANDLERS = {
  Identifier: visitReference,
  Program: visitProgram,
  ImportDeclaration: skip,
  ExportAllDeclaration: skip,
  ExportNamedDeclaration: visitExport,
  ExportDefaultDeclaration: visitExport,
  FunctionDeclaration: visitFunction,
  FunctionExpression: visitFunction,
  ArrowFunctionExpression: visitFunction,
  ClassDeclaration: visitClass,
  ClassExpression: visitClass,
  StaticBlock: visitStaticBlock,
  BlockStatement: (n, s, c) => visitBody(n.body, new Scope(s), c),
  ForStatement: visitFor,
  ForInStatement: visitFor,
  ForOfStatement: visitFor,
  CatchClause: visitCatch,
  SwitchStatement: visitSwitch,
  LabeledStatement: (n, s, c) => c.visit(n.body, s),
  BreakStatement: skip,
  ContinueStatement: skip,
  MetaProperty: skip,
  VariableDeclaration: (n, s, c) => n.declarations.forEach((d) => (patternExprs(d.id, s, c), c.visit(d.init, s))),
  MemberExpression: (n, s, c) => (c.visit(n.object, s), n.computed && c.visit(n.property, s)),
  Property: (n, s, c) => (n.computed && c.visit(n.key, s), c.visit(n.value, s)),
  MethodDefinition: (n, s, c) => (n.computed && c.visit(n.key, s), c.visit(n.value, s)),
  PropertyDefinition: (n, s, c) => (n.computed && c.visit(n.key, s), c.visit(n.value, new Scope(s))),
  UnaryExpression: (n, s, c) => (n.operator === "typeof" && n.argument.type === "Identifier" ? undefined : c.visit(n.argument, s)),
};

export function freeIdentifiers(program) {
  const c = {
    free: [],
    visit(node, scope) {
      if (isNode(node)) (HANDLERS[node.type] ?? visitChildren)(node, scope, c);
    },
  };
  c.visit(program, null);
  return c.free;
}
