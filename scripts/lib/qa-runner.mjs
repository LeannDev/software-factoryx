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

  for (const file of syntaxFiles) {
    if (remainingTime() === 0) {
      violations.push("Tiempo global de QA agotado.");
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

  } else if (testFiles.length === 0) {
    if (testsRequired) {
      violations.push(
        "No existen archivos de pruebas unitarias."
      );
    } else {
      unitTests.passed = true;
      unitTests.reason = "No requeridas para este perfil.";
    }

  } else if (remainingTime() === 0) {
    violations.push("Tiempo global de QA agotado.");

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

    if (!counts) {
      violations.push(
        "No fue posible interpretar los resultados TAP."
      );

    } else {
      if (counts.pass < policy.minimum_passed_tests) {
        violations.push(
          "Cantidad insuficiente de pruebas exitosas."
        );
      }

      if (counts.fail > 0) {
        violations.push("Existen pruebas fallidas.");
      }

      if (counts.cancelled > 0) {
        violations.push("Existen pruebas canceladas.");
      }

      if (counts.skipped > 0) {
        violations.push("Existen pruebas omitidas.");
      }

      if (counts.todo > 0) {
        violations.push("Existen pruebas TODO.");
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
    passed: violations.length === 0
  };
}
