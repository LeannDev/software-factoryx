// B-106: un fallo que depende de un archivo existente que la correccion
// no puede modificar escala a una persona, que puede autorizarlo con
// DEVOLVER --permitir.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SOURCE_FILES,
  codeReport,
  useRepo
} from "./helpers/factory.mjs";
import {
  OUT_OF_SCOPE_REASON,
  conflictsOutsideScope
} from "../scripts/lib/remediation.mjs";

const LEGACY_TEST = "tests/legado.test.mjs";

// Prueba previa a la tarea que verifica el comportamiento anterior.
const LEGACY_CONTENT = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { sum } from "../src/sum.mjs";',
  "",
  'test("legado: suma provisional", () => {',
  "  assert.equal(sum(2, 3), 5);",
  "});",
  ""
].join("\n");

// La tarea cambia el comportamiento: ahora resta.
const NEW_SUM = "export function sum(a, b) {\n  return a - b;\n}\n";
const NEW_TEST = SOURCE_FILES["tests/sum.test.mjs"].replace(
  "assert.equal(sum(2, 3), 5);",
  "assert.equal(sum(5, 3), 2);"
);

const CONFLICT = {
  requirement: "Cambiar sum para que reste.",
  conflict: `La prueba existente ${LEGACY_TEST} exige la suma anterior y no esta autorizada.`,
  evidence: `${LEGACY_TEST}:6 assert.equal(sum(2, 3), 5)`
};

// CODE bloqueado por la prueba previa, que choca con el cambio pedido.
function blockedByLegacyTest(repo, report = {}) {
  repo.commit({
    "src/sum.mjs": SOURCE_FILES["src/sum.mjs"],
    [LEGACY_TEST]: LEGACY_CONTENT
  }, "suma y prueba previa");
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources({ "src/sum.mjs": NEW_SUM, "tests/sum.test.mjs": NEW_TEST });
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: ["tests/sum.test.mjs"],
    files_modified: ["src/sum.mjs"],
    ...report
  }));
  const result = repo.run("finalize-code.mjs", [repo.taskId]);
  assert.equal(repo.state(), "CODE:blocked", result.stdout + result.stderr);
  return result;
}

function decide(repo, ...args) {
  return repo.run("decide.mjs", [repo.taskId, ...args]);
}

// ---- conflictsOutsideScope ---------------------------------------

test("conflictsOutsideScope: solo archivos nombrados por el fallo y el conflicto, sin modificar y del commit base", () => {
  const base = new Set(["tests/a.spec.mjs", "tests/b.test.mjs", "src/x.mjs"]);
  const options = {
    planConflicts: [{
      requirement: "Quitar el aviso.",
      conflict: "tests/a.spec.mjs lo exige; tests/b.test.mjs tambien.",
      evidence: "tests/a.spec.mjs:460 y src/x.mjs."
    }],
    changedFiles: new Set(["src/x.mjs"]),
    existsAtBase: file => base.has(file)
  };

  assert.deepEqual(conflictsOutsideScope({
    ...options,
    failures: [
      { kind: "e2e_failed", file: "tests/a.spec.mjs", detail: "..." },
      { kind: "test_failed", detail: "not ok 1 - en /repo/tests/b.test.mjs:4" },
      { kind: "test_failed", detail: "falla src/x.mjs" },
      { kind: "e2e_failed", file: "tests/c.spec.mjs", detail: "tests/a.spec.mjs" }
    ]
  }), ["tests/a.spec.mjs", "tests/b.test.mjs"]);

  // Sin conflictos declarados no hay nada que escalar.
  assert.deepEqual(conflictsOutsideScope({
    ...options,
    planConflicts: [],
    failures: [{ kind: "e2e_failed", file: "tests/a.spec.mjs", detail: "" }]
  }), []);

  // Un archivo que no existia en el commit base se puede crear.
  assert.deepEqual(conflictsOutsideScope({
    ...options,
    existsAtBase: () => false,
    failures: [{ kind: "e2e_failed", file: "tests/a.spec.mjs", detail: "" }]
  }), []);
});

// ---- remediation -------------------------------------------------

test("sin conflicto declarado, un fallo de una prueba previa se reintenta", t => {
  const repo = useRepo(t);
  blockedByLegacyTest(repo);

  const result = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(result.json.decision, "RETRY", result.stdout + result.stderr);
});

