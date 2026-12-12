// @ts-check
// Suite de navegador (F5): pruebas end-to-end con Playwright, medidas por
// el fixture de la factory (runtime/).
//
// CODE escribe las pruebas; el fixture, igual en todas, mide el desborde
// horizontal en cada viewport, ejecuta axe-core en los de axe_viewports y
// toma capturas al terminar cada prueba que usa la pagina. La suite corre
// en paralelo (browser.workers de policies/qa.json) y se detiene de forma
// ordenada antes del corte forzado, para informar lo que llego a
// ejecutarse. Este modulo ejecuta la suite una vez por
// intento, desde finalize-code.mjs, y deja todo en
// .factory/tasks/<id>/browser/<intento>/ (ignorado por Git: no altera el
// fingerprint). UI/UX y QA consumen el resultado registrado en code.json.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseJunit } from "./junit.mjs";
import { AXE_IMPACTS, interfaceFiles } from "./interface.mjs";
import { execute, expandArgs, findTestFiles } from "./qa-runner.mjs";
import { MISSING_MARKER, RUN_TREE, TIMEOUT_MARKER } from "./run-tree.mjs";
import {
  RUNTIME_DIR,
  browserEnvironmentProblems,
  interpreterPath,
  profileEnv
} from "./profile.mjs";

const DETAIL_LIMIT = 4000;

/** Texto que una prueba no puede mencionar: es el destino de los registros. */
const ARTIFACTS_VARIABLE = "SF_BROWSER_ARTIFACTS";

/** Margen del proceso intermedio sobre el tiempo de la suite. */
const RUN_TREE_GRACE_MS = 30000;

/**
 * Margen entre el corte ordenado de la suite (--global-timeout de
 * Playwright, SF_BROWSER_DEADLINE del plugin de pytest) y el corte forzado
 * de run-tree.mjs: alcanza para terminar la prueba en curso, cerrar el
 * servidor y escribir el JUnit con lo que llego a ejecutarse.
 */
const GRACEFUL_STOP_MS = 30000;

/** Mensaje de Playwright al agotarse --global-timeout. */
const GLOBAL_TIMEOUT_OUTPUT = /Timed out waiting [\d.]+m?s for the (?:entire )?test (?:suite|run)/i;

/** Pruebas a listar por nombre en el detalle de un corte. */
const LISTED_TESTS = 20;

/**
 * Tiempo del corte ordenado de la suite.
 *
 * @param {number} timeoutMs Tiempo total de la politica.
 */
export function globalTimeoutMs(timeoutMs) {
  return timeoutMs - Math.min(GRACEFUL_STOP_MS, Math.floor(timeoutMs / 5));
}

/**
 * @param {string[]} names
 * @returns {string}
 */
function listTests(names) {
  if (names.length === 0) {
    return "(ninguna)";
  }

  const shown = names.slice(0, LISTED_TESTS).map(name => `  - ${name}`);
  const rest = names.length - shown.length;

  return [
    ...shown,
    ...(rest > 0 ? [`  - ... y ${rest} mas`] : [])
  ].join("\n");
}

/**
 * Errores de la suite que no son del codigo sino del entorno: el servidor
 * de playwright.config no arranco o su puerto esta ocupado.
 */
const ENVIRONMENT_OUTPUT = [
  /config\.webServer/i,
  /is already used/i,
  /EADDRINUSE/,
  /Address already in use/i
];

/** @param {string} text */
function truncate(text) {
  return text.length > DETAIL_LIMIT
    ? text.slice(0, DETAIL_LIMIT) + "\n[...recortado]"
    : text;
}

/**
 * Directorio de artefactos de un intento.
 *
 * @param {string} taskDir
 * @param {number} attempt
 */
export function browserArtifactsDir(taskDir, attempt) {
  return path.join(taskDir, "browser", String(attempt).padStart(3, "0"));
}

/**
 * Indica si un archivo existia en el commit base: una prueba existente no
 * es de la tarea y CODE no la puede modificar para que pase.
 *
 * @param {string} root
 * @param {string | null} baseCommit
 * @param {string} file
 * @returns {boolean | null} null si no se pudo determinar.
 */
