import fs from "node:fs";
import { verifyBrainContext } from "./lib/brain.mjs";
import path from "node:path";
import {
  sha256,
  createSnapshot,
  normalizeReviewedFiles
} from "./lib/integrity.mjs";
import {
  assert,
  assertTaskId,
  errorMessage,
  markFailed,
  policyFile,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  recordBuildResult,
  taskDirectory,
  updateTask as updateTaskState,
  writeJson
} from "./lib/common.mjs";

const [action, taskId] = process.argv.slice(2);

function updateTask(status) {
  return updateTaskState(taskId, "SECURITY", status);
}

let securityStarted = false;

try {
  assert(
    ["start", "finalize"].includes(action),
    "Accion invalida. Utilizar start o finalize."
  );

  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const taskFile = path.join(taskDir, "task.json");
  const codeFile = path.join(taskDir, "code.json");

  const snapshotFile = path.join(
    taskDir,
    "security-snapshot.json"
  );

  const reportFile = path.join(
    taskDir,
    "security-report.json"
  );

  const resultFile = path.join(
    taskDir,
    "security.json"
  );

  const policyRaw = fs.readFileSync(policyFile("security.json"));
  const policy = JSON.parse(policyRaw);

  assert(
    policy.schema_version === 1 &&
    policy.required === true &&
    policy.block_on_incomplete_audit === true &&
    policy.allow_code_modifications === false &&
    Array.isArray(policy.allowed_severities) &&
    Array.isArray(policy.blocking_severities),
    "Politica de seguridad invalida."
  );

  const task = readJson(taskFile);
  const code = readJson(codeFile);

  assert(
    task.task_id === taskId &&
    task.schema_version === 1,
    "Archivo de tarea invalido."
  );

  assert(
    code.task_id === taskId &&
    code.status === "IMPLEMENTED" &&
    code.outcome === "pending" &&
    code.validation?.passed === true,
    "CODE no fue validado correctamente."
  );

  const current = createSnapshot(root);

  assert(
    current.branch === `factory/${taskId}` &&
    current.branch === task.branch &&
    current.head === task.base_commit &&
    current.main === task.base_commit,
    "El entorno Git fue modificado."
  );

  if (action === "start") {
    assert(
      task.stage === "CODE" &&
      task.status === "pending",
      "La tarea no esta preparada para SECURITY."
    );

    assert(
      !fs.existsSync(snapshotFile) &&
      !fs.existsSync(reportFile) &&
      !fs.existsSync(resultFile),
      "Ya existen registros de SECURITY."
    );

    const codeFiles = code.validation.changed_files
      .map(item => `${item.status}:${item.file}`)
      .sort();

    const currentFiles = current.files
      .map(item => `${item.status}:${item.file}`)
      .sort();

    assert(
      currentFiles.length > 0 &&
      JSON.stringify(codeFiles) ===
      JSON.stringify(currentFiles),
      "Los archivos difieren de la validacion de CODE."
    );

    assert(
      typeof code.validation.fingerprint === "string" &&
      code.validation.fingerprint === current.fingerprint,
      "El contenido difiere de la implementacion validada por CODE."
    );

    const updated = updateTask("running");
    securityStarted = true;

    writeJson(snapshotFile, {
      schema_version: 1,
      task_id: taskId,
      created_at: new Date().toISOString(),
      policy_sha256: sha256(policyRaw),
      snapshot: current
    });

    printResult({
      success: true,
      task: updated.task,
      snapshot_file: snapshotFile,
      files_to_review: current.files.map(
        item => item.file
      ),
      fingerprint: current.fingerprint
    });

  } else {
    assert(
      task.stage === "SECURITY" &&
      task.status === "running",
      "La tarea no esta en SECURITY/running."
    );

    securityStarted = true;

    // El contexto del brain de SECURITY no cambio desde INPUT (F7, D5).
    verifyBrainContext(taskDir, task, "security");

    assert(
      !fs.existsSync(resultFile),
      "SECURITY ya fue finalizado."
    );

    const before = readJson(snapshotFile);
    const report = readJson(reportFile);

    assert(
      before.task_id === taskId,
      "Snapshot de tarea invalido."
    );

    assert(
      [
        "COMPLETED",
        "INCOMPLETE",
        "FAILED"
      ].includes(report.audit_status),
      "Estado de auditoria invalido."
    );

    assert(
      typeof report.summary === "string" &&
      report.summary.trim().length > 0,
      "Resumen de auditoria invalido."
    );

    for (const field of [
      "files_reviewed",
      "limitations",
      "recommendations"
    ]) {
      assert(
        Array.isArray(report[field]) &&
        report[field].every(
          item => typeof item === "string"
        ),
        `Campo invalido: ${field}`
      );
    }

    assert(
      Array.isArray(report.findings),
      "Lista de hallazgos invalida."
    );

    const findingIds = new Set();

    const counts = Object.fromEntries(
      policy.allowed_severities.map(
        severity => [severity, 0]
      )
    );

    for (const finding of report.findings) {
      assert(
        finding && typeof finding === "object",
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
          typeof finding[field] === "string" &&
          finding[field].trim().length > 0,
          `Campo de hallazgo invalido: ${field}`
        );
      }

      assert(
        !findingIds.has(finding.id),
        `Hallazgo duplicado: ${finding.id}`
      );

      findingIds.add(finding.id);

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

    const missingFiles = before.snapshot.files
      .map(item => item.file)
      .filter(file =>
        !reviewed.files.includes(file)
      );

    const blockingFindings = report.findings
      .filter(finding =>
        policy.blocking_severities.includes(
          finding.severity
        )
      );

    const integrityPassed =
      before.snapshot.fingerprint ===
      current.fingerprint &&
      before.policy_sha256 === sha256(policyRaw);

    let decision;
    let outcome;

    if (!integrityPassed) {
      decision = "BLOCK";
      outcome = "blocked";

    } else if (report.audit_status === "FAILED") {
      decision = "ERROR";
      outcome = "failed";

    } else if (
      report.audit_status !== "COMPLETED" ||
      missingFiles.length > 0 ||
      blockingFindings.length > 0
    ) {
      decision = "BLOCK";
      outcome = "blocked";

    } else {
      decision = "PASS";
      outcome = "pending";
    }

    const result = {
      attempt: task.attempt ?? 0,
      schema_version: 1,
      task_id: taskId,
      agent: "software-factory:security",
      configured_model: "sonnet",
      finalized_at: new Date().toISOString(),
      decision,
      outcome,
      report,
      counts,
      missing_files: missingFiles,
      files_reviewed_normalized: reviewed.files,
      rejected_reviewed_files: reviewed.rejected,
      blocking_findings: blockingFindings,
      integrity: {
        passed: integrityPassed,
        before: before.snapshot.fingerprint,
        after: current.fingerprint
      }
    };

    writeJson(resultFile, result);

    recordBuildResult({
      taskDir,
      taskId,
      specialist: "SECURITY",
      entry: {
        attempt: task.attempt ?? 0,
        outcome,
        report: "security.json"
      }
    });

    const updated = updateTask(outcome);

    securityStarted = false;

    printResult({
      success: decision === "PASS",
      task: updated.task,
      result
    });

    if (decision !== "PASS") {
      process.exitCode = 1;
    }
  }

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error),
    state_error: securityStarted
      ? markFailed(taskId, "SECURITY")
      : null
  });
}
