// Runner acotado de CODE: el agente lo ejecuta durante la
// implementacion para ver si su codigo pasa las validaciones y las
// pruebas antes de entregar.
//
// - Solo con la tarea en CODE/running. No cambia el estado de la tarea.
// - Valida las rutas (validate-code.mjs) y ejecuta los chequeos y las
//   pruebas unitarias con el mismo runner que usa finalize-code.mjs.
// - Con --browser, si las pruebas unitarias pasan, ejecuta ademas la
//   suite de navegador completa (incluidas las pruebas existentes), con
//   sus artefactos en browser/<intento>-dev-<n>/ para no pisar los de
//   finalize-code.mjs.
// - Cantidad de ejecuciones por intento limitada por policies/code.json:
//   test_runs.max_per_attempt sin --browser y
//   test_runs.max_browser_per_attempt con --browser, por separado. Cada
//   ejecucion queda registrada en test-runs.json con su kind.
// - El resultado es informativo: finalize-code.mjs vuelve a validar y a
//   ejecutar todo, y es el unico que decide.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createSnapshot } from "./lib/integrity.mjs";
import { isValidQaPolicy, runQA } from "./lib/qa-runner.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";
import { runBrowser } from "./lib/browser-runner.mjs";
import { isValidUiUxPolicy } from "./lib/interface.mjs";
import {
  SCRIPTS_DIR,
  TEST_RUNS_FILE,
  assert,
  assertTaskId,
  errorMessage,
  policyFile,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory,
  writeJson
} from "./lib/common.mjs";

/**
 * Lo que CODE necesita de la suite de navegador, sin la salida completa
 * (los fallos ya estan en tests.issues).
 *
 * @param {any} browser Resultado de runBrowser.
 */
function summarizeBrowser(browser) {
  return {
    executed: browser.executed,
    passed: browser.passed,
    ...(browser.reason ? { reason: browser.reason } : {}),
    duration_ms: browser.duration_ms ?? 0,
    files: browser.files ?? [],
    counts: browser.counts ?? null,
    artifacts_dir: browser.artifacts_dir ?? null,
    blocking_violations: browser.blocking_violations ?? [],
    nonblocking_violations: browser.nonblocking_violations ?? [],
    overflow: browser.overflow ?? []
  };
}

