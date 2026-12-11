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
import {
  interfaceFiles as detectInterfaceFiles,
  isValidUiUxPolicy,
  mobileRuleSeverities
} from "./lib/interface.mjs";
import { parseSections, readUiUxFlag } from "./lib/plan.mjs";
import { verifyBrainContext } from "./lib/brain.mjs";

const [action, taskId] = process.argv.slice(2);

function updateTask(status) {
  return updateTaskState(taskId, "UI_UX", status);
}

function readArchitectFlag(plan) {
  const flag = readUiUxFlag(parseSections(plan));

  assert(
    flag !== null,
    "Clasificacion de Architect invalida."
  );

  return flag;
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

  if (action === "finalize") {
    // El contexto del brain de UI/UX no cambio desde INPUT (F7, D5).
    verifyBrainContext(taskDir, task, "ui-ux");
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

  assert(isValidUiUxPolicy(policy), "Politica UI/UX invalida.");

  const severities = policy.allowed_severities;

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

    const interfaceFiles = detectInterfaceFiles(
      current.files.map(item => item.file),
      policy
    );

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

    // Evidencia de la suite de navegador de CODE (F5): violaciones de
    // axe no bloqueantes y capturas. Es valida porque el fingerprint no
    // cambio desde CODE.
    const browserRun = code.tests?.browser;
    const browser = browserRun?.executed === true
      ? {
          executed: true,
          artifacts_dir: browserRun.artifacts_dir,
          nonblocking_violations: browserRun.nonblocking_violations,
          screenshots: browserRun.screenshots.slice(0, policy.max_screenshots),
          screenshot_details: (browserRun.screenshot_details ?? []).slice(0, policy.max_screenshots),
          axe_skipped: browserRun.axe_skipped ?? [],
          viewports: browserRun.viewports,
          axe_viewports: browserRun.axe_viewports ?? browserRun.viewports
        }
      : {
          executed: false,
          reason: browserRun?.reason ?? "Navegador no habilitado."
        };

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
      browser,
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
        browser,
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

    const mobileRules = mobileRuleSeverities(policy);

    const adjustedFindings = [];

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

      // Un hallazgo que cita una regla de diseno movil toma la severidad
      // de la politica, no la que eligio el agente.
      if (finding.rule !== undefined) {
        assert(
          typeof finding.rule === "string" &&
          mobileRules.has(finding.rule),
          `Regla de diseno movil desconocida: ${finding.rule}`
        );

        const ruleSeverity = mobileRules.get(finding.rule);

        if (finding.severity !== ruleSeverity) {
          finding.reported_severity = finding.severity;
          finding.severity = ruleSeverity;
          adjustedFindings.push(finding.id);
        }
      }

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
      severity_adjusted_findings: adjustedFindings,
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
