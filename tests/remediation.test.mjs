// F3 y F3.1: pruebas en CODE y autocorreccion desde CODE, UI/UX, QA y REVIEWER.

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

test("CODE -> ESCALATE: un informe BLOCKED no es corregible", t => {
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

  assert.equal(result.json.decision, "ESCALATE");
  assert.ok(result.json.reasons.includes("CODE informo BLOCKED."));
  assert.equal(repo.state(), "CODE:blocked");
});

test("CODE -> ESCALATE: las violaciones de politica no son corregibles", t => {
  const repo = useRepo(t);
  repo.toBuilderPending();
  repo.ok("update-task.mjs", [repo.taskId, "CODE", "running"]);
  repo.writeSources();
  repo.write("config.json", "{}\n");
  repo.writeTaskFile("code-report.json", codeReport());
  repo.run("finalize-code.mjs", [repo.taskId]);

  const result = remediate(repo);

  assert.equal(result.json.decision, "ESCALATE");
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

  assert.equal(result.json.decision, "ESCALATE");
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

// ---- Autocorreccion desde REVIEWER (F3.1) -----------------------

function reviewerBlocked(t, repo, findings) {
  const codex = createFakeCodex({
    report: reviewerReport(repo.changedFiles(), { findings })
  });
  t.after(() => codex.cleanup());
  return repo.run("reviewer.mjs", [repo.taskId], { env: codex.env });
}

// Despues de una correccion, repite todas las etapas hasta REVIEWER.
function reauditUntilReviewer(t, repo, findings = []) {
  assert.equal(repo.runSecurity().json.result.decision, "PASS");
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  assert.equal(repo.runQa().json.decision, "PASS");
  return reviewerBlocked(t, repo, findings);
}

function reviewFinding(overrides = {}) {
  return securityFinding({
    id: "REV-001",
    severity: "MEDIUM",
    category: "CORRECTNESS",
    ...overrides
  });
}

test("REVIEWER -> CODE: un hallazgo MEDIUM se corrige y se repite todo", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  reviewerBlocked(t, repo, [reviewFinding()]);
  assert.equal(repo.state(), "REVIEWER:blocked");

  const retry = remediate(repo);
  assert.equal(retry.json.decision, "RETRY");
  assert.equal(retry.json.source_stage, "REVIEWER");
  assert.equal(repo.state(), "CODE:running");

  for (const name of [
    "code.json", "security.json", "qa.json",
    "reviewer.json", "reviewer-report.json", "reviewer-snapshot.json"
  ]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/000/${name}`)), name);
    assert.ok(!fs.existsSync(repo.taskFile(name)), name);
  }

  assert.deepEqual(
    repo.readTaskFile("fix-plan.json").findings.map(item => item.id),
    ["REV-001"]
  );

  assert.equal(fix(repo, { "src/sum.mjs": FIXED_SUM }).status, 0);

  const review = reauditUntilReviewer(t, repo);
  assert.equal(review.json.decision, "PASS");
  assert.equal(repo.state(), "REVIEWER:pending");
  assert.equal(repo.task().attempt, 1);
});

test("REVIEWER -> CODE: normaliza rutas absolutas en los hallazgos", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  reviewerBlocked(t, repo, [
    reviewFinding({ file: `${repo.root}/src/sum.mjs` })
  ]);

  const retry = remediate(repo);

  assert.equal(retry.json.decision, "RETRY");
  assert.equal(
    repo.readTaskFile("fix-plan.json").findings[0].file,
    "src/sum.mjs"
  );
});

test("REVIEWER -> ESCALATE: un hallazgo CRITICAL requiere revision humana", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  reviewerBlocked(t, repo, [reviewFinding({ severity: "CRITICAL" })]);

  const result = remediate(repo);

  assert.equal(result.json.decision, "ESCALATE");
  assert.ok(result.json.reasons.includes("Requiere revision humana: REV-001"));
  assert.equal(repo.state(), "REVIEWER:blocked");
});

test("REVIEWER -> ESCALATE: un hallazgo repetido tras la correccion no se reintenta", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  reviewerBlocked(t, repo, [reviewFinding()]);
  assert.equal(remediate(repo).json.decision, "RETRY");
  assert.equal(fix(repo, { "src/sum.mjs": FIXED_SUM }).status, 0);

  // Codex vuelve a informar el mismo problema con otro id y otra linea.
  const review = reauditUntilReviewer(t, repo, [
    reviewFinding({ id: "REV-007", line: 2, description: "Otra redaccion." })
  ]);
  assert.equal(review.json.decision, "BLOCK");

  const result = remediate(repo);

  assert.equal(result.json.decision, "ESCALATE");
  assert.ok(result.json.reasons.includes(
    "Problema repetido tras una correccion: " +
    "finding:REVIEWER:src/sum.mjs:CORRECTNESS"
  ));
  assert.equal(repo.task().attempt, 1);
});

test("REVIEWER -> CODE: un hallazgo distinto tras la correccion se reintenta", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  reviewerBlocked(t, repo, [reviewFinding()]);
  assert.equal(remediate(repo).json.decision, "RETRY");
  assert.equal(fix(repo, { "src/sum.mjs": FIXED_SUM }).status, 0);

  reauditUntilReviewer(t, repo, [reviewFinding({ category: "PERFORMANCE" })]);

  const retry = remediate(repo);

  assert.equal(retry.json.decision, "RETRY");
  assert.equal(retry.json.attempt, 2);
  assert.ok(fs.existsSync(repo.taskFile("attempts/001/reviewer.json")));

  const history = repo.readTaskFile("remediation.json").history;
  assert.deepEqual(history.map(entry => entry.source_stage), ["REVIEWER", "REVIEWER"]);
  assert.deepEqual(history[1].signatures, [
    "finding:REVIEWER:src/sum.mjs:PERFORMANCE"
  ]);
});

test("un fallo de prueba repetido tras la correccion detiene el flujo", t => {
  const repo = useRepo(t);
  codeBlockedByTests(repo);
  assert.equal(remediate(repo).json.decision, "RETRY");

  // La correccion no arregla la prueba.
  const again = fix(repo, { "src/sum.mjs": BROKEN_SUM.replace("a - b", "a - b - 0") });
  assert.equal(again.status, 1);
  assert.equal(repo.state(), "CODE:blocked");

  const result = remediate(repo);

  assert.equal(result.json.decision, "ESCALATE");
  assert.ok(
    result.json.reasons.some(reason =>
      reason.startsWith("Problema repetido tras una correccion: test:test_failed:")
    ),
    result.json.reasons.join("\n")
  );
});

// ---- Contexto de la correccion: historial, diff y pruebas existentes --

test("fix-plan: incluye las pruebas existentes, el historial y el diff de la ultima correccion", t => {
  const repo = useRepo(t);
  repo.commit({
    "tests/legado.test.mjs": '// Cubre sum.mjs\nimport test from "node:test";\ntest("legado", () => {});\n',
    "tests/otro.test.mjs": 'import test from "node:test";\ntest("otro", () => {});\n',
    "docs/nota.md": "No es una prueba.\n"
  }, "pruebas existentes");
  repo.toQaPending();
  reviewerBlocked(t, repo, [reviewFinding()]);
  assert.equal(remediate(repo).json.decision, "RETRY");

  // Primera correccion: sin historial ni diff, con las pruebas existentes.
  const first = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(first.previous_corrections, []);
  assert.equal(first.last_correction, null);
  assert.ok(!fs.existsSync(repo.taskFile("last-correction.diff")));
  assert.deepEqual(Object.keys(first.previous_baseline).sort(), ["src/sum.mjs", "tests/sum.test.mjs"]);
  assert.equal(first.existing_tests.total, 2);
  assert.deepEqual(first.existing_tests.files, [
    { file: "tests/legado.test.mjs", kind: "unit", related: true },
    { file: "tests/otro.test.mjs", kind: "unit", related: false }
  ]);
  assert.ok(first.constraints.some(item => /existing_tests/.test(item)));

  assert.equal(fix(repo, { "src/sum.mjs": FIXED_SUM }, {
    summary: "Corregido REV-001 invirtiendo los operandos."
  }).status, 0);
  reauditUntilReviewer(t, repo, [reviewFinding({ id: "REV-002", category: "PERFORMANCE" })]);
  assert.equal(remediate(repo).json.decision, "RETRY");

  // Segunda correccion: historial de la primera y su diff.
  const second = repo.readTaskFile("fix-plan.json");
  assert.equal(second.previous_corrections.length, 1);

  const [entry] = second.previous_corrections;
  assert.equal(entry.attempt, 1);
  assert.equal(entry.source_stage, "REVIEWER");
  assert.deepEqual(entry.problems, ["REV-001 MEDIUM src/sum.mjs:1: Descripcion."]);
  assert.equal(entry.code_response.summary, "Corregido REV-001 invirtiendo los operandos.");
  assert.deepEqual(entry.code_response.files_modified, ["src/sum.mjs"]);

  assert.deepEqual(second.last_correction.files, { "src/sum.mjs": "modified" });
  assert.equal(second.last_correction.diff_file, repo.taskFile("last-correction.diff"));

  const diff = fs.readFileSync(repo.taskFile("last-correction.diff"), "utf8");
  assert.match(diff, /### src\/sum\.mjs/);
  assert.match(diff, /-  return a \+ b;/);
  assert.match(diff, /\+  return b \+ a;/);

  // Tercera correccion: el diff anterior se archiva y el nuevo solo
  // muestra lo que cambio en la segunda.
  assert.equal(fix(repo, {
    "src/sum.mjs": FIXED_SUM,
    "tests/extra.test.mjs": 'import test from "node:test";\ntest("extra", () => {});\n'
  }, { files_created: ["tests/extra.test.mjs"], files_modified: [] }).status, 0);
  // En la revision repetida, el hallazgo esta en lo cambiado (archivo nuevo).
  reauditUntilReviewer(t, repo, [
    reviewFinding({ id: "REV-003", category: "TESTS", file: "tests/extra.test.mjs" })
  ]);
  assert.equal(remediate(repo).json.decision, "RETRY");

  assert.ok(fs.existsSync(repo.taskFile("attempts/002/last-correction.diff")));

  const third = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(third.previous_corrections.map(item => item.attempt), [1, 2]);
  assert.deepEqual(third.last_correction.files, { "tests/extra.test.mjs": "new" });
  assert.match(
    fs.readFileSync(repo.taskFile("last-correction.diff"), "utf8"),
    /### tests\/extra\.test\.mjs\n\(archivo creado en la ultima correccion\)/
  );
});

// ---- Hallazgos opcionales y conflictos del plan -----------------------

const PLAN_CONFLICT = {
  requirement: "RF8: transicion al aparecer",
  conflict: "tests/tema.test.mjs prohibe transiciones",
  evidence: "Prueba 'ninguna transicion' en la linea 12."
};

test("fix-plan: los hallazgos que no bloquearon llegan como opcionales", t => {
  const repo = useRepo(t);
  repo.toUiUxPending({ report: codeReport({ plan_conflicts: [PLAN_CONFLICT] }) });
  assert.equal(repo.runQa(qaReport(repo.changedFiles(), {
    findings: [
      qaFinding({ id: "QA-001", severity: "LOW", description: "Mejora menor." }),
      qaFinding({ id: "QA-002", severity: "INFO" })
    ]
  })).json.decision, "PASS");

  reviewerBlocked(t, repo, [
    reviewFinding(),
    reviewFinding({ id: "REV-002", severity: "LOW", category: "STYLE", description: "Nombre poco claro." })
  ]);
  assert.equal(remediate(repo).json.decision, "RETRY");

  const plan = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(plan.findings.map(item => item.id), ["REV-001"]);
  assert.deepEqual(
    plan.optional_findings.map(item => [item.stage, item.id, item.severity]),
    [["QA", "QA-001", "LOW"], ["REVIEWER", "REV-002", "LOW"]]
  );
  assert.equal(plan.optional_findings[1].description, "Nombre poco claro.");
  assert.equal(plan.optional_findings[1].recommendation, "Recomendacion.");
  assert.ok(plan.constraints.some(item => /optional_findings son opcionales/.test(item)));

  // El conflicto declarado en el intento llega a la correccion.
  assert.deepEqual(plan.plan_conflicts, [PLAN_CONFLICT]);

  // Los opcionales no cuentan para detectar problemas repetidos.
  assert.deepEqual(
    repo.readTaskFile("remediation.json").history[0].signatures,
    ["finding:REVIEWER:src/sum.mjs:CORRECTNESS"]
  );
});

test("fix-plan: una correccion desde CODE no tiene opcionales", t => {
  const repo = useRepo(t);
  codeBlockedByTests(repo);
  assert.equal(remediate(repo).json.decision, "RETRY");

  const plan = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(plan.optional_findings, []);
  assert.deepEqual(plan.plan_conflicts, []);
});
