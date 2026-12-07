import fs from "node:fs";
import path from "node:path";
import {
  sha256,
  createSnapshot
} from "./lib/integrity.mjs";
import { runCodexReview } from "./lib/codex-runner.mjs";
import { evaluateReview } from "./lib/reviewer-validator.mjs";
import {
  PLUGIN_ROOT,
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
import { loadTaskProfile } from "./lib/profile.mjs";
import { globMatcher } from "./lib/glob.mjs";

const taskId = process.argv[2];

function updateTask(status) {
  return updateTaskState(taskId, "REVIEWER", status);
}

let started = false;

try {
  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const taskFile = path.join(taskDir, "task.json");
  const task = readJson(taskFile);

  assert(
    task.schema_version === 1 &&
    task.task_id === taskId &&
    task.stage === "QA" &&
    task.status === "pending",
    "La tarea no esta preparada para REVIEWER."
  );

  const profile = loadTaskProfile(root, task);
  const isSensitive = globMatcher(profile.paths.sensitive);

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

  const qa = readJson(
    path.join(taskDir, "qa.json")
  );

  const previousReports = [
    code, security, ux, qa
  ];

  assert(
    previousReports.every(report =>
      report.task_id === taskId &&
      report.attempt === attempt &&
      report.outcome === "pending"
    ) &&
    code.status === "IMPLEMENTED" &&
    code.validation?.passed === true &&
    security.decision === "PASS" &&
    security.integrity?.passed === true &&
    ["PASS", "SKIPPED"].includes(ux.decision) &&
    ux.integrity?.passed === true &&
    qa.decision === "PASS" &&
    qa.execution_passed === true &&
    qa.integrity?.passed === true,
    "Etapas anteriores no validas."
  );

  const reviewerPolicyFile = policyFile("reviewer.json");

  const promptFile = path.join(
    PLUGIN_ROOT, "prompts", "reviewer.md"
  );

  const schemaFile = path.join(
    PLUGIN_ROOT, "schemas", "reviewer-output.json"
  );

  const policy = readJson(reviewerPolicyFile);

  assert(
    policy.schema_version === 1 &&
    policy.required === true &&
    policy.provider === "openai" &&
    policy.runner === "codex-cli" &&
    (
      policy.model === null ||
      typeof policy.model === "string"
    ) &&
    policy.sandbox === "read-only" &&
    policy.approval_policy === "never" &&
    policy.timeout_ms === 300000 &&
    policy.max_output_bytes === 4194304 &&
    policy.allow_code_modifications === false &&
    policy.allow_dependency_installation === false &&
    policy.require_integrity === true &&
    policy.block_on_incomplete_review === true &&
    JSON.stringify(policy.allowed_severities) ===
      JSON.stringify([
        "CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"
      ]) &&
    JSON.stringify(policy.blocking_severities) ===
      JSON.stringify([
        "CRITICAL", "HIGH", "MEDIUM"
      ]),
    "Politica REVIEWER invalida."
  );

  const current = createSnapshot(root);

  assert(
    current.files.length > 0 &&
    current.branch === `factory/${taskId}` &&
    current.branch === task.branch &&
    current.head === task.base_commit &&
    current.main === task.base_commit &&
    current.fingerprint ===
      code.validation.fingerprint &&
    current.fingerprint ===
      security.integrity.after &&
    current.fingerprint ===
      ux.integrity.after &&
    current.fingerprint ===
      qa.integrity.after,
    "La implementacion difiere de la validada."
  );

  const snapshotFile = path.join(
    taskDir, "reviewer-snapshot.json"
  );

  const reportFile = path.join(
    taskDir, "reviewer-report.json"
  );

  const executionFile = path.join(
    taskDir, "reviewer-execution.json"
  );

  const resultFile = path.join(
    taskDir, "reviewer.json"
  );

  for (const file of [
    snapshotFile,
    reportFile,
    executionFile,
    resultFile
  ]) {
    assert(
      !fs.existsSync(file),
      `Ya existe un registro REVIEWER: ${file}`
    );
  }

  updateTask("running");
  started = true;

  const protectedFiles = [
    taskFile,
    path.join(taskDir, "plan.md"),
    path.join(taskDir, "build.json"),
    path.join(taskDir, "code.json"),
    path.join(taskDir, "security.json"),
    path.join(taskDir, "ui-ux.json"),
    path.join(taskDir, "qa.json"),
    path.join(taskDir, "qa-execution.json"),
    reviewerPolicyFile,
    promptFile,
    schemaFile
  ];

  const protectedHashes = protectedFiles.map(
    file => ({
      file,
      sha256: sha256(fs.readFileSync(file))
    })
  );

  const context = {
    schema_version: 1,
    task_id: taskId,
    attempt,
    created_at: new Date().toISOString(),
    snapshot: current,
    protected_hashes: protectedHashes
  };

  writeJson(snapshotFile, context);

  const snapshotHash = sha256(
    fs.readFileSync(snapshotFile)
  );

  const instructions = fs.readFileSync(
    promptFile, "utf8"
  );

  const prompt = [
    instructions,
    "",
    "## Contexto de la tarea",
    "",
    `Task ID: ${taskId}`,
    `Intento: ${attempt}`,
    `Directorio de trabajo: ${root}`,
    `Rama: ${task.branch}`,
    `Commit base: ${task.base_commit}`,
    "",
    `Estado: ${taskFile}`,
    `Plan: ${path.join(taskDir, "plan.md")}`,
    `CODE: ${path.join(taskDir, "code.json")}`,
    `SECURITY: ${path.join(taskDir, "security.json")}`,
    `UI_UX: ${path.join(taskDir, "ui-ux.json")}`,
    `QA: ${path.join(taskDir, "qa.json")}`,
    `Snapshot: ${snapshotFile}`,
    `Perfil del stack: ${path.join(taskDir, "profile-summary.md")}`,
    "",
    "Archivos de revision obligatoria:",
    JSON.stringify(
      current.files.map(item => item.file)
    ),
    "",
    "Archivos sensibles segun el perfil (revisar con especial atencion):",
    JSON.stringify(
      current.files
        .map(item => item.file)
        .filter(isSensitive)
    ),
    "",
    "Realiza la revision independiente ahora.",
    "No modifiques ningun archivo."
  ].join("\n");

  const execution = runCodexReview({
    root,
    prompt,
    schemaFile,
    outputFile: reportFile,
    policy
  });

  writeJson(executionFile, {
    schema_version: 1,
    task_id: taskId,
    attempt,
    ...execution
  });

  const after = createSnapshot(root);

  const modifiedProtectedFiles =
    protectedHashes
      .filter(item =>
        !fs.existsSync(item.file) ||
        sha256(fs.readFileSync(item.file)) !==
          item.sha256
      )
      .map(item => item.file);

  if (
    !fs.existsSync(snapshotFile) ||
    sha256(fs.readFileSync(snapshotFile)) !==
      snapshotHash
  ) {
    modifiedProtectedFiles.push(snapshotFile);
  }

  const integrityPassed =
    current.fingerprint === after.fingerprint &&
    modifiedProtectedFiles.length === 0;

  let report = null;

  let evaluation = {
    decision: "ERROR",
    outcome: "failed",
    counts: null,
    missing_files: [],
    files_reviewed_normalized: [],
    rejected_reviewed_files: [],
    blocking_findings: []
  };

  let reportError = null;

  if (!integrityPassed) {
    evaluation.decision = "BLOCK";
    evaluation.outcome = "blocked";

  } else if (execution.passed) {
    try {
      report = readJson(reportFile);

      evaluation = evaluateReview(
        report,
        current,
        policy,
        root
      );

    } catch (error) {
      reportError = error.message;
    }
  }

  const result = {
    schema_version: 1,
    task_id: taskId,
    attempt,
    provider: "openai",
    runner: "codex-cli",
    configured_model: policy.model,
    finalized_at: new Date().toISOString(),
    execution_passed: execution.passed,
    execution_error: execution.error,
    report_error: reportError,
    report,
    ...evaluation,
    integrity: {
      passed: integrityPassed,
      before: current.fingerprint,
      after: after.fingerprint,
      modified_protected_files:
        modifiedProtectedFiles
    }
  };

  writeJson(resultFile, result);

  recordBuildResult({
    taskDir,
    taskId,
    specialist: "REVIEWER",
    entry: {
      provider: "openai",
      attempt,
      decision: result.decision,
      outcome: result.outcome,
      report: "reviewer.json"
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

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    error: errorMessage(error),
    state_error: started
      ? markFailed(taskId, "REVIEWER")
      : null
  });
}
