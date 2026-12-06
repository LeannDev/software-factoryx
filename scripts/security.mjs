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

const [action, taskId] = process.argv.slice(2);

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
        "SECURITY",
        status
      ],
      { encoding: "utf8" }
    )
  );
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

let securityStarted = false;

try {
  assert(
    ["start", "finalize"].includes(action),
    "Accion invalida. Utilizar start o finalize."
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
    root,
    ".factory",
    "tasks",
    taskId
  );

  const taskFile = path.join(taskDir, "task.json");
  const codeFile = path.join(taskDir, "code.json");
  const buildFile = path.join(taskDir, "build.json");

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

  const policyFile = path.join(
    pluginRoot,
    "policies",
    "security.json"
  );

  const policyRaw = fs.readFileSync(policyFile);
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

    console.log(JSON.stringify({
      success: true,
      task: updated.task,
      snapshot_file: snapshotFile,
      files_to_review: current.files.map(
        item => item.file
      ),
      fingerprint: current.fingerprint
    }, null, 2));

  } else {
    assert(
      task.stage === "SECURITY" &&
      task.status === "running",
      "La tarea no esta en SECURITY/running."
    );

    securityStarted = true;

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

    const missingFiles = before.snapshot.files
      .map(item => item.file)
      .filter(file =>
        !report.files_reviewed.includes(file)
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
      blocking_findings: blockingFindings,
      integrity: {
        passed: integrityPassed,
        before: before.snapshot.fingerprint,
        after: current.fingerprint
      }
    };

    writeJson(resultFile, result);

    const build = readJson(buildFile);

    assert(
      build.task_id === taskId &&
      Array.isArray(build.specialists) &&
      Array.isArray(build.results),
      "Archivo build.json invalido."
    );

    if (!build.specialists.includes("SECURITY")) {
      build.specialists.push("SECURITY");
    }

    build.results.push({
      specialist: "SECURITY",
      attempt: task.attempt ?? 0,
      outcome,
      report: "security.json",
      finished_at: new Date().toISOString()
    });

    fs.writeFileSync(
      buildFile,
      JSON.stringify(build, null, 2) + "\n"
    );

    const updated = updateTask(outcome);

    securityStarted = false;

    console.log(JSON.stringify({
      success: decision === "PASS",
      task: updated.task,
      result
    }, null, 2));

    if (decision !== "PASS") {
      process.exitCode = 1;
    }
  }

} catch (error) {
  let stateError = null;

  if (securityStarted) {
    try {
      updateTask("failed");
    } catch (updateError) {
      stateError = updateError.message;
    }
  }

  console.error(JSON.stringify({
    success: false,
    error: error.message,
    state_error: stateError
  }, null, 2));

  process.exitCode = 1;
}
