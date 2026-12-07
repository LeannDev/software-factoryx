// F5: el fixture de la factory con Playwright y axe-core reales.
//
// Se saltea salvo que SF_TEST_PLAYWRIGHT_DIR apunte a un directorio con
// node_modules/@playwright/test, node_modules/@axe-core/playwright y los
// navegadores en browsers/ (PLAYWRIGHT_BROWSERS_PATH=<dir>/browsers
// npx playwright install chromium).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SOURCE_FILES, codeReport, useRepo } from "./helpers/factory.mjs";

const installation = process.env.SF_TEST_PLAYWRIGHT_DIR;
const available =
  installation &&
  fs.existsSync(path.join(installation, "node_modules", "@playwright", "test")) &&
  fs.existsSync(path.join(installation, "node_modules", "@axe-core", "playwright")) &&
  fs.existsSync(path.join(installation, "browsers"));
const skip = !available && "SF_TEST_PLAYWRIGHT_DIR no apunta a una instalacion de Playwright";

const PAGE = [
  "<!doctype html>",
  '<html lang="es">',
  "<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Suma</title></head>",
  "<body><main><h1>Suma</h1><p>Resultado: 5</p></main></body>",
  "</html>",
  ""
].join("\n");

const SPEC = [
  "const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);",
  "",
  'test("muestra el titulo", async ({ page }) => {',
  '  await page.goto(`file://${process.cwd()}/src/index.html`);',
  '  await expect(page.locator("h1")).toHaveText("Suma");',
  "});",
  ""
].join("\n");

function realRepo(t, page, spec = SPEC) {
  const repo = useRepo(t, {
    env: { PLAYWRIGHT_BROWSERS_PATH: path.join(installation, "browsers") }
  });
  repo.commit({
    ".gitignore": ".factory/\nnode_modules\n",
    "factory.config.json": JSON.stringify({ schema_version: 1, browser: { enabled: true } }),
    "playwright.config.mjs": 'export default { testDir: "tests/e2e" };\n'
  });
  fs.symlinkSync(path.join(installation, "node_modules"), repo.path("node_modules"));

  const files = {
    ...SOURCE_FILES,
    "src/index.html": page,
    "tests/e2e/home.spec.mjs": spec
  };

  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources(files);
  repo.writeTaskFile("code-report.json", codeReport({ files_created: Object.keys(files) }));
  repo.run("finalize-code.mjs", [repo.taskId]);

  return { repo, code: repo.readTaskFile("code.json") };
}

test("Playwright real: el fixture audita cada viewport y la suite pasa", { skip, timeout: 240000 }, t => {
  const { repo, code } = realRepo(t, PAGE);
  const browser = code.tests.browser;

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues, null, 2));
  assert.equal(browser.counts.pass, 1);
  assert.equal(browser.records, 3);
  assert.equal(browser.screenshots.length, 3);
  assert.ok(browser.screenshots.every(file => fs.statSync(file).size > 0));

  const changed = repo.changedFiles().sort();
  assert.ok(!changed.some(file => /test-results|playwright-report/.test(file)), changed.join(", "));
});

test("Playwright real: una imagen sin texto alternativo bloquea por axe", { skip, timeout: 240000 }, t => {
  const { code } = realRepo(
    t,
    PAGE.replace("<p>Resultado: 5</p>", '<p>Resultado: 5</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">')
  );

  assert.equal(code.outcome, "blocked");
  assert.ok(
    code.tests.browser.blocking_violations.some(item => item.rule === "image-alt"),
    JSON.stringify(code.tests.browser, null, 2)
  );
  assert.ok(code.tests.issues.some(item => item.kind === "a11y_violation"));
});

test("Playwright real: un desborde horizontal en 320 px bloquea", { skip, timeout: 240000 }, t => {
  const { code } = realRepo(
    t,
    PAGE.replace("<p>Resultado: 5</p>", '<p>Resultado: 5</p><div style="width:600px">ancho</div>')
  );

  assert.deepEqual(
    code.tests.issues.map(item => item.kind),
    ["responsive_overflow"],
    JSON.stringify(code.tests.issues, null, 2)
  );
});

