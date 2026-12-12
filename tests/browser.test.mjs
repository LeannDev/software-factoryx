// F5: suite de navegador (Playwright y axe-core) con un Playwright falso.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  BROWSER_FILES,
  PLUGIN_ROOT,
  PYTHON_FILES,
  SOURCE_FILES,
  browserCodeReport,
  codeReport,
  pythonCodeReport,
  qaReport,
  uiUxReport,
  useBrowserRepo,
  useBrowsersDir,
  useFakePython,
  usePluginCopy,
  useRepo
} from "./helpers/factory.mjs";
import { isValidQaPolicy } from "../scripts/lib/qa-runner.mjs";
import { isValidUiUxPolicy } from "../scripts/lib/interface.mjs";

// Lleva la tarea por CODE sin exigir que pase; devuelve code.json.
function toCode(repo, files = BROWSER_FILES, report = browserCodeReport()) {
  repo.toBuilderPending();
  return runCode(repo, files, report);
}

function runCode(repo, files, report) {
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources(files);
  repo.writeTaskFile("code-report.json", report);
  repo.run("finalize-code.mjs", [repo.taskId]);
  return repo.readTaskFile("code.json");
}

const kinds = code => code.tests.issues.map(item => item.kind);

// ---- INPUT: opt-in y entorno ---------------------------------------

test("navegador: el opt-in registra la ruta de los navegadores y el resumen", t => {
  const { repo, browsers } = useBrowserRepo(t);
  const result = repo.initTask();

  assert.equal(repo.task().profile.browsers_path, browsers);

  const summary = fs.readFileSync(result.profile_summary_file, "utf8");
  assert.match(summary, /## Navegador \(habilitado\)/);
  assert.match(summary, /SF_BROWSER_FIXTURE/);
  assert.match(summary, /`playwright\.config\.\*`/);
});

test("navegador: sin opt-in el resumen indica que no esta habilitado", t => {
  const repo = useRepo(t);
  const result = repo.initTask();

  assert.equal(repo.task().profile.browsers_path, null);
  assert.match(
    fs.readFileSync(result.profile_summary_file, "utf8"),
    /No habilitado: los criterios que requieren un navegador son \[manual\]/
  );
});

test("navegador: sin Chromium, sin axe o sin configuracion la tarea no se crea", t => {
  const empty = useBrowsersDir(t, { chromium: false });
  const { repo } = useBrowserRepo(t, {}, { axe: false, playwrightConfig: false });
  const result = repo.run("init-task.mjs", ["Objetivo"], {
    env: { PLAYWRIGHT_BROWSERS_PATH: empty }
  });

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Falta @axe-core\/playwright/);
  assert.match(result.json.error, /Falta la configuracion de la suite de navegador/);
  assert.match(result.json.error, /No se encontro Chromium de Playwright/);
  assert.match(result.json.error, /npx playwright install chromium/);
});

test("navegador: un perfil sin bloque browser no admite el opt-in", t => {
  const pluginRoot = usePluginCopy(t);
  const file = path.join(pluginRoot, "policies", "profiles", "node.json");
  const profile = JSON.parse(fs.readFileSync(file, "utf8"));
  delete profile.browser;
  fs.writeFileSync(file, JSON.stringify(profile));

  const { repo } = useBrowserRepo(t, {}, { pluginRoot });
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /el perfil node no lo soporta/);
});

// ---- CODE: ejecucion y medicion ------------------------------------

