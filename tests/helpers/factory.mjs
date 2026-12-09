// Entorno de pruebas de Software Factory.
//
// Cada prueba crea un repositorio Git temporal que actua como
// proyecto objetivo y ejecuta los scripts reales del plugin
// como subprocesos, igual que lo hace el orquestador.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSnapshot } from "../../scripts/lib/integrity.mjs";

export const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);


// Entorno base de los subprocesos: sin variables del runner
// de pruebas y con una identidad Git fija.
function baseEnv(extra = {}) {
  const env = { ...process.env };

  for (const key of Object.keys(env)) {
    if (key.startsWith("NODE_TEST")) {
      delete env[key];
    }
  }

  return {
    ...env,
    GIT_AUTHOR_NAME: "Factory Test",
    GIT_AUTHOR_EMAIL: "factory@test.invalid",
    GIT_COMMITTER_NAME: "Factory Test",
    GIT_COMMITTER_EMAIL: "factory@test.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    // MAIN hace commits reales: sin firma, aunque la configuracion
    // global del usuario la active.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "commit.gpgsign",
    GIT_CONFIG_VALUE_0: "false",
    ...extra
  };
}

export const VALID_PLAN_SECTIONS = [
  "Objetivo",
  "Contexto del proyecto",
  "Requisitos funcionales",
  "Requisitos no funcionales",
  "Alcance",
  "Fuera de alcance",
  "Archivos afectados",
  "Especialistas necesarios",
  "Plan de implementacion",
  "Estrategia de pruebas",
  "Criterios de aceptacion",
  "Riesgos preliminares",
  "Supuestos y bloqueos"
];

export const DEFAULT_CRITERIA = [
  "- [auto] CA1: la suma devuelve el total."
];

export function buildPlan({
  status = "READY",
  uiRequired = false,
  omit = [],
  rename = {},
  criteria = DEFAULT_CRITERIA
} = {}) {
  const lines = ["# Plan tecnico", "", "## Estado", "", status, ""];

  for (const section of VALID_PLAN_SECTIONS) {
    if (omit.includes(section)) {
      continue;
    }

    lines.push(`## ${rename[section] ?? section}`, "");

    if (section === "Especialistas necesarios") {
      lines.push(
        "- CODE",
        "- SECURITY",
        "",
        `UI_UX_REQUIRED: ${uiRequired}`,
        "",
        "Justificacion de prueba.",
        ""
      );
    } else if (section === "Criterios de aceptacion") {
      lines.push(
        "Clasificacion: [auto] con el runner, [manual] con navegador.",
        "",
        ...criteria,
        ""
      );
    } else {
      lines.push(`Contenido de ${section}.`, "");
    }
  }

  return lines.join("\n");
}

export function codeReport(overrides = {}) {
  return {
    status: "IMPLEMENTED",
    summary: "Implementacion de prueba.",
    files_created: ["src/sum.mjs", "tests/sum.test.mjs"],
    files_modified: [],
    files_deleted: [],
    tests_created: ["tests/sum.test.mjs"],
    tests_executed: false,
    deviations: [],
    warnings: [],
    blockers: [],
    ...overrides
  };
}

export function securityReport(files, overrides = {}) {
  return {
    audit_status: "COMPLETED",
    summary: "Auditoria de prueba.",
    files_reviewed: files,
    findings: [],
    limitations: [],
    recommendations: [],
    ...overrides
  };
}

export function securityFinding(overrides = {}) {
  return {
    id: "SEC-001",
    severity: "HIGH",
    category: "INJECTION",
    file: "src/sum.mjs",
    line: 1,
    description: "Descripcion.",
    evidence: "Evidencia.",
    impact: "Impacto.",
    recommendation: "Recomendacion.",
    ...overrides
  };
}

export function uiUxReport(files, overrides = {}) {
  return {
    audit_status: "COMPLETED",
    summary: "Auditoria UI/UX de prueba.",
    files_reviewed: files,
    findings: [],
    limitations: [],
    recommendations: [],
    ...overrides
  };
}

