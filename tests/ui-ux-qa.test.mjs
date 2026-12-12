// UI/UX y QA.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  SOURCE_FILES,
  codeReport,
  markerFiles,
  useMarker,
  qaFinding,
  qaReport,
  securityReport,
  uiUxFinding,
  uiUxReport,
  useRepo
} from "./helpers/factory.mjs";
import { isValidUiUxPolicy } from "../scripts/lib/interface.mjs";

const UI_FILES = {
  ...SOURCE_FILES,
  "src/styles.css": "body { color: #000; }\n"
};

const UI_FILE_LIST = Object.keys(UI_FILES).sort();

function securityPendingWithUi(repo) {
  repo.toCodePending({
    files: UI_FILES,
    report: codeReport({ files_created: UI_FILE_LIST })
  });
  repo.runSecurity(securityReport(UI_FILE_LIST));
  assert.equal(repo.state(), "SECURITY:pending");
}

// ---- UI/UX -------------------------------------------------------

test("UI/UX: se omite sin requerimiento ni archivos de interfaz", t => {
  const repo = useRepo(t);
  const result = repo.toUiUxPending();

  assert.equal(result.decision, "SKIPPED");
  assert.equal(repo.state(), "UI_UX:pending");

  const ux = repo.readTaskFile("ui-ux.json");
  assert.equal(ux.required, false);
  assert.equal(ux.executed, false);
});

test("UI/UX: es requerida si Architect lo indica", t => {
  const repo = useRepo(t);
  repo.toSecurityPending({ planOptions: { uiRequired: true } });
  const result = repo.ok("ui-ux.mjs", ["start", repo.taskId]);

  assert.equal(result.decision, "REQUIRED");
  assert.deepEqual(result.reasons, ["Architect requiere UI/UX."]);
  assert.equal(repo.state(), "UI_UX:running");
});

test("UI/UX: es requerida si hay archivos de interfaz", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  const result = repo.ok("ui-ux.mjs", ["start", repo.taskId]);

  assert.equal(result.decision, "REQUIRED");
  assert.deepEqual(result.interface_files, ["src/styles.css"]);
});

function uiUxFinalize(repo, report) {
  repo.writeTaskFile("ui-ux-report.json", report);
  return repo.run("ui-ux.mjs", ["finalize", repo.taskId]);
}

test("UI/UX: una auditoria sin hallazgos bloqueantes aprueba", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  const result = uiUxFinalize(repo, uiUxReport(UI_FILE_LIST, {
    findings: [uiUxFinding({ severity: "MEDIUM" })]
  }));

  assert.equal(result.status, 0);
  assert.equal(result.json.decision, "PASS");
  assert.equal(repo.state(), "UI_UX:pending");
});

test("UI/UX: un hallazgo HIGH bloquea", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  const result = uiUxFinalize(repo, uiUxReport(UI_FILE_LIST, {
    findings: [uiUxFinding()]
  }));

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "BLOCK");
  assert.equal(repo.state(), "UI_UX:blocked");
});

test("UI/UX: acepta rutas absolutas y bloquea archivos sin revisar", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  const result = uiUxFinalize(repo, uiUxReport([
    repo.path("src/styles.css"),
    repo.path("src/sum.mjs")
  ]));

  assert.equal(result.json.decision, "BLOCK");
  assert.deepEqual(result.json.result.missing_files, ["tests/sum.test.mjs"]);
});

// ---- UI/UX: reglas de diseno movil -------------------------------

function mobileFinding(rule, severity) {
  return uiUxFinding({ id: `UX-${rule}`, category: "RESPONSIVE", rule, severity });
}

test("UI/UX: un incumplimiento movil LOW queda informado y aprueba", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  const result = uiUxFinalize(repo, uiUxReport(UI_FILE_LIST, {
    findings: [mobileFinding("MOB-001", "LOW")]
  }));

  assert.equal(result.json.decision, "PASS");
  assert.equal(result.json.result.counts.LOW, 1);
  assert.deepEqual(result.json.result.severity_adjusted_findings, []);
});

test("UI/UX: la severidad de una regla movil la fija la politica", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);

  // MOB-004 (alto en vh) es HIGH aunque el agente lo informe LOW.
  const result = uiUxFinalize(repo, uiUxReport(UI_FILE_LIST, {
    findings: [mobileFinding("MOB-004", "LOW"), mobileFinding("MOB-003", "HIGH")]
  }));

  assert.equal(result.json.decision, "BLOCK");
  assert.equal(repo.state(), "UI_UX:blocked");

  const ux = repo.readTaskFile("ui-ux.json");
  assert.deepEqual(ux.severity_adjusted_findings, ["UX-MOB-004", "UX-MOB-003"]);
  assert.deepEqual(ux.blocking_findings.map(item => item.id), ["UX-MOB-004"]);
  assert.equal(ux.blocking_findings[0].severity, "HIGH");
  assert.equal(ux.blocking_findings[0].reported_severity, "LOW");
  assert.equal(ux.report.findings[1].severity, "LOW");
  assert.deepEqual(ux.counts, { CRITICAL: 0, HIGH: 1, MEDIUM: 0, LOW: 1, INFO: 0 });

  // El bloqueo por una regla movil es corregible.
  const remediation = repo.run("remediation.mjs", [repo.taskId]);
  assert.equal(remediation.json.decision, "RETRY", remediation.stdout + remediation.stderr);
});

