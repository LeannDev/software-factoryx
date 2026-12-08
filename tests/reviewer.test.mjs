// REVIEWER: controlador y validador del informe de Codex.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateReview } from "../scripts/lib/reviewer-validator.mjs";
import { spawnSync } from "node:child_process";
import {
  PLUGIN_ROOT,
  codeReport,
  createFakeCodex,
  reviewerReport,
  securityFinding,
  useRepo
} from "./helpers/factory.mjs";

const policy = JSON.parse(
  fs.readFileSync(path.join(PLUGIN_ROOT, "policies", "reviewer.json"), "utf8")
);

const snapshot = {
  files: [{ file: "src/sum.mjs" }, { file: "tests/sum.test.mjs" }]
};

const FILES = ["src/sum.mjs", "tests/sum.test.mjs"];
const ROOT = fs.realpathSync(os.tmpdir());

// ---- evaluateReview ---------------------------------------------

test("evaluateReview: una revision completa aprueba", () => {
  const result = evaluateReview(reviewerReport(FILES), snapshot, policy, ROOT);

  assert.equal(result.decision, "PASS");
  assert.equal(result.outcome, "pending");
  assert.deepEqual(result.missing_files, []);
});

test("evaluateReview: normaliza rutas absolutas y rechaza externas", () => {
  const result = evaluateReview(
    reviewerReport([
      path.join(ROOT, "src/sum.mjs"),
      "tests/sum.test.mjs",
      "/etc/passwd"
    ]),
    snapshot,
    policy,
    ROOT
  );

  assert.equal(result.decision, "PASS");
  assert.deepEqual(result.rejected_reviewed_files, ["/etc/passwd"]);
});

test("evaluateReview: archivos sin revisar bloquean", () => {
  const result = evaluateReview(
    reviewerReport(["src/sum.mjs"]),
    snapshot,
    policy,
    ROOT
  );

  assert.equal(result.decision, "BLOCK");
  assert.deepEqual(result.missing_files, ["tests/sum.test.mjs"]);
});

test("evaluateReview: hallazgos bloqueantes bloquean", () => {
  const result = evaluateReview(
    reviewerReport(FILES, {
      findings: [
        securityFinding({ id: "REV-001", severity: "MEDIUM" }),
        securityFinding({ id: "REV-002", severity: "INFO" })
      ]
    }),
    snapshot,
    policy,
    ROOT
  );

  assert.equal(result.decision, "BLOCK");
  assert.deepEqual(result.blocking_findings.map(item => item.id), ["REV-001"]);
  assert.equal(result.counts.INFO, 1);
});

// Delta de una revision repetida: src/sum.mjs cambio en la linea 10,
// tests/sum.test.mjs no cambio y tests/extra.test.mjs es nuevo.
const DELTA = {
  mode: "delta",
  previous_attempt: "000",
  files: {
    "src/sum.mjs": { status: "modified", ranges: [[10, 10]] },
    "tests/sum.test.mjs": { status: "unchanged", ranges: [] },
    "tests/extra.test.mjs": { status: "new" }
  }
};

const MARGIN = policy.rereview.delta_line_margin;

test("evaluateReview: en una revision repetida, MEDIUM solo bloquea dentro del delta", () => {
  const result = evaluateReview(
    reviewerReport(FILES, {
      findings: [
        securityFinding({ id: "REV-001", severity: "MEDIUM", line: 10 + MARGIN }),
        securityFinding({ id: "REV-002", severity: "MEDIUM", line: 10 + MARGIN + 1 }),
        securityFinding({ id: "REV-003", severity: "MEDIUM", file: "tests/sum.test.mjs" }),
        securityFinding({ id: "REV-004", severity: "MEDIUM", file: "tests/extra.test.mjs", line: 99 }),
        securityFinding({ id: "REV-005", severity: "MEDIUM", file: path.join(ROOT, "src/sum.mjs"), line: 10 }),
        securityFinding({ id: "REV-006", severity: "MEDIUM", file: "src/otro.mjs" })
      ]
    }),
    snapshot,
    policy,
    ROOT,
    DELTA
  );

  assert.equal(result.decision, "BLOCK");
  assert.equal(result.review_mode, "delta");
  assert.deepEqual(result.blocking_findings.map(item => item.id), ["REV-001", "REV-004", "REV-005"]);
  assert.deepEqual(result.deferred_findings.map(item => item.id), ["REV-002", "REV-003", "REV-006"]);
});

