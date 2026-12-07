// F4: perfiles python-pytest y python-django sobre el flujo real, con un
// interprete falso (y con pytest real si la maquina lo tiene).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import {
  PYTHON_FILES,
  junitXml,
  pythonCodeReport,
  qaReport,
  useFakePython,
  usePythonRepo,
  useRepo
} from "./helpers/factory.mjs";

// Lleva la tarea por CODE sin exigir que pase; devuelve code.json.
function toCode(repo, files = PYTHON_FILES, report = pythonCodeReport()) {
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

const issueKinds = repo =>
  repo.readTaskFile("code.json").tests.issues.map(item => item.kind);

// ---- INPUT -------------------------------------------------------

test("python-pytest: detecta el perfil y usa el interprete del entorno virtual", t => {
  const { repo } = usePythonRepo(t);
  repo.initTask();

  const profile = repo.task().profile;
  assert.equal(profile.name, "python-pytest");
  assert.equal(profile.interpreter, ".venv/bin/python");
});

test("python-pytest: sin pytest en el interprete la tarea no se crea", t => {
  const { repo } = usePythonRepo(t, { version_exit: 1 });
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /No se encontro pytest/);
  assert.match(result.json.error, /pip install pytest/);
});

test("python-django: exige pytest-django y DJANGO_SETTINGS_MODULE", t => {
  const repo = useRepo(t);
  repo.commit({
    ".gitignore": ".factory/\n.venv/\n",
    "manage.py": "",
    "requirements.txt": "django\n"
  });
  useFakePython(t, repo, { import_exit: 1 });

  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /perfil python-django/);
  assert.match(result.json.error, /pytest-django en el interprete/);
  assert.match(result.json.error, /DJANGO_SETTINGS_MODULE/);
});

// ---- CODE y QA con JUnit ------------------------------------------

test("python-pytest: CODE ejecuta pytest sin shell, fuera del repo y sin bytecode", t => {
  const { repo, python } = usePythonRepo(t);
  const result = toCode(repo);

  assert.equal(result.outcome, "pending", JSON.stringify(result.tests?.issues));
  assert.equal(repo.state(), "CODE:pending");

  const tests = repo.readTaskFile("code.json").tests;
  assert.equal(tests.profile, "python-pytest");
  assert.deepEqual(tests.unit_tests.counts, {
    tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0
  });
  assert.deepEqual(tests.unit_tests.files, ["tests/test_sum.py"]);

  const run = python.calls().find(call => call.args.includes("pytest") &&
    call.args.some(arg => arg.startsWith("--junitxml=")));
  const report = run.args.find(arg => arg.startsWith("--junitxml="));

  assert.ok(!report.includes(repo.root), "el informe JUnit queda fuera del repo");
  assert.ok(run.args.includes("no:cacheprovider"));
  assert.ok(run.args.includes("./tests/test_sum.py"));
  assert.equal(run.env.PYTHONDONTWRITEBYTECODE, "1");
  assert.ok(!run.env.HOME.startsWith(repo.root));
  assert.equal(run.cwd, repo.root);
});

test("python-pytest: una prueba fallida bloquea CODE con su detalle", t => {
  const { repo } = usePythonRepo(t, {
    pytest_exit: 1,
    junit: junitXml([
      { name: "test_sum", kind: "failure", message: "assert 6 == 5" }
    ])
  });

  toCode(repo);

  assert.equal(repo.state(), "CODE:blocked");
  // Con una sola prueba, y fallida, tampoco se alcanza el minimo.
  assert.deepEqual(issueKinds(repo), ["test_failed", "insufficient_tests"]);
  assert.match(
    repo.readTaskFile("code.json").tests.issues[0].detail,
    /tests\.test_sum::test_sum\nassert 6 == 5/
  );
});

