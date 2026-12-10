// Reintento de formato de ARCHITECT y guardia de los informes (B-105).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { validatePlan } from "../scripts/lib/plan.mjs";
import { PLUGIN_ROOT, buildPlan, useRepo } from "./helpers/factory.mjs";

const BAD_CRITERIA = ["- CA1: sin etiqueta", "- [auto] CA2: bien"];

function architectRunning(repo, plan) {
  repo.initTask();
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "running"]);
  repo.writeTaskFile("plan.md", plan);
}

// ---- validatePlan ------------------------------------------------

test("validatePlan: devuelve todos los problemas en orden fijo", () => {
  const plan = buildPlan({
    omit: ["Riesgos preliminares"],
    criteria: BAD_CRITERIA
  });

  const problems = validatePlan(plan, "READY");

  assert.equal(problems.length, 2);
  assert.match(problems[0], /Riesgos preliminares/);
  assert.match(problems[1], /Criterio sin clasificar: CA1: sin etiqueta/);
  assert.deepEqual(validatePlan(buildPlan(), "READY"), []);
  assert.deepEqual(validatePlan(buildPlan(), "BLOCKED"), [
    "El estado del plan no coincide."
  ]);
});

// ---- architect-retry.mjs -----------------------------------------

test("architect-retry: archiva el plan rechazado y devuelve los problemas", t => {
  const repo = useRepo(t);
  const plan = buildPlan({ criteria: BAD_CRITERIA });
  architectRunning(repo, plan);

  const result = repo.ok("architect-retry.mjs", [repo.taskId]);

  assert.equal(result.retry, 1);
  assert.equal(result.max_retries, 1);
  assert.deepEqual(result.problems, ["Criterio sin clasificar: CA1: sin etiqueta"]);
  assert.equal(fs.existsSync(repo.taskFile("plan.md")), false);
  assert.equal(fs.readFileSync(repo.taskFile("plan-rejected-001.md"), "utf8"), plan);
  assert.deepEqual(
    repo.readTaskFile("plan-rejected-001.json").problems,
    result.problems
  );
  assert.equal(repo.state(), "ARCHITECT:running");

  // El plan corregido se guarda en plan.md y ARCHITECT cierra normalmente.
  repo.writeTaskFile("plan.md", buildPlan());
  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);
  assert.equal(repo.state(), "ARCHITECT:pending");
});

test("architect-retry: al agotar los reintentos marca ARCHITECT failed", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan({ criteria: BAD_CRITERIA }));
  repo.ok("architect-retry.mjs", [repo.taskId]);
  repo.writeTaskFile("plan.md", buildPlan({ criteria: BAD_CRITERIA }));

  const result = repo.run("architect-retry.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Se agotaron los reintentos de formato/);
  assert.equal(repo.state(), "ARCHITECT:failed");
  assert.equal(fs.existsSync(repo.taskFile("plan-rejected-002.md")), false);
});

test("architect-retry: rechaza un plan valido y una etapa distinta", t => {
  const repo = useRepo(t);
  architectRunning(repo, buildPlan());

  const valid = repo.run("architect-retry.mjs", [repo.taskId]);
  assert.equal(valid.status, 1);
  assert.match(valid.json.error, /El plan es valido/);
  assert.equal(fs.existsSync(repo.taskFile("plan.md")), true);

  repo.ok("update-task.mjs", [repo.taskId, "ARCHITECT", "pending"]);
  const late = repo.run("architect-retry.mjs", [repo.taskId]);
  assert.equal(late.status, 1);
  assert.match(late.json.error, /requiere ARCHITECT:running/);
});

test("architect-retry: un plan BLOCKED se valida como BLOCKED", t => {
  const repo = useRepo(t);
  architectRunning(
    repo,
    buildPlan({ status: "BLOCKED", omit: ["Riesgos preliminares"], criteria: ["- CA1: x"] })
  );

  const result = repo.ok("architect-retry.mjs", [repo.taskId]);

  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /Riesgos preliminares/);
});

// ---- hooks/guard-reports.mjs -------------------------------------

function runHook(input) {
  return spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "hooks", "guard-reports.mjs")],
    { input: JSON.stringify(input), encoding: "utf8" }
  );
}

function useTaskDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, ".factory", "tasks", "SF-20261210-0123456789ab");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("guard-reports: bloquea editar informes guardados", t => {
  const dir = useTaskDir(t);

  for (const name of ["plan.md", "code-report.json", "ui-ux-report.json"]) {
    for (const tool of ["Edit", "MultiEdit"]) {
      const result = runHook({
        tool_name: tool,
        tool_input: { file_path: path.join(dir, name) }
      });
      assert.equal(result.status, 2, `${tool} ${name}`);
      assert.match(result.stderr, /Software Factory/);
    }
  }
});

test("guard-reports: Write solo crea, nunca sobrescribe un informe", t => {
  const dir = useTaskDir(t);
  const plan = path.join(dir, "plan.md");
  const write = () => runHook({ tool_name: "Write", tool_input: { file_path: plan } });

  assert.equal(write().status, 0);
  fs.writeFileSync(plan, "# Plan\n");
  assert.equal(write().status, 2);

  // Otros archivos de la tarea y del proyecto no son informes.
  for (const file of [
    path.join(dir, "plan-rejected-001.md"),
    path.join(dir, "notes.md"),
    path.join(path.dirname(dir), "..", "..", "docs", "plan.md")
  ]) {
    assert.equal(
      runHook({ tool_name: "Edit", tool_input: { file_path: file } }).status,
      0,
      file
    );
  }
});

test("guard-reports: bloquea Bash sobre informes dentro de .factory", () => {
  const blocked = [
    { command: "cd /p/.factory/tasks/SF-1 && sed -i -E 's/x/y/' plan.md" },
    { command: "sed -i 's/x/y/' plan.md", cwd: "/p/.factory/tasks/SF-1" },
    { command: "echo '{}' > /p/.factory/tasks/SF-1/qa-report.json" }
  ];

  for (const { command, cwd } of blocked) {
    const result = runHook({ tool_name: "Bash", cwd, tool_input: { command } });
    assert.equal(result.status, 2, command);
  }

  const allowed = [
    { command: 'node "/plugin/scripts/qa.mjs" finalize SF-1', cwd: "/p" },
    { command: "cat docs/plan.md", cwd: "/p" },
    { command: "ls .factory/tasks/SF-1", cwd: "/p" },
    { command: "ls plan-rejected-001.md", cwd: "/p/.factory/tasks/SF-1" }
  ];

  for (const { command, cwd } of allowed) {
    const result = runHook({ tool_name: "Bash", cwd, tool_input: { command } });
    assert.equal(result.status, 0, command);
  }
});

test("guard-reports: la configuracion del plugin registra el guardia", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")
  );
  const commands = config.hooks.PreToolUse[0].hooks.map(hook => hook.command);

  assert.ok(commands.some(command => /guard-reports\.mjs/.test(command)));
});
