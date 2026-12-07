// F4: perfiles por stack (deteccion, override, rutas, integridad).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FACTORY_FORBIDDEN,
  allowedPathMatcher,
  configProblems,
  effectiveProfile,
  listProfiles,
  loadProfile,
  newTestFileMatcher,
  profileSummary
} from "../scripts/lib/profile.mjs";
import { parseJunit } from "../scripts/lib/junit.mjs";
import { isValidQaPolicy, runQA } from "../scripts/lib/qa-runner.mjs";
import { isTechnicalReason } from "../scripts/lib/remediation.mjs";
import {
  PLUGIN_ROOT,
  junitXml,
  usePluginCopy,
  useRepo
} from "./helpers/factory.mjs";

const profileOf = (name, config = null, interpreter = "{node}") =>
  effectiveProfile(loadProfile(name).profile, config, interpreter);

const CONFIG = (value) =>
  JSON.stringify({ schema_version: 1, ...value }, null, 2) + "\n";

// ---- Perfiles del plugin -----------------------------------------

test("los perfiles del plugin son validos", () => {
  assert.deepEqual(listProfiles(), ["node", "python-django", "python-pytest"]);

  for (const name of listProfiles()) {
    assert.equal(loadProfile(name).profile.name, name);
  }
});

test("un perfil con campos desconocidos o comandos con marcadores invalidos se rechaza", t => {
  const pluginRoot = usePluginCopy(t);
  const file = path.join(pluginRoot, "policies", "profiles", "node.json");
  const profile = JSON.parse(fs.readFileSync(file, "utf8"));

  fs.writeFileSync(file, JSON.stringify({
    ...profile,
    test_command: { ...profile.test_command, args: ["--test", "{shell}", "{test_files}"] }
  }));

  const repo = useRepo(t, { pluginRoot });
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Perfil node invalido: Comando de pruebas invalido/);
});

// ---- Deteccion en INPUT ------------------------------------------

test("deteccion: package.json elige node y registra el perfil en la tarea", t => {
  const repo = useRepo(t);
  const result = repo.initTask();
  const profile = repo.task().profile;

  assert.equal(profile.name, "node");
  assert.equal(profile.interpreter, "{node}");
  assert.equal(profile.config_sha256, null);
  assert.match(profile.sha256, /^[a-f0-9]{64}$/);

  const summary = fs.readFileSync(result.profile_summary_file, "utf8");
  assert.match(summary, /# Perfil del proyecto: node/);
  assert.match(summary, /node --test/);
});

test("deteccion: archivos .js versionados sin package.json eligen node", t => {
  const repo = useRepo(t);
  repo.git(["rm", "-q", "package.json"]);
  repo.commit({ "src/index.js": "console.log(1);\n" });

  repo.initTask();

  assert.equal(repo.task().profile.name, "node");
});

test("deteccion: sin marcadores de ningun stack la tarea no se crea", t => {
  const repo = useRepo(t);
  repo.git(["rm", "-q", "package.json"]);
  repo.commit({});

  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /No se detecto el stack/);
  assert.match(result.json.error, /factory\.config\.json/);
  assert.ok(!fs.existsSync(repo.path(".factory", "tasks")));
});

test("deteccion: manage.py elige python-django antes que node", t => {
  const repo = useRepo(t);
  repo.commit({ "manage.py": "", "requirements.txt": "django\n" });

  const result = repo.run("init-task.mjs", ["Objetivo"]);

  // python3 del sistema no tiene pytest-django: el perfil se detecta
  // y la verificacion del entorno detiene la tarea.
  assert.equal(result.status, 1);
  assert.match(result.json.error, /perfil python-django/);
});

// ---- factory.config.json -----------------------------------------

test("override: un factory.config.json versionado fija el perfil y las rutas", t => {
  const repo = useRepo(t);
  repo.commit({
    "factory.config.json": CONFIG({
      profile: "node",
      paths: { allowed: ["src/**", "tests/**"], sensitive: ["src/pagos/**"] }
    })
  });

  repo.initTask();
  const result = repo.task().profile;

  assert.equal(result.name, "node");
  assert.match(result.config_sha256, /^[a-f0-9]{64}$/);

  const summary = fs.readFileSync(repo.taskFile("profile-summary.md"), "utf8");
  assert.match(summary, /src\/pagos\/\*\*/);
});

test("override: sin versionar se rechaza", t => {
  const repo = useRepo(t);
  repo.commit({ ".gitignore": ".factory/\nfactory.config.json\n" });
  repo.write("factory.config.json", CONFIG({ profile: "node" }));

  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /debe estar versionado/);
});

