// SECURITY y autocorreccion.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  codeReport,
  securityFinding,
  securityReport,
  useRepo
} from "./helpers/factory.mjs";

test("SECURITY: start registra el snapshot y los archivos a revisar", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.ok("security.mjs", ["start", repo.taskId]);

  assert.equal(repo.state(), "SECURITY:running");
  assert.deepEqual(result.files_to_review, repo.changedFiles());
  assert.ok(fs.existsSync(repo.taskFile("security-snapshot.json")));
});

test("SECURITY: start exige CODE/pending", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.ok("security.mjs", ["start", repo.taskId]);
  const result = repo.run("security.mjs", ["start", repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /no esta preparada para SECURITY/);
});

test("SECURITY: start rechaza cambios posteriores a CODE", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.write("src/sum.mjs", "export const sum = 0;\n");
  const result = repo.run("security.mjs", ["start", repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /difiere de la implementacion validada/);
  assert.equal(repo.state(), "CODE:pending");
});

test("SECURITY: una auditoria completa sin hallazgos aprueba", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity();

  assert.equal(result.status, 0);
  assert.equal(result.json.result.decision, "PASS");
  assert.equal(repo.state(), "SECURITY:pending");

  const build = repo.readTaskFile("build.json");
  assert.deepEqual(build.specialists, ["CODE", "SECURITY"]);
});

test("SECURITY: acepta rutas absolutas en files_reviewed", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(
    securityReport(repo.changedFiles().map(file => repo.path(file)))
  );

  assert.equal(result.json.result.decision, "PASS");
  assert.deepEqual(result.json.result.missing_files, []);
  assert.deepEqual(
    result.json.result.files_reviewed_normalized,
    repo.changedFiles()
  );
});

test("SECURITY: hallazgos bloqueantes bloquean", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(
    securityReport(repo.changedFiles(), {
      findings: [
        securityFinding({ id: "SEC-001", severity: "MEDIUM" }),
        securityFinding({ id: "SEC-002", severity: "LOW" })
      ]
    })
  );

  assert.equal(result.status, 1);
  assert.equal(result.json.result.decision, "BLOCK");
  assert.deepEqual(
    result.json.result.blocking_findings.map(item => item.id),
    ["SEC-001"]
  );
  assert.equal(result.json.result.counts.LOW, 1);
  assert.equal(repo.state(), "SECURITY:blocked");
});

test("SECURITY: hallazgos no bloqueantes aprueban", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(
    securityReport(repo.changedFiles(), {
      findings: [securityFinding({ severity: "LOW" })]
    })
  );

  assert.equal(result.json.result.decision, "PASS");
});

test("SECURITY: archivos sin revisar bloquean", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(securityReport(["src/sum.mjs"]));

  assert.equal(result.json.result.decision, "BLOCK");
  assert.deepEqual(result.json.result.missing_files, ["tests/sum.test.mjs"]);
});

test("SECURITY: una auditoria INCOMPLETE bloquea", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(
    securityReport(repo.changedFiles(), { audit_status: "INCOMPLETE" })
  );

  assert.equal(result.json.result.decision, "BLOCK");
});

test("SECURITY: una auditoria FAILED termina en error", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  const result = repo.runSecurity(
    securityReport(repo.changedFiles(), { audit_status: "FAILED" })
  );

  assert.equal(result.json.result.decision, "ERROR");
  assert.equal(repo.state(), "SECURITY:failed");
});

test("SECURITY: cambios durante la auditoria rompen la integridad", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.ok("security.mjs", ["start", repo.taskId]);
  repo.write("src/sum.mjs", "export const sum = 0;\n");
  repo.writeTaskFile("security-report.json", securityReport(repo.changedFiles()));
  const result = repo.run("security.mjs", ["finalize", repo.taskId]);

  assert.equal(result.json.result.decision, "BLOCK");
  assert.equal(result.json.result.integrity.passed, false);
});

test("SECURITY: un informe invalido marca la etapa como failed", t => {
  const repo = useRepo(t);
  repo.toCodePending();
  repo.ok("security.mjs", ["start", repo.taskId]);
  repo.writeTaskFile(
    "security-report.json",
    securityReport(repo.changedFiles(), { summary: "" })
  );
  const result = repo.run("security.mjs", ["finalize", repo.taskId]);

  assert.equal(result.status, 1);
  assert.match(result.json.error, /Resumen de auditoria invalido/);
  assert.equal(repo.state(), "SECURITY:failed");
});

// ---- Autocorreccion ---------------------------------------------

