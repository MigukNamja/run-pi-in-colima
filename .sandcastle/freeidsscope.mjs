import assert from "node:assert/strict";
import { KNOWN_GLOBALS } from "./freeidsglobals.mjs";

const varWalkCap = 50000;

class Scope {
  constructor(parent) {
    assert(parent === null || parent instanceof Scope, `a scope sits in ${parent === null ? "nothing" : "another scope"}, got ${typeof parent} — its parent is a Scope or null`);
    this.parent = parent;
    this.names = new Set();
    assert(this.names instanceof Set && this.names.size === 0, `a fresh scope holds ${this.names.size} names in a ${typeof this.names} — Scope collects declarations in a Set`);
  }

  add(name) {
    assert(typeof name === "string" && name !== "", `Scope.add declares "${name}", got a ${typeof name} — a declared name is a non-empty string`);
    assert(this.names instanceof Set, `Scope.add declares into ${typeof this.names}, not a Set — addAll and resolves read the same Set`);
    this.names.add(name);
  }

  addAll(names) {
    assert(Array.isArray(names), `Scope.addAll takes ${typeof names}, not a list — visitBody hands it lexicalNames' or varNames' output`);
    assert(names.every((n) => typeof n === "string" && n !== ""), `Scope.addAll lists ${names.length} names, the odd ones are ${names.map((n) => typeof n).join(",") || "none"} — every declaration binds a non-empty string`);
    for (const name of names) this.names.add(name);
  }

  resolves(name) {
    assert(typeof name === "string" && name !== "", `Scope.resolves looks up "${name}", got a ${typeof name} — visitReference asks whether an identifier is bound`);
    assert(this.names instanceof Set, `Scope.resolves walks ${typeof this.names}, not a Set — each scope's declarations live in its Set`);
    for (let s = this; s; s = s.parent) if (s.names.has(name)) return true;
    return false;
  }
}

const isNode = (v) => {
  assert(v === null || typeof v !== "object" || !("type" in v) || typeof v.type === "string", `isNode was handed a ${typeof v} whose type tag is ${typeof v?.type} — a walker tests a node it just read out of the AST through this one, so the parse that produced it is the code to fix`);
  const tagged = v !== null && typeof v === "object" && typeof v.type === "string";
  assert(typeof tagged === "boolean", `isNode answered ${typeof tagged} for a ${typeof v} rather than a boolean — the tagged expression above is the only writer of this answer, so that expression is the code to change`);
  return tagged;
};
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BOUNDARIES = new Set([...FUNCTIONS, "ClassBody"]);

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
  assert(Array.isArray(out), `patternNames collects into ${typeof out}, not a list — callers hand it the array they want filled`);
  if (isNode(pattern)) PATTERN_NAMES[pattern.type]?.(pattern, out);
  assert(out.every((n) => typeof n === "string" && n !== ""), `patternNames collected ${out.length} names, the odd ones are ${out.map((n) => typeof n).join(",") || "none"} — a bound name is a non-empty string`);
  return out;
}

function unwrapExport(statement) {
  assert(typeof statement?.type === "string", `unwrapExport unwraps a ${typeof statement?.type}, not a statement — every statement carries a type tag`);
  const exported = statement.declaration !== undefined && statement.type.startsWith("Export");
  const inner = exported ? statement.declaration : statement;
  assert(inner === null || typeof inner === "object", `unwrapExport answers ${typeof inner} for ${statement.type} — an export unwraps to its declaration, anything else to itself`);
  return inner;
}

function namedDeclaration(d) {
  assert(typeof d?.type === "string", `namedDeclaration was handed a ${typeof d} where a statement's declaration sits and it carries no type tag — declaredNames unwraps an export and hands over what is left, so that statement is the value to fix`);
  const named = d.type === "ClassDeclaration" || FUNCTIONS.has(d.type);
  assert(!named || d.id === null || typeof d.id === "object", `the ${d.type} namedDeclaration reads carries an id of ${typeof d.id} — neither an identifier node nor the null an anonymous form binds, so the parse that produced this declaration is the code to check`);
  return named && d.id ? [d.id.name] : [];
}

function declaredNames(statement) {
  assert(typeof statement?.type === "string", `declaredNames reads a ${typeof statement?.type}, not a statement — every statement carries a type tag`);
  const d = unwrapExport(statement);
  if (!isNode(d)) return [];
  if (d.type !== "VariableDeclaration") return namedDeclaration(d);
  assert(Array.isArray(d.declarations) && d.declarations.length > 0, `the ${d.kind} declaration holds ${d.declarations?.length} declarators — every declaration declares at least one`);
  return d.kind === "var" ? [] : d.declarations.flatMap((x) => patternNames(x.id));
}

