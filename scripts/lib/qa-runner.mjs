// @ts-check
// Runner determinista de chequeos y pruebas (F4: generico por perfil).
//
// Ejecuta lo que declara el perfil efectivo de la tarea (lib/profile.mjs):
// chequeos por archivo, chequeos unicos y el comando de pruebas, siempre
// con el interprete del perfil, argumentos en arreglo, sin shell y con un
// entorno minimo. Todo lo que escriben los procesos (informes JUnit, HOME,
// TMPDIR) queda en un directorio temporal fuera del repositorio.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { globBase, globMatcher } from "./glob.mjs";
import { parseJunit } from "./junit.mjs";
import {
  environmentProblems,
  interpreterPath,
  profileEnv
} from "./profile.mjs";

const DETAIL_LIMIT = 4000;

/**
 * Tipos de fallo del runner. Los reintentables (segun
 * policies/remediation.json) pueden corregirse modificando el codigo o
 * las pruebas; environment_error nunca: CODE no puede arreglar el entorno.
 */
export const ISSUE_KINDS = [
  "syntax_error",
  "test_failed",
  "test_cancelled",
  "test_skipped",
  "test_todo",
  "insufficient_tests",
  "missing_tests",
  "empty_test_file",
  "collection_error",
  "missing_migration",
  "check_failed",
  "environment_error",
  "timeout",
  "unparseable_output",
  // Suite de navegador (F5, lib/browser-runner.mjs).
  "e2e_failed",
  "a11y_violation",
  "responsive_overflow",
  "missing_e2e_tests",
  "unaudited_e2e_test"
];

/** Directorios que la busqueda de pruebas nunca recorre. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", "venv", "__pycache__"]);

/** @param {string} text */
function truncate(text, limit = DETAIL_LIMIT) {
  return text.length > limit
    ? text.slice(0, limit) + "\n[...recortado]"
    : text;
}

/**
 * @param {string[]} args
 * @param {Record<string, string | string[]>} values
 * @returns {string[]}
 */
export function expandArgs(args, values) {
  return args.flatMap(arg => {
    const whole = arg.match(/^\{([a-z_]+)\}$/);

    if (whole && Array.isArray(values[whole[1]])) {
      return values[whole[1]];
    }

    return [
      arg.replace(/\{([a-z_]+)\}/g, (_, name) => String(values[name]))
    ];
  });
}

/**
 * @param {object} options
 * @param {string} options.executable
 * @param {string} options.label Nombre a registrar del interprete.
 * @param {string[]} options.args
 * @param {string} options.root
 * @param {Record<string, string>} options.env
 * @param {number} options.maxBuffer
 * @param {number} options.timeout
 */
export function execute({ executable, label, args, root, env, maxBuffer, timeout }) {
  const started = Date.now();

  const result = spawnSync(executable, args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    timeout,
    killSignal: "SIGKILL",
    maxBuffer,
    env
  });

  return {
    executable: label,
    args,
    exit_code: result.status,
    signal: result.signal,
    duration_ms: Date.now() - started,
    timed_out: /** @type {any} */ (result.error)?.code === "ETIMEDOUT",
    missing: /** @type {any} */ (result.error)?.code === "ENOENT",
    error: result.error?.message ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    passed:
      result.status === 0 &&
      !result.error &&
      !result.signal
  };
}

/**
 * Archivos de pruebas segun los patrones de descubrimiento del perfil.
 * Un symlink que coincide con un patron es un error; los directorios
 * enlazados no se recorren.
 *
 * @param {string} root
 * @param {string[]} patterns
 * @param {string[]} [exclude] Patrones que se descartan.
 * @returns {string[]}
 */