test("navegador: la suite pasa, deja los artefactos en .factory y no ensucia el repo", t => {
  const { repo, browsers, calls } = useBrowserRepo(t);
  const code = toCode(repo);

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues));

  const browser = code.tests.browser;
  assert.equal(browser.executed, true);
  assert.equal(browser.passed, true);
  assert.deepEqual(browser.files, ["tests/e2e/home.spec.mjs"]);
  assert.equal(browser.counts.pass, 1);
  assert.equal(browser.records, 5);
  assert.deepEqual(browser.viewports, [360, 390, 768, 1024, 1366]);
  // La spec es de la tarea: captura su estado en los viewports de axe.
  assert.deepEqual(browser.screenshot_files, ["tests/e2e/home.spec.mjs"]);
  assert.equal(browser.screenshots.length, 2);
  assert.deepEqual(browser.screenshot_details.map(item => [item.test, item.viewport]), [
    ["muestra el titulo", 360],
    ["muestra el titulo", 1366]
  ]);
  assert.ok(browser.artifacts_dir.startsWith(repo.taskFile("browser")));
  assert.ok(browser.screenshots.every(file => file.startsWith(browser.artifacts_dir)));

  const run = calls()[0];
  assert.equal(run.cwd, repo.root);
  assert.ok(run.args.includes("--reporter=junit"));
  assert.ok(run.args.includes("--retries=0"));
  assert.ok(run.args.includes(`--output=${browser.artifacts_dir}/results`));
  assert.ok(run.args.includes("./tests/e2e/home.spec.mjs"));
  assert.equal(run.env.SF_BROWSER_FIXTURE, path.join(PLUGIN_ROOT, "runtime", "playwright-fixture.mjs"));
  assert.ok(fs.existsSync(run.env.SF_BROWSER_FIXTURE));
  assert.equal(run.env.PLAYWRIGHT_BROWSERS_PATH, browsers);
  assert.equal(run.env.SF_BROWSER_VIEWPORTS, "360,390,768,1024,1366");
  assert.ok(!run.env.HOME.startsWith(repo.root));

  // En paralelo, con corte ordenado antes del forzado y axe solo en los
  // viewports de auditoria.
  assert.ok(run.args.includes("--workers=3"));
  assert.ok(run.args.includes("--fully-parallel"));
  assert.ok(run.args.includes("--global-timeout=270000"));
  assert.equal(run.env.SF_BROWSER_AXE_VIEWPORTS, "360,1366");
  assert.match(run.env.SF_BROWSER_DEADLINE, /^\d+$/);
  assert.equal(browser.workers, 3);
  assert.equal(browser.global_timeout_ms, 270000);
  assert.deepEqual(browser.axe_viewports, [360, 1366]);

  // Solo los archivos de CODE: nada de test-results ni playwright-report.
  assert.deepEqual(repo.changedFiles().sort(), Object.keys(BROWSER_FILES).sort());
});

test("navegador: una prueba e2e fallida bloquea CODE y es corregible", t => {
  const { repo } = useBrowserRepo(t, {
    cases: [{ name: "muestra el titulo", kind: "failure" }]
  });

  const code = toCode(repo);

  assert.equal(repo.state(), "CODE:blocked");
  assert.deepEqual(kinds(code), ["e2e_failed"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "RETRY", remediation.stdout + remediation.stderr);

  // CODE recibe el spec con su ruta y si es una prueba existente.
  const [failure] = repo.readTaskFile("fix-plan.json").test_failures;
  assert.equal(failure.file, "tests/e2e/home.spec.mjs");
  assert.equal(failure.spec_path, repo.path("tests/e2e/home.spec.mjs"));
  assert.equal(failure.existing_test, false);
});

test("navegador: el fix-plan lista las e2e existentes, primero las relacionadas", t => {
  const { repo } = useBrowserRepo(t, {
    cases: [{ name: "muestra el titulo", kind: "failure" }]
  }, {
    commit: {
      "tests/e2e/encabezado.spec.mjs": "// Visita index.html\n",
      "tests/e2e/pie.spec.mjs": "// Sin referencias\n"
    }
  });

  toCode(repo);
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "RETRY");

  assert.deepEqual(repo.readTaskFile("fix-plan.json").existing_tests.files, [
    { file: "tests/e2e/encabezado.spec.mjs", kind: "e2e", related: true },
    { file: "tests/e2e/pie.spec.mjs", kind: "e2e", related: false }
  ]);
});

test("navegador: las pruebas unitarias fallidas evitan ejecutar el navegador", t => {
  const { repo, calls } = useBrowserRepo(t);
  const code = toCode(repo, {
    ...BROWSER_FILES,
    "tests/sum.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("x", () => assert.equal(1, 2));\n'
  });

  assert.equal(code.tests.browser.executed, false);
  assert.equal(calls().length, 0);
});

test("navegador: una violacion serious bloquea y una moderate llega a UI/UX", t => {
  const { repo, set } = useBrowserRepo(t, {
    violations: [{ id: "color-contrast", impact: "serious", viewports: [360] }]
  });

  const blocked = toCode(repo);

  assert.deepEqual(kinds(blocked), ["a11y_violation"]);
  assert.match(blocked.tests.issues[0].detail, /^color-contrast muestra el titulo\nImpacto: serious/);
  assert.equal(blocked.tests.browser.blocking_violations[0].rule, "color-contrast");

  const other = useBrowserRepo(t, {
    violations: [{ id: "region", impact: "moderate" }]
  });
  other.repo.toUiUxPending({ files: BROWSER_FILES, report: browserCodeReport() });

  const snapshot = other.repo.readTaskFile("ui-ux-snapshot.json");
  assert.equal(snapshot.browser.executed, true);
  // axe corre solo en los viewports de auditoria (360 y 1366).
  assert.equal(snapshot.browser.nonblocking_violations.length, 2);
  assert.deepEqual(snapshot.browser.axe_viewports, [360, 1366]);
  assert.equal(snapshot.browser.nonblocking_violations[0].rule, "region");
  assert.equal(snapshot.browser.screenshots.length, 2);
  assert.equal(snapshot.browser.screenshot_details.length, 2);
  set({});
});