test("Playwright real: una prueba que no usa el fixture queda sin auditoria", { skip, timeout: 240000 }, t => {
  const { code } = realRepo(
    t,
    PAGE,
    SPEC.replace(
      "const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);",
      'import { test, expect } from "@playwright/test";'
    )
  );

  assert.equal(code.outcome, "blocked");
  assert.deepEqual(
    [...new Set(code.tests.issues.map(item => item.kind))],
    ["unaudited_e2e_test"]
  );
});

// ---- Python: plugin sf_browser con pytest-playwright reales ----------
//
// Se saltea salvo que SF_TEST_PYTHON_VENV apunte a un entorno virtual con
// pytest, pytest-playwright y axe-playwright-python, y SF_TEST_PLAYWRIGHT_DIR
// a los navegadores de la misma version de Playwright.

const venv = process.env.SF_TEST_PYTHON_VENV;
const pythonAvailable = available && venv && fs.existsSync(path.join(venv, "bin", "python"));
const skipPython = !pythonAvailable && "SF_TEST_PYTHON_VENV no apunta a un entorno con pytest-playwright";

const PY_SPEC = [
  "import os",
  "",
  "",
  "def test_titulo(page):",
  '    page.goto("file://" + os.getcwd() + "/app/templates/index.html")',
  '    assert page.locator("h1").inner_text() == "Suma"',
  ""
].join("\n");

function realPythonRepo(t, page) {
  const repo = useRepo(t, {
    env: { PLAYWRIGHT_BROWSERS_PATH: path.join(installation, "browsers") }
  });
  repo.commit({
    ".gitignore": ".factory/\n.venv\n",
    "pyproject.toml": "[project]\nname = \"demo\"\nversion = \"0.1.0\"\n",
    "factory.config.json": JSON.stringify({ schema_version: 1, browser: { enabled: true } })
  });
  fs.symlinkSync(venv, repo.path(".venv"));

  const files = {
    "app/__init__.py": "",
    "app/sum.py": "def sum_values(a, b):\n    return a + b\n",
    "app/templates/index.html": page,
    "tests/__init__.py": "",
    "tests/test_sum.py": "from app.sum import sum_values\n\n\ndef test_sum():\n    assert sum_values(2, 3) == 5\n",
    "tests/e2e/test_home.py": PY_SPEC
  };

  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources(files);
  repo.writeTaskFile("code-report.json", codeReport({ files_created: Object.keys(files) }));
  repo.run("finalize-code.mjs", [repo.taskId]);

  return { repo, code: repo.readTaskFile("code.json") };
}

test("pytest-playwright real: el plugin audita cada viewport y no ensucia el repo", { skip: skipPython, timeout: 240000 }, t => {
  const { repo, code } = realPythonRepo(t, PAGE);

  assert.equal(code.outcome, "pending", JSON.stringify(code.tests.issues, null, 2));
  assert.deepEqual(code.tests.unit_tests.files, ["tests/test_sum.py"]);
  assert.equal(code.tests.browser.counts.pass, 1);
  assert.equal(code.tests.browser.records, 3);

  const changed = repo.changedFiles();
  assert.ok(
    !changed.some(file => /__pycache__|\.pytest_cache|\.pyc$|test-results/.test(file)),
    changed.join(", ")
  );
});

test("pytest-playwright real: una imagen sin texto alternativo bloquea por axe", { skip: skipPython, timeout: 240000 }, t => {
  const { code } = realPythonRepo(
    t,
    PAGE.replace("<p>Resultado: 5</p>", '<p>Resultado: 5</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">')
  );

  assert.equal(code.outcome, "blocked", JSON.stringify(code.tests.issues, null, 2));
  assert.ok(code.tests.browser.blocking_violations.some(item => item.rule === "image-alt"));
});