export function findTestFiles(root, patterns, exclude = []) {
  const included = globMatcher(patterns);
  const excluded = globMatcher(exclude);
  const matches = (/** @type {string} */ file) =>
    included(file) && !excluded(file);
  const bases = [...new Set(patterns.map(globBase))];
  const found = new Set();

  /** @param {string} directory */
  function walk(directory) {
    const absolute = path.join(root, directory);

    if (!fs.existsSync(absolute)) {
      return;
    }

    const stat = fs.lstatSync(absolute);

    if (stat.isSymbolicLink()) {
      throw new Error(`Enlace simbolico en las pruebas: ${directory}`);
    }

    if (!stat.isDirectory()) {
      throw new Error(`Directorio de pruebas invalido: ${directory}`);
    }

    for (const item of fs.readdirSync(absolute, { withFileTypes: true })) {
      const relative = directory ? `${directory}/${item.name}` : item.name;

      if (item.isSymbolicLink()) {
        if (matches(relative)) {
          throw new Error(`Enlace simbolico en las pruebas: ${relative}`);
        }
        continue;
      }

      if (item.isDirectory()) {
        if (!item.name.startsWith(".") && !SKIPPED_DIRECTORIES.has(item.name)) {
          walk(relative);
        }
      } else if (item.isFile() && matches(relative)) {
        found.add(relative);
      }
    }
  }

  for (const base of bases) {
    walk(base);
  }

  return [...found].sort();
}

// ---- Interpretacion de resultados ---------------------------------

/** @param {string} output */
function parseTapCounts(output) {
  /** @type {Record<string, number>} */
  const result = {};

  for (const name of ["tests", "pass", "fail", "cancelled", "skipped", "todo"]) {
    const matches = [
      ...output.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, "gm"))
    ];

    if (matches.length !== 1) {
      return null;
    }

    result[name] = Number(matches[0][1]);
  }

  return /** @type {any} */ (result);
}

// Bloques "not ok" de la salida TAP, con su detalle YAML, para
// entregarlos a CODE como evidencia del fallo.
/** @param {string} output */
function extractTapFailures(output) {
  const lines = output.split(/\r?\n/);
  const blocks = [];

  for (let index = 0; index < lines.length; index++) {
    if (!/^\s*not ok \d+/.test(lines[index])) {
      continue;
    }

    const block = [lines[index]];

    for (let next = index + 1; next < lines.length; next++) {
      const line = lines[next];

      if (/^\s*(ok|not ok) \d+/.test(line) || /^# /.test(line)) {
        break;
      }

      block.push(line);
    }

    blocks.push(truncate(block.join("\n")));
  }

  return blocks;
}

/**
 * @param {string} output
 * @param {string} directive
 */
function extractTapDirectives(output, directive) {
  return output
    .split(/\r?\n/)
    .filter(line =>
      /^\s*ok \d+/.test(line) &&
      new RegExp(`# ${directive}\\b`, "i").test(line)
    )
    .map(line => line.trim());
}

/**
 * Node informa un archivo de pruebas sin pruebas como una prueba de
 * nivel superior exitosa con el nombre del archivo. No cuenta.
 *
 * @param {string} output
 * @param {string[]} testFiles
 */
function extractEmptyTapFiles(output, testFiles) {
  const files = new Set(testFiles);

  return output
    .split(/\r?\n/)
    .map(line => line.match(/^ok \d+ - (.+?)\s*$/)?.[1])
    .filter(name => name !== undefined && files.has(name));
}

/**
 * Resultado normalizado de la ejecucion de pruebas.
 *
 * @param {string} format
 * @param {any} execution
 * @param {string} reportFile
 * @param {string[]} testFiles
 */
function interpret(format, execution, reportFile, testFiles) {
  if (format === "junit") {
    const xml = fs.existsSync(reportFile)
      ? fs.readFileSync(reportFile, "utf8")
      : null;
    const parsed = xml === null ? null : parseJunit(xml);

    if (!parsed) {
      return null;
    }

    return {
      counts: parsed.counts,
      failures: parsed.failures,
      skipped: parsed.skipped,
      todo: [],
      empty_files: []
    };
  }

  const counts = parseTapCounts(execution.stdout);

  if (!counts) {
    return null;
  }

  const emptyFiles = extractEmptyTapFiles(execution.stdout, testFiles);

  return {
    counts: {
      ...counts,
      tests: counts.tests - emptyFiles.length,
      pass: counts.pass - emptyFiles.length
    },
    failures: extractTapFailures(execution.stdout).map(detail => ({
      kind: "test_failed",
      detail
    })),
    skipped: extractTapDirectives(execution.stdout, "SKIP"),
    todo: extractTapDirectives(execution.stdout, "TODO"),
    empty_files: emptyFiles
  };
}