test("navegador: UI/UX recibe como maximo las capturas de la politica", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: { "ui-ux.json": policy => ({ ...policy, max_screenshots: 1 }) }
  });
  const { repo } = useBrowserRepo(t, {}, { pluginRoot });
  repo.toUiUxPending({ files: BROWSER_FILES, report: browserCodeReport() });

  assert.equal(repo.readTaskFile("ui-ux-snapshot.json").browser.screenshots.length, 1);
});

test("navegador: las capturas salen de las specs de la tarea, prueba por prueba", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: { "ui-ux.json": policy => ({ ...policy, max_screenshots: 3 }) }
  });
  const { repo } = useBrowserRepo(t, {
    cases: [{ name: "busca" }, { name: "sin resultados" }]
  }, { pluginRoot });
  const browser = toCode(repo).tests.browser;

  // Los dos viewports de la primera prueba antes que la segunda.
  assert.deepEqual(browser.screenshot_details.map(item => [item.test, item.viewport]), [
    ["busca", 360],
    ["busca", 1366],
    ["sin resultados", 360]
  ]);
});

test("navegador: sin specs de la tarea, la primera prueba captura todos los viewports", t => {
  // La spec ya existia: la tarea solo cambia la interfaz.
  const { repo } = useBrowserRepo(t, {
    cases: [{ name: "muestra el titulo" }, { name: "otra" }]
  }, { commit: { "tests/e2e/home.spec.mjs": BROWSER_FILES["tests/e2e/home.spec.mjs"] } });
  const files = Object.fromEntries(
    Object.entries(BROWSER_FILES).filter(([file]) => file !== "tests/e2e/home.spec.mjs")
  );
  const browser = toCode(repo, files, browserCodeReport({ files_created: Object.keys(files), tests_created: ["tests/sum.test.mjs"] })).tests.browser;

  assert.deepEqual(browser.screenshot_files, []);
  assert.deepEqual(
    browser.screenshot_details.map(item => item.viewport),
    [360, 390, 768, 1024, 1366]
  );
  assert.ok(browser.screenshot_details.every(item => item.test === "muestra el titulo"));
});

test("navegador: una pagina sin JavaScript que axe no pudo auditar se informa y no bloquea", t => {
  const { repo } = useBrowserRepo(t, { no_javascript: true });
  const code = toCode(repo);

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues));
  assert.deepEqual(code.tests.browser.axe_skipped, [{
    test: "muestra el titulo",
    file: "tests/e2e/home.spec.mjs",
    url: "http://127.0.0.1:4173/",
    reason: "javascript_disabled"
  }]);

  // Un motivo desconocido invalida el registro.
  const other = useBrowserRepo(t, { no_javascript: true, axe_skipped: "otro" });
  const blocked = toCode(other.repo);
  assert.ok(kinds(blocked).includes("unparseable_output"));
  assert.match(blocked.tests.issues[0].detail, /Registro invalido/);
});

test("navegador: UI/UX recibe las capturas con su prueba y las paginas sin axe", t => {
  const { repo } = useBrowserRepo(t, { no_javascript: true });
  repo.toUiUxPending({ files: BROWSER_FILES, report: browserCodeReport() });

  const browser = repo.readTaskFile("ui-ux-snapshot.json").browser;
  assert.equal(browser.screenshot_details[0].test, "muestra el titulo");
  assert.equal(browser.axe_skipped.length, 1);
});

test("navegador: el desborde bloquea solo en los viewports de la politica", t => {
  const { repo } = useBrowserRepo(t, { overflow: [360] });
  const code = toCode(repo);

  assert.deepEqual(kinds(code), ["responsive_overflow"]);
  assert.match(code.tests.issues[0].detail, /^muestra el titulo @360px/);

  const other = useBrowserRepo(t, { overflow: [768] });
  assert.equal(toCode(other.repo).outcome, "pending");
});