export function uiUxFinding(overrides = {}) {
  return {
    id: "UX-001",
    severity: "HIGH",
    category: "ACCESSIBILITY",
    file: "src/styles.css",
    line: 1,
    description: "Descripcion.",
    evidence: "Evidencia.",
    impact: "Impacto.",
    recommendation: "Recomendacion.",
    ...overrides
  };
}

export function qaReport(files, overrides = {}) {
  return {
    assessment_status: "COMPLETED",
    summary: "Evaluacion QA de prueba.",
    files_reviewed: files,
    acceptance_criteria: [
      {
        id: "CA1",
        criterion: "CA1: la suma devuelve el total.",
        status: "MET",
        evidence: "tests/sum.test.mjs pasa."
      }
    ],
    findings: [],
    limitations: [],
    recommendations: [],
    ...overrides
  };
}

export function qaFinding(overrides = {}) {
  return {
    id: "QA-001",
    severity: "MEDIUM",
    category: "FUNCTIONAL",
    file: "src/sum.mjs",
    description: "Descripcion.",
    evidence: "Evidencia.",
    recommendation: "Recomendacion.",
    ...overrides
  };
}

export function reviewerReport(files, overrides = {}) {
  return {
    review_status: "COMPLETED",
    summary: "Revision de prueba.",
    files_reviewed: files,
    findings: [],
    limitations: [],
    recommendations: [],
    ...overrides
  };
}

export const SOURCE_FILES = {
  "src/sum.mjs":
    "export function sum(a, b) {\n  return a + b;\n}\n",
  "tests/sum.test.mjs": [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { sum } from "../src/sum.mjs";',
    "",
    'test("suma", () => {',
    "  assert.equal(sum(2, 3), 5);",
    "});",
    ""
  ].join("\n")
};

// Archivo marcador fuera del repositorio: una prueba que falla si
// existe. Permite que las pruebas pasen en CODE y fallen en QA sin
// modificar el working tree (y por lo tanto sin romper la integridad).
export function useMarker(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-marker-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "fallar");
}

export function markerFiles(marker) {
  return {
    ...SOURCE_FILES,
    "tests/marker.test.mjs": [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import fs from "node:fs";',
      "",
      'test("marcador", () => {',
      `  assert.equal(fs.existsSync(${JSON.stringify(marker)}), false);`,
      "});",
      ""
    ].join("\n")
  };
}