test("python-pytest: un error de recoleccion es corregible por CODE", t => {
  const { repo } = usePythonRepo(t, {
    pytest_exit: 2,
    junit: junitXml([
      { classname: "", name: "tests.test_sum", kind: "error", message: "collection failure" }
    ])
  });

  toCode(repo);
  assert.deepEqual(issueKinds(repo), ["collection_error", "insufficient_tests"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "RETRY", remediation.stdout + remediation.stderr);
  assert.equal(repo.state(), "CODE:running");
});

test("python-pytest: sin pruebas recolectadas (exit 5) es missing_tests", t => {
  const { repo } = usePythonRepo(t, { pytest_exit: 5, junit: null });

  toCode(repo);

  assert.deepEqual(issueKinds(repo), ["missing_tests"]);
});

test("python-pytest: sin informe JUnit es unparseable_output", t => {
  const { repo } = usePythonRepo(t, { pytest_exit: 3, junit: null });

  toCode(repo);

  assert.deepEqual(issueKinds(repo), ["unparseable_output"]);
});

test("python-pytest: error de sintaxis detiene antes de las pruebas", t => {
  const { repo } = usePythonRepo(t);

  toCode(repo, { ...PYTHON_FILES, "app/sum.py": "SYNTAX_ERROR\n" });

  assert.deepEqual(issueKinds(repo), ["syntax_error"]);
  assert.equal(repo.readTaskFile("code.json").tests.unit_tests.executed, false);
});

test("python-pytest: si el entorno se rompe durante la tarea, la autocorreccion se detiene", t => {
  const { repo, python } = usePythonRepo(t);
  repo.toBuilderPending();
  python.set({ version_exit: 1 });

  runCode(repo, PYTHON_FILES, pythonCodeReport());

  assert.deepEqual(issueKinds(repo), ["environment_error"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "STOP", remediation.stdout + remediation.stderr);
});

test("python-pytest: CODE no puede tocar dependencias ni configuracion", t => {
  const { repo } = usePythonRepo(t);

  toCode(
    repo,
    { ...PYTHON_FILES, "requirements.txt": "requests\n", "app/config.py": "DEBUG = True\n" },
    pythonCodeReport({
      files_created: [...Object.keys(PYTHON_FILES), "requirements.txt", "app/config.py"]
    })
  );

  assert.equal(repo.state(), "CODE:blocked");
  const violations = repo.readTaskFile("code.json").validation.violations;
  assert.ok(violations.includes("Archivo fuera del alcance: requirements.txt"));
  assert.ok(violations.includes("Archivo fuera del alcance: app/config.py"));
});

test("python-pytest: el flujo llega a QA con el perfil python", t => {
  const { repo } = usePythonRepo(t);
  repo.toUiUxPending({ files: PYTHON_FILES, report: pythonCodeReport() });

  const result = repo.runQa(qaReport(repo.changedFiles()));

  assert.equal(result.json.decision, "PASS", result.stdout + result.stderr);
  assert.equal(repo.state(), "QA:pending");
});

// ---- Django: migraciones y rutas sensibles ------------------------

const DJANGO_PROJECT = {
  ".gitignore": ".factory/\n.venv/\n",
  "manage.py": "",
  "requirements.txt": "django\n",
  "pytest.ini": "[pytest]\nDJANGO_SETTINGS_MODULE = config.settings\n"
};

const DJANGO_FILES = {
  "shop/__init__.py": "",
  "shop/models.py": "PRECIO = 1\n",
  "shop/tests/test_models.py": "def test_precio():\n    assert True\n"
};

const djangoReport = () => pythonCodeReport({
  files_created: Object.keys(DJANGO_FILES),
  tests_created: ["shop/tests/test_models.py"]
});

function useDjangoRepo(t, config) {
  const repo = useRepo(t);
  repo.commit(DJANGO_PROJECT);
  const python = useFakePython(t, repo, config);
  return { repo, python };
}

test("python-django: una migracion faltante es corregible", t => {
  const { repo } = useDjangoRepo(t, {
    checks: {
      makemigrations: {
        exit: 1,
        stdout: "Migrations for 'shop':\n  shop/migrations/0002_precio.py\n"
      }
    }
  });

  toCode(repo, DJANGO_FILES, djangoReport());

  assert.equal(repo.task().profile.name, "python-django");
  assert.deepEqual(issueKinds(repo), ["missing_migration"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "RETRY", remediation.stdout + remediation.stderr);
});

test("python-django: un fallo del chequeo sin migraciones pendientes se escala", t => {
  const { repo } = useDjangoRepo(t, {
    checks: { makemigrations: { exit: 1, stdout: "" } }
  });

  toCode(repo, DJANGO_FILES, djangoReport());

  assert.deepEqual(issueKinds(repo), ["check_failed"]);

  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "ESCALATE", remediation.stdout + remediation.stderr);
});

test("python-django: las rutas sensibles del perfil elevan el riesgo", t => {
  const { repo } = useDjangoRepo(t, {
    checks: { makemigrations: { exit: 0, stdout: "No changes detected\n" } }
  });

  repo.toReviewerPending(t, { files: DJANGO_FILES, report: djangoReport() });
  const risk = repo.run("risk-assessor.mjs", [repo.taskId]);

  assert.equal(risk.status, 0, risk.stdout + risk.stderr);
  const factors = repo.readTaskFile("risk.json").factors.map(item => item.id);
  assert.ok(factors.includes("sensitive_paths"));
  assert.equal(repo.readTaskFile("risk.json").level, "HIGH");
});

test("python-django: omitir el chequeo de migraciones eleva el riesgo", t => {
  const { repo, python } = useDjangoRepo(t);
  repo.commit({
    "factory.config.json": JSON.stringify({
      schema_version: 1,
      skip_checks: ["migrations"]
    })
  });

  repo.toReviewerPending(t, { files: DJANGO_FILES, report: djangoReport() });
  repo.run("risk-assessor.mjs", [repo.taskId]);

  const factors = repo.readTaskFile("risk.json").factors.map(item => item.id);
  assert.ok(factors.includes("skipped_checks"));
  assert.ok(!python.calls().some(call => call.args.includes("makemigrations")));
});

// ---- pytest real ---------------------------------------------------

const realPytest = spawnSync("python3", ["-m", "pytest", "--version"], {
  encoding: "utf8"
}).status === 0;

test("pytest real: CODE pasa y no deja archivos en el repo", { skip: !realPytest && "pytest no esta instalado" }, t => {
  const repo = useRepo(t);
  repo.commit({ "pyproject.toml": "[project]\nname = \"demo\"\n" });

  const result = repo.toCodePending({ files: PYTHON_FILES, report: pythonCodeReport() });

  assert.equal(result.outcome, "pending", JSON.stringify(result.tests?.issues));
  assert.equal(repo.task().profile.interpreter.endsWith("python3"), true);

  const untracked = repo.git(["status", "--porcelain", "--untracked-files=all"])
    .split("\n")
    .filter(line => /__pycache__|\.pytest_cache|\.pyc/.test(line));
  assert.deepEqual(untracked, []);
  assert.ok(!fs.existsSync(repo.path(".pytest_cache")));
});
