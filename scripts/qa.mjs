import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  git,
  sha256,
  createSnapshot
} from "./lib/integrity.mjs";
import { runQA } from "./lib/qa-runner.mjs";

const scriptsDir = path.dirname(
  fileURLToPath(import.meta.url)
);

const pluginRoot = path.dirname(scriptsDir);
const [action, taskId] = process.argv.slice(2);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function readJson(file) {
  return JSON.parse(
    fs.readFileSync(file, "utf8")
  );
}

function writeJson(file, data) {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2) + "\n",
    { flag: "wx" }
  );
}

function updateTask(status) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        path.join(scriptsDir, "update-task.mjs"),
        taskId,
        "QA",
        status
      ],
      { encoding: "utf8" }
    )
  );
}

let started = false;

try {
  assert(
    ["start", "finalize"].includes(action),
    "Utilizar start o finalize."
  );

  assert(
    /^SF-\d{8}-[a-f0-9-]{12}$/.test(taskId ?? ""),
    "Identificador de tarea invalido."
  );

  const root = git([
    "rev-parse",
    "--show-toplevel"
  ], process.cwd());

  process.chdir(root);

  const taskDir = path.join(
    root, ".factory", "tasks", taskId
  );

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

  const policyFile = path.join(
    pluginRoot, "policies", "qa.json"
  );

  const policyRaw = fs.readFileSync(policyFile);
  const policy = JSON.parse(policyRaw);

  assert(
    policy.schema_version === 1 &&
    policy.required === true &&
    policy.profile === "node-native" &&
    JSON.stringify(policy.syntax_extensions) ===
      JSON.stringify([".js", ".mjs", ".cjs"]) &&
    policy.require_unit_tests_for_javascript === true &&
    policy.minimum_passed_tests === 1 &&
    policy.allow_failed_tests === false &&
    policy.allow_skipped_tests === false &&
    policy.allow_todo_tests === false &&
    policy.allow_code_modifications === false &&
    policy.allow_dependency_installation === false &&
    policy.require_integrity === true &&
    policy.require_agent_review === true &&
    policy.timeout_ms === 60000 &&
    policy.max_output_bytes === 1048576 &&
    policy.browser?.enabled === false,
    "Politica QA invalida."
  );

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

    const buildFile = path.join(
      taskDir, "build.json"
    );

    const build = readJson(buildFile);

    assert(
      build.task_id === taskId &&
      Array.isArray(build.specialists) &&
      Array.isArray(build.results),
      "Archivo build.json invalido."
    );

    if (
      result.agent_executed &&
      !build.specialists.includes("QA")
    ) {
      build.specialists.push("QA");
    }

    build.results.push({
      specialist: "QA",
      attempt,
      decision: result.decision,
      outcome: result.outcome,
      executed: result.agent_executed,
      report: "qa.json",
      finished_at: new Date().toISOString()
    });

    fs.writeFileSync(
      buildFile,
      JSON.stringify(build, null, 2) + "\n"
    );

    const updated = updateTask(result.outcome);

    started = false;

    console.log(JSON.stringify({
      success: result.decision === "PASS",
      decision: result.decision,
      task: updated.task,
      result
    }, null, 2));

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
      snapshot: current
    });

    const execution = runQA(
      root,
      current,
      policy
    );

    const after = createSnapshot(root);

    const integrityPassed =
      current.fingerprint === after.fingerprint &&
      sha256(policyRaw) ===
        sha256(fs.readFileSync(policyFile)) &&
      sha256(planRaw) ===
        sha256(fs.readFileSync(planFile));

    writeJson(executionFile, {
      schema_version: 1,
      task_id: taskId,
      attempt,
      ...execution,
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
        integrity: {
          passed: integrityPassed,
          before: current.fingerprint,
          after: after.fingerprint
        }
      });

    } else {
      console.log(JSON.stringify({
        success: true,
        decision: "REVIEW_REQUIRED",
        task: updated.task,
        execution_file: executionFile,
        snapshot_file: snapshotFile,
        unit_tests: {
          executed: execution.unit_tests.executed,
          counts: execution.unit_tests.counts ?? null
        }
      }, null, 2));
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

    for (const criterion of report.acceptance_criteria) {
      assert(
        typeof criterion.criterion === "string" &&
        criterion.criterion.trim().length > 0 &&
        ["MET", "NOT_MET", "NOT_VERIFIED"]
          .includes(criterion.status) &&
        typeof criterion.evidence === "string" &&
        criterion.evidence.trim().length > 0,
        "Criterio de aceptacion invalido."
      );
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

    const missingFiles = before.snapshot.files
      .map(item => item.file)
      .filter(file =>
        !report.files_reviewed.includes(file)
      );

    const unmetCriteria = report.acceptance_criteria
      .filter(item => item.status !== "MET");

    const blockingFindings = report.findings
      .filter(item =>
        ["CRITICAL", "HIGH", "MEDIUM"]
          .includes(item.severity)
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
      unmet_criteria: unmetCriteria,
      blocking_findings: blockingFindings,
      integrity: {
        passed: integrityPassed,
        before: before.snapshot.fingerprint,
        after: current.fingerprint
      }
    });
  }

} catch (error) {
  let stateError = null;

  if (started) {
    try {
      updateTask("failed");
    } catch (updateError) {
      stateError = updateError.message;
    }
  }

  console.error(JSON.stringify({
    success: false,
    decision: "ERROR",
    error: error.message,
    state_error: stateError
  }, null, 2));

  process.exitCode = 1;
}