test("navegador: el corte ordenado informa que pruebas pasaron, fallaron y no se ejecutaron", t => {
  const { repo } = useBrowserRepo(t, {
    cases: [
      { name: "muestra el titulo" },
      { name: "filtra las preguntas", kind: "failure", classname: "tests/e2e/home.spec.mjs" },
      { name: "limpia con Escape", kind: "skipped" },
      { name: "anuncia los resultados", kind: "skipped" }
    ],
    stdout: "Timed out waiting 270s for the test suite to run\n",
    exit: 1
  });

  const code = toCode(repo);

  assert.equal(repo.state(), "CODE:blocked");
  assert.deepEqual(kinds(code), ["e2e_failed", "timeout"]);
  const { tests, pass, fail, skipped } = code.tests.browser.counts;
  assert.deepEqual({ tests, pass, fail, skipped }, { tests: 4, pass: 1, fail: 1, skipped: 2 });
  assert.deepEqual(code.tests.browser.not_run, [
    "tests/e2e/home.spec.mjs::limpia con Escape",
    "tests/e2e/home.spec.mjs::anuncia los resultados"
  ]);

  const detail = code.tests.issues[1].detail;
  assert.match(detail, /270 s, 3 workers\): 1 pasaron, 1 fallaron y 2 no llegaron/);
  assert.match(detail, /Pasaron:\n  - tests\/e2e\/home.spec.mjs::muestra el titulo/);
  assert.match(detail, /Sin ejecutar o interrumpidas:\n  - tests\/e2e\/home.spec.mjs::limpia con Escape/);
  // Una omision por el corte no es un test_skipped de CODE.
  assert.ok(!kinds(code).includes("test_skipped"));

  // El tiempo agotado no es corregible por CODE: decide una persona.
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "ESCALATE");
});

test("navegador: sin el mensaje de corte, una prueba omitida sigue siendo test_skipped", t => {
  const { repo } = useBrowserRepo(t, {
    cases: [{ name: "muestra el titulo" }, { name: "otra", kind: "skipped" }]
  });

  const code = toCode(repo);

  assert.deepEqual(kinds(code), ["test_skipped"]);
  assert.equal(code.tests.browser.not_run, undefined);
});

test("navegador: axe corre solo en los viewports de auditoria y un registro sin axe en ellos es invalido", t => {
  const { repo } = useBrowserRepo(t, {
    violations: [{ id: "image-alt", impact: "serious" }]
  });
  const code = toCode(repo);

  // La violacion se mide solo en 360 y 1366; el desborde, en los 5.
  assert.deepEqual(kinds(code), ["a11y_violation"]);
  assert.deepEqual(code.tests.browser.blocking_violations[0].viewports, [360, 1366]);
  assert.equal(code.tests.browser.records, 5);

  const other = useBrowserRepo(t, { no_axe: true });
  const blocked = toCode(other.repo);

  assert.deepEqual(kinds(blocked), [
    "unparseable_output",
    "unparseable_output",
    "unaudited_e2e_test",
    "unaudited_e2e_test"
  ]);
  assert.match(blocked.tests.issues[0].detail, /Registro invalido: 0-1366\.json/);
});

test("navegador: las politicas validan workers y axe_viewports", () => {
  const qa = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "qa.json"), "utf8"));
  const ui = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "ui-ux.json"), "utf8"));
  const withQa = browser => ({ ...qa, browser: { ...qa.browser, ...browser } });

  assert.equal(isValidQaPolicy(qa), true);
  assert.equal(isValidQaPolicy(withQa({ workers: 0 })), false);
  assert.equal(isValidQaPolicy(withQa({ workers: 9 })), false);
  assert.equal(isValidQaPolicy(withQa({ workers: undefined })), false);

  assert.equal(isValidUiUxPolicy(ui), true);
  assert.equal(isValidUiUxPolicy({ ...ui, axe_viewports: [] }), false);
  assert.equal(isValidUiUxPolicy({ ...ui, axe_viewports: [1366] }), false, "sin el minimo");
  assert.equal(isValidUiUxPolicy({ ...ui, axe_viewports: [360, 1440] }), false, "fuera de viewports");
  assert.equal(isValidUiUxPolicy({ ...ui, axe_viewports: undefined }), false);
});

