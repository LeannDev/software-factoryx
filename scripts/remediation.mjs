import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  git,
  sha256,
  createSnapshot
} from "./lib/integrity.mjs";

const scriptsDir = path.dirname(
  fileURLToPath(import.meta.url)
);

const pluginRoot = path.dirname(scriptsDir);

const taskId = process.argv[2];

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

function writeJson(file, data, exclusive = false) {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2) + "\n",
    { flag: exclusive ? "wx" : "w" }
  );
}

let archiveDir = null;
let archiveStarted = false;

try {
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
    root,
    ".factory",
    "tasks",
    taskId
  );

  const task = readJson(
    path.join(taskDir, "task.json")
  );

  assert(
    task.task_id === taskId &&
    task.schema_version === 1 &&
    task.stage === "SECURITY" &&
    task.status === "blocked",
    "La tarea no esta en SECURITY/blocked."
  );

  const security = readJson(
    path.join(taskDir, "security.json")
  );

  const securitySnapshot = readJson(
    path.join(taskDir, "security-snapshot.json")
  );

  const code = readJson(
    path.join(taskDir, "code.json")
  );

  const remediationPolicyRaw = fs.readFileSync(
    path.join(
      pluginRoot,
      "policies",
      "remediation.json"
    )
  );

  const policy = JSON.parse(remediationPolicyRaw);

  const securityPolicyRaw = fs.readFileSync(
    path.join(
      pluginRoot,
      "policies",
      "security.json"
    )
  );

  assert(
    policy.schema_version === 1 &&
    typeof policy.enabled === "boolean" &&
    policy.max_retries === 2 &&
    JSON.stringify(policy.retryable_severities) ===
      JSON.stringify(["HIGH", "MEDIUM"]) &&
    JSON.stringify(policy.human_review_severities) ===
      JSON.stringify(["CRITICAL"]) &&
    policy.require_complete_audit === true &&
    policy.require_integrity === true &&
    policy.require_full_reaudit === true &&
    policy.allow_scope_expansion === false,
    "Politica de autocorreccion invalida."
  );

  assert(
    security.task_id === taskId &&
    securitySnapshot.task_id === taskId &&
    code.task_id === taskId &&
    security.decision === "BLOCK" &&
    security.outcome === "blocked" &&
    code.validation?.passed === true,
    "Resultado anterior invalido."
  );

  const remediationFile = path.join(
    taskDir,
    "remediation.json"
  );

  const fixPlanFile = path.join(
    taskDir,
    "fix-plan.json"
  );

  const attemptsRoot = path.join(
    taskDir,
    "attempts"
  );

  const existing = fs.existsSync(remediationFile)
    ? readJson(remediationFile)
    : {
        schema_version: 1,
        task_id: taskId,
        retries_used: 0,
        history: []
      };

  assert(
    existing.task_id === taskId &&
    Number.isInteger(existing.retries_used) &&
    existing.retries_used >= 0 &&
    existing.retries_used <= policy.max_retries &&
    Array.isArray(existing.history) &&
    existing.history.length === existing.retries_used,
    "Historial de correcciones invalido."
  );

  assert(
    (task.attempt ?? 0) === existing.retries_used,
    "El contador de intentos no coincide."
  );

  const current = createSnapshot(root);

  const reasons = [];

  if (!policy.enabled) {
    reasons.push("Autocorreccion deshabilitada.");
  }

  if (
    existing.retries_used >= policy.max_retries
  ) {
    reasons.push("Limite de reintentos alcanzado.");
  }

  if (
    security.report?.audit_status !== "COMPLETED" ||
    !Array.isArray(security.missing_files) ||
    security.missing_files.length > 0
  ) {
    reasons.push("Auditoria incompleta.");
  }

  if (
    security.integrity?.passed !== true ||
    current.fingerprint !==
      security.integrity?.after ||
    current.fingerprint !==
      code.validation.fingerprint ||
    current.fingerprint !==
      securitySnapshot.snapshot?.fingerprint ||
    securitySnapshot.policy_sha256 !==
      sha256(securityPolicyRaw)
  ) {
    reasons.push("Error de integridad.");
  }

  if (
    current.branch !== task.branch ||
    current.branch !== `factory/${taskId}` ||
    current.head !== task.base_commit ||
    current.main !== task.base_commit
  ) {
    reasons.push("El entorno Git fue modificado.");
  }

  const findings = security.blocking_findings;

  assert(
    Array.isArray(findings),
    "Lista de hallazgos invalida."
  );

  if (findings.length === 0) {
    reasons.push("No existen hallazgos corregibles.");
  }

  const changedFiles = new Set(
    current.files.map(item => item.file)
  );

  for (const finding of findings) {
    if (
      policy.human_review_severities.includes(
        finding.severity
      )
    ) {
      reasons.push(
        `Requiere revision humana: ${finding.id}`
      );
    }

    if (
      !policy.retryable_severities.includes(
        finding.severity
      )
    ) {
      reasons.push(
        `Severidad no corregible: ${finding.severity}`
      );
    }

    if (!changedFiles.has(finding.file)) {
      reasons.push(
        `Hallazgo fuera de los archivos modificados: ${finding.file}`
      );
    }
  }

  if (reasons.length > 0) {
    console.log(JSON.stringify({
      success: false,
      decision: "STOP",
      task_id: taskId,
      retries_used: existing.retries_used,
      max_retries: policy.max_retries,
      reasons
    }, null, 2));

    process.exitCode = 1;

  } else {
    const nextAttempt = existing.retries_used + 1;

    const previousAttempt = String(
      existing.retries_used
    ).padStart(3, "0");

    const reports = [
      "code-report.json",
      "code-validation.json",
      "code.json",
      "security-snapshot.json",
      "security-report.json",
      "security.json"
    ];

    if (existing.retries_used > 0) {
      reports.push("fix-plan.json");
    }

    for (const name of reports) {
      assert(
        fs.existsSync(path.join(taskDir, name)),
        `Falta informe obligatorio: ${name}`
      );
    }

    fs.mkdirSync(attemptsRoot, {
      recursive: true
    });

    archiveDir = path.join(
      attemptsRoot,
      previousAttempt
    );

    assert(
      !fs.existsSync(archiveDir),
      "El intento anterior ya fue archivado."
    );

    const fixPlan = {
      schema_version: 1,
      task_id: taskId,
      attempt: nextAttempt,
      created_at: new Date().toISOString(),
      previous_fingerprint: current.fingerprint,
      original_plan: "plan.md",
      allowed_files: [...changedFiles].sort(),
      findings,
      constraints: [
        "Respetar el plan original.",
        "Corregir todos los hallazgos bloqueantes.",
        "Modificar solo los archivos autorizados.",
        "No ampliar el alcance.",
        "No eliminar ni debilitar pruebas.",
        "No modificar configuraciones.",
        "No agregar dependencias."
      ]
    };

    // Archivar antes de retirar los informes activos.
    fs.mkdirSync(archiveDir);
    archiveStarted = true;

    for (const name of reports) {
      fs.copyFileSync(
        path.join(taskDir, name),
        path.join(archiveDir, name),
        fs.constants.COPYFILE_EXCL
      );
    }

    // Conservar tambien el estado y el historial anterior.
    for (const name of [
      "task.json",
      "build.json",
      "remediation.json"
    ]) {
      const source = path.join(taskDir, name);

      if (fs.existsSync(source)) {
        fs.copyFileSync(
          source,
          path.join(archiveDir, name),
          fs.constants.COPYFILE_EXCL
        );
      }
    }

    for (const name of reports) {
      fs.unlinkSync(path.join(taskDir, name));
    }

    const remediation = {
      schema_version: 1,
      task_id: taskId,
      status: "authorized",
      retries_used: nextAttempt,
      max_retries: policy.max_retries,
      policy_sha256: sha256(remediationPolicyRaw),
      previous_fingerprint: current.fingerprint,
      history: [
        ...existing.history,
        {
          attempt: nextAttempt,
          previous_attempt: previousAttempt,
          archived_at: new Date().toISOString(),
          blocking_findings: findings.map(
            finding => finding.id
          )
        }
      ]
    };

    writeJson(fixPlanFile, fixPlan, true);
    writeJson(remediationFile, remediation);

    const updated = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(scriptsDir, "update-task.mjs"),
          taskId,
          "CODE",
          "running"
        ],
        { encoding: "utf8" }
      )
    );

    remediation.status = "in_progress";

    writeJson(remediationFile, remediation);

    console.log(JSON.stringify({
      success: true,
      decision: "RETRY",
      task: updated.task,
      attempt: nextAttempt,
      max_retries: policy.max_retries,
      archive_dir: archiveDir,
      fix_plan_file: fixPlanFile
    }, null, 2));
  }

} catch (error) {
  console.error(JSON.stringify({
    success: false,
    decision: "ERROR",
    task_id: taskId ?? null,
    archive_started: archiveStarted,
    archive_dir: archiveDir,
    error: error.message
  }, null, 2));

  process.exitCode = 1;
}
