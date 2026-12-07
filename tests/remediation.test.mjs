// F3: pruebas en CODE y autocorreccion desde CODE, UI/UX y QA.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SOURCE_FILES,
  codeReport,
  createFakeCodex,
  markerFiles,
  qaFinding,
  qaReport,
  reviewerReport,
  securityFinding,
  securityReport,
  uiUxFinding,
  uiUxReport,
  useMarker,
  useRepo
} from "./helpers/factory.mjs";

const BROKEN_SUM = "export function sum(a, b) {\n  return a - b;\n}\n";
const FIXED_SUM = "export function sum(a, b) {\n  return b + a;\n}\n";

// Corrige archivos en modo de correccion y finaliza CODE.
function fix(repo, files, report = {}) {
  repo.writeSources(files);
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: [],
    files_modified: Object.keys(files),
    ...report
  }));
  return repo.run("finalize-code.mjs", [repo.taskId]);
}

function remediate(repo) {
  return repo.run("remediation.mjs", [repo.taskId]);
}

function codeBlockedByTests(repo) {
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources({ ...SOURCE_FILES, "src/sum.mjs": BROKEN_SUM });
  repo.writeTaskFile("code-report.json", codeReport());
  return repo.run("finalize-code.mjs", [repo.taskId]);
}

// ---- Pruebas en CODE ---------------------------------------------

test("CODE: ejecuta las pruebas y registra el resultado", t => {
  const repo = useRepo(t);
  repo.toCodePending();

  const tests = repo.readTaskFile("code.json").tests;

  assert.equal(tests.executed, true);
  assert.equal(tests.passed, true);
  assert.equal(tests.unit_tests.counts.pass, 1);
  assert.equal(tests.integrity.passed, true);
});

test("CODE: una prueba fallida bloquea antes de SECURITY", t => {
  const repo = useRepo(t);
  const result = codeBlockedByTests(repo);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "CODE:blocked");

  const tests = result.json.result.tests;
  assert.equal(tests.passed, false);
  assert.deepEqual(
    tests.issues.map(issue => issue.kind),
    ["test_failed", "insufficient_tests"]
  );
  assert.match(tests.issues[0].detail, /not ok \d+ - suma/);
});

test("CODE: JavaScript sin pruebas bloquea", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources({ "src/sum.mjs": SOURCE_FILES["src/sum.mjs"] });
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: ["src/sum.mjs"],
    tests_created: []
  }));
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(repo.state(), "CODE:blocked");
  assert.deepEqual(
    result.json.result.tests.issues.map(issue => issue.kind),
    ["missing_tests"]
  );
});

test("CODE: no ejecuta pruebas si la validacion de archivos falla", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources();
  repo.write("config.json", "{}\n");
  repo.writeTaskFile("code-report.json", codeReport());
  const result = repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(repo.state(), "CODE:blocked");
  assert.equal(result.json.result.tests.executed, false);
});

// ---- Autocorreccion desde CODE -----------------------------------

test("CODE -> CODE: la correccion de una prueba fallida sigue el flujo", t => {
  const repo = useRepo(t);
  codeBlockedByTests(repo);

  const retry = remediate(repo);
  assert.equal(retry.status, 0);
  assert.equal(retry.json.decision, "RETRY");
  assert.equal(retry.json.source_stage, "CODE");
  assert.equal(repo.state(), "CODE:running");

  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.equal(fixPlan.source_stage, "CODE");
  assert.equal(fixPlan.test_failures[0].kind, "test_failed");
  assert.match(fixPlan.test_failures[0].detail, /not ok/);
  assert.deepEqual(fixPlan.findings, []);

  assert.ok(fs.existsSync(repo.taskFile("attempts/000/code.json")));
  assert.ok(!fs.existsSync(repo.taskFile("code.json")));

  const fixed = fix(repo, { "src/sum.mjs": FIXED_SUM });
  assert.equal(fixed.status, 0);
  assert.equal(repo.state(), "CODE:pending");

  const audit = repo.runSecurity();
  assert.equal(audit.json.result.decision, "PASS");
  assert.equal(audit.json.result.attempt, 1);
});

test("CODE -> CODE: puede crear archivos de prueba nuevos", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources({ "src/sum.mjs": SOURCE_FILES["src/sum.mjs"] });
  repo.writeTaskFile("code-report.json", codeReport({ tests_created: [] }));
  repo.run("finalize-code.mjs", [repo.taskId]);

  assert.equal(remediate(repo).json.decision, "RETRY");

  const fixed = fix(repo, {
    "tests/sum.test.mjs": SOURCE_FILES["tests/sum.test.mjs"]
  });

  assert.equal(fixed.status, 0);
  assert.equal(repo.state(), "CODE:pending");
});

