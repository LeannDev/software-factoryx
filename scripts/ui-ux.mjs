import fs from "node:fs";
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
  return updateTaskState(taskId, "UI_UX", status);
}

function readArchitectFlag(plan) {
  let inside = false;
  const flags = [];

  for (const line of plan.split(/\r?\n/)) {
    if (
      line.trim() === "## Especialistas necesarios"
    ) {
      inside = true;
      continue;
    }

    if (inside && line.startsWith("## ")) {
      break;
    }

    if (
      inside &&
      /^\s*UI_UX_REQUIRED:/.test(line)
    ) {
      flags.push(line.trim());
    }
  }

  assert(
    flags.length === 1 &&
    /^UI_UX_REQUIRED: (true|false)$/.test(flags[0]),
    "Clasificacion de Architect invalida."
  );

  return flags[0] === "UI_UX_REQUIRED: true";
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

  if (
    action === "finalize" &&
    task.task_id === taskId &&
    task.stage === "UI_UX" &&
    task.status === "running"
  ) {
    started = true;
  }

  const code = readJson(
    path.join(taskDir, "code.json")
  );

  const security = readJson(
    path.join(taskDir, "security.json")
  );

  const planFile = path.join(taskDir, "plan.md");
  const planRaw = fs.readFileSync(planFile);

  const policyRaw = fs.readFileSync(policyFile("ui-ux.json"));

  const policy = JSON.parse(policyRaw);

  const severities = [
    "CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"
  ];

  assert(
    policy.schema_version === 1 &&
    policy.execution === "conditional" &&
    policy.allow_code_modifications === false &&
    policy.block_on_incomplete_audit === true &&
    Array.isArray(policy.interface_extensions) &&
    policy.interface_extensions.every(
      x => typeof x === "string" && x.startsWith(".")
    ) &&
    policy.interface_extensions.length > 0 &&
    Array.isArray(policy.interface_path_segments) &&
    policy.interface_path_segments.every(
      x => typeof x === "string" && x.length > 0
    ) &&
    JSON.stringify(policy.allowed_severities) ===
      JSON.stringify(severities) &&
    JSON.stringify(policy.blocking_severities) ===
      JSON.stringify(["CRITICAL", "HIGH"]),
    "Politica UI/UX invalida."
  );

  const attempt = task.attempt ?? 0;

  assert(
    task.schema_version === 1 &&
    task.task_id === taskId &&
    code.task_id === taskId &&
    code.attempt === attempt &&
    code.status === "IMPLEMENTED" &&
    code.validation?.passed === true &&
    security.task_id === taskId &&
    security.attempt === attempt &&
    security.decision === "PASS" &&
    security.outcome === "pending" &&
    security.integrity?.passed === true,
    "CODE o SECURITY no validos."
  );

  const current = createSnapshot(root);

  assert(
    current.branch === `factory/${taskId}` &&
    current.branch === task.branch &&
    current.head === task.base_commit &&
    current.main === task.base_commit &&
    current.fingerprint === code.validation.fingerprint &&
    current.fingerprint === security.integrity.after,
    "El codigo difiere del auditado por SECURITY."
  );

  const snapshotFile = path.join(
    taskDir, "ui-ux-snapshot.json"
  );

  const reportFile = path.join(
    taskDir, "ui-ux-report.json"
  );

  const resultFile = path.join(
    taskDir, "ui-ux.json"
  );

  function finish(result) {
    writeJson(resultFile, result);

    recordBuildResult({
      taskDir,
      taskId,
      specialist: "UI_UX",
      register: result.required,
      entry: {
        attempt,
        decision: result.decision,
        executed: result.executed,
        outcome: result.outcome,
        report: "ui-ux.json"
      }
    });

    const updated = updateTask(result.outcome);

    started = false;

    printResult({
      success: result.outcome === "pending",
      decision: result.decision,
      task: updated.task,
      result
    });

    if (result.outcome !== "pending") {
      process.exitCode = 1;
    }
  }

  if (action === "start") {
    assert(
      task.stage === "SECURITY" &&
      task.status === "pending",
      "La tarea no esta preparada para UI_UX."
    );

    assert(
      !fs.existsSync(snapshotFile) &&
      !fs.existsSync(reportFile) &&
      !fs.existsSync(resultFile),
      "Ya existen registros de UI_UX."
    );

    const architectRequired = readArchitectFlag(
      planRaw.toString("utf8")
    );

    const interfaceFiles = current.files
      .map(item => item.file)
      .filter(file => {
        const normalized = file.toLowerCase();

        return (
          policy.interface_extensions.includes(
            path.extname(normalized)
          ) ||
          normalized.split("/").some(segment =>
            policy.interface_path_segments.includes(segment)
          )
        );
      });

    const required =
      architectRequired || interfaceFiles.length > 0;

    const reasons = [];

    if (architectRequired) {
      reasons.push("Architect requiere UI/UX.");
    }

    if (interfaceFiles.length > 0) {
      reasons.push(
        "Se detectaron archivos de interfaz."
      );
    }

    if (!required) {
      reasons.push(
        "Architect no requiere UI/UX y no se detectaron archivos de interfaz."
      );
    }

    const updated = updateTask("running");
    started = true;

    const context = {
      schema_version: 1,
      task_id: taskId,
      attempt,
      created_at: new Date().toISOString(),
      required,
      architect_required: architectRequired,
      interface_files: interfaceFiles,
      reasons,
      plan_sha256: sha256(planRaw),
      policy_sha256: sha256(policyRaw),
      snapshot: current
    };

    writeJson(snapshotFile, context);

    if (!required) {
      finish({
        schema_version: 1,
        task_id: taskId,
        attempt,
        required: false,
        executed: false,
        decision: "SKIPPED",
        outcome: "pending",
        reasons,
        finalized_at: new Date().toISOString(),
        integrity: {
          passed: true,
          before: current.fingerprint,
          after: current.fingerprint
        }
      });

    } else {
      printResult({
        success: true,
        decision: "REQUIRED",
        task: updated.task,
        snapshot_file: snapshotFile,
        interface_files: interfaceFiles,
        files_to_review: current.files.map(
          item => item.file
        ),
        reasons
      });
    }

  } else {
    assert(
      task.stage === "UI_UX" &&
      task.status === "running",
      "La tarea no esta en UI_UX/running."
    );

    assert(
      !fs.existsSync(resultFile),
      "UI_UX ya fue finalizado."
    );

    const before = readJson(snapshotFile);
    const report = readJson(reportFile);

    assert(
      before.task_id === taskId &&
      before.attempt === attempt &&
      before.required === true,
      "Snapshot UI/UX invalido."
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
      "Resumen invalido."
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

    const ids = new Set();

    const counts = Object.fromEntries(
      severities.map(level => [level, 0])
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
          `Campo invalido: ${field}`
        );
      }

      assert(
        !ids.has(finding.id),
        "Identificador de hallazgo duplicado."
      );

      ids.add(finding.id);

      assert(
        severities.includes(finding.severity),
        "Severidad invalida."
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
      before.policy_sha256 === sha256(policyRaw) &&
      before.plan_sha256 === sha256(planRaw);

    let decision = "PASS";
    let outcome = "pending";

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
    }

    finish({
      schema_version: 1,
      task_id: taskId,
      attempt,
      agent: "software-factory:ui-ux",
      configured_model: "sonnet",
      required: true,
      executed: true,
      decision,
      outcome,
      finalized_at: new Date().toISOString(),
      reasons: before.reasons,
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
    });
  }

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    error: errorMessage(error),
    state_error: started
      ? markFailed(taskId, "UI_UX")
      : null
  });
}
