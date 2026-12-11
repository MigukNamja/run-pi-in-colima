import assert from "node:assert/strict";
import test from "node:test";
import { freeIdentifiers } from "../src/freeidsscope.mjs";

const loc = (line) => ({ start: { line, column: 0 }, end: { line, column: 1 } });
const id = (name, line = 1) => ({ type: "Identifier", name, loc: loc(line) });
const block = (body) => ({ type: "BlockStatement", body });
const program = (body) => ({ type: "Program", body });
const varDecl = (names) => ({
  type: "VariableDeclaration",
  kind: "var",
  declarations: names.map((name) => ({ type: "VariableDeclarator", id: id(name), init: null })),
});
const fn = (name, body) => ({ type: "FunctionDeclaration", id: id(name), params: [], body });
const staticBlock = (body) => ({ type: "StaticBlock", body });
const importDecl = (name) => ({ type: "ImportDeclaration", specifiers: [{ type: "ImportSpecifier", local: id(name) }], source: { type: "Literal", value: "node:fs" } });
const exportFn = (name, body) => ({ type: "ExportNamedDeclaration", declaration: fn(name, body), specifiers: [], source: null });
const fnWithParam = (name, param, body) => ({ ...fn(name, body), params: [param] });
const objectParam = (name, fallback) => ({ type: "ObjectPattern", properties: [{ type: "Property", key: id("key"), kind: "init", computed: false, value: { type: "AssignmentPattern", left: id(name), right: fallback } }] });
const forOf = (binding, iterated, body) => ({ type: "ForOfStatement", left: { type: "VariableDeclaration", kind: "let", declarations: [{ type: "VariableDeclarator", id: id(binding), init: null }] }, right: id(iterated), body });
const tryCatch = (name, body) => ({ type: "TryStatement", block: block([]), handler: { type: "CatchClause", param: id(name), body }, finalizer: null });
const switchOn = (discriminant, caseTest, consequent) => ({ type: "SwitchStatement", discriminant: id(discriminant), cases: [{ type: "SwitchCase", test: id(caseTest), consequent: consequent.map((n) => id(n)) }] });
const wrap = (node, depth) => {
  let wrapped = node;
  for (let i = 0; i < depth; i += 1) wrapped = block([wrapped]);
  return wrapped;
};

test("#1655 a var hoists to the top of its module however deeply nested the hoisting walk reaches", () => {
  const found = freeIdentifiers(program([wrap(varDecl(["hoisted"]), 400), id("hoisted", 405)]));
  assert.deepEqual(found, [], "a var declared 400 blocks down is in scope at the top level, so nothing is free");
});

test("#1655 the hoisting walk stops at a function body, so a var declared in one is free outside it", () => {
  const found = freeIdentifiers(program([fn("inside", block([varDecl(["scoped"])])), id("scoped", 8)]));
  assert.deepEqual(found, [{ name: "scoped", line: 8 }], "the walk refuses to cross into a function body, so the var is not hoisted past it");
});

test("#1655 a class body is a boundary of its own, and its static block hoists into itself", () => {
  const holder = {
    type: "ClassDeclaration",
    id: id("Holder"),
    superClass: null,
    body: { type: "ClassBody", body: [staticBlock([varDecl(["inStatic"]), id("inStatic", 4)])] },
  };
  const found = freeIdentifiers(program([holder, id("Holder", 7), id("inStatic", 9)]));
  assert.deepEqual(found, [{ name: "inStatic", line: 9 }], "the static block's var reaches the reference inside the block, and no reference outside it");
});

test("#1655 every handler the rewritten asserts guard is entered, and each one binds what it declares", () => {
  const found = freeIdentifiers(program([
    importDecl("imported"),
    exportFn("exported", block([id("exported", 4)])),
    fnWithParam("destructured", objectParam("destructuredLocal", { type: "Literal", value: 0 }), block([id("destructuredLocal", 6)])),
    forOf("item", "imported", block([id("item", 8)])),
    tryCatch("caught", block([id("caught", 10)])),
    switchOn("imported", "imported", ["imported"]),
    { type: "LabeledStatement", label: id("again"), body: { type: "BreakStatement", label: id("again") } },
    id("ghost", 12),
  ]));
  assert.deepEqual(found, [{ name: "ghost", line: 12 }], "the import, the exported declaration's name, the destructured parameter, the for-of binding and the catch binding are all bound, so only ghost is free");
  assert.deepEqual(found.map((f) => f.name), ["ghost"], "one free name, so a handler that stops binding leaves a name behind rather than passing silently");
});

test("#1655 the hoisting walk is bounded — a module deeper than the cap refuses instead of walking on", () => {
  assert.throws(
    () => freeIdentifiers(program([wrap(block([]), 50001)])),
    /varNames hoisted through \d+ nodes/,
    "past the cap the walk throws, naming what it walked, rather than spending the checker's budget on one module",
  );
});