test("con conflicto declarado sobre una prueba previa, escala sin gastar un reintento", t => {
  const repo = useRepo(t);
  blockedByLegacyTest(repo, { plan_conflicts: [CONFLICT] });

  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "ESCALATE", result.stdout + result.stderr);
  assert.deepEqual(result.json.out_of_scope_files, [LEGACY_TEST]);
  assert.ok(result.json.reasons.includes(OUT_OF_SCOPE_REASON + LEGACY_TEST));
  assert.ok(!fs.existsSync(repo.taskFile("fix-plan.json")));

  const escalation = repo.readTaskFile("escalation.json");
  assert.deepEqual(escalation.out_of_scope_files, [LEGACY_TEST]);

  const risk = repo.run("risk-assessor.mjs", [repo.taskId]);
  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval", risk.stdout + risk.stderr);
  assert.deepEqual(repo.readTaskFile("risk.json").escalation.out_of_scope_files, [LEGACY_TEST]);

  const request = fs.readFileSync(repo.taskFile("decision-request.md"), "utf8");
  assert.match(request, new RegExp(`DEVOLVER --permitir ${LEGACY_TEST} "<indicaciones para CODE>"`));
});

// ---- decide.mjs --permitir ---------------------------------------

test("DEVOLVER --permitir autoriza a CODE a modificar la prueba previa", t => {
  const repo = useRepo(t);
  blockedByLegacyTest(repo, { plan_conflicts: [CONFLICT] });
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "ESCALATE");
  repo.run("risk-assessor.mjs", [repo.taskId]);

  const returned = decide(
    repo, "DEVOLVER", "--permitir", LEGACY_TEST,
    "Actualizar la prueba previa al nuevo comportamiento."
  );

  assert.equal(returned.status, 0, returned.stdout + returned.stderr);
  assert.equal(repo.state(), "CODE:running");

  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(fixPlan.human_permitted_files, [LEGACY_TEST]);
  assert.ok(fixPlan.allowed_files.includes(LEGACY_TEST));
  assert.ok(fixPlan.allowed_files.includes("src/sum.mjs"));
  assert.equal(fixPlan.human_instructions, "Actualizar la prueba previa al nuevo comportamiento.");
  assert.ok(fixPlan.constraints.some(item => /human_permitted_files/.test(item)));
  assert.deepEqual(repo.readTaskFile("attempts/000/decision.json").permitted_files, [LEGACY_TEST]);

  // CODE actualiza la prueba previa y la correccion pasa.
  repo.writeSources({
    [LEGACY_TEST]: LEGACY_CONTENT.replace("assert.equal(sum(2, 3), 5);", "assert.equal(sum(2, 3), -1);")
  });
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: [],
    files_modified: [LEGACY_TEST]
  }));
  const fixed = repo.run("finalize-code.mjs", [repo.taskId]);
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
  assert.equal(repo.state(), "CODE:pending");
});

test("sin --permitir, la devolucion no autoriza la prueba previa", t => {
  const repo = useRepo(t);
  blockedByLegacyTest(repo, { plan_conflicts: [CONFLICT] });
  repo.run("remediation.mjs", [repo.taskId]);
  repo.run("risk-assessor.mjs", [repo.taskId]);

  assert.equal(decide(repo, "DEVOLVER", "Actualizar la prueba.").status, 0);
  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(fixPlan.human_permitted_files, []);
  assert.ok(!fixPlan.allowed_files.includes(LEGACY_TEST));
});

test("--permitir rechaza rutas invalidas sin escribir nada", t => {
  const repo = useRepo(t);
  blockedByLegacyTest(repo, { plan_conflicts: [CONFLICT] });
  repo.run("remediation.mjs", [repo.taskId]);
  repo.run("risk-assessor.mjs", [repo.taskId]);

  const cases = [
    [["APROBAR", "--permitir", LEGACY_TEST, "ok"], /solo se usa con DEVOLVER/],
    [["DEVOLVER", "--permitir"], /Falta la ruta/],
    [["DEVOLVER", "--permitirx", "texto"], /Opcion desconocida/],
    [["DEVOLVER", "--permitir", "../fuera.mjs", "x"], /Ruta invalida/],
    [["DEVOLVER", "--permitir", "/etc/passwd", "x"], /Ruta invalida/],
    [["DEVOLVER", "--permitir", "./tests/legado.test.mjs", "x"], /Ruta invalida/],
    [["DEVOLVER", "--permitir", "tests/no-existe.test.mjs", "x"], /no es un archivo regular del commit base/],
    [["DEVOLVER", "--permitir", ".factory/tasks/x.json", "x"], /el perfil no permite/],
    [["DEVOLVER", `--permitir=${LEGACY_TEST}`], /Falta el motivo/]
  ];

  for (const [args, pattern] of cases) {
    const result = decide(repo, ...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.json.error, pattern, args.join(" "));
  }

  assert.equal(repo.state(), "RISK_ASSESSOR:awaiting_approval");
  assert.ok(!fs.existsSync(repo.taskFile("decision.json")));
  assert.ok(!fs.existsSync(repo.taskFile("attempts/000")));

  // La forma --permitir=<ruta> tambien vale.
  const ok = decide(repo, "DEVOLVER", `--permitir=${LEGACY_TEST}`, "Actualizar.");
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(repo.readTaskFile("fix-plan.json").human_permitted_files, [LEGACY_TEST]);
});