test("navegador: una prueba que no uso el fixture queda sin auditoria", t => {
  const { repo } = useBrowserRepo(t, { skip_records: true });
  const code = toCode(repo);

  assert.deepEqual(kinds(code), Array(5).fill("unaudited_e2e_test"));
  assert.match(code.tests.issues[0].detail, /360px: 1 pruebas exitosas y 0 auditadas/);
});

test("navegador: una prueba que menciona SF_BROWSER_ARTIFACTS se rechaza sin ejecutar", t => {
  const { repo, calls } = useBrowserRepo(t);
  const code = toCode(repo, {
    ...BROWSER_FILES,
    "tests/e2e/home.spec.mjs":
      BROWSER_FILES["tests/e2e/home.spec.mjs"] + "// process.env.SF_BROWSER_ARTIFACTS\n"
  });

  assert.deepEqual(kinds(code), ["unaudited_e2e_test"]);
  assert.equal(calls().length, 0);
});

test("navegador: un cambio de interfaz sin pruebas e2e bloquea; sin interfaz no", t => {
  const { repo } = useBrowserRepo(t);
  const { "tests/e2e/home.spec.mjs": _, ...withoutE2e } = BROWSER_FILES;

  const code = toCode(repo, withoutE2e, browserCodeReport({
    files_created: Object.keys(withoutE2e)
  }));

  assert.deepEqual(kinds(code), ["missing_e2e_tests"]);

  const other = useBrowserRepo(t);
  const plain = toCode(other.repo, SOURCE_FILES, codeReport());

  assert.equal(plain.outcome, "pending");
  assert.equal(plain.tests.browser.executed, false);
  assert.match(plain.tests.browser.reason, /Sin pruebas end-to-end/);
});

test("navegador: si Chromium desaparece durante la tarea, la autocorreccion se detiene", t => {
  const { repo, browsers } = useBrowserRepo(t);
  repo.toBuilderPending();
  fs.rmSync(path.join(browsers, "chromium-1200"), { recursive: true });

  const code = runCode(repo, BROWSER_FILES, browserCodeReport());

  assert.deepEqual(kinds(code), ["environment_error"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "STOP", remediation.stdout + remediation.stderr);
});

test("navegador: CODE no puede modificar la configuracion de Playwright", t => {
  const { repo } = useBrowserRepo(t);
  const code = toCode(
    repo,
    { ...BROWSER_FILES, "playwright.config.mjs": "export default {};\n" },
    browserCodeReport()
  );

  assert.ok(code.validation.violations.includes(
    "Archivo fuera del alcance: playwright.config.mjs"
  ));
});

test("navegador: la politica QA puede deshabilitarlo globalmente", t => {
  const pluginRoot = usePluginCopy(t, {
    policies: {
      "qa.json": policy => ({ ...policy, browser: { ...policy.browser, allowed: false } })
    }
  });
  const { repo, calls } = useBrowserRepo(t, {}, { pluginRoot });
  const code = toCode(repo);

  assert.equal(code.outcome, "pending");
  assert.match(code.tests.browser.reason, /deshabilitado por policies\/qa\.json/);
  assert.equal(calls().length, 0);
});

test("navegador: QA registra los resultados e2e de CODE", t => {
  const { repo } = useBrowserRepo(t);
  repo.toUiUxPending({ files: BROWSER_FILES, report: browserCodeReport() });
  repo.writeTaskFile("ui-ux-report.json", uiUxReport(repo.changedFiles()));
  repo.ok("ui-ux.mjs", ["finalize", repo.taskId]);

  const result = repo.runQa(qaReport(repo.changedFiles()));

  assert.equal(result.json.decision, "PASS", result.stdout + result.stderr);
  const execution = repo.readTaskFile("qa-execution.json");
  assert.equal(execution.browser.executed, true);
  assert.equal(execution.browser.counts.pass, 1);
});

test("navegador: una violacion que reaparece tras la correccion se escala", t => {
  const { repo } = useBrowserRepo(t, {
    violations: [{ id: "color-contrast", impact: "serious" }]
  });

  toCode(repo);
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "RETRY");

  repo.write("src/index.html", BROWSER_FILES["src/index.html"].replace("Suma", "Suma total"));
  repo.writeTaskFile("code-report.json", browserCodeReport({
    files_created: [],
    files_modified: ["src/index.html"]
  }));
  repo.run("finalize-code.mjs", [repo.taskId]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "ESCALATE", remediation.stdout + remediation.stderr);
});

// ---- Python ------------------------------------------------------------