function existedAtBase(root, baseCommit, file) {
  if (typeof baseCommit !== "string" || !/^[0-9a-f]{40,64}$/.test(baseCommit)) {
    return null;
  }

  const result = spawnSync(
    "git",
    ["cat-file", "-e", `${baseCommit}:${file}`],
    { cwd: root, encoding: "utf8", shell: false }
  );

  return result.error ? null : result.status === 0;
}

/**
 * Completa un fallo e2e con lo que CODE necesita para ubicarlo: la ruta
 * del spec (Playwright la informa relativa a su testDir), si la prueba ya
 * existia antes de la tarea y la ruta absoluta del contexto del error.
 *
 * @param {any} failure Fallo de parseJunit.
 * @param {object} context
 * @param {string} context.root
 * @param {string[]} context.testFiles Specs descubiertos, relativos a root.
 * @param {string | null} context.baseCommit
 */
function describeE2eFailure(failure, { root, testFiles, baseCommit }) {
  const detail = String(failure.detail ?? "");
  const first = detail.split(/\r?\n/)[0];
  const separator = first.indexOf("::");
  const spec = (separator === -1 ? first : first.slice(0, separator))
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");

  const file = spec === ""
    ? undefined
    : testFiles.find(item => item === spec || item.endsWith(`/${spec}`));

  /** @type {Record<string, unknown>} */
  const extra = {};

  if (file) {
    extra.file = file;
    extra.spec_path = path.join(root, file);
    extra.existing_test = existedAtBase(root, baseCommit, file);
  }

  // Playwright escribe la ruta relativa al directorio desde el que
  // resuelve el spec; se prueba contra el spec y contra la raiz.
  const context = detail.match(/Error Context:\s*(\S+)/);

  if (context) {
    const candidates = [
      ...(file ? [path.resolve(root, path.dirname(file), context[1])] : []),
      path.resolve(root, context[1])
    ];
    const found = candidates.find(item => fs.existsSync(item));

    if (found) {
      extra.error_context = found;
    }
  }

  return { ...failure, ...extra, kind: "e2e_failed" };
}

/**
 * Lee y valida los registros que escribio el fixture.
 *
 * @param {string} artifactsDir
 * @param {number[]} viewports
 * @param {number[]} axeViewports Viewports donde el registro tiene que
 *   incluir axe-core; en el resto, axe es false y no hay violaciones.
 * @returns {{ records: any[], problems: string[] }}
 */
function readRecords(artifactsDir, viewports, axeViewports) {
  const directory = path.join(artifactsDir, "axe");
  const records = [];
  const problems = [];

  if (!fs.existsSync(directory)) {
    return { records, problems };
  }

  for (const name of fs.readdirSync(directory).sort()) {
    const file = path.join(directory, name);

    if (!name.endsWith(".json") || !fs.lstatSync(file).isFile()) {
      problems.push(`Registro inesperado: ${name}.`);
      continue;
    }

    let record;

    try {
      record = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      problems.push(`Registro ilegible: ${name}.`);
      continue;
    }

    const screenshot = typeof record?.screenshot === "string"
      ? path.resolve(artifactsDir, record.screenshot)
      : null;

    const valid =
      record?.schema_version === 1 &&
      typeof record.test === "string" && record.test !== "" &&
      typeof record.file === "string" &&
      viewports.includes(record.viewport) &&
      typeof record.url === "string" &&
      typeof record.overflow === "boolean" &&
      (record.javascript === undefined || typeof record.javascript === "boolean") &&
      (record.axe === undefined || typeof record.axe === "boolean") &&
      (record.axe_skipped === undefined || (
        record.axe_skipped === "javascript_disabled" &&
        record.axe === false &&
        record.javascript === false
      )) &&
      // Sin axe solo fuera de axe_viewports, o en una pagina sin
      // JavaScript cuya copia no se pudo servir (URL que no es http).
      (record.axe !== false || (
        (!axeViewports.includes(record.viewport) || record.axe_skipped !== undefined) &&
        Array.isArray(record.violations) &&
        record.violations.length === 0
      )) &&
      Array.isArray(record.violations) &&
      record.violations.every((/** @type {any} */ item) =>
        typeof item?.id === "string" &&
        (item.impact === null || AXE_IMPACTS.includes(item.impact)) &&
        typeof item.help === "string" &&
        Array.isArray(item.nodes) &&
        item.nodes.every((/** @type {unknown} */ node) => typeof node === "string")) &&
      (record.screenshot === null || (
        screenshot !== null &&
        screenshot.startsWith(artifactsDir + path.sep) &&
        fs.existsSync(screenshot)
      ));

    if (!valid) {
      problems.push(`Registro invalido: ${name}.`);
      continue;
    }

    records.push({ ...record, axe: record.axe !== false, screenshot });
  }

  return { records, problems };
}

