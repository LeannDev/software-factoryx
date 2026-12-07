// MAIN: integra en main exactamente la implementacion auditada (F6).
//
// Requiere RISK_ASSESSOR/pending, con riesgo bajo o con una aprobacion
// humana registrada. Hace un commit en factory/<task_id> con los archivos
// del snapshot, uno por uno, y lo integra con merge --ff-only.
//
// No hace push, no hace rebase y no repara nada: si main avanzo desde el
// inicio de la tarea, termina en MAIN/blocked; ante cualquier otro error,
// en MAIN/failed, dejando el repositorio como quedo.

import fs from "node:fs";
import path from "node:path";
import { createSnapshot, git } from "./lib/integrity.mjs";
import { isValidMainPolicy } from "./lib/risk.mjs";
import {
  assert,
  assertTaskId,
  errorMessage,
  markFailed,
  policyFile,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory,
  updateTask,
  writeJson
} from "./lib/common.mjs";

const taskId = process.argv[2];

let started = false;

function commitTitle(objective, maxLength) {
  const clean = String(objective ?? "")
    .replace(/\s+/g, " ")
    .trim() || `Tarea ${taskId}`;

  return clean.length <= maxLength
    ? clean
    : clean.slice(0, maxLength - 3).trimEnd() + "...";
}

try {
  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));
  const attempt = task.attempt ?? 0;

  assert(
    task.task_id === taskId &&
    task.stage === "RISK_ASSESSOR" &&
    task.status === "pending",
    "La tarea no esta aprobada para MAIN."
  );

  const policy = readJson(policyFile("main.json"));

  assert(isValidMainPolicy(policy), "Politica MAIN invalida.");

  const risk = readJson(path.join(taskDir, "risk.json"));
  const decisionFile = path.join(taskDir, "decision.json");
  const decision = fs.existsSync(decisionFile) ? readJson(decisionFile) : null;

  const approved =
    risk.level === "LOW" ||
    (
      risk.approvable === true &&
      decision?.decision === "APPROVE" &&
      decision.attempt === attempt
    );

  assert(
    risk.task_id === taskId && risk.attempt === attempt && approved,
    "No existe una aprobacion valida."
  );

  const mainFile = path.join(taskDir, "main.json");

  assert(!fs.existsSync(mainFile), "Ya existe un registro MAIN.");

  const current = createSnapshot(root);
  const branch = `factory/${taskId}`;

  // El fingerprint incluye main: si main avanzo, cambia aunque el
  // codigo sea el mismo. Ese caso se resuelve abajo, sin integrar.
  const mainMoved = current.main !== task.base_commit;

  assert(
    current.branch === branch &&
    current.branch === task.branch &&
    current.head === task.base_commit &&
    (mainMoved || current.fingerprint === risk.fingerprint),
    "La implementacion difiere de la aprobada."
  );

  updateTask(taskId, "MAIN", "running");
  started = true;

  const base = {
    schema_version: 1,
    task_id: taskId,
    attempt,
    base_commit: task.base_commit,
    risk_level: risk.level,
    approved_by: risk.level === "LOW" ? "RISK_ASSESSOR" : decision.decided_by
  };

  // D3: si main avanzo, no se integra. Un rebase cambiaria el arbol
  // que se audito.
  if (mainMoved) {
    writeJson(mainFile, {
      ...base,
      outcome: "blocked",
      reason: "main avanzo desde el inicio de la tarea.",
      main_commit: current.main,
      finalized_at: new Date().toISOString()
    });

    const updated = updateTask(taskId, "MAIN", "blocked");
    started = false;

    printResult({
      success: false,
      decision: "BLOCK",
      reason: "main avanzo desde el inicio de la tarea. Relanzar el objetivo sobre el main actual.",
      task: updated.task
    });

    process.exitCode = 1;

  } else {
    const files = current.files.map(item => item.file).sort();

    for (const file of files) {
      git(["add", "--", file], root);
    }

    const staged = git(["diff", "--cached", "--name-only"], root)
      .split("\n")
      .filter(Boolean)
      .sort();

    assert(
      JSON.stringify(staged) === JSON.stringify(files),
      "El indice no contiene exactamente los archivos auditados."
    );

    const title = commitTitle(risk.objective, policy.commit_title_max_length);

    const body = [
      `Tarea: ${taskId}`,
      `Riesgo: ${risk.level}` +
        (risk.level === "HIGH" ? ` (aprobado por ${decision.decided_by ?? "una persona"}: ${decision.reason})` : ""),
      `Correcciones: ${risk.retries_used} automaticas, ${risk.human_returns} humanas`,
      "Etapas: ARCHITECT, CODE, SECURITY, UI/UX, QA, REVIEWER, RISK_ASSESSOR",
      "",
      `${policy.commit_trailer}: ${taskId}`
    ].join("\n");

    git(["commit", "-q", "-m", title, "-m", body], root);

    const commit = git(["rev-parse", "HEAD"], root);

    const committed = git(
      ["diff", "--name-only", task.base_commit, commit],
      root
    ).split("\n").filter(Boolean).sort();

    assert(
      JSON.stringify(committed) === JSON.stringify(files) &&
      git(["status", "--porcelain"], root) === "",
      "El commit no coincide con la implementacion auditada."
    );

    git(["checkout", "-q", "main"], root);
    git(["merge", "-q", "--ff-only", branch], root);

    assert(
      git(["rev-parse", "main"], root) === commit,
      "main no quedo en el commit integrado."
    );

    writeJson(mainFile, {
      ...base,
      outcome: "merged",
      branch,
      commit,
      title,
      files,
      pushed: false,
      finalized_at: new Date().toISOString()
    });

    const updated = updateTask(taskId, "MAIN", "pending");
    started = false;

    printResult({
      success: true,
      decision: "MERGED",
      commit,
      title,
      files,
      task: updated.task
    });
  }

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    error: errorMessage(error),
    state_error: started ? markFailed(taskId, "MAIN") : null
  });
}