test("evaluateReview: en una revision repetida, HIGH y CRITICAL bloquean fuera del delta", () => {
  const result = evaluateReview(
    reviewerReport(FILES, {
      findings: [
        securityFinding({ id: "REV-001", severity: "HIGH", file: "tests/sum.test.mjs" }),
        securityFinding({ id: "REV-002", severity: "CRITICAL", file: "tests/sum.test.mjs" })
      ]
    }),
    snapshot,
    policy,
    ROOT,
    DELTA
  );

  assert.equal(result.decision, "BLOCK");
  assert.deepEqual(result.blocking_findings.map(item => item.id), ["REV-001", "REV-002"]);
  assert.deepEqual(result.deferred_findings, []);
});

test("evaluateReview: solo hallazgos diferidos aprueban; sin delta, la revision es completa", () => {
  const report = reviewerReport(FILES, {
    findings: [securityFinding({ id: "REV-001", severity: "MEDIUM", file: "tests/sum.test.mjs" })]
  });

  const rereview = evaluateReview(report, snapshot, policy, ROOT, DELTA);
  assert.equal(rereview.decision, "PASS");
  assert.equal(rereview.deferred_findings.length, 1);

  for (const delta of [null, { mode: "full", reason: "Primera revision." }]) {
    const full = evaluateReview(report, snapshot, policy, ROOT, delta);
    assert.equal(full.decision, "BLOCK");
    assert.equal(full.review_mode, "full");
    assert.deepEqual(full.deferred_findings, []);
  }
});

test("evaluateReview: una revision INCOMPLETE bloquea", () => {
  const result = evaluateReview(
    reviewerReport(FILES, { review_status: "INCOMPLETE" }),
    snapshot,
    policy,
    ROOT
  );

  assert.equal(result.decision, "BLOCK");
});

test("evaluateReview: una revision FAILED es un error", () => {
  const result = evaluateReview(
    reviewerReport(FILES, { review_status: "FAILED" }),
    snapshot,
    policy,
    ROOT
  );

  assert.equal(result.decision, "ERROR");
  assert.equal(result.outcome, "failed");
});

test("evaluateReview: rechaza informes mal formados", () => {
  assert.throws(
    () => evaluateReview([], snapshot, policy, ROOT),
    /Informe REVIEWER invalido/
  );

  assert.throws(
    () => evaluateReview(
      reviewerReport(FILES, { findings: [securityFinding(), securityFinding()] }),
      snapshot,
      policy,
      ROOT
    ),
    /Hallazgo duplicado: SEC-001/
  );

  assert.throws(
    () => evaluateReview(
      reviewerReport(FILES, { findings: [securityFinding({ severity: "BAJA" })] }),
      snapshot,
      policy,
      ROOT
    ),
    /Severidad invalida: BAJA/
  );
});

// ---- reviewer.mjs ------------------------------------------------

function runReviewer(t, repo, codexOptions) {
  const codex = createFakeCodex(codexOptions);
  t.after(() => codex.cleanup());
  const result = repo.run("reviewer.mjs", [repo.taskId], { env: codex.env });
  return { result, codex };
}

test("reviewer: una revision aprobada deja la tarea en REVIEWER/pending", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  const { result, codex } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles())
  });

  assert.equal(result.status, 0);
  assert.equal(result.json.decision, "PASS");
  assert.equal(repo.state(), "REVIEWER:pending");

  const args = JSON.parse(fs.readFileSync(codex.argsFile, "utf8"));
  assert.deepEqual(args.slice(0, 5), [
    "--ask-for-approval", "never", "exec", "--sandbox", "read-only"
  ]);

  const build = repo.readTaskFile("build.json");
  assert.ok(build.specialists.includes("REVIEWER"));
});

