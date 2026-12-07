// REVIEWER: controlador y validador del informe de Codex.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateReview } from "../scripts/lib/reviewer-validator.mjs";
import {
  PLUGIN_ROOT,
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
