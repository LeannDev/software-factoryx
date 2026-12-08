// @ts-check
import { assert } from "./common.mjs";
import { normalizeReviewedFiles } from "./integrity.mjs";
import { findingInDelta } from "./review-delta.mjs";

function nonEmptyString(value) {
  return (
    typeof value === "string" &&
    value.trim().length > 0
  );
}

/**
 * Aplica la politica de REVIEWER al informe de Codex.
 *
 * @param {any} report Informe crudo devuelto por Codex.
 * @param {import("./integrity.mjs").Snapshot} snapshot
 * @param {any} policy Contenido de policies/reviewer.json.
 * @param {string} root Raiz del proyecto objetivo.
 * @param {any} [delta] Delta desde la revision anterior (review-delta.mjs).
 *   En modo "delta", las severidades de policy.rereview.delta_only_severities
 *   bloquean solo si el hallazgo cae en lo cambiado; las demas quedan en
 *   deferred_findings y no bloquean.
 */
export function evaluateReview(
  report,
  snapshot,
  policy,
  root,
  delta = null
) {
  assert(
    report &&
    typeof report === "object" &&
    !Array.isArray(report),
    "Informe REVIEWER invalido."
  );

  assert(
    ["COMPLETED", "INCOMPLETE", "FAILED"]
      .includes(report.review_status),
    "Estado de revision invalido."
  );

  assert(
    nonEmptyString(report.summary),
    "Resumen de revision invalido."
  );

  for (const field of [
    "files_reviewed",
    "limitations",
    "recommendations"
  ]) {
    assert(
      Array.isArray(report[field]) &&
      report[field].every(nonEmptyString),
      `Campo invalido: ${field}`
    );
  }

  assert(
    Array.isArray(report.findings),
    "Lista de hallazgos invalida."
  );

  const ids = new Set();

  const counts = Object.fromEntries(
    policy.allowed_severities.map(
      severity => [severity, 0]
    )
  );

  for (const finding of report.findings) {
    assert(
      finding &&
      typeof finding === "object" &&
      !Array.isArray(finding),
      "Hallazgo invalido."
    );

    for (const field of [
      "id",
      "severity",
      "category",
      "file",
      "description",
      "evidence",
      "impact",
      "recommendation"
    ]) {
      assert(
        nonEmptyString(finding[field]),
        `Campo invalido de hallazgo: ${field}`
      );
    }

    assert(
      !ids.has(finding.id),
      `Hallazgo duplicado: ${finding.id}`
    );

    ids.add(finding.id);

    assert(
      policy.allowed_severities.includes(
        finding.severity
      ),
      `Severidad invalida: ${finding.severity}`
    );

    assert(
      Number.isInteger(finding.line) &&
      finding.line > 0,
      "Numero de linea invalido."
    );

    counts[finding.severity]++;
  }

  const reviewed = normalizeReviewedFiles(
    root,
    report.files_reviewed
  );

  const missingFiles = snapshot.files
    .map(item => item.file)
    .filter(file =>
      !reviewed.files.includes(file)
    );

  const rereview = delta?.mode === "delta";
  const deltaOnly = rereview
    ? policy.rereview.delta_only_severities
    : [];

  const blockingFindings = [];
  const deferredFindings = [];

  for (const finding of report.findings) {
    if (!policy.blocking_severities.includes(finding.severity)) {
      continue;
    }

    if (
      deltaOnly.includes(finding.severity) &&
      !findingInDelta(delta, finding, policy.rereview.delta_line_margin, root)
    ) {
      deferredFindings.push(finding);
    } else {
      blockingFindings.push(finding);
    }
  }

  let decision = "PASS";
  let outcome = "pending";

  if (report.review_status === "FAILED") {
    decision = "ERROR";
    outcome = "failed";

  } else if (
    report.review_status !== "COMPLETED" ||
    missingFiles.length > 0 ||
    blockingFindings.length > 0
  ) {
    decision = "BLOCK";
    outcome = "blocked";
  }

  return {
    decision,
    outcome,
    counts,
    missing_files: missingFiles,
    files_reviewed_normalized: reviewed.files,
    rejected_reviewed_files: reviewed.rejected,
    review_mode: rereview ? "delta" : "full",
    blocking_findings: blockingFindings,
    deferred_findings: deferredFindings
  };
}
