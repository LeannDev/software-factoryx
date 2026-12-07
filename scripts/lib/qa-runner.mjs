import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function execute(args, root, policy, timeout) {
  const started = Date.now();

  const result = spawnSync(
    process.execPath,
    args,
    {
      cwd: root,
      encoding: "utf8",
      shell: false,
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: policy.max_output_bytes,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: "C",
        LC_ALL: "C",
        TZ: "UTC",
        CI: "true",
        NO_COLOR: "1"
      }
    }
  );

  return {
    executable: "node",
    args,
    exit_code: result.status,
    signal: result.signal,
    duration_ms: Date.now() - started,
    timed_out: result.error?.code === "ETIMEDOUT",
    error: result.error?.message ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    passed:
      result.status === 0 &&
      !result.error &&
      !result.signal
  };
}

function findTestFiles(root, directory) {
  const absolute = path.join(root, directory);

  if (!fs.existsSync(absolute)) {
    return [];
  }

  const stat = fs.lstatSync(absolute);

  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(
      `Directorio de pruebas invalido: ${directory}`
    );
  }

  const files = [];

  for (const item of fs.readdirSync(
    absolute,
    { withFileTypes: true }
  )) {
    const relative = path.join(directory, item.name);

    if (item.isSymbolicLink()) {
      throw new Error(
        `Enlace simbolico en tests: ${relative}`
      );
    }

    if (item.isDirectory()) {
      files.push(
        ...findTestFiles(root, relative)
      );
    } else if (
      item.isFile() &&
      /\.test\.(js|mjs|cjs)$/.test(item.name)
    ) {
      files.push(relative);
    }
  }

  return files.sort();
}

function parseTapSummary(output) {
  const result = {};

  for (const name of [
    "tests",
    "pass",
    "fail",
    "cancelled",
    "skipped",
    "todo"
  ]) {
    const matches = [
      ...output.matchAll(
        new RegExp(`^# ${name} (\\d+)\\s*$`, "gm")
      )
    ];

    if (matches.length !== 1) {
      return null;
    }

    result[name] = Number(matches[0][1]);
  }

  return result;
}

const DETAIL_LIMIT = 4000;

/**
 * Tipos de fallo del runner. Los reintentables pueden corregirse
 * modificando el codigo o las pruebas; el resto requiere revision.
 */
export const ISSUE_KINDS = [
  "syntax_error",
  "test_failed",
  "test_cancelled",
  "test_skipped",
  "test_todo",
  "insufficient_tests",
  "missing_tests",
  "timeout",
  "unparseable_output"
];

function truncate(text, limit = DETAIL_LIMIT) {
  return text.length > limit
    ? text.slice(0, limit) + "\n[...recortado]"
    : text;
}

