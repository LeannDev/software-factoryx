// Runner acotado de CODE (run-tests.mjs) y guardia de sus herramientas
// (hooks/guard-code.mjs).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  BROWSER_FILES,
  PLUGIN_ROOT,
  SOURCE_FILES,
  browserCodeReport,
  codeReport,
  useBrowserRepo,
  useRepo
} from "./helpers/factory.mjs";

function codeRunning(repo) {
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
}

const FAILING_FILES = {
  ...SOURCE_FILES,
  "src/sum.mjs": "export function sum(a, b) {\n  return a - b;\n}\n"
};

// ---- run-tests.mjs -----------------------------------------------

test("run-tests: informa pruebas exitosas sin cambiar el estado", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();

  const result = repo.run("run-tests.mjs", [repo.taskId]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.passed, true);
  assert.equal(result.json.validation.passed, true);
  assert.equal(result.json.tests.passed, true);
  assert.equal(result.json.run, 1);
  assert.equal(result.json.runs_remaining, 4);
  assert.equal(repo.state(), "CODE:running");

  const log = repo.readTaskFile("test-runs.json");
  assert.equal(log.runs.length, 1);
  assert.equal(log.runs[0].attempt, 0);
  assert.equal(log.runs[0].passed, true);
});

test("run-tests: informa las pruebas que fallan con su extracto", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources(FAILING_FILES);

  const result = repo.run("run-tests.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.passed, false);
  assert.equal(result.json.validation.passed, true);
  assert.ok(
    result.json.tests.issues.some(issue => issue.kind === "test_failed"),
    JSON.stringify(result.json.tests.issues)
  );
  assert.equal(repo.state(), "CODE:running");
});

test("run-tests: informa archivos fuera del alcance", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.write("config.json", "{}\n");

  const result = repo.run("run-tests.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.passed, false);
  assert.ok(
    result.json.validation.violations.some(item => /config\.json/.test(item))
  );
});

test("run-tests: exige CODE/running", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();

  const result = repo.run("run-tests.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /CODE\/running/);
});

test("run-tests: limita las ejecuciones por intento", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();

  const max = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "code.json"), "utf8")
  ).test_runs.max_per_attempt;

  for (let run = 0; run < max; run += 1) {
    repo.ok("run-tests.mjs", [repo.taskId]);
  }

  const result = repo.run("run-tests.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Se agotaron/);
  assert.equal(repo.readTaskFile("test-runs.json").runs.length, max);
});

test("finalize-code: acepta tests_executed con ejecuciones registradas", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.ok("run-tests.mjs", [repo.taskId]);
  repo.writeTaskFile("code-report.json", codeReport({ tests_executed: true }));

  repo.ok("finalize-code.mjs", [repo.taskId]);

  assert.equal(repo.state(), "CODE:pending");

  const code = repo.readTaskFile("code.json");
  assert.equal(code.dev_test_runs.length, 1);
  assert.equal(code.dev_test_runs[0].passed, true);
});

test("finalize-code: el runner no reemplaza la ejecucion final", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();
  repo.ok("run-tests.mjs", [repo.taskId]);
  // Cambio posterior a la ultima ejecucion del runner.
  repo.writeSources(FAILING_FILES);
  repo.writeTaskFile("code-report.json", codeReport({ tests_executed: true }));

  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
});

// ---- run-tests.mjs --browser --------------------------------------

const CODE_POLICY = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "code.json"), "utf8")
);

test("run-tests --browser: ejecuta la suite sin pisar los artefactos de finalize-code", t => {
  const { repo, calls } = useBrowserRepo(t);
  codeRunning(repo);
  repo.writeSources(BROWSER_FILES);

  const result = repo.run("run-tests.mjs", [repo.taskId, "--browser"]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.json.passed, true);
  assert.equal(result.json.tests.browser.executed, true);
  assert.equal(result.json.tests.browser.counts.pass, 1);
  assert.equal(
    result.json.tests.browser.artifacts_dir,
    repo.taskFile(path.join("browser", "000-dev-1"))
  );
  assert.equal(result.json.runs_remaining, CODE_POLICY.test_runs.max_browser_per_attempt - 1);
  assert.equal(calls().length, 1);
  assert.ok(!fs.existsSync(repo.taskFile(path.join("browser", "000"))));
  assert.equal(repo.state(), "CODE:running");

  // Sin --browser no se ejecuta la suite y la nota lo indica.
  const unit = repo.run("run-tests.mjs", [repo.taskId]);
  assert.equal(unit.json.tests.browser, undefined);
  assert.match(unit.json.note, /--browser/);
  assert.equal(calls().length, 1);

  const log = repo.readTaskFile("test-runs.json");
  assert.deepEqual(log.runs.map(item => [item.kind, item.run]), [["browser", 1], ["unit", 1]]);

  // finalize-code sigue escribiendo los suyos en browser/000.
  repo.writeTaskFile("code-report.json", browserCodeReport({ tests_executed: true }));
  repo.ok("finalize-code.mjs", [repo.taskId]);

  const code = repo.readTaskFile("code.json");
  assert.equal(code.tests.browser.artifacts_dir, repo.taskFile(path.join("browser", "000")));
  assert.deepEqual(code.dev_test_runs.map(item => item.kind), ["browser", "unit"]);
});