export class FactoryRepo {
  constructor({ env = {}, pluginRoot = PLUGIN_ROOT } = {}) {
    this.pluginRoot = pluginRoot;
    this.root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "sf-test-"))
    );
    this.env = baseEnv(env);
    this.taskId = null;

    this.git(["init", "-q", "-b", "main"]);
    this.write(".gitignore", ".factory/\n");
    this.write("README.md", "# Proyecto de prueba\n");
    // Marcador del perfil node (policies/profiles/node.json).
    this.write(
      "package.json",
      JSON.stringify({ name: "proyecto-prueba", private: true }, null, 2) + "\n"
    );
    this.git(["add", "."]);
    this.git([
      "-c", "commit.gpgsign=false",
      "commit", "-q", "-m", "inicial"
    ]);
  }

  cleanup() {
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  git(args) {
    return execFileSync("git", args, {
      cwd: this.root,
      env: this.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  }

  // Escribe archivos y los commitea en la rama actual.
  commit(files, message = "proyecto") {
    for (const [file, content] of Object.entries(files)) {
      this.write(file, content);
    }

    this.git(["add", "."]);
    this.git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", message]);
  }

  path(...parts) {
    return path.join(this.root, ...parts);
  }

  write(file, content) {
    const absolute = this.path(file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  }

  get taskDir() {
    return this.path(".factory", "tasks", this.taskId);
  }

  taskFile(name) {
    return path.join(this.taskDir, name);
  }

  readTaskFile(name) {
    return JSON.parse(
      fs.readFileSync(this.taskFile(name), "utf8")
    );
  }

  writeTaskFile(name, data) {
    fs.writeFileSync(
      this.taskFile(name),
      typeof data === "string"
        ? data
        : JSON.stringify(data, null, 2) + "\n"
    );
  }

  task() {
    return this.readTaskFile("task.json");
  }

  state() {
    const task = this.task();
    return `${task.stage}:${task.status}`;
  }

  // Ejecuta un script del plugin desde la raiz del proyecto.
  run(script, args = [], { env = {} } = {}) {
    const result = spawnSync(
      process.execPath,
      [path.join(this.pluginRoot, "scripts", script), ...args],
      {
        cwd: this.root,
        env: { ...this.env, ...env },
        encoding: "utf8"
      }
    );

    const output = result.stdout.trim() || result.stderr.trim();
    let json = null;

    try {
      json = JSON.parse(output);
    } catch {
      json = null;
    }

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      json
    };
  }

  // Ejecuta un script y exige que finalice con codigo 0.
  ok(script, args = [], options) {
    const result = this.run(script, args, options);

    if (result.status !== 0) {
      throw new Error(
        `${script} ${args.join(" ")} fallo:\n` +
        `${result.stdout}\n${result.stderr}`
      );
    }

    return result.json;
  }

  // ---- Avance por etapas -------------------------------------

  initTask(objective = "Implementar una suma") {
    const result = this.ok("init-task.mjs", [objective]);
    this.taskId = result.task.task_id;
    return result;
  }

  toArchitectPending(planOptions) {
    this.initTask();
    this.ok("update-task.mjs", [this.taskId, "ARCHITECT", "running"]);
    this.writeTaskFile("plan.md", buildPlan(planOptions));
    return this.ok("update-task.mjs", [this.taskId, "ARCHITECT", "pending"]);
  }

  toBuilderPending(planOptions) {
    this.toArchitectPending(planOptions);
    return this.ok("prepare-builder.mjs", [this.taskId]);
  }

  writeSources(files = SOURCE_FILES) {
    for (const [file, content] of Object.entries(files)) {
      this.write(file, content);
    }
  }

  toCodePending({ planOptions, files, report } = {}) {
    this.toBuilderPending(planOptions);
    this.ok("update-task.mjs", [this.taskId, "CODE", "running"]);
    this.writeSources(files);
    this.writeTaskFile("code-report.json", report ?? codeReport());
    return this.ok("finalize-code.mjs", [this.taskId]);
  }

  // Archivos modificados o nuevos del working tree, como los ve
  // el snapshot de los controladores.
  changedFiles() {
    return createSnapshot(this.root).files.map(item => item.file);
  }

  runSecurity(report) {
    this.ok("security.mjs", ["start", this.taskId]);
    this.writeTaskFile(
      "security-report.json",
      report ?? securityReport(this.changedFiles())
    );
    return this.run("security.mjs", ["finalize", this.taskId]);
  }

  toSecurityPending(options) {
    this.toCodePending(options);
    const result = this.runSecurity();

    if (result.status !== 0) {
      throw new Error(`SECURITY no aprobo:\n${result.stdout}${result.stderr}`);
    }

    return result.json;
  }

  toUiUxPending(options) {
    this.toSecurityPending(options);
    return this.ok("ui-ux.mjs", ["start", this.taskId]);
  }

  runQa(report) {
    const start = this.run("qa.mjs", ["start", this.taskId]);

    if (start.json?.decision !== "REVIEW_REQUIRED") {
      return start;
    }

    this.writeTaskFile(
      "qa-report.json",
      report ?? qaReport(this.changedFiles())
    );

    return this.run("qa.mjs", ["finalize", this.taskId]);
  }

  toQaPending(options) {
    this.toUiUxPending(options);
    const result = this.runQa();

    if (result.status !== 0) {
      throw new Error(`QA no aprobo:\n${result.stdout}${result.stderr}`);
    }

    return result.json;
  }

  // Ejecuta REVIEWER con un Codex falso que informa los hallazgos dados.
  runReviewer(t, findings = []) {
    const codex = createFakeCodex({
      report: reviewerReport(this.changedFiles(), { findings })
    });
    t.after(() => codex.cleanup());
    return this.run("reviewer.mjs", [this.taskId], { env: codex.env });
  }

  toReviewerPending(t, options) {
    this.toQaPending(options);
    const result = this.runReviewer(t);

    if (result.status !== 0) {
      throw new Error(`REVIEWER no aprobo:\n${result.stdout}${result.stderr}`);
    }

    return result.json;
  }
}

// Crea un ejecutable "codex" falso que escribe el informe
// indicado en --output-last-message y guarda el prompt recibido por
// stdin en promptFile. Devuelve el directorio a anteponer en PATH.
export function createFakeCodex({ report, exitCode = 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-codex-"));
  const reportFile = path.join(dir, "report.json");
  const argsFile = path.join(dir, "args.json");
  const promptFile = path.join(dir, "prompt.md");

  if (report !== undefined) {
    fs.writeFileSync(reportFile, JSON.stringify(report));
  }

  const script = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2);",
    `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(args));`,
    `fs.writeFileSync(${JSON.stringify(promptFile)}, fs.readFileSync(0));`,
    'const output = args[args.indexOf("--output-last-message") + 1];',
    `if (fs.existsSync(${JSON.stringify(reportFile)})) {`,
    `  fs.copyFileSync(${JSON.stringify(reportFile)}, output);`,
    "}",
    `process.exit(${exitCode});`,
    ""
  ].join("\n");

  const bin = path.join(dir, "codex");
  fs.writeFileSync(bin, script, { mode: 0o755 });

  return {
    dir,
    argsFile,
    promptFile,
    env: { PATH: `${dir}${path.delimiter}${process.env.PATH}` },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

// ---- Perfil python: interprete falso -----------------------------

export const PYTHON_FILES = {
  "app/__init__.py": "",
  "app/sum.py": "def sum_values(a, b):\n    return a + b\n",
  "tests/test_sum.py":
    "from app.sum import sum_values\n\n\ndef test_sum():\n    assert sum_values(2, 3) == 5\n"
};

export function pythonCodeReport(overrides = {}) {
  return codeReport({
    files_created: Object.keys(PYTHON_FILES),
    tests_created: ["tests/test_sum.py"],
    ...overrides
  });
}

// Informe JUnit con el formato de pytest.
export function junitXml(cases) {
  const count = kind => cases.filter(item => item.kind === kind).length;
  const body = cases.map(item => {
    const open = `<testcase classname="${item.classname ?? "tests.test_sum"}" name="${item.name}">`;

    if (item.kind === "failure") {
      return `${open}<failure message="${item.message ?? "assert 1 == 2"}">detalle</failure></testcase>`;
    }

    if (item.kind === "error") {
      return `${open}<error message="${item.message}">traza</error></testcase>`;
    }

    if (item.kind === "skipped") {
      return `${open}<skipped message="${item.message ?? "omitida"}"/></testcase>`;
    }

    return `${open}</testcase>`;
  }).join("");

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<testsuites>",
    `<testsuite name="pytest" errors="${count("error")}" failures="${count("failure")}"`,
    ` skipped="${count("skipped")}" tests="${cases.length}">`,
    body,
    "</testsuite></testsuites>"
  ].join("");
}

// Crea un interprete python falso en <repo>/.venv/bin/python (ignorado
// por Git). Responde a los comandos de los perfiles python segun
// "config", que se puede cambiar durante la prueba con set().
//   version_exit: codigo de "-m pytest --version".
//   import_exit:  codigo de "-c import ...".
//   junit:        informe a escribir en --junitxml (null: ninguno).
//   pytest_exit:  codigo de la ejecucion de pruebas.
//   checks:       { "<argumento>": { exit, stdout } } para chequeos unicos.
// Un archivo con el texto SYNTAX_ERROR falla el chequeo de sintaxis.
export function useFakePython(t, repo, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-python-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const configFile = path.join(dir, "config.json");
  const logFile = path.join(dir, "calls.log");
  const set = value => fs.writeFileSync(configFile, JSON.stringify({
    version_exit: 0,
    import_exit: 0,
    junit: junitXml([{ name: "test_sum" }]),
    pytest_exit: 0,
    checks: {},
    browser: { cases: [{ name: "test_titulo" }], file: "tests/e2e/test_home.py" },
    ...value
  }));

  set(config);

  const script = [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    `const config = JSON.parse(fs.readFileSync(${JSON.stringify(configFile)}, "utf8"));`,
    "const args = process.argv.slice(2);",
    `fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env }) + "\\n");`,
    'if (args.includes("--version")) process.exit(config.version_exit);',
    'const path = require("node:path");',
    FAKE_BROWSER_LOGIC,
    'if (args.includes("sf_browser")) {',
    '  const report = args.find(arg => arg.startsWith("--junitxml=")).slice("--junitxml=".length);',
    "  runBrowserSuite(fs, path, config.browser, report);",
    "}",
    'const c = args.indexOf("-c");',
    "if (c !== -1) {",
    '  if (args[c + 1].includes("compile(")) {',
    '    const source = fs.readFileSync(args[c + 2], "utf8");',
    '    if (source.includes("SYNTAX_ERROR")) {',
    '      process.stderr.write("SyntaxError: invalid syntax\\n");',
    "      process.exit(1);",
    "    }",
    "    process.exit(0);",
    "  }",
    "  process.exit(config.import_exit);",
    "}",
    "for (const [arg, result] of Object.entries(config.checks)) {",
    "  if (args.includes(arg)) {",
    '    process.stdout.write(result.stdout ?? "");',
    "    process.exit(result.exit);",
    "  }",
    "}",
    'const report = args.find(arg => arg.startsWith("--junitxml="));',
    "if (report && config.junit !== null) {",
    '  fs.writeFileSync(report.slice("--junitxml=".length), config.junit);',
    "}",
    "process.exit(config.pytest_exit);",
    ""
  ].join("\n");

  repo.write(".venv/bin/python", script);
  fs.chmodSync(repo.path(".venv/bin/python"), 0o755);

  return {
    set,
    calls: () => fs.existsSync(logFile)
      ? fs.readFileSync(logFile, "utf8").trim().split("\n").map(line => JSON.parse(line))
      : []
  };
}

// Repositorio Python (perfil python-pytest) con el interprete falso.
export function usePythonRepo(t, config, extraFiles = {}) {
  const repo = useRepo(t);
  repo.commit({
    ".gitignore": ".factory/\n.venv/\n",
    "pyproject.toml": "[project]\nname = \"demo\"\n",
    ...extraFiles
  });
  const python = useFakePython(t, repo, config);
  return { repo, python };
}

// ---- Suite de navegador (F5): Playwright falso -------------------

// Logica comun de los ejecutables falsos de navegador: escribe el JUnit y
// los registros del fixture segun la configuracion.
//   cases:        [{ name, kind?, classname?, error_context? }] del JUnit
//                 (kind: failure, skipped). classname imita el spec
//                 relativo a testDir; error_context escribe un
//                 error-context.md en los resultados y lo cita en el
//                 fallo con una ruta relativa al directorio del spec.
//   violations:   [{ id, impact, viewports? }] en todos los registros.
//   overflow:     viewports con desborde horizontal.
//   skip_records: no escribir registros (prueba que no uso el fixture).
//   no_axe:       registros sin axe en todos los viewports (fixture viejo
//                 o manipulado); por defecto axe solo en los de
//                 SF_BROWSER_AXE_VIEWPORTS, como el fixture real.
//   no_javascript: registros de una pagina sin JavaScript cuya copia no se
//                 pudo auditar (axe false, axe_skipped javascript_disabled).
//   stdout:       texto a escribir en la salida (mensajes del runner).
// Capturas como el fixture real: con SF_BROWSER_SCREENSHOT_FILES, las
// pruebas de esos specs en los viewports de axe; sin ella, la primera
// prueba en todos.
//   exit:         codigo de salida (por defecto 1 si hay fallos).
export const FAKE_BROWSER_LOGIC = [
  "function runBrowserSuite(fs, path, config, report) {",
  "  const artifacts = process.env.SF_BROWSER_ARTIFACTS;",
  '  const viewports = process.env.SF_BROWSER_VIEWPORTS.split(",").map(Number);',
  '  const axeViewports = (process.env.SF_BROWSER_AXE_VIEWPORTS ?? process.env.SF_BROWSER_VIEWPORTS).split(",").map(Number);',
  "  const cases = config.cases;",
  '  const count = kind => cases.filter(item => item.kind === kind).length;',
  "  const body = cases.map((item, index) => {",
  '    const open = `<testcase classname="${item.classname ?? "tests/e2e/home.spec.mjs"}" name="${item.name}">`;',
  '    let detail = "detalle";',
  "    if (item.error_context) {",
  '      const context = path.join(artifacts, "results", `caso-${index}`, "error-context.md");',
  "      fs.mkdirSync(path.dirname(context), { recursive: true });",
  '      fs.writeFileSync(context, "# Contexto del error\\n");',
  '      detail += `\\nError Context: ${path.relative(path.join(process.cwd(), "tests", "e2e"), context)}`;',
  "    }",
  '    if (item.kind === "failure") return `${open}<failure message="no se encontro el titulo">${detail}</failure></testcase>`;',
  '    if (item.kind === "skipped") return `${open}<skipped/></testcase>`;',
  "    return `${open}</testcase>`;",
  '  }).join("");',
  "  fs.writeFileSync(report, `<testsuites><testsuite name=\"e2e\" tests=\"${cases.length}\" failures=\"${count(\"failure\")}\" errors=\"0\" skipped=\"${count(\"skipped\")}\">${body}</testsuite></testsuites>`);",
  '  const shotFiles = (process.env.SF_BROWSER_SCREENSHOT_FILES ?? "").split(",").filter(Boolean);',
  "  if (!config.skip_records) {",
  "    cases.filter(item => !item.kind).forEach((item, index) => {",
  "      for (const viewport of viewports) {",
  "        const skipped = Boolean(config.no_javascript) && axeViewports.includes(viewport);",
  "        const axe = !config.no_axe && !skipped && axeViewports.includes(viewport);",
  "        const takes = shotFiles.length > 0 ? shotFiles.includes(config.file) && axeViewports.includes(viewport) : index === 0;",
  "        const shot = takes ? `screenshots/${index}-${viewport}.png` : null;",
  '        if (shot) fs.writeFileSync(path.join(artifacts, shot), "png");',
  '        fs.writeFileSync(path.join(artifacts, "axe", `${index}-${viewport}.json`), JSON.stringify({',
  '          schema_version: 1, test: item.name, file: config.file, viewport,',
  '          url: "http://127.0.0.1:4173/", overflow: (config.overflow ?? []).includes(viewport), axe,',
  "          ...(config.no_javascript ? { javascript: false } : {}),",
  '          ...(skipped ? { axe_skipped: config.axe_skipped ?? "javascript_disabled" } : {}),',
  "          violations: (axe ? config.violations ?? [] : [])",
  "            .filter(v => !v.viewports || v.viewports.includes(viewport))",
  '            .map(v => ({ id: v.id, impact: v.impact, help: `Ayuda ${v.id}`, nodes: ["#app"] })),',
  "          screenshot: shot",
  "        }));",
  "      }",
  "    });",
  "  }",
  '  if (config.stdout) process.stdout.write(config.stdout);',
  '  if (config.stderr) process.stderr.write(config.stderr);',
  "  process.exit(config.exit ?? (count(\"failure\") > 0 ? 1 : 0));",
  "}"
].join("\n");

export const BROWSER_FILES = {
  ...SOURCE_FILES,
  "src/index.html": '<!doctype html>\n<html lang="es"><title>Suma</title><h1>Suma</h1></html>\n',
  "tests/e2e/home.spec.mjs": [
    "const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);",
    "",
    'test("muestra el titulo", async ({ page }) => {',
    '  await page.goto("/");',
    '  await expect(page.locator("h1")).toHaveText("Suma");',
    "});",
    ""
  ].join("\n")
};

export function browserCodeReport(overrides = {}) {
  return codeReport({
    files_created: Object.keys(BROWSER_FILES),
    tests_created: ["tests/sum.test.mjs", "tests/e2e/home.spec.mjs"],
    ...overrides
  });
}

// Directorio de navegadores de Playwright falso (con o sin Chromium).
export function useBrowsersDir(t, { chromium = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-browsers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  if (chromium) {
    fs.mkdirSync(path.join(dir, "chromium-1200"));
  }

  return dir;
}

// Repositorio Node con el navegador habilitado y un Playwright falso en
// node_modules (ignorado por Git). "config" es la de FAKE_BROWSER_LOGIC
// y se puede cambiar durante la prueba con set().
export function useBrowserRepo(t, config = {}, { pluginRoot, commit = {}, axe = true, playwrightConfig = true } = {}) {
  const browsers = useBrowsersDir(t);
  const repo = useRepo(t, { pluginRoot, env: { PLAYWRIGHT_BROWSERS_PATH: browsers } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-playwright-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  repo.commit({
    ".gitignore": ".factory/\nnode_modules/\n",
    "factory.config.json": JSON.stringify({ schema_version: 1, browser: { enabled: true } }),
    ...(playwrightConfig
      ? { "playwright.config.mjs": 'export default { testDir: "tests/e2e", use: { baseURL: "http://127.0.0.1:4173" } };\n' }
      : {}),
    ...commit
  });

  const configFile = path.join(dir, "config.json");
  const logFile = path.join(dir, "calls.log");
  const set = value => fs.writeFileSync(configFile, JSON.stringify({
    cases: [{ name: "muestra el titulo" }],
    file: "tests/e2e/home.spec.mjs",
    ...value
  }));

  set(config);

  repo.write("node_modules/@playwright/test/cli.js", [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    FAKE_BROWSER_LOGIC,
    `const config = JSON.parse(fs.readFileSync(${JSON.stringify(configFile)}, "utf8"));`,
    `fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + "\\n");`,
    "runBrowserSuite(fs, path, config, process.env.PLAYWRIGHT_JUNIT_OUTPUT_NAME);",
    ""
  ].join("\n"));
  repo.write("node_modules/@playwright/test/package.json", '{"name":"@playwright/test"}\n');

  if (axe) {
    repo.write("node_modules/@axe-core/playwright/package.json", '{"name":"@axe-core/playwright"}\n');
  }

  return {
    repo,
    browsers,
    set,
    calls: () => fs.existsSync(logFile)
      ? fs.readFileSync(logFile, "utf8").trim().split("\n").map(line => JSON.parse(line))
      : []
  };
}

// Copia el plugin a un directorio temporal para probar otras
// politicas sin tocar las reales. "policies" asocia el nombre de
// cada politica con una funcion que recibe y devuelve su contenido.
export function usePluginCopy(t, { policies = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-plugin-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const dir of ["scripts", "policies", "prompts", "schemas", "runtime"]) {
    fs.cpSync(path.join(PLUGIN_ROOT, dir), path.join(root, dir), {
      recursive: true
    });
  }

  for (const [name, mutate] of Object.entries(policies)) {
    const file = path.join(root, "policies", name);
    const policy = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify(mutate(policy), null, 2) + "\n");
  }

  return root;
}

// Registra la limpieza del repositorio al terminar la prueba.
export function useRepo(t, options) {
  const repo = new FactoryRepo(options);
  t.after(() => repo.cleanup());
  return repo;
}