test("CODE -> CODE: no puede crear otros archivos nuevos", t => {
  const repo = useRepo(t);
  codeBlockedByTests(repo);
  remediate(repo);

  const fixed = fix(repo, {
    "src/sum.mjs": FIXED_SUM,
    "src/extra.mjs": "export const extra = 1;\n"
  });

  assert.equal(fixed.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
  assert.ok(
    fixed.json.result.validation.violations.includes(
      "Archivo fuera de la correccion autorizada: src/extra.mjs"
    )
  );
});

test("CODE -> STOP: un informe BLOCKED no es corregible", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources();
  repo.writeTaskFile("code-report.json", codeReport({
    status: "BLOCKED",
    blockers: ["El plan es ambiguo."]
  }));
  repo.run("finalize-code.mjs", [repo.taskId]);

  const result = remediate(repo);

  assert.equal(result.json.decision, "STOP");
  assert.ok(result.json.reasons.includes("CODE informo BLOCKED."));
  assert.equal(repo.state(), "CODE:blocked");
});

test("CODE -> STOP: las violaciones de politica no son corregibles", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources();
  repo.write("config.json", "{}\n");
  repo.writeTaskFile("code-report.json", codeReport());
  repo.run("finalize-code.mjs", [repo.taskId]);

  const result = remediate(repo);

  assert.equal(result.json.decision, "STOP");
  assert.ok(result.json.reasons.includes("Violaciones de la politica de archivos."));
});

// ---- Autocorreccion desde UI/UX ----------------------------------

const UI_FILES = {
  ...SOURCE_FILES,
  "src/styles.css": ":focus { outline-color: #f59e0b; }\n"
};

test("UI/UX -> CODE: un hallazgo HIGH se corrige y se reaudita todo", t => {
  const repo = useRepo(t);
  repo.toSecurityPending({
    files: UI_FILES,
    report: codeReport({ files_created: Object.keys(UI_FILES) })
  });
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  repo.writeTaskFile("ui-ux-report.json", uiUxReport(repo.changedFiles(), {
    findings: [uiUxFinding()]
  }));
  repo.run("ui-ux.mjs", ["finalize", repo.taskId]);
  assert.equal(repo.state(), "UI_UX:blocked");

  const retry = remediate(repo);
  assert.equal(retry.json.decision, "RETRY");
  assert.equal(retry.json.source_stage, "UI_UX");

  for (const name of ["code.json", "security.json", "ui-ux.json"]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/000/${name}`)), name);
    assert.ok(!fs.existsSync(repo.taskFile(name)), name);
  }

  const fixed = fix(repo, {
    "src/styles.css": ":focus { outline-color: #1e3a8a; }\n"
  });
  assert.equal(fixed.status, 0);

  assert.equal(repo.runSecurity().json.result.decision, "PASS");
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  repo.writeTaskFile("ui-ux-report.json", uiUxReport(repo.changedFiles()));
  const ux = repo.run("ui-ux.mjs", ["finalize", repo.taskId]);

  assert.equal(ux.json.decision, "PASS");
  assert.equal(repo.runQa().json.decision, "PASS");
  assert.equal(repo.task().attempt, 1);
});

// ---- Autocorreccion desde QA -------------------------------------

test("QA -> CODE: un criterio NOT_MET se corrige", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [{
      id: "CA1",
      criterion: "CA1: la suma devuelve el total.",
      status: "NOT_MET",
      evidence: "Falta un caso."
    }]
  }));
  assert.equal(repo.state(), "QA:blocked");

  const retry = remediate(repo);
  assert.equal(retry.json.decision, "RETRY");
  assert.equal(retry.json.source_stage, "QA");

  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.equal(fixPlan.unmet_criteria[0].status, "NOT_MET");

  for (const name of ["qa.json", "qa-execution.json", "ui-ux.json"]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/000/${name}`)), name);
  }

  fix(repo, { "src/sum.mjs": FIXED_SUM });
  repo.runSecurity();
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);

  assert.equal(repo.runQa().json.decision, "PASS");
  assert.equal(repo.state(), "QA:pending");
});

test("QA -> CODE: un hallazgo MEDIUM se corrige", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  repo.runQa(qaReport(repo.changedFiles(), { findings: [qaFinding()] }));

  const retry = remediate(repo);

  assert.equal(retry.json.decision, "RETRY");
  assert.deepEqual(
    repo.readTaskFile("fix-plan.json").findings.map(item => item.id),
    ["QA-001"]
  );
});