test("navegador python: pytest con el plugin de la factory y sin duplicar las e2e", t => {
  const browsers = useBrowsersDir(t);
  const repo = useRepo(t, { env: { PLAYWRIGHT_BROWSERS_PATH: browsers } });
  repo.commit({
    ".gitignore": ".factory/\n.venv/\n",
    "pyproject.toml": "[project]\nname = \"demo\"\n",
    "factory.config.json": JSON.stringify({ schema_version: 1, browser: { enabled: true } })
  });
  const python = useFakePython(t, repo);

  const files = {
    ...PYTHON_FILES,
    "app/templates/inicio.html": "<h1>Suma</h1>\n",
    "tests/e2e/test_home.py": "def test_titulo(page):\n    page.goto('/')\n"
  };
  const code = toCode(repo, files, pythonCodeReport({ files_created: Object.keys(files) }));

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues));
  assert.deepEqual(code.tests.unit_tests.files, ["tests/test_sum.py"]);
  assert.equal(code.tests.browser.records, 5);

  const run = python.calls().find(call => call.args.includes("sf_browser"));
  assert.ok(run.args.includes("--browser"));
  assert.ok(run.args.includes("./tests/e2e/test_home.py"));
  assert.equal(run.env.PYTHONPATH, path.join(PLUGIN_ROOT, "runtime"));
  assert.ok(fs.existsSync(path.join(run.env.PYTHONPATH, "sf_browser.py")));
});

test("navegador django: live_server necesita DJANGO_ALLOW_ASYNC_UNSAFE", t => {
  const browsers = useBrowsersDir(t);
  const repo = useRepo(t, { env: { PLAYWRIGHT_BROWSERS_PATH: browsers } });
  repo.commit({
    ".gitignore": ".factory/\n.venv/\n",
    "manage.py": "",
    "requirements.txt": "django\n",
    "pytest.ini": "[pytest]\nDJANGO_SETTINGS_MODULE = config.settings\n",
    "factory.config.json": JSON.stringify({ schema_version: 1, browser: { enabled: true } })
  });
  const python = useFakePython(t, repo, {
    checks: { makemigrations: { exit: 0, stdout: "No changes detected\n" } }
  });

  const files = {
    "shop/__init__.py": "",
    "shop/views.py": "X = 1\n",
    "shop/templates/shop/lista.html": "<h1>Lista</h1>\n",
    "shop/tests/test_views.py": "def test_x():\n    assert True\n",
    "tests/e2e/test_home.py": "def test_titulo(page, live_server):\n    pass\n"
  };
  const code = toCode(repo, files, pythonCodeReport({ files_created: Object.keys(files) }));

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues));
  const run = python.calls().find(call => call.args.includes("sf_browser"));
  assert.equal(run.env.DJANGO_ALLOW_ASYNC_UNSAFE, "true");
});

test("navegador: un servidor que no arranca o un puerto ocupado es un error del entorno", t => {
  const { repo } = useBrowserRepo(t, {
    cases: [],
    exit: 1,
    stderr: "Error: http://127.0.0.1:4173 is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.\n"
  });

  const code = toCode(repo);

  assert.deepEqual(kinds(code), ["environment_error"]);
  assert.match(code.tests.issues[0].detail, /puerto esta ocupado/);
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "STOP");
});

test("run-tree: al agotarse el tiempo termina tambien los procesos en otra sesion", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-tree-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pidFile = path.join(dir, "pid");

  // Como el webServer de Playwright: un hijo en su propia sesion.
  const script = [
    'const { spawn } = require("node:child_process");',
    'const fs = require("node:fs");',
    `const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });`,
    `fs.writeFileSync(${JSON.stringify(pidFile)}, String(server.pid));`,
    "setInterval(() => {}, 1000);"
  ].join("\n");

  const result = spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "scripts", "lib", "run-tree.mjs"), "1500", process.execPath, "-e", script],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 124);
  assert.match(result.stderr, /\[sf-run-tree\] timeout/);

  const server = Number(fs.readFileSync(pidFile, "utf8"));
  let alive = true;

  for (let i = 0; i < 20 && alive; i++) {
    try {
      process.kill(server, 0);
      spawnSync("sleep", ["0.1"]);
    } catch {
      alive = false;
    }
  }

  assert.equal(alive, false, "el proceso en otra sesion sigue vivo");
});

test("run-tree: un ejecutable inexistente sale con 127", () => {
  const result = spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "scripts", "lib", "run-tree.mjs"), "5000", "/no/existe"],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 127);
  assert.match(result.stderr, /\[sf-run-tree\] missing/);
});