// ---- Politica -------------------------------------------------------

/**
 * Valida policies/qa.json (version 2: los datos del stack viven en el
 * perfil; la politica fija los umbrales).
 *
 * @param {any} policy
 * @returns {boolean}
 */
export function isValidQaPolicy(policy) {
  return (
    policy?.schema_version === 2 &&
    policy.required === true &&
    policy.require_tests_for_source_changes === true &&
    policy.minimum_passed_tests === 1 &&
    policy.allow_failed_tests === false &&
    policy.allow_skipped_tests === false &&
    policy.allow_todo_tests === false &&
    Array.isArray(policy.blocking_severities) &&
    policy.blocking_severities.length > 0 &&
    policy.blocking_severities.every((/** @type {string} */ severity) =>
      ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].includes(severity)
    ) &&
    policy.blocking_severities.includes("CRITICAL") &&
    policy.allow_code_modifications === false &&
    policy.allow_dependency_installation === false &&
    policy.require_integrity === true &&
    policy.require_agent_review === true &&
    policy.timeout_ms === 60000 &&
    Number.isInteger(policy.max_timeout_ms) &&
    policy.max_timeout_ms >= policy.timeout_ms &&
    policy.max_output_bytes === 1048576 &&
    // Suite de navegador (F5): interruptor global y presupuesto.
    typeof policy.browser?.allowed === "boolean" &&
    Number.isInteger(policy.browser.timeout_ms) &&
    policy.browser.timeout_ms > 0 &&
    policy.browser.timeout_ms <= policy.max_timeout_ms &&
    Number.isInteger(policy.browser.workers) &&
    policy.browser.workers >= 1 &&
    policy.browser.workers <= 8 &&
    Number.isInteger(policy.browser.max_output_bytes) &&
    policy.browser.max_output_bytes > 0
  );
}

// ---- Ejecucion -----------------------------------------------------

/**
 * Ejecuta los chequeos y las pruebas del perfil sobre el snapshot.
 *
 * @param {string} root
 * @param {{ files: { file: string }[] }} snapshot
 * @param {any} policy Contenido de policies/qa.json.
 * @param {any} profile Perfil efectivo (lib/profile.mjs).
 */