test("QA -> CODE: un bloqueo del runner se corrige", t => {
  const repo = useRepo(t);
  const marker = useMarker(t);
  repo.toUiUxPending({ files: markerFiles(marker) });
  fs.writeFileSync(marker, "");
  repo.run("qa.mjs", ["start", repo.taskId]);
  assert.equal(repo.state(), "QA:blocked");

  const retry = remediate(repo);

  assert.equal(retry.json.decision, "RETRY");
  assert.equal(
    repo.readTaskFile("fix-plan.json").test_failures[0].kind,
    "test_failed"
  );
});

test("QA -> CODE: un criterio [auto] sin verificar se corrige", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [{
      id: "CA1",
      criterion: "CA1: la suma devuelve el total.",
      status: "NOT_VERIFIED",
      evidence: "Ninguna prueba cubre el criterio."
    }]
  }));

  const result = remediate(repo);

  assert.equal(result.json.decision, "RETRY");
  assert.deepEqual(
    repo.readTaskFile("fix-plan.json").unmet_criteria.map(item => item.id),
    ["CA1"]
  );
});

// ---- Presupuesto, versiones y autorizacion -----------------------

test("el presupuesto de 3 reintentos es compartido entre etapas", t => {
  const repo = useRepo(t);

  // 1: CODE
  codeBlockedByTests(repo);
  assert.equal(remediate(repo).json.decision, "RETRY");
  fix(repo, { "src/sum.mjs": FIXED_SUM });

  // 2: SECURITY
  repo.runSecurity(securityReport(repo.changedFiles(), {
    findings: [securityFinding()]
  }));
  assert.equal(remediate(repo).json.source_stage, "SECURITY");
  fix(repo, {
    "src/sum.mjs": "export function sum(a, b) {\n  return Number(a) + Number(b);\n}\n"
  });

  // 3: QA
  repo.runSecurity();
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  repo.runQa(qaReport(repo.changedFiles(), { findings: [qaFinding()] }));
  assert.equal(remediate(repo).json.source_stage, "QA");
  fix(repo, {
    "src/sum.mjs": "export function sum(a, b) {\n  return +a + +b;\n}\n"
  });

  // 4: se agota el presupuesto
  repo.runSecurity(securityReport(repo.changedFiles(), {
    findings: [securityFinding()]
  }));
  const result = remediate(repo);

  assert.equal(result.json.decision, "STOP");
  assert.ok(result.json.reasons.includes("Limite de reintentos alcanzado."));
  assert.equal(result.json.retries_used, 3);

  const history = repo.readTaskFile("remediation.json").history;
  assert.deepEqual(
    history.map(entry => entry.source_stage),
    ["CODE", "SECURITY", "QA"]
  );
});

test("una tarea con autocorreccion v1 se detiene", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.runSecurity(securityReport(repo.changedFiles(), {
    findings: [securityFinding()]
  }));
  repo.writeTaskFile("remediation.json", {
    schema_version: 1,
    task_id: repo.taskId,
    retries_used: 0,
    history: []
  });

  const result = remediate(repo);

  assert.equal(result.json.decision, "STOP");
  assert.match(result.json.reasons[0], /version anterior de la autocorreccion/);
});

test("update-task rechaza volver a CODE sin autorizacion", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  repo.runQa(qaReport(repo.changedFiles(), { findings: [qaFinding()] }));

  const result = repo.run("update-task.mjs", [repo.taskId, "CODE", "running"]);

  assert.equal(result.status, 1);
  assert.equal(repo.state(), "QA:blocked");
});

test("REVIEWER bloqueado no es corregible", t => {
  const repo = useRepo(t);
  repo.toQaPending();

  const codex = createFakeCodex({
    report: reviewerReport(repo.changedFiles(), {
      findings: [securityFinding({ id: "REV-001" })]
    })
  });
  t.after(() => codex.cleanup());
  repo.run("reviewer.mjs", [repo.taskId], { env: codex.env });
  assert.equal(repo.state(), "REVIEWER:blocked");

  const result = remediate(repo);

  assert.equal(result.json.decision, "ERROR");
  assert.match(result.json.error, /no esta bloqueada en una etapa corregible/);

  const transition = repo.run("update-task.mjs", [repo.taskId, "CODE", "running"]);
  assert.match(transition.json.error, /Transicion no permitida/);
});