// Extrae los bloques "not ok" de la salida TAP, con su detalle
// YAML, para entregarlos a CODE como evidencia del fallo.
function extractFailures(output) {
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

function extractDirectives(output, directive) {
  return output
    .split(/\r?\n/)
    .filter(line =>
      /^\s*ok \d+/.test(line) &&
      new RegExp(`# ${directive}\\b`, "i").test(line)
    )
    .map(line => line.trim());
}

/**
 * Valida la politica QA del perfil node-native.
 *
 * @param {any} policy
 * @returns {boolean}
 */
export function isValidQaPolicy(policy) {
  return (
    policy.schema_version === 1 &&
    policy.required === true &&
    policy.profile === "node-native" &&
    JSON.stringify(policy.syntax_extensions) ===
      JSON.stringify([".js", ".mjs", ".cjs"]) &&
    policy.require_unit_tests_for_javascript === true &&
    policy.minimum_passed_tests === 1 &&
    policy.allow_failed_tests === false &&
    policy.allow_skipped_tests === false &&
    policy.allow_todo_tests === false &&
    Array.isArray(policy.blocking_severities) &&
    policy.blocking_severities.length > 0 &&
    policy.blocking_severities.every(severity =>
      ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
        .includes(severity)
    ) &&
    policy.blocking_severities.includes("CRITICAL") &&
    policy.allow_code_modifications === false &&
    policy.allow_dependency_installation === false &&
    policy.require_integrity === true &&
    policy.require_agent_review === true &&
    policy.timeout_ms === 60000 &&
    policy.max_output_bytes === 1048576 &&
    policy.browser?.enabled === false
  );
}

export function runQA(root, snapshot, policy) {
  const started = Date.now();

  function remainingTime() {
    return Math.max(
      0,
      policy.timeout_ms - (Date.now() - started)
    );
  }

  const syntaxFiles = snapshot.files
    .map(item => item.file)
    .filter(file =>
      policy.syntax_extensions.includes(
        path.extname(file).toLowerCase()
      )
    );

  const syntaxResults = [];
  const violations = [];
  const issues = [];

  function timeout() {
    violations.push("Tiempo global de QA agotado.");
    issues.push({
      kind: "timeout",
      detail: "Tiempo global de QA agotado."
    });
  }

  for (const file of syntaxFiles) {
    if (remainingTime() === 0) {
      timeout();
      break;
    }

    const result = execute(
      ["--check", `./${file}`],
      root,
      policy,
      remainingTime()
    );

    syntaxResults.push({
      file,
      ...result
    });

    if (!result.passed) {
      violations.push(
        `Error de sintaxis: ${file}`
      );

      issues.push(
        result.timed_out
          ? { kind: "timeout", file, detail: `node --check ${file}` }
          : {
              kind: "syntax_error",
              file,
              detail: truncate(result.stderr || result.stdout)
            }
      );
    }
  }

  const testsRequired =
    syntaxFiles.length > 0 &&
    policy.require_unit_tests_for_javascript;

  const testFiles = findTestFiles(root, "tests");

  let unitTests = {
    required: testsRequired,
    executed: false,
    files: testFiles,
    passed: false
  };

  if (syntaxResults.some(result => !result.passed)) {
    violations.push(
      "Pruebas no ejecutadas por errores de sintaxis."
    );

  } else if (issues.some(issue => issue.kind === "timeout")) {
    // El tiempo se agoto durante la validacion sintactica.

  } else if (testFiles.length === 0) {
    if (testsRequired) {
      violations.push(
        "No existen archivos de pruebas unitarias."
      );
      issues.push({
        kind: "missing_tests",
        detail: "No existen archivos tests/**/*.test.{js,mjs,cjs}."
      });
    } else {
      unitTests.passed = true;
      unitTests.reason = "No requeridas para este perfil.";
    }

  } else if (remainingTime() === 0) {
    timeout();

  } else {
    const execution = execute(
      [
        "--test",
        "--test-reporter=tap",
        ...testFiles.map(file => `./${file}`)
      ],
      root,
      policy,
      remainingTime()
    );

    const counts = parseTapSummary(
      execution.stdout
    );

    unitTests = {
      required: testsRequired,
      executed: true,
      files: testFiles,
      execution,
      counts,
      passed: false
    };

    if (!execution.passed) {
      violations.push(
        "El runner de pruebas finalizo con error."
      );
    }

    if (execution.timed_out) {
      timeout();

    } else if (!counts) {
      violations.push(
        "No fue posible interpretar los resultados TAP."
      );
      issues.push({
        kind: "unparseable_output",
        detail: truncate(execution.stderr || execution.stdout)
      });

    } else {
      if (counts.fail > 0) {
        violations.push("Existen pruebas fallidas.");

        const failures = extractFailures(execution.stdout);

        for (const detail of failures.length > 0
          ? failures
          : [truncate(execution.stdout)]) {
          issues.push({ kind: "test_failed", detail });
        }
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
          detail: extractDirectives(execution.stdout, "SKIP")
            .join("\n") || `Pruebas omitidas: ${counts.skipped}.`
        });
      }

      if (counts.todo > 0) {
        violations.push("Existen pruebas TODO.");
        issues.push({
          kind: "test_todo",
          detail: extractDirectives(execution.stdout, "TODO")
            .join("\n") || `Pruebas TODO: ${counts.todo}.`
        });
      }

      if (counts.pass < policy.minimum_passed_tests) {
        violations.push(
          "Cantidad insuficiente de pruebas exitosas."
        );
        issues.push({
          kind: "insufficient_tests",
          detail:
            `Pruebas exitosas: ${counts.pass}. ` +
            `Minimo: ${policy.minimum_passed_tests}.`
        });
      }

      if (
        !execution.passed &&
        counts.fail === 0 &&
        counts.cancelled === 0
      ) {
        issues.push({
          kind: "unparseable_output",
          detail: truncate(execution.stderr || execution.stdout)
        });
      }
    }

    unitTests.passed =
      execution.passed &&
      counts !== null &&
      counts.pass >= policy.minimum_passed_tests &&
      counts.fail === 0 &&
      counts.cancelled === 0 &&
      counts.skipped === 0 &&
      counts.todo === 0;
  }

  return {
    profile: policy.profile,
    started_at: new Date(started).toISOString(),
    duration_ms: Date.now() - started,
    syntax: {
      files: syntaxFiles,
      results: syntaxResults,
      passed:
        syntaxResults.length === syntaxFiles.length &&
        syntaxResults.every(result => result.passed)
    },
    unit_tests: unitTests,
    browser: {
      executed: false,
      reason: "No habilitado en este perfil."
    },
    violations,
    issues,
    passed: violations.length === 0
  };
}