test("run-tests --browser: tiene su propio limite por intento", t => {
  const { repo } = useBrowserRepo(t);
  codeRunning(repo);
  repo.writeSources(BROWSER_FILES);

  const max = CODE_POLICY.test_runs.max_browser_per_attempt;

  for (let run = 0; run < max; run += 1) {
    repo.ok("run-tests.mjs", [repo.taskId, "--browser"]);
  }

  const exhausted = repo.run("run-tests.mjs", [repo.taskId, "--browser"]);

  assert.equal(exhausted.status, 1);
  assert.match(exhausted.json.error, /Se agotaron las \d+ ejecuciones con --browser/);
  assert.ok(fs.existsSync(repo.taskFile(path.join("browser", `000-dev-${max}`))));

  // Las ejecuciones unitarias no se consumieron.
  const unit = repo.run("run-tests.mjs", [repo.taskId]);
  assert.equal(unit.status, 0, unit.stdout + unit.stderr);
  assert.equal(unit.json.runs_remaining, CODE_POLICY.test_runs.max_per_attempt - 1);
});

test("run-tests --browser: un fallo e2e indica el spec, si es existente y el contexto", t => {
  const existing = "tests/e2e/encabezado.spec.mjs";
  const { repo } = useBrowserRepo(t, {
    cases: [
      { name: "muestra el titulo" },
      { name: "el encabezado no tapa el pie", kind: "failure", classname: "encabezado.spec.mjs", error_context: true },
      { name: "nueva prueba", kind: "failure", classname: "home.spec.mjs" }
    ]
  }, {
    commit: { [existing]: BROWSER_FILES["tests/e2e/home.spec.mjs"] }
  });
  codeRunning(repo);
  repo.writeSources(BROWSER_FILES);

  const result = repo.run("run-tests.mjs", [repo.taskId, "--browser"]);

  assert.equal(result.status, 1);
  assert.equal(result.json.passed, false);

  const failures = result.json.tests.issues.filter(item => item.kind === "e2e_failed");
  assert.equal(failures.length, 2, JSON.stringify(result.json.tests.issues));

  const [old, created] = failures;
  assert.equal(old.file, existing);
  assert.equal(old.spec_path, repo.path(existing));
  assert.equal(old.existing_test, true);
  assert.ok(path.isAbsolute(old.error_context), old.error_context);
  assert.ok(old.error_context.startsWith(repo.taskFile(path.join("browser", "000-dev-1"))));
  assert.ok(fs.existsSync(old.error_context));

  assert.equal(created.file, "tests/e2e/home.spec.mjs");
  assert.equal(created.existing_test, false);
  assert.equal(created.error_context, undefined);
  assert.equal(repo.state(), "CODE:running");
});

test("run-tests --browser: sin pruebas unitarias exitosas no ejecuta el navegador", t => {
  const { repo, calls } = useBrowserRepo(t);
  codeRunning(repo);
  repo.writeSources({ ...BROWSER_FILES, ...FAILING_FILES });

  const result = repo.run("run-tests.mjs", [repo.taskId, "--browser"]);

  assert.equal(result.status, 1);
  assert.equal(result.json.tests.browser.executed, false);
  assert.match(result.json.tests.browser.reason, /unitarias no pasaron/);
  assert.equal(calls().length, 0);
  assert.equal(repo.readTaskFile("test-runs.json").runs[0].kind, "browser");
});

test("run-tests --browser: sin navegador habilitado falla sin consumir ejecuciones", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();

  const result = repo.run("run-tests.mjs", [repo.taskId, "--browser"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /no esta habilitada/);
  assert.ok(!fs.existsSync(repo.taskFile("test-runs.json")));
});