export function lexicalNames(statements) {
  assert(Array.isArray(statements), `lexicalNames reads ${typeof statements}, not a list — a block's body is a list of statements`);
  const names = statements.flatMap(declaredNames);
  assert(names.every((n) => typeof n === "string" && n !== ""), `lexicalNames lists ${names.length} names, the odd ones are ${names.map((n) => typeof n).join(",") || "none"} — every declaration binds a non-empty string`);
  return names;
}

function varNames(root) {
  assert(isNode(root), `varNames hoists the vars of ${typeof root?.type}, not a node — it walks a program or a block`);
  const out = [];
  const pending = [root];
  let walked = 0;
  while (pending.length > 0) {
    assert(walked < varWalkCap, `varNames hoisted through ${walked} nodes with ${pending.length} left to walk — the cap is ${varWalkCap}, far past any module's node count`);
    walked += 1;
    const node = pending.pop();
    if (BOUNDARIES.has(node.type)) continue;
    if (node.type === "VariableDeclaration" && node.kind === "var") for (const d of node.declarations) patternNames(d.id, out);
    for (const child of children(node)) pending.push(child);
  }
  assert(out.every((n) => typeof n === "string" && n !== ""), `varNames hoisted ${out.length} names, the odd ones are ${out.map((n) => typeof n).join(",") || "none"} — a var binds a non-empty string`);
  return out;
}

function importNames(body) {
  assert(Array.isArray(body), `importNames reads ${typeof body}, not a list — a program's body is a list of statements`);
  const names = body.filter((s) => s.type === "ImportDeclaration").flatMap((s) => s.specifiers.map((sp) => sp.local.name));
  assert(names.every((n) => typeof n === "string" && n !== ""), `importNames lists ${names.length} imports, the odd ones are ${names.map((n) => typeof n).join(",") || "none"} — an import binds a non-empty string`);
  return names;
}

function objectPatternExprs(pattern, scope, c) {
  assert(Array.isArray(pattern?.properties), `objectPatternExprs destructures ${typeof pattern?.properties}, not a list — an object pattern lists its properties`);
  assert(scope instanceof Scope && typeof c?.visit === "function", `objectPatternExprs evaluates into ${typeof scope} with a ${typeof c?.visit} visitor — a pattern's expressions land in a scope`);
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
  assert(scope instanceof Scope, `patternExprs evaluates into ${typeof scope}, not a scope — a pattern's default expressions land in one`);
  assert(typeof c?.visit === "function", `patternExprs walks with ${typeof c?.visit} — the walker answers visit`);
  if (isNode(pattern)) PATTERN_EXPRS[pattern.type]?.(pattern, scope, c);
}

function visitChildren(n, s, c) {
  assert(isNode(n), `visitChildren walks ${typeof n?.type}, not a node — the walker's fallback takes a node`);
  assert(typeof c?.visit === "function", `visitChildren walks with ${typeof c?.visit} — the walker answers visit`);
  for (const child of children(n)) c.visit(child, s);
}

function visitBody(statements, scope, c) {
  assert(Array.isArray(statements), `visitBody reads ${typeof statements}, not a list — a body is a list of statements`);
  assert(scope instanceof Scope && typeof c?.visit === "function", `visitBody declares into ${typeof scope} with a ${typeof c?.visit} visitor — a body's names land in a scope`);
  scope.addAll(lexicalNames(statements));
  for (const st of statements) c.visit(st, scope);
}

function visitFunction(n, s, c) {
  assert(FUNCTIONS.has(n?.type), `visitFunction enters ${n?.type} — the handler table routes the three function forms here`);
  assert(Array.isArray(n?.params) && isNode(n?.body), `visitFunction enters ${typeof n?.params} params and a ${typeof n?.body} body — a function takes a param list and a body`);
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
  assert(n?.type === "ClassDeclaration" || n?.type === "ClassExpression", `visitClass enters ${n?.type} — the handler table routes the two class forms here`);
  const members = n?.body?.body;
  assert(Array.isArray(members), `visitClass enters a body listing ${typeof members}, not a list — a class body holds its members in an array`);
  const inner = new Scope(s);
  if (n.type === "ClassExpression" && n.id) inner.add(n.id.name);
  c.visit(n.superClass, inner);
  for (const member of members) c.visit(member, inner);
}

function visitFor(n, s, c) {
  assert(typeof n?.type === "string" && n.type.startsWith("For"), `visitFor enters ${n?.type} — the handler table routes the three for forms here`);
  assert(n.init === undefined || n.init === null || isNode(n.init), `visitFor starts from ${typeof n?.init} — a for statement opens with a declaration, an expression, or nothing`);
  const inner = new Scope(s);
  const d = n.init ?? n.left;
  if (d?.type === "VariableDeclaration" && d.kind !== "var") d.declarations.forEach((x) => inner.addAll(patternNames(x.id)));
  visitChildren(n, inner, c);
}