test("reviewer: hallazgos bloqueantes dejan la tarea bloqueada", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  const { result } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), {
      findings: [securityFinding({ id: "REV-001" })]
    })
  });

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "BLOCK");
  assert.equal(repo.state(), "REVIEWER:blocked");
});

test("reviewer: un fallo de Codex termina en error", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  const { result } = runReviewer(t, repo, { exitCode: 1 });

  assert.equal(result.status, 1);
  assert.equal(result.json.decision, "ERROR");
  assert.equal(result.json.result.execution_passed, false);
  assert.equal(repo.state(), "REVIEWER:failed");
});

test("reviewer: un informe invalido termina en error", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  const { result } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), { summary: "" })
  });

  assert.equal(result.json.decision, "ERROR");
  assert.match(result.json.result.report_error, /Resumen de revision invalido/);
  assert.equal(repo.state(), "REVIEWER:failed");
});

test("reviewer: exige QA/pending", t => {
  const repo = useRepo(t);
  repo.toUiUxPending();
  const { result } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles())
  });

  assert.equal(result.status, 1);
  assert.match(result.json.error, /no esta preparada para REVIEWER/);
  assert.equal(repo.state(), "UI_UX:pending");
});

// ---- Revision repetida: delta desde la revision anterior ----------

const FIXED_SUM = "export function sum(a, b) {\n  return b + a;\n}\n";

function reviewFinding(overrides = {}) {
  return securityFinding({
    id: "REV-001",
    severity: "MEDIUM",
    category: "CORRECTNESS",
    file: "src/sum.mjs",
    line: 2,
    ...overrides
  });
}

// Primera revision bloqueada, correccion de src/sum.mjs (linea 2) y
// nueva auditoria hasta QA/pending.
function toRereview(t, repo, extraFiles = {}) {
  repo.toQaPending();
  runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), { findings: [reviewFinding()] })
  });
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "RETRY");

  const files = { "src/sum.mjs": FIXED_SUM, ...extraFiles };
  repo.writeSources(files);
  repo.writeTaskFile("code-report.json", codeReport({
    files_created: Object.keys(extraFiles),
    files_modified: ["src/sum.mjs"]
  }));
  repo.ok("finalize-code.mjs", [repo.taskId]);
  assert.equal(repo.runSecurity().json.result.decision, "PASS");
  repo.ok("ui-ux.mjs", ["start", repo.taskId]);
  assert.equal(repo.runQa().json.decision, "PASS");
}

test("reviewer: la primera revision es completa y guarda el contenido revisado sin tocar el repo", t => {
  const repo = useRepo(t);
  repo.toQaPending();
  const before = repo.changedFiles();
  const { result, codex } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles())
  });

  assert.equal(result.json.decision, "PASS");
  assert.deepEqual(repo.changedFiles(), before);
  assert.equal(
    spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: repo.root, encoding: "utf8" }).stdout,
    ""
  );

  const snapshotFile = repo.readTaskFile("reviewer-snapshot.json");
  assert.deepEqual(Object.keys(snapshotFile.baseline).sort(), [...before].sort());

  const blob = snapshotFile.baseline["src/sum.mjs"];
  assert.equal(
    spawnSync("git", ["cat-file", "-p", blob], { cwd: repo.root, encoding: "utf8" }).stdout,
    fs.readFileSync(repo.path("src/sum.mjs"), "utf8")
  );

  assert.equal(repo.readTaskFile("reviewer-delta.json").mode, "full");
  assert.ok(!fs.existsSync(repo.taskFile("reviewer-delta.diff")));
  assert.equal(result.json.result.delta.mode, "full");
  assert.doesNotMatch(fs.readFileSync(codex.promptFile, "utf8"), /Ya revisaste esta tarea/);
});