test("override: campos desconocidos, perfil inexistente o interprete fuera del repo", t => {
  assert.match(
    configProblems({ schema_version: 1, allow_shell: true }).join(" "),
    /Campos desconocidos: allow_shell/
  );
  assert.match(
    configProblems({ schema_version: 1, interpreter: "../python" }).join(" "),
    /interpreter/
  );
  assert.match(
    configProblems({ schema_version: 1, interpreter: "/usr/bin/python3" }).join(" "),
    /interpreter/
  );
  assert.match(
    configProblems({ schema_version: 1, env_passthrough: ["PATH"] }).join(" "),
    /env_passthrough/
  );
  assert.deepEqual(configProblems({ schema_version: 1, interpreter: ".venv/bin/python" }), []);

  const repo = useRepo(t);
  repo.commit({ "factory.config.json": CONFIG({ profile: "cobol" }) });
  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /perfil desconocido: cobol/);
});

test("override: skip_checks con un chequeo inexistente se rechaza", t => {
  const repo = useRepo(t);
  repo.commit({ "factory.config.json": CONFIG({ skip_checks: ["migraciones"] }) });

  const result = repo.run("init-task.mjs", ["Objetivo"]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /omite chequeos que el perfil no tiene: migraciones/);
});

test("override modificado durante la tarea: BUILDER no arranca", t => {
  const repo = useRepo(t);
  repo.commit({ "factory.config.json": CONFIG({ profile: "node" }) });
  repo.toArchitectPending();

  repo.commit({ "factory.config.json": CONFIG({ profile: "node", skip_checks: ["syntax"] }) });
  const result = repo.run("prepare-builder.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /factory\.config\.json fue modificado/);
});

// ---- Integridad del perfil y tareas anteriores (D6) ---------------

test("perfil modificado durante la tarea: BUILDER no arranca", t => {
  const pluginRoot = usePluginCopy(t);
  const repo = useRepo(t, { pluginRoot });
  repo.toArchitectPending();

  const file = path.join(pluginRoot, "policies", "profiles", "node.json");
  const profile = JSON.parse(fs.readFileSync(file, "utf8"));
  profile.paths.allowed.push("**");
  fs.writeFileSync(file, JSON.stringify(profile));

  const result = repo.run("prepare-builder.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /perfil node fue modificado/);
});

test("una tarea creada antes de F4 (sin perfil) se rechaza", t => {
  const repo = useRepo(t);
  repo.toArchitectPending();

  const task = repo.task();
  delete task.profile;
  repo.writeTaskFile("task.json", task);

  const result = repo.run("prepare-builder.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /creada antes de los perfiles por stack/);
});

// ---- Rutas -------------------------------------------------------

test("rutas: los prohibidos ganan y la factory protege dependencias y estado", () => {
  const node = allowedPathMatcher(profileOf("node"));

  assert.equal(node("src/sum.mjs"), true);
  assert.equal(node("tests/sum.test.mjs"), true);
  assert.equal(node("README.md"), false);
  assert.equal(node("src/package.json"), false);
  assert.equal(node("factory.config.json"), false);

  const django = allowedPathMatcher(profileOf("python-django"));

  assert.equal(django("shop/models.py"), true);
  assert.equal(django("shop/migrations/0002_precio.py"), true);
  assert.equal(django("shop/templates/shop/lista.html"), true);
  assert.equal(django("manage.py"), false);
  assert.equal(django("config/settings.py"), false);
  assert.equal(django("config/settings/prod.py"), false);
  assert.equal(django("config/wsgi.py"), false);
  assert.equal(django("requirements.txt"), false);
  assert.equal(django(".venv/lib/x.py"), false);

  const flask = allowedPathMatcher(profileOf("python-pytest"));

  assert.equal(flask("app/routes.py"), true);
  assert.equal(flask("app/config.py"), false);
  assert.equal(flask("instance/local.py"), false);
  assert.equal(flask("setup.py"), false);

  for (const pattern of [".factory/**", "factory.config.json", "**/pyproject.toml"]) {
    assert.ok(FACTORY_FORBIDDEN.includes(pattern));
  }
});

test("rutas: el override reemplaza allowed y suma forbidden y sensitive", () => {
  const profile = profileOf("python-django", {
    schema_version: 1,
    paths: {
      allowed: ["shop/**"],
      forbidden: ["shop/legacy/**"],
      sensitive: ["shop/pagos/**"]
    }
  });
  const allowed = allowedPathMatcher(profile);

  assert.equal(allowed("shop/views.py"), true);
  assert.equal(allowed("accounts/views.py"), false);
  assert.equal(allowed("shop/legacy/old.py"), false);
  // Los prohibidos del perfil siguen aplicando dentro de allowed.
  assert.equal(allowed("shop/settings.py"), false);
  assert.ok(profile.paths.sensitive.includes("**/migrations/**"));
  assert.ok(profile.paths.sensitive.includes("shop/pagos/**"));
});

test("rutas: archivos nuevos de pruebas segun el perfil", () => {
  const node = newTestFileMatcher(profileOf("node"));
  assert.equal(node("tests/nuevo.test.mjs"), true);
  assert.equal(node("tests/nuevo.mjs"), false);

  const django = newTestFileMatcher(profileOf("python-django"));
  assert.equal(django("shop/tests/test_precio.py"), true);
  assert.equal(django("shop/tests.py"), true);
  assert.equal(django("shop/conftest.py"), true);
  assert.equal(django("shop/precio.py"), false);
});

test("resumen del perfil: rutas, pruebas y chequeos omitidos", () => {
  const summary = profileSummary(
    profileOf("python-django", { schema_version: 1, skip_checks: ["migrations"] })
  );

  assert.match(summary, /# Perfil del proyecto: python-django/);
  assert.match(summary, /pytest-django/);
  assert.match(summary, /migrations \(omitido por factory\.config\.json\)/);
  assert.match(summary, /`\*\*\/settings\*\.py`/);
});

// ---- Runner ------------------------------------------------------

const qaPolicy = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "qa.json"), "utf8")
);

function runNode(t, files, profile = profileOf("node")) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sf-runner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }

  return runQA(
    root,
    { files: Object.keys(files).map(file => ({ file })) },
    qaPolicy,
    profile
  );
}

