import fs from "node:fs";
import path from "node:path";
import {
  sha256,
  createSnapshot,
  normalizeReviewedFiles
} from "./lib/integrity.mjs";
import { isValidQaPolicy, runQA } from "./lib/qa-runner.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";
import { verifyBrainContext } from "./lib/brain.mjs";
import {
  parseAcceptanceCriteria,
  parseSections
} from "./lib/plan.mjs";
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
  return updateTaskState(taskId, "QA", status);
}

let started = false;

try {
  assert(
    ["start", "finalize"].includes(action),
    "Utilizar start o finalize."
  );

  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const task = readJson(
    path.join(taskDir, "task.json")
  );

  assert(
    task.schema_version === 1 &&
    task.task_id === taskId,
    "Archivo de tarea invalido."
  );

  if (
    action === "finalize" &&
    task.stage === "QA" &&
    task.status === "running"
  ) {
    started = true;
  }

  if (action === "finalize") {
    // El contexto del brain de QA no cambio desde INPUT (F7, D5).
    verifyBrainContext(taskDir, task, "qa");
  }

  const attempt = task.attempt ?? 0;

  const code = readJson(
    path.join(taskDir, "code.json")
  );

  const security = readJson(
    path.join(taskDir, "security.json")
  );

  const ux = readJson(
    path.join(taskDir, "ui-ux.json")
  );

  const planFile = path.join(taskDir, "plan.md");
  const planRaw = fs.readFileSync(planFile);

  const planCriteria = parseAcceptanceCriteria(
    parseSections(planRaw.toString("utf8"))
  );

  assert(
    planCriteria.problems.length === 0,
    `Criterios de aceptacion del plan invalidos: ${
      planCriteria.problems.join(" ")
    }`
  );

  const qaPolicyFile = policyFile("qa.json");

  const policyRaw = fs.readFileSync(qaPolicyFile);
  const policy = JSON.parse(policyRaw);

  assert(
    isValidQaPolicy(policy),
    "Politica QA invalida."
  );

  const profile = loadTaskProfile(root, task);

  assert(
    code.task_id === taskId &&
    security.task_id === taskId &&
    ux.task_id === taskId &&
    code.attempt === attempt &&
    security.attempt === attempt &&
    ux.attempt === attempt &&
    code.outcome === "pending" &&
    code.validation?.passed === true &&
    security.decision === "PASS" &&
    security.integrity?.passed === true &&
    ["PASS", "SKIPPED"].includes(ux.decision) &&
    ux.outcome === "pending" &&
    ux.integrity?.passed === true,
    "Etapas anteriores no validas."
  );

  const current = createSnapshot(root);

  assert(
    current.branch === `factory/${taskId}` &&
    current.branch === task.branch &&
    current.head === task.base_commit &&
    current.main === task.base_commit &&
    current.fingerprint === code.validation.fingerprint &&
    current.fingerprint === security.integrity.after &&
    current.fingerprint === ux.integrity.after,
    "El codigo difiere del auditado previamente."
  );

  const snapshotFile = path.join(
    taskDir, "qa-snapshot.json"
  );

  const executionFile = path.join(
    taskDir, "qa-execution.json"
  );

  const reportFile = path.join(
    taskDir, "qa-report.json"
  );

  const resultFile = path.join(
    taskDir, "qa.json"
  );

  function finish(result) {
    writeJson(resultFile, {
      schema_version: 1,
      task_id: taskId,
      attempt,
      finalized_at: new Date().toISOString(),
      ...result
    });

    recordBuildResult({
      taskDir,
      taskId,
      specialist: "QA",
      register: result.agent_executed,
      entry: {
        attempt,
        decision: result.decision,
        outcome: result.outcome,
        executed: result.agent_executed,
        report: "qa.json"
      }
    });

    const updated = updateTask(result.outcome);

    started = false;

    printResult({
      success: result.decision === "PASS",
      decision: result.decision,
      task: updated.task,
      result
    });

    if (result.decision !== "PASS") {
      process.exitCode = 1;
    }
  }

  if (action === "start") {
    assert(
      task.stage === "UI_UX" &&
      task.status === "pending",
      "La tarea no esta preparada para QA."
    );

    for (const file of [
      snapshotFile,
      executionFile,
      reportFile,
      resultFile
    ]) {
      assert(
        !fs.existsSync(file),
        `Ya existe un registro QA: ${file}`
      );
    }

    const updated = updateTask("running");
    started = true;

    writeJson(snapshotFile, {
      schema_version: 1,
      task_id: taskId,
      attempt,
      created_at: new Date().toISOString(),
      policy_sha256: sha256(policyRaw),
      plan_sha256: sha256(planRaw),
      acceptance_criteria: planCriteria.criteria,
      snapshot: current
    });

    const execution = runQA(
      root,
      current,
      policy,
      profile
    );

    const after = createSnapshot(root);

    const integrityPassed =
      current.fingerprint === after.fingerprint &&
      sha256(policyRaw) ===
        sha256(fs.readFileSync(qaPolicyFile)) &&
      sha256(planRaw) ===
        sha256(fs.readFileSync(planFile));

    // Resultados end-to-end de la suite de navegador de CODE (F5).
    const browserRun = code.tests?.browser;

    writeJson(executionFile, {
      schema_version: 1,
      task_id: taskId,
      attempt,
      ...execution,
      browser: browserRun?.executed === true
        ? {
            executed: true,
            passed: browserRun.passed,
            files: browserRun.files,
            counts: browserRun.counts,
            artifacts_dir: browserRun.artifacts_dir
          }
        : {
            executed: false,
            reason: browserRun?.reason ?? "Navegador no habilitado."
          },
      integrity: {
        passed: integrityPassed,
        before: current.fingerprint,
        after: after.fingerprint
      }
    });

    if (!execution.passed || !integrityPassed) {
      finish({
        decision: "BLOCK",
        outcome: "blocked",
        execution_passed: execution.passed,
        agent_executed: false,
        violations: execution.violations,
        issues: execution.issues,
        integrity: {
          passed: integrityPassed,
          before: current.fingerprint,
          after: after.fingerprint
        }
      });

    } else {
      printResult({
        success: true,
        decision: "REVIEW_REQUIRED",
        task: updated.task,
        execution_file: executionFile,
        snapshot_file: snapshotFile,
        acceptance_criteria: planCriteria.criteria,
        unit_tests: {
          executed: execution.unit_tests.executed,
          counts: execution.unit_tests.counts ?? null
        },
        browser: {
          executed: browserRun?.executed === true,
          counts: browserRun?.counts ?? null
        }
      });
    }

  } else {
    assert(
      task.stage === "QA" &&
      task.status === "running",
      "La tarea no esta en QA/running."
    );

    const before = readJson(snapshotFile);
    const execution = readJson(executionFile);
    const report = readJson(reportFile);

    assert(
      before.task_id === taskId &&
      before.attempt === attempt &&
      execution.task_id === taskId &&
      execution.attempt === attempt &&
      execution.passed === true &&
      execution.integrity?.passed === true &&
      execution.integrity?.before ===
        before.snapshot.fingerprint &&
      execution.integrity?.after ===
        before.snapshot.fingerprint,
      "Resultados de ejecucion QA invalidos."
    );

    assert(
      ["COMPLETED", "INCOMPLETE", "FAILED"]
        .includes(report.assessment_status),
      "Estado de evaluacion QA invalido."
    );

    assert(
      typeof report.summary === "string" &&
      report.summary.trim().length > 0,
      "Resumen QA invalido."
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
        `Campo QA invalido: ${field}`
      );
    }

    assert(
      Array.isArray(report.acceptance_criteria) &&
      report.acceptance_criteria.length > 0,
      "No existen criterios de aceptacion evaluados."
    );

    const evaluations = new Map();

    for (const criterion of report.acceptance_criteria) {
      assert(
        typeof criterion.id === "string" &&
        typeof criterion.criterion === "string" &&
        criterion.criterion.trim().length > 0 &&
        ["MET", "NOT_MET", "NOT_VERIFIED"]
          .includes(criterion.status) &&
        typeof criterion.evidence === "string" &&
        criterion.evidence.trim().length > 0,
        "Criterio de aceptacion invalido."
      );

      const id = criterion.id.trim().toUpperCase().replace("-", "");

      assert(
        planCriteria.criteria.some(item => item.id === id),
        `Criterio desconocido en el informe QA: ${criterion.id}`
      );

      assert(
        !evaluations.has(id),
        `Criterio duplicado en el informe QA: ${criterion.id}`
      );

      evaluations.set(id, criterion);
    }

    assert(
      Array.isArray(report.findings),
      "Lista de hallazgos invalida."
    );

    const ids = new Set();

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
        "recommendation"
      ]) {
        assert(
          typeof finding[field] === "string" &&
          finding[field].trim().length > 0,
          `Campo invalido de hallazgo: ${field}`
        );
      }

      assert(
        ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]
          .includes(finding.severity),
        "Severidad QA invalida."
      );

      assert(
        !ids.has(finding.id),
        "Hallazgo QA duplicado."
      );

      ids.add(finding.id);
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

    // [auto]: debe quedar MET. [manual]: NOT_VERIFIED no bloquea y
    // queda como verificacion humana pendiente; NOT_MET si bloquea.
    const missingCriteria = [];
    const unmetCriteria = [];
    const pendingManualVerification = [];

    for (const planned of planCriteria.criteria) {
      const evaluation = evaluations.get(planned.id);

      if (!evaluation) {
        missingCriteria.push(planned.id);
        continue;
      }

      const entry = {
        id: planned.id,
        type: planned.type,
        criterion: `${planned.id}: ${planned.text}`,
        status: evaluation.status,
        evidence: evaluation.evidence
      };

      if (
        planned.type === "manual" &&
        evaluation.status === "NOT_VERIFIED"
      ) {
        pendingManualVerification.push(entry);
      } else if (evaluation.status !== "MET") {
        unmetCriteria.push(entry);
      }
    }

    const blockingFindings = report.findings
      .filter(item =>
        policy.blocking_severities.includes(item.severity)
      );

    const integrityPassed =
      current.fingerprint ===
        before.snapshot.fingerprint &&
      before.policy_sha256 === sha256(policyRaw) &&
      before.plan_sha256 === sha256(planRaw);

    let decision = "PASS";
    let outcome = "pending";

    if (report.assessment_status === "FAILED") {
      decision = "ERROR";
      outcome = "failed";

    } else if (
      !integrityPassed ||
      report.assessment_status !== "COMPLETED" ||
      missingFiles.length > 0 ||
      missingCriteria.length > 0 ||
      unmetCriteria.length > 0 ||
      blockingFindings.length > 0
    ) {
      decision = "BLOCK";
      outcome = "blocked";
    }

    finish({
      decision,
      outcome,
      agent: "software-factory:qa",
      configured_model: "sonnet",
      agent_executed: true,
      execution_passed: true,
      report,
      missing_files: missingFiles,
      files_reviewed_normalized: reviewed.files,
      rejected_reviewed_files: reviewed.rejected,
      missing_criteria: missingCriteria,
      unmet_criteria: unmetCriteria,
      pending_manual_verification: pendingManualVerification,
      blocking_findings: blockingFindings,
      integrity: {
        passed: integrityPassed,
        before: before.snapshot.fingerprint,
        after: current.fingerprint
      }
    });
  }

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    error: errorMessage(error),
    state_error: started
      ? markFailed(taskId, "QA")
      : null
  });
}