export function runQA(root, snapshot, policy, profile) {
  const started = Date.now();
  const timeoutMs = Math.min(
    profile.timeout_ms ?? policy.timeout_ms,
    policy.max_timeout_ms
  );

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-qa-"));

  try {
    return runInTemp();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  function runInTemp() {
    const remainingTime = () =>
      Math.max(0, timeoutMs - (Date.now() - started));

    const env = profileEnv(profile, tempDir);
    const executable = interpreterPath(root, profile.interpreter);
    const label = profile.interpreter === "{node}"
      ? "node"
      : profile.interpreter;
    const reportFile = path.join(tempDir, "report.xml");

    /** @type {string[]} */
    const violations = [];
    /** @type {any[]} */
    const issues = [];

    const run = (/** @type {string[]} */ args) => execute({
      executable,
      label,
      args,
      root,
      env,
      maxBuffer: policy.max_output_bytes,
      timeout: remainingTime()
    });

    function timeout() {
      violations.push("Tiempo global de QA agotado.");
      issues.push({ kind: "timeout", detail: "Tiempo global de QA agotado." });
    }

    /** @param {string} detail */
    function environmentError(detail) {
      violations.push(`Entorno incompleto: ${detail}`);
      issues.push({ kind: "environment_error", detail });
    }

    const changed = snapshot.files.map(item => item.file);

    const result = {
      profile: profile.name,
      started_at: new Date(started).toISOString(),
      duration_ms: 0,
      syntax: {
        files: /** @type {string[]} */ ([]),
        results: /** @type {any[]} */ ([]),
        passed: false
      },
      checks: /** @type {any[]} */ ([]),
      skipped_checks: profile.skip_checks,
      unit_tests: /** @type {any} */ ({
        required: false,
        executed: false,
        files: [],
        passed: false
      }),
      violations,
      issues,
      passed: false
    };

    function finish() {
      result.duration_ms = Date.now() - started;
      result.passed = violations.length === 0;
      return result;
    }

    // 1. Entorno: interprete y dependencias declaradas.
    for (const problem of environmentProblems(root, profile, tempDir)) {
      environmentError(problem);
    }

    if (issues.length > 0) {
      violations.push("Chequeos y pruebas no ejecutados por el entorno.");
      return finish();
    }

    // 2. Chequeos por archivo (sintaxis).
    const perFile = profile.checks.filter(
      (/** @type {any} */ item) =>
        item.kind === "per_file" && !profile.skip_checks.includes(item.name)
    );

    for (const check of perFile) {
      const files = changed.filter(file =>
        check.extensions.includes(path.extname(file).toLowerCase())
      );

      result.syntax.files.push(...files);

      for (const file of files) {
        if (remainingTime() === 0) {
          timeout();
          break;
        }

        const execution = run(expandArgs(check.args, { file }));
        result.syntax.results.push({ check: check.name, file, ...execution });

        if (execution.missing) {
          environmentError(`No se pudo ejecutar ${label}.`);
        } else if (execution.timed_out) {
          issues.push({ kind: "timeout", file, detail: `${check.name} ${file}` });
          violations.push(`Tiempo agotado: ${check.name} ${file}`);
        } else if (!execution.passed) {
          violations.push(`Error de sintaxis: ${file}`);
          issues.push({
            kind: check.issue,
            file,
            detail: truncate(execution.stderr || execution.stdout)
          });
        }
      }
    }

    result.syntax.passed =
      result.syntax.results.length === result.syntax.files.length &&
      result.syntax.results.every(item => item.passed);

    if (!result.syntax.passed) {
      if (!issues.some(issue => issue.kind === "timeout")) {
        violations.push("Pruebas no ejecutadas por errores de sintaxis.");
      }
      return finish();
    }

    // 3. Chequeos unicos (por ejemplo, migraciones de Django).
    for (const check of profile.checks) {
      if (check.kind !== "once" || profile.skip_checks.includes(check.name)) {
        continue;
      }

      if (remainingTime() === 0) {
        timeout();
        return finish();
      }

      const execution = run(check.args);
      result.checks.push({ check: check.name, ...execution });

      if (execution.missing) {
        environmentError(`No se pudo ejecutar ${label}.`);
      } else if (execution.timed_out) {
        timeout();
        return finish();
      } else if (!execution.passed) {
        const rule = (check.match ?? []).find(
          (/** @type {any} */ item) => execution.stdout.includes(item.stdout)
        );

        violations.push(`Fallo el chequeo ${check.name}.`);
        issues.push({
          kind: rule?.issue ?? check.issue,
          check: check.name,
          detail: truncate(
            [execution.stdout, execution.stderr].filter(Boolean).join("\n")
          )
        });
      }
    }

    // 4. Pruebas.
    const sourceChanged = changed.some(file =>
      profile.tests.source_extensions.includes(path.extname(file).toLowerCase())
    );
    const testsRequired =
      sourceChanged && policy.require_tests_for_source_changes;
    const testFiles = findTestFiles(
      root,
      profile.tests.discovery,
      profile.tests.discovery_exclude ?? []
    );

    result.unit_tests = {
      required: testsRequired,
      executed: false,
      files: testFiles,
      passed: false
    };

    if (testFiles.length === 0) {
      if (testsRequired) {
        violations.push("No existen archivos de pruebas unitarias.");
        issues.push({
          kind: "missing_tests",
          detail:
            `No existen archivos de pruebas (${profile.tests.discovery.join(", ")}).`
        });
      } else {
        result.unit_tests.passed = true;
        result.unit_tests.reason = "No requeridas para este perfil.";
      }

      return finish();
    }

    if (remainingTime() === 0) {
      timeout();
      return finish();
    }

    const command = profile.test_command;
    const execution = run(expandArgs(command.args, {
      report: reportFile,
      test_files: testFiles.map(file => `./${file}`)
    }));

    result.unit_tests = {
      required: testsRequired,
      executed: true,
      files: testFiles,
      execution,
      counts: null,
      passed: false
    };

    if (execution.missing) {
      environmentError(`No se pudo ejecutar ${label}.`);
      return finish();
    }

    if (execution.timed_out) {
      violations.push("El runner de pruebas finalizo con error.");
      timeout();
      return finish();
    }

    if (command.no_tests_exit_codes.includes(execution.exit_code)) {
      violations.push("Los archivos de pruebas no contienen pruebas.");
      issues.push({
        kind: "missing_tests",
        detail: truncate(execution.stdout || execution.stderr)
      });
      return finish();
    }

    if (!execution.passed) {
      violations.push("El runner de pruebas finalizo con error.");
    }

    const parsed = interpret(command.format, execution, reportFile, testFiles);

    if (!parsed) {
      violations.push(
        command.format === "junit"
          ? "No fue posible interpretar los resultados JUnit."
          : "No fue posible interpretar los resultados TAP."
      );
      issues.push({
        kind: "unparseable_output",
        detail: truncate(execution.stderr || execution.stdout)
      });
      return finish();
    }

    const counts = parsed.counts;
    result.unit_tests.counts = counts;

    if (counts.fail > 0) {
      violations.push("Existen pruebas fallidas.");

      const failures = parsed.failures.length > 0
        ? parsed.failures
        : [{ kind: "test_failed", detail: truncate(execution.stdout) }];

      issues.push(...failures);
    }

    if (counts.cancelled > 0) {
      violations.push("Existen pruebas canceladas.");
      issues.push({
        kind: "test_cancelled",
        detail: `Pruebas canceladas: ${counts.cancelled}.`
      });
    }

    if (counts.skipped > 0) {
      violations.push("Existen pruebas omitidas.");
      issues.push({
        kind: "test_skipped",
        detail: parsed.skipped.join("\n") || `Pruebas omitidas: ${counts.skipped}.`
      });
    }

    if (counts.todo > 0) {
      violations.push("Existen pruebas TODO.");
      issues.push({
        kind: "test_todo",
        detail: parsed.todo.join("\n") || `Pruebas TODO: ${counts.todo}.`
      });
    }

    if (parsed.empty_files.length > 0) {
      violations.push("Existen archivos de pruebas sin pruebas.");

      for (const file of parsed.empty_files) {
        issues.push({
          kind: "empty_test_file",
          file,
          detail: `El archivo ${file} no contiene pruebas.`
        });
      }
    }

    if (counts.pass < policy.minimum_passed_tests) {
      violations.push("Cantidad insuficiente de pruebas exitosas.");
      issues.push({
        kind: "insufficient_tests",
        detail:
          `Pruebas exitosas: ${counts.pass}. ` +
          `Minimo: ${policy.minimum_passed_tests}.`
      });
    }

    if (!execution.passed && counts.fail === 0 && counts.cancelled === 0) {
      issues.push({
        kind: "unparseable_output",
        detail: truncate(execution.stderr || execution.stdout)
      });
    }

    result.unit_tests.passed =
      execution.passed &&
      counts.pass >= policy.minimum_passed_tests &&
      counts.fail === 0 &&
      counts.cancelled === 0 &&
      counts.skipped === 0 &&
      counts.todo === 0 &&
      parsed.empty_files.length === 0;

    return finish();
  }
}