test("UI/UX: una regla movil inexistente invalida el informe", t => {
  const repo = useRepo(t);
  securityPendingWithUi(repo);
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  const result = uiUxFinalize(repo, uiUxReport(UI_FILE_LIST, {
    findings: [mobileFinding("MOB-999", "LOW")]
  }));

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Regla de diseno movil desconocida: MOB-999/);
  assert.equal(repo.state(), "UI_UX:failed");
});

test("UI/UX: una politica sin reglas moviles validas se rechaza", () => {
  const policy = JSON.parse(
    fs.readFileSync(new URL("../policies/ui-ux.json", import.meta.url), "utf8")
  );

  assert.equal(isValidUiUxPolicy(policy), true);

  for (const mobile_design of [
    undefined,
    { scope: "x", rules: [] },
    { scope: "", rules: [{ id: "MOB-001", severity: "LOW", rule: "x" }] },
    { scope: "x", rules: [{ id: "MOB-1", severity: "LOW", rule: "x" }] },
    { scope: "x", rules: [{ id: "MOB-001", severity: "BAJA", rule: "x" }] },
    { scope: "x", rules: [{ id: "MOB-001", severity: "LOW", rule: " " }] },
    {
      scope: "x",
      rules: [
        { id: "MOB-001", severity: "LOW", rule: "x" },
        { id: "MOB-001", severity: "HIGH", rule: "y" }
      ]
    }
  ]) {
    assert.equal(
      isValidUiUxPolicy({ ...policy, mobile_design }),
      false,
      JSON.stringify(mobile_design)
    );
  }
});

// ---- QA ----------------------------------------------------------

test("QA: con pruebas exitosas pide la revision del agente", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.ok("qa.mjs", ["start", repo.taskId]);

  assert.equal(result.decision, "REVIEW_REQUIRED");
  assert.equal(result.unit_tests.executed, true);
  assert.equal(result.unit_tests.counts.pass, 1);
  assert.equal(repo.state(), "QA:running");
});

test("QA: una evaluacion completa aprueba", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa();

  assert.equal(result.status, 0);
  assert.equal(result.json.decision, "PASS");
  assert.equal(repo.state(), "QA:pending");
});

test("QA: pruebas fallidas bloquean sin invocar al agente", t => {
  const marker = useMarker(t);
  const repo = useRepo(t);
  repo.toUiUxPending({ files: markerFiles(marker) });

  // Las pruebas pasaron en CODE; el marcador las hace fallar en QA.
  fs.writeFileSync(marker, "");
  const result = repo.run("qa.mjs", ["start", repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "BLOCK");
  assert.equal(result.json.result.agent_executed, false);
  assert.ok(result.json.result.violations.includes("Existen pruebas fallidas."));
  assert.deepEqual(
    result.json.result.issues.map(issue => issue.kind),
    ["test_failed"]
  );
  assert.equal(repo.state(), "QA:blocked");
});

test("QA: un criterio [auto] sin verificar bloquea", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    acceptance_criteria: [{
      id: "CA1",
      criterion: "CA1",
      status: "NOT_VERIFIED",
      evidence: "Sin navegador."
    }]
  }));

  assert.equal(result.json.decision, "BLOCK");
  assert.equal(result.json.result.unmet_criteria.length, 1);
  assert.equal(repo.state(), "QA:blocked");
});

test("QA: un hallazgo MEDIUM bloquea", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    findings: [qaFinding()]
  }));

  assert.equal(result.json.decision, "BLOCK");
  assert.deepEqual(
    result.json.result.blocking_findings.map(item => item.id),
    ["QA-001"]
  );
});

test("QA: un hallazgo LOW no bloquea", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(qaReport(repo.changedFiles(), {
    findings: [qaFinding({ severity: "LOW" })]
  }));

  assert.equal(result.json.decision, "PASS");
});

test("QA: acepta rutas absolutas en files_reviewed", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(
    qaReport(repo.changedFiles().map(file => repo.path(file)))
  );

  assert.equal(result.json.decision, "PASS");
  assert.deepEqual(result.json.result.missing_files, []);
});

test("QA: una evaluacion FAILED termina en error", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(
    qaReport(repo.changedFiles(), { assessment_status: "FAILED" })
  );

  assert.equal(result.json.decision, "ERROR");
  assert.equal(repo.state(), "QA:failed");
});

test("QA: exige criterios de aceptacion evaluados", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const result = repo.runQa(
    qaReport(repo.changedFiles(), { acceptance_criteria: [] })
  );

  assert.equal(result.status, 1);
  assert.match(result.json.error, /No existen criterios de aceptacion evaluados/);
  assert.equal(repo.state(), "QA:failed");
});