try {
  const taskId = process.argv[2];
  const options = process.argv.slice(3);

  assertTaskId(taskId);

  assert(
    options.length === 0 ||
    (options.length === 1 && options[0] === "--browser"),
    "Uso: run-tests.mjs <task_id> [--browser]"
  );

  const kind = options[0] === "--browser" ? "browser" : "unit";

  const codePolicy = readJson(policyFile("code.json"));
  const limits = {
    unit: codePolicy.test_runs?.max_per_attempt,
    browser: codePolicy.test_runs?.max_browser_per_attempt
  };

  assert(
    codePolicy.schema_version === 2 &&
    Object.values(limits).every(value => Number.isInteger(value) && value > 0),
    "Politica CODE invalida."
  );

  const maxRuns = limits[kind];

  const qaPolicy = readJson(policyFile("qa.json"));

  assert(isValidQaPolicy(qaPolicy), "Politica QA invalida.");

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));

  assert(
    task.task_id === taskId &&
    task.stage === "CODE" &&
    task.status === "running",
    "La tarea no esta en CODE/running."
  );

  const attempt = task.attempt ?? 0;
  const runsFile = path.join(taskDir, TEST_RUNS_FILE);
  const log = fs.existsSync(runsFile)
    ? readJson(runsFile)
    : { schema_version: 1, task_id: taskId, runs: [] };

  assert(
    log.schema_version === 1 &&
    log.task_id === taskId &&
    Array.isArray(log.runs),
    `Registro ${TEST_RUNS_FILE} invalido.`
  );

  // Los registros anteriores a --browser no tienen kind: son unitarios.
  const used = log.runs.filter(
    (/** @type {any} */ item) =>
      item.attempt === attempt && (item.kind ?? "unit") === kind
  ).length;

  assert(
    used < maxRuns,
    kind === "browser"
      ? `Se agotaron las ${maxRuns} ejecuciones con --browser de este intento. ` +
        "Entregar la implementacion: finalize-code.mjs vuelve a ejecutar la suite de navegador."
      : `Se agotaron las ${maxRuns} ejecuciones de pruebas de este intento. ` +
        "Entregar la implementacion: la factory la valida al finalizar CODE."
  );

  const profile = loadTaskProfile(root, task);

  // La suite de navegador se valida antes de consumir una ejecucion.
  let uiPolicy = null;

  if (kind === "browser") {
    assert(
      Boolean(profile.browser) && qaPolicy.browser?.allowed === true,
      "La suite de navegador no esta habilitada para esta tarea " +
      "(factory.config.json o policies/qa.json). Ejecutar sin --browser."
    );

    uiPolicy = readJson(policyFile("ui-ux.json"));

    assert(isValidUiUxPolicy(uiPolicy), "Politica UI/UX invalida.");
  }

  // 1. Rutas y politica de archivos, con el mismo script que finalize-code.
  const validationProcess = spawnSync(
    process.execPath,
    [path.join(SCRIPTS_DIR, "validate-code.mjs"), taskId],
    { cwd: root, encoding: "utf8" }
  );

  let validation;

  try {
    validation = JSON.parse(
      validationProcess.stdout.trim() || validationProcess.stderr.trim()
    );
  } catch {
    throw new Error("No fue posible interpretar validate-code.mjs.");
  }

  const validationViolations = validation.error
    ? [validation.error]
    : validation.violations ?? [];

  // 2. Chequeos y pruebas unitarias.
  let tests;
  let fingerprint = null;

  try {
    const before = createSnapshot(root);

    fingerprint = before.fingerprint;

    const execution = runQA(root, before, qaPolicy, profile);

    tests = {
      executed: true,
      passed: execution.passed,
      unit_tests: {
        executed: execution.unit_tests.executed,
        files: execution.unit_tests.files,
        counts: execution.unit_tests.counts ?? null
      },
      violations: [...execution.violations],
      issues: [...execution.issues]
    };

    if (kind === "browser") {
      // Igual que finalize-code.mjs: el navegador solo si las unitarias
      // pasaron. La ejecucion cuenta igual contra el limite de --browser.
      const browser = execution.passed
        ? runBrowser({
            root,
            taskDir,
            attempt,
            snapshot: before,
            qaPolicy,
            uiPolicy,
            profile,
            artifactsDir: path.join(
              taskDir,
              "browser",
              `${String(attempt).padStart(3, "0")}-dev-${used + 1}`
            ),
            baseCommit: task.base_commit
          })
        : {
            executed: false,
            passed: false,
            reason: "Las pruebas unitarias no pasaron: no se ejecuto la suite de navegador.",
            issues: [],
            violations: []
          };

      tests.browser = summarizeBrowser(browser);
      tests.violations.push(...browser.violations);
      tests.issues.push(...browser.issues);
      tests.passed = tests.passed && browser.passed;
    }

    const after = createSnapshot(root);

    if (after.fingerprint !== before.fingerprint) {
      tests.passed = false;
      tests.violations.push(
        "Las pruebas modificaron archivos del proyecto."
      );
    }
  } catch (error) {
    tests = {
      executed: false,
      passed: false,
      violations: [errorMessage(error)],
      issues: []
    };
  }

  const passed = validationViolations.length === 0 && tests.passed;

  log.runs.push({
    attempt,
    kind,
    run: used + 1,
    executed_at: new Date().toISOString(),
    fingerprint,
    passed
  });

  writeJson(runsFile, log, { exclusive: false });

  printResult({
    success: true,
    task_id: taskId,
    attempt,
    run: used + 1,
    runs_remaining: maxRuns - used - 1,
    passed,
    validation: {
      passed: validationViolations.length === 0,
      violations: validationViolations
    },
    tests,
    note: kind === "browser"
      ? "Resultado informativo. finalize-code.mjs repite la validacion, " +
        "las pruebas y la suite de navegador."
      : "Resultado informativo. finalize-code.mjs repite la validacion y " +
        "las pruebas. La suite de navegador no se ejecuto: usar --browser."
  });

  if (!passed) {
    process.exitCode = 1;
  }
} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