test("reviewer: en la revision repetida un MEDIUM fuera del delta queda diferido", t => {
  const repo = useRepo(t);
  toRereview(t, repo);

  const { result, codex } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), {
      findings: [
        reviewFinding({ id: "REV-009", file: "tests/sum.test.mjs", line: 6, category: "TESTS" })
      ]
    })
  });

  assert.equal(result.json.decision, "PASS", result.stdout + result.stderr);
  assert.equal(repo.state(), "REVIEWER:pending");
  assert.equal(result.json.result.review_mode, "delta");
  assert.deepEqual(result.json.result.deferred_findings.map(item => item.id), ["REV-009"]);
  assert.equal(result.json.result.delta.previous_attempt, "000");

  const delta = repo.readTaskFile("reviewer-delta.json");
  assert.deepEqual(delta.files["src/sum.mjs"], { status: "modified", ranges: [[2, 2]] });
  assert.equal(delta.files["tests/sum.test.mjs"].status, "unchanged");

  const diff = fs.readFileSync(repo.taskFile("reviewer-delta.diff"), "utf8");
  assert.match(diff, /### src\/sum\.mjs/);
  assert.match(diff, /\+  return b \+ a;/);

  const prompt = fs.readFileSync(codex.promptFile, "utf8");
  assert.match(prompt, /Ya revisaste esta tarea en el intento 0\./);
  assert.ok(prompt.includes(repo.taskFile("reviewer-delta.diff")));
  // Los hallazgos anteriores no se entregan a Codex.
  assert.ok(!prompt.includes("REV-001"));

  // RISK_ASSESSOR lo recibe como hallazgo no bloqueante y diferido.
  const risk = repo.run("risk-assessor.mjs", [repo.taskId]);
  assert.equal(risk.json.level, "HIGH", risk.stdout + risk.stderr);
  const finding = repo.readTaskFile("risk.json").findings.find(item => item.id === "REV-009");
  assert.equal(finding.deferred, true);
  assert.match(
    fs.readFileSync(repo.taskFile("decision-request.md"), "utf8"),
    /REV-009 \(tests\/sum\.test\.mjs\) \(diferido: fuera de lo cambiado/
  );
});

test("reviewer: en la revision repetida bloquean un MEDIUM en lo cambiado, uno en un archivo nuevo y un HIGH", t => {
  const repo = useRepo(t);
  toRereview(t, repo, {
    "tests/extra.test.mjs": 'import test from "node:test";\ntest("extra", () => {});\n'
  });

  const { result } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), {
      findings: [
        reviewFinding({ id: "REV-010", category: "PERFORMANCE" }),
        reviewFinding({ id: "REV-011", file: "tests/extra.test.mjs", line: 1, category: "TESTS" }),
        reviewFinding({ id: "REV-012", severity: "HIGH", file: "tests/sum.test.mjs", line: 6, category: "TESTS" })
      ]
    })
  });

  assert.equal(result.json.decision, "BLOCK");
  assert.deepEqual(
    result.json.result.blocking_findings.map(item => item.id),
    ["REV-010", "REV-011", "REV-012"]
  );
  assert.equal(repo.readTaskFile("reviewer-delta.json").files["tests/extra.test.mjs"].status, "new");

  // Los registros del delta se archivan con la siguiente correccion.
  assert.equal(repo.run("remediation.mjs", [repo.taskId]).json.decision, "RETRY");
  for (const name of ["reviewer-delta.json", "reviewer-delta.diff"]) {
    assert.ok(fs.existsSync(repo.taskFile(`attempts/001/${name}`)), name);
    assert.ok(!fs.existsSync(repo.taskFile(name)), name);
  }
});

test("reviewer: si falta el contenido de la revision anterior, la revision es completa", t => {
  const repo = useRepo(t);
  toRereview(t, repo);

  // Simula un blob eliminado por git gc.
  const archived = repo.taskFile("attempts/000/reviewer-snapshot.json");
  const context = JSON.parse(fs.readFileSync(archived, "utf8"));
  context.baseline["src/sum.mjs"] = "0".repeat(40);
  fs.writeFileSync(archived, JSON.stringify(context));

  const { result } = runReviewer(t, repo, {
    report: reviewerReport(repo.changedFiles(), {
      findings: [reviewFinding({ id: "REV-009", file: "tests/sum.test.mjs", line: 6, category: "TESTS" })]
    })
  });

  assert.equal(result.json.decision, "BLOCK");
  assert.equal(result.json.result.review_mode, "full");
  assert.match(repo.readTaskFile("reviewer-delta.json").reason, /Falta el contenido/);
});