test("run-tests: rechaza otras opciones", t => {
  const repo = useRepo(t);
  codeRunning(repo);
  repo.writeSources();

  for (const options of [["--grep", "x"], ["--browser", "--browser"], ["--otra"]]) {
    const result = repo.run("run-tests.mjs", [repo.taskId, ...options]);
    assert.equal(result.status, 1, options.join(" "));
    assert.match(result.json.error, /Uso: run-tests\.mjs/);
  }

  assert.ok(!fs.existsSync(repo.taskFile("test-runs.json")));
});

// ---- hooks/guard-code.mjs ----------------------------------------

const RUNNER = path.join(PLUGIN_ROOT, "scripts", "run-tests.mjs");
const TASK_ID = "SF-20261208-0123456789ab";

function runHook(input) {
  return spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "hooks", "guard-code.mjs")],
    { input: JSON.stringify(input), encoding: "utf8" }
  );
}

function codeBash(command, extra = {}) {
  return runHook({
    agent_type: "software-factory:code",
    tool_name: "Bash",
    tool_input: { command, ...extra }
  });
}

test("hook CODE: permite solo el runner de pruebas", () => {
  for (const command of [
    `node "${RUNNER}" ${TASK_ID}`,
    `node "${RUNNER}" "${TASK_ID}"`,
    `  node ${RUNNER} ${TASK_ID}  `,
    `node "${RUNNER}" ${TASK_ID} --browser`,
    `node "${RUNNER}" "${TASK_ID}" --browser`
  ]) {
    assert.equal(codeBash(command).status, 0, command);
  }
});

test("hook CODE: bloquea cualquier otro comando", () => {
  for (const command of [
    "ls",
    "npm test",
    `node --test tests/sum.test.mjs`,
    `node "${RUNNER}"`,
    `node "${RUNNER}" ${TASK_ID} extra`,
    `node "${RUNNER}" ${TASK_ID} --browser extra`,
    `node "${RUNNER}" ${TASK_ID} --browser; ls`,
    `node "${RUNNER}" ${TASK_ID} --grep home`,
    `node "${RUNNER}" ${TASK_ID} --browser=1`,
    `node "${RUNNER}" --browser ${TASK_ID}`,
    `node "${RUNNER}" ${TASK_ID}; rm -rf src`,
    `node "${RUNNER}" ${TASK_ID} && cat .env`,
    `node "${RUNNER}" ${TASK_ID} | tee salida`,
    `node "${RUNNER}" ${TASK_ID}\nrm -rf src`,
    `node "$(echo ${RUNNER})" ${TASK_ID}`,
    `node "/otro/scripts/run-tests.mjs" ${TASK_ID}`,
    `node "${path.join(PLUGIN_ROOT, "scripts", "main.mjs")}" ${TASK_ID}`,
    `node scripts/run-tests.mjs ${TASK_ID}`,
    `node "${RUNNER}" SF-1`
  ]) {
    const result = codeBash(command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /Software Factory/);
  }

  assert.equal(
    codeBash(`node "${RUNNER}" ${TASK_ID}`, { run_in_background: true }).status,
    2
  );
});

test("hook CODE: bloquea escrituras en .factory/", () => {
  for (const tool of ["Write", "Edit"]) {
    const result = runHook({
      agent_type: "software-factory:code",
      tool_name: tool,
      tool_input: { file_path: `/repo/.factory/tasks/${TASK_ID}/test-runs.json` }
    });
    assert.equal(result.status, 2, tool);
  }

  assert.equal(
    runHook({
      agent_type: "software-factory:code",
      tool_name: "Write",
      tool_input: { file_path: "/repo/src/sum.mjs" }
    }).status,
    0
  );
});

test("hook CODE: no afecta a otros agentes ni a la sesion principal", () => {
  for (const agentType of [undefined, "software-factory:security", "code-reviewer"]) {
    assert.equal(
      runHook({ agent_type: agentType, tool_name: "Bash", tool_input: { command: "ls" } }).status,
      0,
      String(agentType)
    );
  }
});

test("hook CODE: la configuracion del plugin registra el guardia", () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")
  );
  const commands = config.hooks.PreToolUse.flatMap(entry =>
    /Bash/.test(entry.matcher) && /Write/.test(entry.matcher)
      ? entry.hooks.map(hook => hook.command)
      : []
  );

  assert.ok(commands.some(command => /guard-code\.mjs/.test(command)));
});
