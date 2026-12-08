// Decision humana sobre una tarea de riesgo alto (F6).
//
// Uso: decide.mjs <task_id> <APROBAR|DEVOLVER|RECHAZAR> "<motivo o indicaciones>"
//
// Solo una persona debe ejecutarlo. El orquestador tiene prohibido
// invocarlo y el hook del plugin lo bloquea desde la herramienta Bash.
//
//   APROBAR: RISK_ASSESSOR/pending; la tarea continua a MAIN. Solo si
//     la implementacion completo todas las auditorias (risk.approvable).
//   DEVOLVER: vuelve a CODE/running con las indicaciones en fix-plan.json.
//     No consume el presupuesto automatico; limite max_human_returns.
//   RECHAZAR: RISK_ASSESSOR/rejected. La tarea termina.

import fs from "node:fs";
import path from "node:path";
import { createSnapshot, git, sha256 } from "./lib/integrity.mjs";
import {
  EXISTING_TESTS_CONSTRAINT,
  LAST_CORRECTION_FILE,
  OPTIONAL_FINDINGS_CONSTRAINT,
  buildCorrectionContext
} from "./lib/correction-context.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";
import {
  REMEDIABLE_STAGES,
  STAGE_FILES,
  attemptCount,
  isValidRemediationPolicy
} from "./lib/remediation.mjs";
import {
  DECISIONS,
  RISK_FILES,
  isValidRiskPolicy
} from "./lib/risk.mjs";
import {
  assert,
  assertTaskId,
  errorMessage,
  policyFile,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory,
  updateTask,
  writeJson
} from "./lib/common.mjs";

const [taskId, word, ...rest] = process.argv.slice(2);
const text = rest.join(" ").trim();

function gitUser(root) {
  try {
    return git(["config", "user.name"], root) || null;
  } catch {
    return null;
  }
}