function visitCatch(n, s, c) {
  assert(n?.type === "CatchClause" && isNode(n?.body), `visitCatch enters ${n?.type} with a ${typeof n?.body} body — a catch clause guards a block`);
  assert(n.param === null || isNode(n.param), `visitCatch catches into ${typeof n?.param} — an omitted catch binding binds nothing`);
  const inner = new Scope(s);
  inner.addAll(patternNames(n.param));
  patternExprs(n.param, inner, c);
  c.visit(n.body, inner);
}

function visitSwitch(n, s, c) {
  assert(n?.type === "SwitchStatement" && Array.isArray(n?.cases), `visitSwitch enters ${n?.type} with ${typeof n?.cases}, not a list — a switch lists its cases`);
  assert(isNode(n?.discriminant) && n.cases.every((k) => Array.isArray(k.consequent)), `visitSwitch discriminates on ${typeof n?.discriminant} — a switch tests a value, and every case carries its consequents`);
  c.visit(n.discriminant, s);
  const inner = new Scope(s);
  inner.addAll(lexicalNames(n.cases.flatMap((k) => k.consequent)));
  for (const k of n.cases) visitChildren(k, inner, c);
}

function visitProgram(n, s, c) {
  assert(n?.type === "Program" && Array.isArray(n?.body), `visitProgram enters ${n?.type} with a ${typeof n?.body} body — the walker starts at the parsed module`);
  assert(s === null, `visitProgram opens the outermost scope, handed ${typeof s} — nothing sits above a module`);
  const top = new Scope(null);
  top.addAll(importNames(n.body));
  top.addAll(varNames(n));
  visitBody(n.body, top, c);
}

function visitExport(n, s, c) {
  assert(n?.type === "ExportNamedDeclaration" || n?.type === "ExportDefaultDeclaration", `visitExport exports ${n?.type} — the handler table routes the two named forms here`);
  assert(n.declaration === undefined || n.declaration === null || isNode(n.declaration), `visitExport exports a declaration of ${typeof n?.declaration} — a re-export carries none`);
  if (n.declaration) c.visit(n.declaration, s);
  else if (!n.source) n.specifiers.forEach((sp) => c.visit(sp.local, s));
}

const startLine = ({ start }) => {
  assert(typeof start?.line === "number", `startLine was handed a location whose line is ${typeof start?.line} rather than a number — visitReference reads the reported line out of an identifier node's loc, so a parsed node without one is the value to fix`);
  assert(Number.isInteger(start?.line) && start.line > 0, `startLine was handed line ${JSON.stringify(start?.line)}, which is not the positive integer a line number is — the loc belongs to the identifier node visitReference pushes, so the parse that produced it is the code to change`);
  return start.line;
};

function visitReference(n, s, c) {
  assert(n?.type === "Identifier" && typeof n.name === "string", `visitReference reads ${typeof n?.name}, not a name — the walker reports references by name`);
  assert(s instanceof Scope && typeof n?.loc === "object", `visitReference resolves ${n?.name} against ${typeof s} and reports it at ${typeof n?.loc} — a reference resolves in a scope and carries a location`);
  if (s.resolves(n.name) || KNOWN_GLOBALS.has(n.name)) return;
  c.free.push({ name: n.name, line: startLine(n.loc) });
}

function visitStaticBlock(n, s, c) {
  assert(n?.type === "StaticBlock" && Array.isArray(n?.body), `visitStaticBlock enters ${n?.type} with a ${typeof n?.body} body — a static block is a list of statements`);
  assert(s instanceof Scope, `visitStaticBlock runs in ${typeof s}, not a scope — a static block sits inside its class`);
  const inner = new Scope(s);
  inner.addAll(n.body.flatMap((st) => varNames(st)));
  visitBody(n.body, inner, c);
}

const skip = (n, s) => {
  assert(isNode(n), `the handler table skips ${typeof n?.type}, not a node — a skipped node is still a node`);
  assert(s === null || s instanceof Scope, `the handler table skips ${n?.type} in ${typeof s} — a scope is a Scope or nothing`);
};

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
  assert(isNode(program) && program.type === "Program", `freeIdentifiers walks ${typeof program?.type}, not a parsed module — the checker hands it a Program`);
  const c = {
    free: [],
    visit(node, scope) {
      assert(node === undefined || node === null || isNode(node), `the walker visits ${typeof node}, not a node — a child that is absent visits nothing`);
      assert(scope === null || scope instanceof Scope, `the walker visits ${typeof node?.type} in ${typeof scope} — a scope is a Scope or nothing`);
      if (isNode(node)) (HANDLERS[node.type] ?? visitChildren)(node, scope, c);
    },
  };
  c.visit(program, null);
  assert(c.free.every((f) => typeof f?.name === "string" && typeof f?.line === "number"), `freeIdentifiers reports ${c.free.length} findings, the odd ones are ${c.free.map((f) => typeof f).join(",") || "none"} — each names a free identifier and the line it sits on`);
  return c.free;
}
