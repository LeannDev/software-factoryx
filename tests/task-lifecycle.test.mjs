// INPUT, ARCHITECT, BUILDER y CODE.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildPlan,
  codeReport,
  useRepo
} from "./helpers/factory.mjs";

// ---- INPUT ------------------------------------------------------

test("init-task: crea la tarea en INPUT/pending", t => {
  const repo = useRepo(t);
  const result = repo.initTask("Objetivo de prueba");

  assert.equal(result.success, true);
  assert.match(repo.taskId, /^SF-\d{8}-[a-f0-9-]{12}$/);

  const task = repo.task();
  assert.equal(repo.state(), "INPUT:pending");
  assert.equal(task.objective, "Objetivo de prueba");
  assert.equal(task.branch, null);
  assert.equal(task.base_commit, repo.git(["rev-parse", "HEAD"]));
});

test("init-task: exige objetivo", t => {
  const repo = useRepo(t);
  const result = repo.run("init-task.mjs", ["   "]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /objetivo de la tarea es obligatorio/);
});

test("init-task: exige estar en main", t => {
  const repo = useRepo(t);
  repo.git(["switch", "-q", "-c", "otra"]);
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /desde main/);
});

test("init-task: exige repositorio limpio", t => {
  const repo = useRepo(t);
  repo.write("pendiente.txt", "x\n");
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /cambios pendientes/);
});

// ---- update-task: validaciones generales ------------------------

test("update-task: rechaza identificadores invalidos", t => {
  const repo = useRepo(t);
  const result = repo.run("update-task.mjs", ["SF-x", "ARCHITECT", "running"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Identificador de tarea invalido/);
});

test("update-task: rechaza transiciones no definidas", t => {
  const repo = useRepo(t);
  repo.initTask();
  const result = repo.run("update-task.mjs", [repo.taskId, "CODE", "running"]);

  assert.equal(result.status, 1);
  assert.match(
    result.json.error,
    /Transicion no permitida: INPUT:pending -> CODE:running/
  );
  assert.equal(repo.state(), "INPUT:pending");
});

// ---- ARCHITECT ---------------------------------------------------

function architectRunning(repo, plan) {
  repo.initTask();
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "running"]);

  if (plan !== undefined) {
    repo.writeTaskFile("plan.md", plan);
  }
}

test("ARCHITECT: un plan READY valido pasa a pending", t => {
  const repo = useRepo(t);
  repo.toArchitectPending();
  assert.equal(repo.state(), "ARCHITECT:pending");
});

test("ARCHITECT: un plan BLOCKED pasa a blocked", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan({ status: "BLOCKED" }));
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "blocked"]);
  assert.equal(repo.state(), "ARCHITECT:blocked");
});

test("ARCHITECT: el estado del plan debe coincidir", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan({ status: "BLOCKED" }));
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /estado del plan no coincide/);
});

test("ARCHITECT: exige plan.md", t => {
  const repo = useRepo(t);
  architectRunning(repo);
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /No existe plan.md/);
});

test("ARCHITECT: exige todas las secciones", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan({ omit: ["Fuera de alcance"] }));
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Falta una seccion del plan: Fuera de alcance/);
});