try {
  assertTaskId(taskId);

  const decision = DECISIONS[String(word ?? "").toUpperCase()];

  assert(
    decision,
    "Uso: decide.mjs <task_id> <APROBAR|DEVOLVER|RECHAZAR> \"<motivo>\""
  );

  assert(text.length > 0, "Falta el motivo o las indicaciones.");

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));
  const attempt = task.attempt ?? 0;

  assert(
    task.task_id === taskId &&
    task.stage === "RISK_ASSESSOR" &&
    task.status === "awaiting_approval",
    "La tarea no espera una decision."
  );

  const risk = readJson(path.join(taskDir, "risk.json"));
  const current = createSnapshot(root);

  assert(
    risk.task_id === taskId &&
    risk.level === "HIGH" &&
    risk.attempt === attempt &&
    risk.fingerprint === current.fingerprint &&
    current.branch === task.branch &&
    current.head === task.base_commit,
    "La implementacion difiere de la evaluada por RISK_ASSESSOR."
  );

  if (decision === "APPROVE") {
    assert(
      risk.approvable === true,
      "APROBAR no esta disponible: la implementacion no completo " +
      "todas las auditorias. Usar DEVOLVER o RECHAZAR."
    );
  }

  const decisionFile = path.join(taskDir, "decision.json");

  const record = {
    schema_version: 1,
    task_id: taskId,
    attempt,
    decision,
    reason: text,
    decided_at: new Date().toISOString(),
    decided_by: gitUser(root),
    fingerprint: current.fingerprint
  };

  if (decision !== "RETURN") {
    writeJson(decisionFile, record);

    const updated = updateTask(
      taskId,
      "RISK_ASSESSOR",
      decision === "APPROVE" ? "pending" : "rejected"
    );

    printResult({ success: true, decision, task: updated.task });

  } else {
    const riskPolicy = readJson(policyFile("risk.json"));
    const remediationPolicyRaw = fs.readFileSync(policyFile("remediation.json"));
    const remediationPolicy = JSON.parse(remediationPolicyRaw);

    assert(isValidRiskPolicy(riskPolicy), "Politica de riesgo invalida.");
    assert(
      isValidRemediationPolicy(remediationPolicy),
      "Politica de autocorreccion invalida."
    );

    const remediationFile = path.join(taskDir, "remediation.json");

    const existing = fs.existsSync(remediationFile)
      ? readJson(remediationFile)
      : {
          schema_version: 2,
          task_id: taskId,
          retries_used: 0,
          human_returns: 0,
          history: []
        };

    const humanReturns = existing.human_returns ?? 0;

    assert(
      existing.schema_version === 2 &&
      existing.task_id === taskId &&
      Array.isArray(existing.history) &&
      existing.history.length === attemptCount(existing) &&
      attemptCount(existing) === attempt,
      "Historial de correcciones invalido."
    );

    assert(
      humanReturns < riskPolicy.max_human_returns,
      `Limite de devoluciones humanas alcanzado (${riskPolicy.max_human_returns}). ` +
      "Usar APROBAR o RECHAZAR."
    );

    const previousAttempt = String(attempt).padStart(3, "0");
    const archiveDir = path.join(taskDir, "attempts", previousAttempt);

    assert(!fs.existsSync(archiveDir), "El intento anterior ya fue archivado.");

    // Historial, diff de la ultima correccion y pruebas existentes:
    // antes de archivar los informes del intento actual.
    const correction = buildCorrectionContext({
      root,
      taskDir,
      task,
      profile: loadTaskProfile(root, task),
      current,
      sourceStage: risk.source_stage,
      requiredFindings: risk.escalation?.findings ?? []
    });

    writeJson(decisionFile, record);

    // Archivar todos los informes del intento y retirarlos.
    const reports = [
      ...REMEDIABLE_STAGES.flatMap(stage => STAGE_FILES[stage]),
      ...RISK_FILES,
      "fix-plan.json",
      LAST_CORRECTION_FILE
    ].filter(name => fs.existsSync(path.join(taskDir, name)));

    fs.mkdirSync(archiveDir, { recursive: true });

    for (const name of [...reports, "task.json", "build.json", "remediation.json"]) {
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

    if (correction.diff !== null) {
      fs.writeFileSync(
        path.join(taskDir, LAST_CORRECTION_FILE),
        correction.diff,
        { flag: "wx" }
      );
    }

    const nextAttempt = attempt + 1;
    const allowedFiles = current.files.map(item => item.file).sort();

    writeJson(path.join(taskDir, "fix-plan.json"), {
      schema_version: 2,
      task_id: taskId,
      attempt: nextAttempt,
      source_stage: "RISK_ASSESSOR",
      created_at: new Date().toISOString(),
      previous_fingerprint: current.fingerprint,
      original_plan: "plan.md",
      human_instructions: text,
      allowed_files: allowedFiles,
      allow_new_test_files: true,
      allow_new_files: true,
      findings: risk.escalation?.findings ?? [],
      unmet_criteria: risk.escalation?.unmet_criteria ?? [],
      test_failures: risk.escalation?.test_failures ?? [],
      ...correction.fields,
      constraints: [
        "Seguir las indicaciones de human_instructions: las escribio la persona que decide.",
        "Respetar el plan original salvo donde las indicaciones lo cambien.",
        "Se pueden crear archivos nuevos dentro de las rutas permitidas por el perfil (profile-summary.md).",
        "No ampliar el alcance mas alla de las indicaciones.",
        "No eliminar, omitir ni debilitar pruebas para que pasen.",
        EXISTING_TESTS_CONSTRAINT,
        OPTIONAL_FINDINGS_CONSTRAINT,
        "No modificar configuraciones.",
        "No agregar dependencias."
      ]
    });

    const remediation = {
      schema_version: 2,
      task_id: taskId,
      status: "authorized",
      retries_used: existing.retries_used ?? 0,
      human_returns: humanReturns + 1,
      max_retries: remediationPolicy.max_retries,
      policy_sha256: sha256(remediationPolicyRaw),
      previous_fingerprint: current.fingerprint,
      history: [
        ...existing.history,
        {
          attempt: nextAttempt,
          previous_attempt: previousAttempt,
          source_stage: "RISK_ASSESSOR",
          human: true,
          instructions: text,
          archived_at: new Date().toISOString(),
          findings: [],
          unmet_criteria: [],
          test_failures: [],
          signatures: []
        }
      ]
    };

    writeJson(remediationFile, remediation, { exclusive: false });

    const updated = updateTask(taskId, "CODE", "running");

    remediation.status = "in_progress";
    writeJson(remediationFile, remediation, { exclusive: false });

    printResult({
      success: true,
      decision,
      task: updated.task,
      attempt: nextAttempt,
      archive_dir: archiveDir,
      fix_plan_file: path.join(taskDir, "fix-plan.json")
    });
  }

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    task_id: taskId ?? null,
    error: errorMessage(error)
  });
}
