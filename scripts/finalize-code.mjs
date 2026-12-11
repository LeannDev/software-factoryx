import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createSnapshot } from "./lib/integrity.mjs";
import { isValidQaPolicy, runQA } from "./lib/qa-runner.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";
import { verifyBrainContext } from "./lib/brain.mjs";
import { runBrowser } from "./lib/browser-runner.mjs";
import { isValidUiUxPolicy } from "./lib/interface.mjs";
import {
  SCRIPTS_DIR,
  TEST_RUNS_FILE,
  assert,
  assertTaskId,
  policyFile,
  errorMessage,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  recordBuildResult,
  taskDirectory,
  updateTask,
  writeJson
} from "./lib/common.mjs";

try {
  const taskId = process.argv[2];

  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const task = readJson(path.join(taskDir, "task.json"));

  if (
    task.task_id !== taskId ||
    task.stage !== "CODE" ||
    task.status !== "running"
  ) {
    throw new Error("La tarea no esta en CODE/running.");
  }

  // El contexto del brain de CODE no cambio desde INPUT (F7, D5).
  verifyBrainContext(taskDir, task, "code");

  const report = readJson(path.join(taskDir, "code-report.json"));

  const validStatuses = [
    "IMPLEMENTED",
    "BLOCKED",
    "FAILED"
  ];

  if (!validStatuses.includes(report.status)) {
    throw new Error("Estado de CODE invalido.");
  }

  if (typeof report.summary !== "string") {
    throw new Error("Resumen de CODE invalido.");
  }

  const arrayFields = [
    "files_created",
    "files_modified",
    "files_deleted",
    "tests_created",
    "deviations",
    "warnings",
    "blockers"
  ];

  for (const field of arrayFields) {
    if (
      !Array.isArray(report[field]) ||
      !report[field].every(
        value => typeof value === "string"
      )
    ) {
      throw new Error(
        `Campo invalido en informe: ${field}`
      );
    }
  }

  if (typeof report.tests_executed !== "boolean") {
    throw new Error("Campo invalido en informe: tests_executed");
  }

  // Conflictos del plan (opcional): requisitos que no se pueden cumplir
  // sin contradecir una prueba existente u otra restriccion. No bloquean
  // CODE; los decide una persona en RISK_ASSESSOR.
  if (report.plan_conflicts !== undefined) {
    const textField = (/** @type {unknown} */ value) =>
      typeof value === "string" && value.trim().length > 0;

    if (
      !Array.isArray(report.plan_conflicts) ||
      report.plan_conflicts.length > 10 ||
      !report.plan_conflicts.every(
        (/** @type {any} */ item) =>
          item && typeof item === "object" && !Array.isArray(item) &&
          textField(item.requirement) &&
          textField(item.conflict) &&
          textField(item.evidence)
      )
    ) {
      throw new Error(
        "Campo invalido en informe: plan_conflicts " +
        "(hasta 10 objetos con requirement, conflict y evidence)."
      );
    }
  }

  // CODE solo ejecuta pruebas con run-tests.mjs, que registra cada
  // ejecucion. Declarar pruebas ejecutadas sin registro es falso.
  const runsFile = path.join(taskDir, TEST_RUNS_FILE);
  const testRuns = fs.existsSync(runsFile)
    ? readJson(runsFile).runs.filter(
      (/** @type {any} */ item) => item.attempt === (task.attempt ?? 0)
    )
    : [];

  if (report.tests_executed && testRuns.length === 0) {
    throw new Error(
      "CODE declara pruebas ejecutadas sin ejecuciones de run-tests.mjs."
    );
  }

  const validationProcess = spawnSync(
    process.execPath,
    [
      path.join(SCRIPTS_DIR, "validate-code.mjs"),
      taskId
    ],
    { encoding: "utf8" }
  );

  let validation;

  try {
    validation = JSON.parse(
      validationProcess.stdout
    );
  } catch {
    validation = {
      passed: false,
      violations: [
        "No fue posible validar los cambios."
      ]
    };
  }

  const validationPassed =
    validationProcess.status === 0 &&
    validation.passed === true;

  // Ejecutar las pruebas con el mismo runner determinista de QA,
  // para detectar fallos antes de las auditorias.
  const qaPolicy = JSON.parse(
    fs.readFileSync(policyFile("qa.json"), "utf8")
  );

  assert(isValidQaPolicy(qaPolicy), "Politica QA invalida.");

  const profile = loadTaskProfile(root, task);

  const uiPolicy = readJson(policyFile("ui-ux.json"));

  assert(isValidUiUxPolicy(uiPolicy), "Politica UI/UX invalida.");

  let tests = {
    executed: false,
    passed: false,
    reason: "La implementacion no supero las validaciones previas."
  };

  if (
    report.status === "IMPLEMENTED" &&
    validationPassed &&
    report.blockers.length === 0
  ) {
    const before = createSnapshot(root);

    if (before.fingerprint !== validation.fingerprint) {
      tests = {
        executed: false,
        passed: false,
        reason: "El contenido cambio despues de la validacion.",
        integrity: {
          passed: false,
          before: validation.fingerprint,
          after: before.fingerprint
        }
      };
    } else {
      const execution = runQA(root, before, qaPolicy, profile);

      // Suite de navegador (F5): una vez por intento, solo si las
      // pruebas unitarias pasaron. UI/UX y QA reutilizan el resultado.
      const browser = execution.passed
        ? runBrowser({
            root,
            taskDir,
            attempt: task.attempt ?? 0,
            snapshot: before,
            qaPolicy,
            uiPolicy,
            profile,
            baseCommit: task.base_commit
          })
        : {
            enabled: profile.browser !== null,
            executed: false,
            passed: profile.browser === null,
            reason: "Las pruebas unitarias no pasaron.",
            issues: [],
            violations: []
          };

      const after = createSnapshot(root);
      const integrityPassed = after.fingerprint === before.fingerprint;

      tests = {
        executed: true,
        ...execution,
        violations: [...execution.violations, ...browser.violations],
        issues: [...execution.issues, ...browser.issues],
        browser,
        passed: execution.passed && browser.passed && integrityPassed,
        integrity: {
          passed: integrityPassed,
          before: before.fingerprint,
          after: after.fingerprint
        }
      };
    }
  }

  let finalStatus;

  if (report.status === "FAILED") {
    finalStatus = "failed";
  } else if (report.status === "BLOCKED") {
    finalStatus = "blocked";
  } else if (!validationPassed) {
    finalStatus = "blocked";
  } else if (report.blockers.length > 0) {
    finalStatus = "blocked";
  } else if (!tests.passed) {
    finalStatus = "blocked";
  } else {
    finalStatus = "pending";
  }

  const result = {
    attempt: task.attempt ?? 0,
    schema_version: 1,
    task_id: taskId,
    agent: "software-factory:code",
    configured_model: "sonnet",
    status: report.status,
    finalized_at: new Date().toISOString(),
    report,
    validation: {
      ...validation,
      passed: validationPassed
    },
    tests,
    dev_test_runs: testRuns,
    outcome: finalStatus
  };

  writeJson(path.join(taskDir, "code.json"), result);

  const updated = updateTask(taskId, "CODE", finalStatus);

  recordBuildResult({
    taskDir,
    taskId,
    specialist: "CODE",
    entry: {
      attempt: task.attempt ?? 0,
      outcome: finalStatus,
      report: "code.json"
    }
  });

  printResult({
    success: finalStatus === "pending",
    task: updated.task,
    result
  });

  if (finalStatus !== "pending") {
    process.exitCode = 1;
  }

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