test("ARCHITECT: exige una unica clasificacion UI_UX_REQUIRED valida", t => {
  const repo = useRepo(t);
  architectRunning(
    repo,
    buildPlan().replace("UI_UX_REQUIRED: false", "UI_UX_REQUIRED: tal vez")
  );
  const result = repo.run("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Clasificacion UI_UX_REQUIRED invalida/);
});

// ---- BUILDER -----------------------------------------------------

test("BUILDER: crea la rama de trabajo y build.json", t => {
  const repo = useRepo(t);
  const result = repo.toBuilderPending();

  assert.equal(result.success, true);
  assert.equal(repo.state(), "BUILDER:pending");
  assert.equal(repo.git(["branch", "--show-current"]), `factory/${repo.taskId}`);
  assert.equal(repo.task().branch, `factory/${repo.taskId}`);

  const build = repo.readTaskFile("build.json");
  assert.equal(build.status, "prepared");
  assert.deepEqual(build.results, []);
});

test("BUILDER: exige ARCHITECT/pending", t => {
  const repo = useRepo(t);
  repo.initTask();
  const result = repo.run("prepare-builder.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /no esta preparada para BUILDER/);
  assert.equal(result.json.branch_created, false);
});

test("BUILDER: exige repositorio limpio", t => {
  const repo = useRepo(t);
  repo.toArchitectPending();
  repo.write("pendiente.txt", "x\n");
  const result = repo.run("prepare-builder.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /cambios pendientes/);
  assert.equal(repo.state(), "ARCHITECT:pending");
});

// ---- CODE --------------------------------------------------------

test("CODE: una implementacion valida pasa a pending", t => {
  const repo = useRepo(t);
  const result = repo.toCodePending();

  assert.equal(result.success, true);
  assert.equal(repo.state(), "CODE:pending");

  const code = repo.readTaskFile("code.json");
  assert.equal(code.attempt, 0);
  assert.equal(code.validation.passed, true);
  assert.match(code.validation.fingerprint, /^[a-f0-9]{64}$/);

  const build = repo.readTaskFile("build.json");
  assert.deepEqual(build.specialists, ["CODE"]);
});

test("CODE: exige repositorio limpio al comenzar", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.write("src/previo.mjs", "x\n");
  const result = repo.run("update-task.mjs", [repo.taskId, "CODE", "running"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /repositorio limpio/);
});

function codeRunning(repo) {
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
}

test("CODE: archivos fuera del alcance bloquean", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.write("config.json", "{}\n");
  repo.writeTaskFile("code-report.json", codeReport());
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
  assert.ok(
    result.json.result.validation.violations
      .includes("Archivo fuera del alcance: config.json")
  );
});

test("CODE: sin cambios bloquea", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeTaskFile("code-report.json", codeReport());
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
  assert.ok(
    result.json.result.validation.violations
      .includes("No se encontraron cambios de implementacion.")
  );
});

test("CODE: archivos ejecutables bloquean", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  fs.chmodSync(repo.path("src/sum.mjs"), 0o755);
  repo.writeTaskFile("code-report.json", codeReport());
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
});

test("CODE: un informe BLOCKED bloquea", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.writeTaskFile(
    "code-report.json",
    codeReport({ status: "BLOCKED", blockers: ["Falta informacion."] })
  );
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
});

test("CODE: no puede declarar pruebas ejecutadas sin el runner", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.writeTaskFile("code-report.json", codeReport({ tests_executed: true }));
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /sin ejecuciones de run-tests\.mjs/);
  assert.equal(repo.state(), "CODE:running");
});

// ---- plan_conflicts en el informe de CODE ------------------------------

test("finalize-code: valida plan_conflicts y no bloquea por ellos", t => {
  const conflict = { requirement: "RF8", conflict: "Prueba existente.", evidence: "Linea 12." };

  for (const invalid of [
    "texto",
    [{ requirement: "RF8", conflict: "" , evidence: "x" }],
    [{ requirement: "RF8" }],
    Array.from({ length: 11 }, () => conflict)
  ]) {
    const repo = useRepo(t);
    repo.toBuilderPending();
    repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
    repo.writeSources();
    repo.writeTaskFile("code-report.json", codeReport({ plan_conflicts: invalid }));

    const result = repo.run("finalize-code.mjs", [repo.taskId]);
    assert.equal(result.status, 1, JSON.stringify(invalid));
    assert.match(result.json.error, /plan_conflicts/);
    assert.equal(repo.state(), "CODE:running");
  }

  const repo = useRepo(t);
  repo.toCodePending({ report: codeReport({ plan_conflicts: [conflict] }) });
  assert.equal(repo.state(), "CODE:pending");
  assert.deepEqual(repo.readTaskFile("code.json").report.plan_conflicts, [conflict]);
});