const PASSING_TEST = 'import test from "node:test";\ntest("x", () => {});\n';

test("runner: un archivo de pruebas vacio no cuenta como prueba exitosa", t => {
  const result = runNode(t, {
    "src/a.mjs": "export const a = 1;\n",
    "tests/a.test.mjs": "\n",
    "tests/b.test.mjs": PASSING_TEST
  });

  assert.equal(result.passed, false);
  assert.deepEqual(result.issues.map(item => item.kind), ["empty_test_file"]);
  assert.equal(result.issues[0].file, "tests/a.test.mjs");
  assert.equal(result.unit_tests.counts.pass, 1);
});

test("runner: solo archivos vacios tampoco alcanzan el minimo", t => {
  const result = runNode(t, {
    "src/a.mjs": "export const a = 1;\n",
    "tests/a.test.mjs": "\n"
  });

  assert.deepEqual(
    result.issues.map(item => item.kind),
    ["empty_test_file", "insufficient_tests"]
  );
});

test("runner: un chequeo omitido por el override no se ejecuta", t => {
  const result = runNode(
    t,
    {
      "src/a.mjs": "export const a = (;\n",
      "tests/a.test.mjs": PASSING_TEST
    },
    profileOf("node", { schema_version: 1, skip_checks: ["syntax"] })
  );

  assert.equal(result.syntax.results.length, 0);
  assert.deepEqual(result.skipped_checks, ["syntax"]);
});

test("runner: no se descubren pruebas en directorios ocultos ni node_modules", t => {
  const result = runNode(t, {
    "src/a.mjs": "export const a = 1;\n",
    "tests/a.test.mjs": PASSING_TEST,
    "tests/node_modules/x.test.mjs": "throw new Error('no');\n",
    "tests/.cache/y.test.mjs": "throw new Error('no');\n"
  });

  assert.equal(result.passed, true);
  assert.deepEqual(result.unit_tests.files, ["tests/a.test.mjs"]);
});

test("politica QA v2: la version anterior se rechaza", () => {
  assert.equal(isValidQaPolicy(qaPolicy), true);
  assert.equal(isValidQaPolicy({ ...qaPolicy, schema_version: 1 }), false);
  assert.equal(isValidQaPolicy({ ...qaPolicy, max_timeout_ms: 1000 }), false);
});

test("autocorreccion: un entorno incompleto es un motivo tecnico", () => {
  assert.equal(isTechnicalReason("Fallo no corregible: environment_error"), true);
  assert.equal(isTechnicalReason("Fallo no corregible: check_failed"), false);
});

// ---- Parser JUnit ------------------------------------------------

test("junit: pruebas exitosas, fallidas, errores de recoleccion y omitidas", () => {
  const result = parseJunit(junitXml([
    { name: "test_ok" },
    { name: "test_falla", kind: "failure", message: "assert 2 == 3" },
    { classname: "", name: "tests.test_roto", kind: "error", message: "collection failure" },
    { name: "test_fixture", kind: "error", message: "failed on setup with &quot;x&quot;" },
    { name: "test_omitida", kind: "skipped", message: "sin red" }
  ]));

  assert.deepEqual(result.counts, {
    tests: 5, pass: 1, fail: 3, cancelled: 0, skipped: 1, todo: 0
  });
  assert.deepEqual(result.failures.map(item => item.kind), [
    "test_failed", "collection_error", "test_failed"
  ]);
  assert.match(result.failures[0].detail, /^tests\.test_sum::test_falla\nassert 2 == 3/);
  assert.match(result.failures[2].detail, /failed on setup with "x"/);
  assert.deepEqual(result.skipped, ["tests.test_sum::test_omitida: sin red"]);
});

test("junit: XML invalido o contadores incoherentes devuelven null", () => {
  assert.equal(parseJunit("no es xml"), null);
  assert.equal(parseJunit('<testsuite tests="x" failures="0">'), null);
  assert.equal(parseJunit('<testsuite tests="1" failures="2" errors="0" skipped="0">'), null);
  assert.equal(parseJunit("<testsuites></testsuites>"), null);
});
