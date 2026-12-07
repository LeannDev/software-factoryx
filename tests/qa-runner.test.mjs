// Clasificacion de fallos del runner determinista.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isValidQaPolicy, runQA } from "../scripts/lib/qa-runner.mjs";
import { effectiveProfile, loadProfile } from "../scripts/lib/profile.mjs";
import { PLUGIN_ROOT } from "./helpers/factory.mjs";

const policy = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "qa.json"), "utf8")
);

const nodeProfile = effectiveProfile(loadProfile("node").profile, null, "{node}");

const SOURCE = "export function sum(a, b) {\n  return a + b;\n}\n";

function testFile(body) {
  return [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { sum } from "../src/sum.mjs";',
    body,
    ""
  ].join("\n");
}

function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-runner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }

  const snapshot = {
    files: Object.keys(files).map(file => ({ file }))
  };

  return { root, snapshot };
}

function run(t, files, overrides = {}) {
  const { root, snapshot } = project(t, files);
  return runQA(root, snapshot, { ...policy, ...overrides }, nodeProfile);
}

const kinds = result => result.issues.map(issue => issue.kind);

test("la politica QA real es valida", () => {
  assert.equal(isValidQaPolicy(policy), true);
  assert.equal(isValidQaPolicy({ ...policy, blocking_severities: ["HIGH"] }), false);
});

test("pruebas exitosas: sin issues", t => {
  const result = run(t, {
    "src/sum.mjs": SOURCE,
    "tests/sum.test.mjs": testFile('test("suma", () => assert.equal(sum(1, 2), 3));')
  });

  assert.equal(result.passed, true);
  assert.deepEqual(result.issues, []);
});

test("error de sintaxis", t => {
  const result = run(t, {
    "src/sum.mjs": "export function sum( {\n",
    "tests/sum.test.mjs": testFile('test("suma", () => {});')
  });

  assert.deepEqual(kinds(result), ["syntax_error"]);
  assert.equal(result.issues[0].file, "src/sum.mjs");
  assert.match(result.issues[0].detail, /SyntaxError/);
});

test("prueba fallida: el detalle incluye el bloque not ok", t => {
  const result = run(t, {
    "src/sum.mjs": SOURCE,
    "tests/sum.test.mjs": testFile([
      'test("pasa", () => assert.equal(sum(1, 1), 2));',
      'test("falla", () => assert.equal(sum(1, 1), 3));'
    ].join("\n"))
  });

  assert.deepEqual(kinds(result), ["test_failed"]);
  assert.match(result.issues[0].detail, /not ok \d+ - falla/);
  assert.match(result.issues[0].detail, /Expected values to be strictly equal/);
});

test("pruebas omitidas y TODO", t => {
  const result = run(t, {
    "src/sum.mjs": SOURCE,
    "tests/sum.test.mjs": testFile([
      'test("pasa", () => assert.equal(sum(1, 1), 2));',
      'test("omitida", { skip: true }, () => {});',
      'test("pendiente", { todo: true }, () => {});'
    ].join("\n"))
  });

  assert.deepEqual(kinds(result), ["test_skipped", "test_todo"]);
  assert.match(result.issues[0].detail, /omitida/);
  assert.match(result.issues[1].detail, /pendiente/);
});

test("sin archivos de pruebas", t => {
  const result = run(t, { "src/sum.mjs": SOURCE });

  assert.deepEqual(kinds(result), ["missing_tests"]);
});

test("menos pruebas exitosas que el minimo", t => {
  const result = run(
    t,
    {
      "src/sum.mjs": SOURCE,
      "tests/sum.test.mjs": testFile('test("suma", () => assert.equal(sum(1, 2), 3));')
    },
    { minimum_passed_tests: 3 }
  );

  assert.deepEqual(kinds(result), ["insufficient_tests"]);
});

test("tiempo agotado", t => {
  const result = run(
    t,
    {
      "src/sum.mjs": SOURCE,
      "tests/sum.test.mjs": testFile('test("bucle", () => { while (true) {} });')
    },
    { timeout_ms: 1500 }
  );

  assert.ok(kinds(result).includes("timeout"));
  assert.equal(result.passed, false);
});