function securityBlocked(repo, finding = securityFinding()) {
  repo.toCodePending();
  repo.runSecurity(
    securityReport(repo.changedFiles(), { findings: [finding] })
  );
  assert.equal(repo.state(), "SECURITY:blocked");
}

test("remediation: un hallazgo corregible autoriza un reintento", t => {
  const repo = useRepo(t);
  securityBlocked(repo);
  const result = repo.ok("remediation.mjs", [repo.taskId]);

  assert.equal(result.decision, "RETRY");
  assert.equal(result.attempt, 1);
  assert.equal(repo.state(), "CODE:running");
  assert.equal(repo.task().attempt, 1);

  const fixPlan = repo.readTaskFile("fix-plan.json");
  assert.deepEqual(fixPlan.allowed_files, repo.changedFiles());
  assert.deepEqual(fixPlan.findings.map(item => item.id), ["SEC-001"]);

  const remediation = repo.readTaskFile("remediation.json");
  assert.equal(remediation.status, "in_progress");
  assert.equal(remediation.retries_used, 1);

  for (const name of ["code.json", "security.json", "security-report.json"]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/000/${name}`)));
    assert.ok(!fs.existsSync(repo.taskFile(name)));
  }
});

test("remediation: un hallazgo CRITICAL requiere revision humana", t => {
  const repo = useRepo(t);
  securityBlocked(repo, securityFinding({ severity: "CRITICAL" }));
  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "ESCALATE");
  assert.ok(result.json.reasons.includes("Requiere revision humana: SEC-001"));
  assert.equal(repo.state(), "SECURITY:blocked");
});

test("remediation: hallazgos fuera de los archivos modificados detienen", t => {
  const repo = useRepo(t);
  securityBlocked(repo, securityFinding({ file: "README.md" }));
  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.json.decision, "ESCALATE");
});

test("remediation: exige una etapa bloqueada", t => {
  const repo = useRepo(t);
  repo.toSecurityPending();
  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "ERROR");
  assert.match(result.json.error, /no esta bloqueada en una etapa corregible/);
});

function fixAndFinalize(repo, content) {
  repo.write("src/sum.mjs", content);
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: [],
    files_modified: ["src/sum.mjs"]
  }));
  return repo.run("finalize-code.mjs", [repo.taskId]);
}

test("remediation: el ciclo completo vuelve a auditar y aprueba", t => {
  const repo = useRepo(t);
  securityBlocked(repo);
  repo.ok("remediation.mjs", [repo.taskId]);

  const fix = fixAndFinalize(
    repo,
    "export function sum(a, b) {\n  return Number(a) + Number(b);\n}\n"
  );

  assert.equal(fix.status, 0);
  assert.equal(repo.state(), "CODE:pending");
  assert.equal(repo.readTaskFile("code.json").attempt, 1);

  const audit = repo.runSecurity();
  assert.equal(audit.json.result.decision, "PASS");
  assert.equal(audit.json.result.attempt, 1);
  assert.equal(repo.state(), "SECURITY:pending");
});

test("remediation: una correccion sin cambios reales bloquea CODE", t => {
  const repo = useRepo(t);
  securityBlocked(repo);
  repo.ok("remediation.mjs", [repo.taskId]);
  const fix = fixAndFinalize(
    repo,
    "export function sum(a, b) {\n  return a + b;\n}\n"
  );

  assert.equal(fix.status, 1);
  assert.equal(repo.state(), "CODE:blocked");
  assert.ok(
    fix.json.result.validation.violations
      .includes("La correccion no produjo cambios reales.")
  );
});

test("remediation: se detiene al agotar el limite de reintentos", t => {
  const repo = useRepo(t);
  securityBlocked(repo);

  for (let attempt = 1; attempt <= 3; attempt++) {
    repo.ok("remediation.mjs", [repo.taskId]);
    fixAndFinalize(
      repo,
      `export function sum(a, b) {\n  return a + b + ${attempt} - ${attempt};\n}\n`
    );
    assert.equal(repo.state(), "CODE:pending");
    // Un problema distinto en cada vuelta: solo actua el presupuesto.
    repo.runSecurity(
      securityReport(repo.changedFiles(), {
        findings: [securityFinding({ category: `CATEGORIA_${attempt}` })]
      })
    );
    assert.equal(repo.state(), "SECURITY:blocked");
  }

  const result = repo.run("remediation.mjs", [repo.taskId]);

  assert.equal(result.json.decision, "ESCALATE");
  assert.deepEqual(result.json.reasons, ["Limite de reintentos alcanzado."]);
  assert.equal(result.json.retries_used, 3);
});
