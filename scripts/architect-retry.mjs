// Reintento de formato de ARCHITECT.
//
// Cuando update-task.mjs rechaza plan.md por su formato (secciones,
// UI_UX_REQUIRED, estado o criterios), el orquestador no corrige el
// plan: ejecuta este script, que archiva el plan rechazado como
// plan-rejected-<n>.md, registra los problemas y devuelve la lista para
// pasarsela a ARCHITECT. El nuevo plan se persiste en plan.md, que ya no
// existe. La cantidad de reintentos la fija policies/architect.json; al
// agotarse, ARCHITECT queda en failed.

import fs from "node:fs";
import path from "node:path";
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
  writeJson
} from "./lib/common.mjs";
import { parseSections, readPlanStatus, validatePlan } from "./lib/plan.mjs";

const REJECTED_PATTERN = /^plan-rejected-(\d{3})\.md$/;

/**
 * @param {any} policy
 * @returns {boolean}
 */
function isValidArchitectPolicy(policy) {
  return (
    policy?.schema_version === 1 &&
    Number.isInteger(policy.format_retries) &&
    policy.format_retries >= 0 &&
    policy.format_retries <= 3
  );
}

try {
  const [taskId] = process.argv.slice(2);

  assert(taskId, "Uso: architect-retry.mjs <task_id>");
  assertTaskId(taskId);

  const policy = readJson(policyFile("architect.json"));

  assert(
    isValidArchitectPolicy(policy),
    "Politica de ARCHITECT invalida."
  );

  const taskDir = taskDirectory(projectRoot(), taskId);
  const task = readJson(path.join(taskDir, "task.json"));

  assert(task.task_id === taskId, "Archivo de tarea invalido.");
  assert(
    task.stage === "ARCHITECT" && task.status === "running",
    `El reintento de formato requiere ARCHITECT:running (actual: ${task.stage}:${task.status}).`
  );

  const planFile = path.join(taskDir, "plan.md");

  assert(fs.existsSync(planFile), "No existe plan.md.");

  const plan = fs.readFileSync(planFile, "utf8");
  const status = readPlanStatus(parseSections(plan));
  const expected = status === "BLOCKED" ? "BLOCKED" : "READY";
  const problems = validatePlan(plan, expected);

  assert(
    problems.length > 0,
    "El plan es valido: cerrar ARCHITECT con update-task.mjs."
  );

  const used = fs.readdirSync(taskDir)
    .filter(name => REJECTED_PATTERN.test(name))
    .length;

  if (used >= policy.format_retries) {
    const failure = markFailed(taskId, "ARCHITECT");

    throw new Error(
      `Se agotaron los reintentos de formato de ARCHITECT (${policy.format_retries}): ${problems[0]}` +
      (failure ? ` No se pudo registrar el fallo: ${failure}` : "")
    );
  }

  const retry = used + 1;
  const suffix = String(retry).padStart(3, "0");
  const rejectedPlan = path.join(taskDir, `plan-rejected-${suffix}.md`);
  const rejectionFile = path.join(taskDir, `plan-rejected-${suffix}.json`);

  writeJson(rejectionFile, {
    schema_version: 1,
    task_id: taskId,
    retry,
    max_retries: policy.format_retries,
    expected_status: expected,
    problems,
    rejected_at: new Date().toISOString()
  });

  fs.renameSync(planFile, rejectedPlan);

  printResult({
    success: true,
    retry,
    max_retries: policy.format_retries,
    problems,
    rejected_plan: rejectedPlan,
    rejection_file: rejectionFile,
    plan_file: planFile
  });

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