/**
 * Ejecuta la suite de navegador del perfil.
 *
 * @param {object} options
 * @param {string} options.root
 * @param {string} options.taskDir
 * @param {number} options.attempt
 * @param {{ files: { file: string }[] }} options.snapshot
 * @param {any} options.qaPolicy Contenido de policies/qa.json.
 * @param {any} options.uiPolicy Contenido de policies/ui-ux.json.
 * @param {any} options.profile Perfil efectivo de la tarea.
 * @param {string} [options.artifactsDir] Destino de los artefactos. Por
 *   defecto, el del intento (browserArtifactsDir). run-tests.mjs usa otro
 *   para no pisar los de finalize-code.mjs.
 * @param {string | null} [options.baseCommit] Commit base de la tarea,
 *   para indicar si un spec fallido ya existia.
 */
export function runBrowser({
  root,
  taskDir,
  attempt,
  snapshot,
  qaPolicy,
  uiPolicy,
  profile,
  artifactsDir: customArtifactsDir,
  baseCommit = null
}) {
  const browser = profile.browser;

  if (!browser) {
    return {
      enabled: false,
      executed: false,
      passed: true,
      reason: "Navegador no habilitado en factory.config.json.",
      issues: [],
      violations: []
    };
  }

  if (qaPolicy.browser.allowed !== true) {
    return {
      enabled: false,
      executed: false,
      passed: true,
      reason: "Navegador deshabilitado por policies/qa.json.",
      issues: [],
      violations: []
    };
  }

  const started = Date.now();
  const artifactsDir = customArtifactsDir ?? browserArtifactsDir(taskDir, attempt);
  const reportFile = path.join(artifactsDir, "junit.xml");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-browser-"));

  fs.rmSync(artifactsDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(artifactsDir, "axe"), { recursive: true });
  fs.mkdirSync(path.join(artifactsDir, "screenshots"));

  /** @type {string[]} */
  const violations = [];
  /** @type {any[]} */
  const issues = [];

  const result = {
    enabled: true,
    executed: false,
    passed: false,
    started_at: new Date(started).toISOString(),
    duration_ms: 0,
    artifacts_dir: artifactsDir,
    viewports: uiPolicy.viewports,
    axe_viewports: uiPolicy.axe_viewports,
    workers: qaPolicy.browser.workers,
    global_timeout_ms: globalTimeoutMs(qaPolicy.browser.timeout_ms),
    files: /** @type {string[]} */ ([]),
    interface_files: /** @type {string[]} */ ([]),
    screenshot_files: /** @type {string[]} */ ([]),
    execution: /** @type {any} */ (null),
    counts: /** @type {any} */ (null),
    records: 0,
    blocking_violations: /** @type {any[]} */ ([]),
    nonblocking_violations: /** @type {any[]} */ ([]),
    overflow: /** @type {any[]} */ ([]),
    screenshots: /** @type {string[]} */ ([]),
    screenshot_details: /** @type {any[]} */ ([]),
    axe_skipped: /** @type {any[]} */ ([]),
    violations,
    issues
  };

  function finish() {
    result.duration_ms = Date.now() - started;
    result.passed = violations.length === 0;
    return result;
  }

  try {
    // 1. Entorno.
    for (const problem of browserEnvironmentProblems(root, profile, tempDir)) {
      violations.push(`Entorno incompleto: ${problem}`);
      issues.push({ kind: "environment_error", detail: problem });
    }

    if (issues.length > 0) {
      return finish();
    }

    // 2. Pruebas end-to-end y cobertura de la interfaz.
    const changed = snapshot.files.map(item => item.file);
    const testFiles = findTestFiles(root, browser.discovery);

    result.files = testFiles;
    result.interface_files = interfaceFiles(changed, uiPolicy);
    // Las capturas para UI/UX salen de los specs que creo o modifico la
    // tarea: muestran la funcionalidad, no una prueba cualquiera.
    result.screenshot_files = testFiles.filter(file => changed.includes(file));

    if (testFiles.length === 0) {
      if (result.interface_files.length > 0 &&
          uiPolicy.require_e2e_for_interface_changes) {
        violations.push("Cambio la interfaz y no hay pruebas end-to-end.");
        issues.push({
          kind: "missing_e2e_tests",
          detail:
            `Archivos de interfaz modificados: ${result.interface_files.join(", ")}. ` +
            `Escribir pruebas en ${browser.discovery.join(", ")}.`
        });
      } else {
        result.reason = "Sin pruebas end-to-end ni cambios de interfaz.";
      }

      return finish();
    }

    for (const file of testFiles) {
      if (fs.readFileSync(path.join(root, file), "utf8").includes(ARTIFACTS_VARIABLE)) {
        violations.push(`Prueba que manipula los registros del fixture: ${file}`);
        issues.push({
          kind: "unaudited_e2e_test",
          file,
          detail: `${file} menciona ${ARTIFACTS_VARIABLE}: las pruebas no pueden escribir los registros de la factory.`
        });
      }
    }

    if (issues.length > 0) {
      return finish();
    }

    // 3. Ejecucion.
    const globalTimeout = globalTimeoutMs(qaPolicy.browser.timeout_ms);
    const values = {
      artifacts: artifactsDir,
      report: reportFile,
      runtime: RUNTIME_DIR,
      test_files: testFiles.map(file => `./${file}`),
      workers: String(qaPolicy.browser.workers),
      global_timeout_ms: String(globalTimeout)
    };

    /** @type {Record<string, string>} */
    const commandEnv = {};

    for (const [name, value] of Object.entries(browser.command.env)) {
      commandEnv[name] = expandArgs([/** @type {string} */ (value)], values)[0];
    }

    const env = {
      ...profileEnv(profile, tempDir),
      ...commandEnv,
      PLAYWRIGHT_BROWSERS_PATH: browser.browsers_path,
      SF_BROWSER_FIXTURE: path.join(RUNTIME_DIR, "playwright-fixture.mjs"),
      [ARTIFACTS_VARIABLE]: artifactsDir,
      SF_BROWSER_VIEWPORTS: uiPolicy.viewports.join(","),
      SF_BROWSER_AXE_VIEWPORTS: uiPolicy.axe_viewports.join(","),
      SF_BROWSER_SCREENSHOT_FILES: result.screenshot_files.join(","),
      // Corte ordenado para los runners sin --global-timeout (pytest).
      SF_BROWSER_DEADLINE: String(Date.now() + globalTimeout),
      SF_BROWSER_PROJECT_ROOT: root
    };

    // El proceso intermedio (run-tree.mjs) controla el tiempo y, si se
    // agota, termina tambien el servidor que lanzo Playwright.
    const raw = execute({
      executable: process.execPath,
      label: profile.interpreter === "{node}" ? "node" : profile.interpreter,
      args: [
        RUN_TREE,
        String(qaPolicy.browser.timeout_ms),
        interpreterPath(root, profile.interpreter),
        ...expandArgs(browser.command.args, values)
      ],
      root,
      env,
      maxBuffer: qaPolicy.browser.max_output_bytes,
      timeout: qaPolicy.browser.timeout_ms + RUN_TREE_GRACE_MS
    });

    const execution = {
      ...raw,
      args: raw.args.slice(3),
      timed_out:
        raw.timed_out ||
        (raw.exit_code === 124 && raw.stderr.includes(TIMEOUT_MARKER)),
      missing:
        raw.missing ||
        (raw.exit_code === 127 && raw.stderr.includes(MISSING_MARKER))
    };

    result.executed = true;
    result.execution = {
      ...execution,
      stdout: truncate(execution.stdout),
      stderr: truncate(execution.stderr)
    };

    if (execution.missing) {
      violations.push("Entorno incompleto: no se pudo ejecutar el interprete.");
      issues.push({ kind: "environment_error", detail: "No se pudo ejecutar el interprete." });
      return finish();
    }

    if (execution.timed_out) {
      violations.push("Tiempo de la suite de navegador agotado.");
      issues.push({
        kind: "timeout",
        detail:
          `Tiempo de la suite de navegador agotado (${qaPolicy.browser.timeout_ms / 1000} s) ` +
          "sin que el runner informara resultados: alguna prueba o el servidor no termino."
      });
      return finish();
    }

    const parsed = fs.existsSync(reportFile)
      ? parseJunit(fs.readFileSync(reportFile, "utf8"))
      : null;

    // Sin pruebas ejecutadas por un problema del servidor: no es del codigo.
    const output = `${execution.stdout}\n${execution.stderr}`;

    // Corte ordenado: el runner se detuvo al agotarse el tiempo y escribio
    // el JUnit con lo que llego a ejecutarse (las pruebas interrumpidas o
    // sin ejecutar quedan como omitidas).
    const deadlineReached =
      parsed !== null &&
      !(execution.passed && parsed.counts.skipped === 0) &&
      (GLOBAL_TIMEOUT_OUTPUT.test(output) || execution.duration_ms >= globalTimeout);

    if (deadlineReached) {
      result.counts = parsed.counts;

      for (const failure of parsed.failures) {
        issues.push(describeE2eFailure(failure, { root, testFiles, baseCommit }));
      }

      const names = (/** @type {string} */ status) =>
        parsed.cases.filter(item => item.status === status).map(item => item.name);
      const notRun = names("skipped");

      result.not_run = notRun;
      violations.push("Tiempo de la suite de navegador agotado.");
      issues.push({
        kind: "timeout",
        detail: [
          `La suite de navegador se detuvo al agotar su tiempo (${globalTimeout / 1000} s, ` +
          `${qaPolicy.browser.workers} workers): ${parsed.counts.pass} pasaron, ` +
          `${parsed.counts.fail} fallaron y ${notRun.length} no llegaron a ejecutarse o se interrumpieron.`,
          "Pasaron:",
          listTests(names("passed")),
          "Fallaron (ver los fallos e2e):",
          listTests(names("failed")),
          "Sin ejecutar o interrumpidas:",
          notRun.length > 0
            ? listTests(notRun)
            : "  (el runner no lista las que no empezaron: faltan las que no figuran arriba)",
          "Si una prueba nueva figura entre las interrumpidas, revisar que no quede esperando " +
          "algo que nunca ocurre. No agrupar escenarios para ahorrar tiempo: el limite es de la politica."
        ].join("\n")
      });

      return finish();
    }

    if (
      !execution.passed &&
      (parsed === null || parsed.counts.tests === 0) &&
      ENVIRONMENT_OUTPUT.some(pattern => pattern.test(output))
    ) {
      const detail =
        "El servidor de la suite de navegador no arranco (playwright.config, " +
        "webServer) o su puerto esta ocupado.";
      violations.push(`Entorno incompleto: ${detail}`);
      issues.push({ kind: "environment_error", detail: `${detail}\n${truncate(output)}` });
      return finish();
    }

    if (!parsed) {
      violations.push("No fue posible interpretar los resultados end-to-end.");
      issues.push({
        kind: "unparseable_output",
        detail: truncate(execution.stderr || execution.stdout)
      });
      return finish();
    }

    result.counts = parsed.counts;

    for (const failure of parsed.failures) {
      issues.push(describeE2eFailure(failure, { root, testFiles, baseCommit }));
    }

    if (parsed.counts.fail > 0) {
      violations.push("Existen pruebas end-to-end fallidas.");
    }

    if (parsed.counts.skipped > 0) {
      violations.push("Existen pruebas end-to-end omitidas.");
      issues.push({
        kind: "test_skipped",
        detail: `e2e: ${parsed.skipped.join("\n") || parsed.counts.skipped}`
      });
    }

    if (parsed.counts.tests === 0) {
      violations.push("Los archivos end-to-end no contienen pruebas.");
      issues.push({
        kind: "missing_e2e_tests",
        detail: `Sin pruebas en ${testFiles.join(", ")}.`
      });
    }

    if (!execution.passed && parsed.counts.fail === 0) {
      violations.push("El runner end-to-end finalizo con error.");
      issues.push({
        kind: "unparseable_output",
        detail: truncate(execution.stderr || execution.stdout)
      });
    }

    // 4. Registros del fixture.
    const { records, problems } = readRecords(
      artifactsDir,
      uiPolicy.viewports,
      uiPolicy.axe_viewports
    );
    result.records = records.length;

    for (const problem of problems) {
      violations.push(problem);
      issues.push({ kind: "unparseable_output", detail: problem });
    }

    // Cada prueba que paso tiene que tener sus registros en todos los
    // viewports: si no, no uso el fixture de la factory.
    const passed = parsed.cases.filter(item => item.status === "passed");

    for (const viewport of uiPolicy.viewports) {
      const audited = [...new Set(
        records.filter(item => item.viewport === viewport).map(item => item.test)
      )];

      if (audited.length < passed.length) {
        const missing = passed
          .filter(item => !audited.some(test =>
            item.name.includes(test) || test.includes(item.name)))
          .map(item => item.name);

        violations.push(`Pruebas sin auditoria en ${viewport}px.`);
        issues.push({
          kind: "unaudited_e2e_test",
          detail:
            `${viewport}px: ${passed.length} pruebas exitosas y ${audited.length} auditadas. ` +
            `Sin registros: ${missing.join(", ") || "(no identificadas)"}. ` +
            "Las pruebas deben usar el fixture de la factory (profile-summary.md)."
        });
      }
    }

    // 5. Accesibilidad y desborde.
    /** @type {Map<string, any>} */
    const blocking = new Map();

    for (const record of records) {
      if (record.axe_skipped && !result.axe_skipped.some(item =>
        item.test === record.test && item.file === record.file)) {
        result.axe_skipped.push({
          test: record.test,
          file: record.file,
          url: record.url,
          reason: record.axe_skipped
        });
      }

      for (const violation of record.violations) {
        const entry = {
          rule: violation.id,
          impact: violation.impact,
          help: violation.help,
          test: record.test,
          file: record.file,
          viewport: record.viewport,
          url: record.url,
          nodes: violation.nodes.slice(0, 5)
        };

        if (uiPolicy.axe_blocking_impacts.includes(violation.impact)) {
          const key = `${violation.id}\u0000${record.test}`;
          const grouped = blocking.get(key);

          if (grouped) {
            grouped.viewports.push(record.viewport);
          } else {
            blocking.set(key, { ...entry, viewports: [record.viewport] });
          }
        } else {
          result.nonblocking_violations.push(entry);
        }
      }

      if (record.overflow && uiPolicy.overflow_viewports.includes(record.viewport)) {
        result.overflow.push({
          test: record.test,
          file: record.file,
          viewport: record.viewport,
          url: record.url
        });
      }
    }

    result.blocking_violations = [...blocking.values()].map(item => ({
      ...item,
      viewports: [...item.viewports].sort((a, b) => a - b)
    }));

    for (const item of result.blocking_violations) {
      issues.push({
        kind: "a11y_violation",
        file: item.file,
        detail: truncate([
          `${item.rule} ${item.test}`,
          `Impacto: ${item.impact}. ${item.help}`,
          `Viewports: ${item.viewports.join(", ")}. URL: ${item.url}`,
          `Elementos: ${item.nodes.join(" | ")}`
        ].join("\n"))
      });
    }

    if (result.blocking_violations.length > 0) {
      violations.push("Existen violaciones de accesibilidad bloqueantes.");
    }

    for (const item of result.overflow) {
      issues.push({
        kind: "responsive_overflow",
        file: item.file,
        detail: `${item.test} @${item.viewport}px\nLa pagina se desborda horizontalmente. URL: ${item.url}`
      });
    }

    if (result.overflow.length > 0) {
      violations.push("La pagina se desborda horizontalmente.");
    }

    // 6. Capturas para UI/UX. Con specs de la tarea, cada prueba captura
    // sus estados distintos: se toman prueba por prueba (todos sus
    // viewports juntos, para ver cada estado en movil y escritorio) hasta
    // max_screenshots. Sin ellos, los viewports de la primera prueba.
    const ordered = records
      .filter(item => item.screenshot !== null)
      .sort((a, b) =>
        a.file.localeCompare(b.file) ||
        a.test.localeCompare(b.test) ||
        a.viewport - b.viewport);
    const first = ordered[0]?.test;
    const selected = (result.screenshot_files.length > 0
      ? ordered
      : ordered.filter(item => item.test === first)
    ).slice(0, uiPolicy.max_screenshots);

    result.screenshots = selected.map(item => item.screenshot);
    result.screenshot_details = selected.map(item => ({
      path: item.screenshot,
      test: item.test,
      file: item.file,
      viewport: item.viewport
    }));

    return finish();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
