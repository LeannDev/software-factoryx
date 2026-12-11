// Autocorreccion: decide si una etapa bloqueada puede devolver el
// trabajo a CODE y, si corresponde, prepara la correccion.
//
// Decisiones:
//   RETRY: CODE/running con fix-plan.json.
//   ESCALATE: no es corregible automaticamente; escribe escalation.json
//     y la tarea continua en RISK_ASSESSOR como riesgo alto (F6).
//   STOP: motivo tecnico (integridad, entorno); la tarea termina.
//   ERROR: fallo inesperado.

import fs from "node:fs";
import path from "node:path";
import {
  sha256,
  createSnapshot,
  git,
  normalizeReviewedFiles
} from "./lib/integrity.mjs";
import {
  REMEDIABLE_STAGES,
  STAGE_FILES,
  STAGE_RESULT,
  OUT_OF_SCOPE_REASON,
  REPEATED_PROBLEM_REASON,
  attemptCount,
  conflictsOutsideScope,
  isTechnicalReason,
  isValidRemediationPolicy,
  problemSignature
} from "./lib/remediation.mjs";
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
import {
  EXISTING_TESTS_CONSTRAINT,
  LAST_CORRECTION_FILE,
  OPTIONAL_FINDINGS_CONSTRAINT,
  buildCorrectionContext
} from "./lib/correction-context.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";

const taskId = process.argv[2];

let archiveDir = null;
let archiveStarted = false;

// ---- Adaptadores por etapa --------------------------------------
//
// Cada adaptador recibe el contexto y devuelve:
//   reasons: motivos que impiden corregir automaticamente.
//   findings, unmet_criteria, test_failures: lo que CODE debe corregir.

function emptyAssessment() {
  return {
    reasons: [],
    findings: [],
    unmet_criteria: [],
    test_failures: []
  };
}

function assessFindings(result, findings, stagePolicy, context) {
  for (const original of findings) {
    // Algunos auditores (Codex) informan rutas absolutas.
    const normalized = normalizeReviewedFiles(context.root, [original.file]);
    const finding = normalized.files.length === 1
      ? { ...original, file: normalized.files[0] }
      : original;

    if (stagePolicy.human_review_severities.includes(finding.severity)) {
      result.reasons.push(`Requiere revision humana: ${finding.id}`);
    } else if (!stagePolicy.retryable_severities.includes(finding.severity)) {
      result.reasons.push(`Severidad no corregible: ${finding.severity}`);
    }

    if (!context.changedFiles.has(finding.file)) {
      result.reasons.push(
        `Hallazgo fuera de los archivos modificados: ${finding.file}`
      );
    }

    result.findings.push(finding);
  }
}

function assessRunnerIssues(result, issues, stagePolicy) {
  assert(Array.isArray(issues), "Lista de fallos del runner invalida.");

  for (const issue of issues) {
    if (stagePolicy.retryable_issues.includes(issue.kind)) {
      result.test_failures.push(issue);
    } else {
      result.reasons.push(`Fallo no corregible: ${issue.kind}`);
    }
  }
}

function assessAuditCoverage(result, stageResult, statusField) {
  if (
    stageResult.report?.[statusField] !== "COMPLETED" ||
    !Array.isArray(stageResult.missing_files) ||
    stageResult.missing_files.length > 0
  ) {
    result.reasons.push("Auditoria incompleta.");
  }
}

function assessIntegrity(result, stageResult, context) {
  if (
    stageResult.integrity?.passed !== true ||
    stageResult.integrity.after !== context.current.fingerprint
  ) {
    result.reasons.push("Error de integridad.");
  }
}

function assessSnapshotPolicy(result, snapshotName, policyName, context) {
  const snapshot = readJson(path.join(context.taskDir, snapshotName));
  const policyRaw = fs.readFileSync(policyFile(policyName));

  if (
    snapshot.task_id !== taskId ||
    snapshot.snapshot?.fingerprint !== context.current.fingerprint ||
    snapshot.policy_sha256 !== sha256(policyRaw)
  ) {
    result.reasons.push("Error de integridad.");
  }
}

const adapters = {
  CODE(context) {
    const result = emptyAssessment();
    const code = context.code;

    assert(code.outcome === "blocked", "Resultado de CODE invalido.");

    if (code.status !== "IMPLEMENTED") {
      result.reasons.push(`CODE informo ${code.status}.`);
    }

    if (code.report?.blockers?.length > 0) {
      result.reasons.push("CODE informo bloqueos.");
    }

    if (code.validation?.passed !== true) {
      result.reasons.push("Violaciones de la politica de archivos.");
    }

    if (code.tests?.executed !== true) {
      result.reasons.push("Las pruebas no se ejecutaron.");
    } else if (code.tests.integrity?.passed !== true) {
      result.reasons.push("Error de integridad.");
    } else {
      assessRunnerIssues(
        result,
        code.tests.issues,
        context.policy.stages.CODE
      );
    }

    return result;
  },

  SECURITY(context) {
    const result = emptyAssessment();
    const security = context.stageResult;

    assert(security.decision === "BLOCK", "Resultado de SECURITY invalido.");

    assessAuditCoverage(result, security, "audit_status");
    assessIntegrity(result, security, context);
    assessSnapshotPolicy(
      result,
      "security-snapshot.json",
      "security.json",
      context
    );

    assert(
      Array.isArray(security.blocking_findings),
      "Lista de hallazgos invalida."
    );

    assessFindings(
      result,
      security.blocking_findings,
      context.policy.stages.SECURITY,
      context
    );

    return result;
  },

  UI_UX(context) {
    const result = emptyAssessment();
    const ux = context.stageResult;

    assert(ux.decision === "BLOCK", "Resultado de UI_UX invalido.");

    assessAuditCoverage(result, ux, "audit_status");
    assessIntegrity(result, ux, context);
    assessSnapshotPolicy(result, "ui-ux-snapshot.json", "ui-ux.json", context);

    assert(
      Array.isArray(ux.blocking_findings),
      "Lista de hallazgos invalida."
    );

    assessFindings(
      result,
      ux.blocking_findings,
      context.policy.stages.UI_UX,
      context
    );

    return result;
  },

  QA(context) {
    const result = emptyAssessment();
    const qa = context.stageResult;
    const stagePolicy = context.policy.stages.QA;

    assert(qa.decision === "BLOCK", "Resultado de QA invalido.");

    assessIntegrity(result, qa, context);

    if (qa.agent_executed === false) {
      // Bloqueo del runner, antes de invocar al agente.
      assessRunnerIssues(result, qa.issues, stagePolicy);
      return result;
    }

    assessAuditCoverage(result, qa, "assessment_status");
    assessSnapshotPolicy(result, "qa-snapshot.json", "qa.json", context);

    if (
      !Array.isArray(qa.missing_criteria) ||
      qa.missing_criteria.length > 0
    ) {
      result.reasons.push("Evaluacion incompleta: faltan criterios.");
    }

    assert(
      Array.isArray(qa.unmet_criteria) &&
      Array.isArray(qa.blocking_findings),
      "Resultado de QA invalido."
    );

    for (const criterion of qa.unmet_criteria) {
      if (stagePolicy.retryable_criteria.includes(criterion.status)) {
        result.unmet_criteria.push(criterion);
      } else {
        result.reasons.push(
          `Criterio no corregible (${criterion.status}): ${criterion.criterion}`
        );
      }
    }

    assessFindings(result, qa.blocking_findings, stagePolicy, context);

    return result;
  },

  REVIEWER(context) {
    const result = emptyAssessment();
    const review = context.stageResult;

    assert(review.decision === "BLOCK", "Resultado de REVIEWER invalido.");

    assessIntegrity(result, review, context);

    if (
      review.report?.review_status !== "COMPLETED" ||
      !Array.isArray(review.missing_files) ||
      review.missing_files.length > 0
    ) {
      result.reasons.push("Revision incompleta.");
    }

    const snapshot = readJson(
      path.join(context.taskDir, "reviewer-snapshot.json")
    );

    if (
      snapshot.task_id !== taskId ||
      snapshot.snapshot?.fingerprint !== context.current.fingerprint
    ) {
      result.reasons.push("Error de integridad.");
    }

    assert(
      Array.isArray(review.blocking_findings),
      "Lista de hallazgos invalida."
    );

    assessFindings(
      result,
      review.blocking_findings,
      context.policy.stages.REVIEWER,
      context
    );

    return result;
  }
};

// Firmas de los problemas que CODE recibiria en esta correccion.
function signaturesOf(stage, assessment) {
  return [
    ...assessment.findings.map(item => problemSignature("finding", stage, item)),
    ...assessment.unmet_criteria.map(item =>
      problemSignature("criterion", stage, item)
    ),
    ...assessment.test_failures.map(item =>
      problemSignature("test", stage, item)
    )
  ];
}

// Recorta los extractos de salida para acotar lo que recibe CODE.
function limitFeedback(failures, maxBytes) {
  let remaining = maxBytes;

  return failures.map(failure => {
    const detail = String(failure.detail ?? "");
    const bytes = Buffer.byteLength(detail);

    if (bytes <= remaining) {
      remaining -= bytes;
      return failure;
    }

    const kept = Buffer.from(detail).subarray(0, remaining).toString("utf8");
    remaining = 0;

    return {
      ...failure,
      detail: kept + "\n[...recortado por max_feedback_bytes]"
    };
  });
}

try {
  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));
  const profile = loadTaskProfile(root, task);

  assert(
    task.task_id === taskId &&
    task.schema_version === 1 &&
    REMEDIABLE_STAGES.includes(task.stage) &&
    task.status === "blocked",
    "La tarea no esta bloqueada en una etapa corregible."
  );

  const sourceStage = task.stage;

  const remediationPolicyRaw = fs.readFileSync(
    policyFile("remediation.json")
  );

  const policy = JSON.parse(remediationPolicyRaw);

  assert(
    isValidRemediationPolicy(policy),
    "Politica de autocorreccion invalida."
  );

  const code = readJson(path.join(taskDir, "code.json"));

  assert(code.task_id === taskId, "Resultado anterior invalido.");

  const stageResult = readJson(
    path.join(taskDir, STAGE_RESULT[sourceStage])
  );

  assert(
    stageResult.task_id === taskId &&
    stageResult.outcome === "blocked",
    "Resultado anterior invalido."
  );

  const remediationFile = path.join(taskDir, "remediation.json");
  const fixPlanFile = path.join(taskDir, "fix-plan.json");
  const attemptsRoot = path.join(taskDir, "attempts");

  const existing = fs.existsSync(remediationFile)
    ? readJson(remediationFile)
    : {
        schema_version: 2,
        task_id: taskId,
        retries_used: 0,
        history: []
      };

  const reasons = [];

  if (existing.schema_version !== 2) {
    reasons.push(
      "La tarea usa una version anterior de la autocorreccion. " +
      "Iniciar una tarea nueva."
    );
  }

  assert(
    existing.task_id === taskId &&
    Number.isInteger(existing.retries_used) &&
    existing.retries_used >= 0 &&
    Array.isArray(existing.history) &&
    existing.history.length === attemptCount(existing),
    "Historial de correcciones invalido."
  );

  assert(
    (task.attempt ?? 0) === attemptCount(existing),
    "El contador de intentos no coincide."
  );

  const current = createSnapshot(root);

  if (!policy.enabled) {
    reasons.push("Autocorreccion deshabilitada.");
  }

  if (existing.retries_used >= policy.max_retries) {
    reasons.push("Limite de reintentos alcanzado.");
  }

  if (
    current.branch !== task.branch ||
    current.branch !== `factory/${taskId}` ||
    current.head !== task.base_commit ||
    current.main !== task.base_commit
  ) {
    reasons.push("El entorno Git fue modificado.");
  }

  // El codigo no debe cambiar despues de la validacion de CODE.
  if (
    code.validation?.passed === true &&
    current.fingerprint !== code.validation.fingerprint
  ) {
    reasons.push("Error de integridad.");
  }

  const changedFiles = new Set(current.files.map(item => item.file));

  const assessment = adapters[sourceStage]({
    root,
    taskDir,
    policy,
    code,
    stageResult,
    current,
    changedFiles
  });

  reasons.push(...assessment.reasons);

  // B-106: CODE declaro que un fallo choca con un archivo que la
  // correccion no le deja tocar. Reintentar no lo resuelve: decide
  // una persona, que puede autorizar el archivo con DEVOLVER --permitir.
  const outOfScopeFiles = conflictsOutsideScope({
    planConflicts: code.report?.plan_conflicts ?? [],
    failures: assessment.test_failures,
    changedFiles,
    existsAtBase: file => {
      try {
        git(["cat-file", "-e", `${task.base_commit}:${file}`], root);
        return true;
      } catch {
        return false;
      }
    }
  });

  reasons.push(...outOfScopeFiles.map(file => OUT_OF_SCOPE_REASON + file));

  // Falta de progreso: un problema que ya motivo una correccion
  // anterior reaparece. Reintentar no lo va a resolver.
  const signatures = [...new Set(signaturesOf(sourceStage, assessment))];

  if (policy.stop_on_repeated_problem) {
    const previous = new Set(
      existing.history.flatMap(entry => entry.signatures ?? [])
    );

    for (const signature of signatures) {
      if (previous.has(signature)) {
        reasons.push(REPEATED_PROBLEM_REASON + signature);
      }
    }
  }

  const itemCount =
    assessment.findings.length +
    assessment.unmet_criteria.length +
    assessment.test_failures.length;

  if (itemCount === 0) {
    reasons.push("No existen problemas corregibles.");
  }

  const uniqueReasons = [...new Set(reasons)];

  const technical = uniqueReasons.some(isTechnicalReason);

  if (uniqueReasons.length > 0 && technical) {
    printResult({
      success: false,
      decision: "STOP",
      task_id: taskId,
      source_stage: sourceStage,
      retries_used: existing.retries_used,
      max_retries: policy.max_retries,
      reasons: uniqueReasons
    });

    process.exitCode = 1;

  } else if (uniqueReasons.length > 0) {
    // No es corregible automaticamente: decide una persona.
    const escalationFile = path.join(taskDir, "escalation.json");

    writeJson(escalationFile, {
      schema_version: 1,
      task_id: taskId,
      attempt: task.attempt ?? 0,
      source_stage: sourceStage,
      decision: "ESCALATE",
      created_at: new Date().toISOString(),
      fingerprint: current.fingerprint,
      reasons: uniqueReasons,
      out_of_scope_files: outOfScopeFiles,
      findings: assessment.findings,
      unmet_criteria: assessment.unmet_criteria,
      test_failures: limitFeedback(
        assessment.test_failures,
        policy.max_feedback_bytes
      )
    }, { exclusive: false });

    printResult({
      success: false,
      decision: "ESCALATE",
      task_id: taskId,
      source_stage: sourceStage,
      retries_used: existing.retries_used,
      max_retries: policy.max_retries,
      reasons: uniqueReasons,
      out_of_scope_files: outOfScopeFiles,
      escalation_file: escalationFile
    });

    process.exitCode = 1;

  } else {
    const usedAttempts = attemptCount(existing);
    const nextAttempt = usedAttempts + 1;

    const previousAttempt = String(usedAttempts).padStart(3, "0");

    for (const name of [
      "code-report.json",
      "code-validation.json",
      "code.json",
      STAGE_RESULT[sourceStage],
      ...(usedAttempts > 0 ? ["fix-plan.json"] : [])
    ]) {
      assert(
        fs.existsSync(path.join(taskDir, name)),
        `Falta informe obligatorio: ${name}`
      );
    }

    // Informes de la etapa de origen y de las anteriores.
    const lastStage = REMEDIABLE_STAGES.indexOf(sourceStage);
    const reports = [];

    for (const stage of REMEDIABLE_STAGES.slice(0, lastStage + 1)) {
      for (const name of STAGE_FILES[stage]) {
        if (fs.existsSync(path.join(taskDir, name))) {
          reports.push(name);
        }
      }
    }

    if (usedAttempts > 0) {
      reports.push("fix-plan.json");
    }

    if (fs.existsSync(path.join(taskDir, LAST_CORRECTION_FILE))) {
      reports.push(LAST_CORRECTION_FILE);
    }

    // Historial, diff de la ultima correccion y pruebas existentes: se
    // leen antes de archivar los informes del intento actual.
    const correction = buildCorrectionContext({
      root,
      taskDir,
      task,
      profile,
      current,
      sourceStage: sourceStage,
      requiredFindings: assessment.findings
    });

    fs.mkdirSync(attemptsRoot, { recursive: true });

    archiveDir = path.join(attemptsRoot, previousAttempt);

    assert(
      !fs.existsSync(archiveDir),
      "El intento anterior ya fue archivado."
    );

    const fixPlan = {
      schema_version: 2,
      task_id: taskId,
      attempt: nextAttempt,
      source_stage: sourceStage,
      created_at: new Date().toISOString(),
      previous_fingerprint: current.fingerprint,
      original_plan: "plan.md",
      allowed_files: [...changedFiles].sort(),
      allow_new_test_files: policy.allow_new_test_files,
      new_test_file_patterns: policy.allow_new_test_files
        ? profile.tests.new_file_patterns
        : [],
      findings: assessment.findings,
      unmet_criteria: assessment.unmet_criteria,
      test_failures: limitFeedback(
        assessment.test_failures,
        policy.max_feedback_bytes
      ),
      ...correction.fields,
      constraints: [
        "Respetar el plan original.",
        "Corregir todos los problemas indicados.",
        "Modificar solo los archivos autorizados.",
        policy.allow_new_test_files
          ? "Solo se permite crear archivos nuevos de pruebas " +
            `(${profile.tests.new_file_patterns.join(", ")}).`
          : "No crear archivos nuevos.",
        "No ampliar el alcance.",
        "No eliminar, omitir ni debilitar pruebas para que pasen.",
        EXISTING_TESTS_CONSTRAINT,
        OPTIONAL_FINDINGS_CONSTRAINT,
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
    for (const name of ["task.json", "build.json", "remediation.json"]) {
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

    const remediation = {
      schema_version: 2,
      task_id: taskId,
      status: "authorized",
      retries_used: existing.retries_used + 1,
      human_returns: existing.human_returns ?? 0,
      max_retries: policy.max_retries,
      policy_sha256: sha256(remediationPolicyRaw),
      previous_fingerprint: current.fingerprint,
      history: [
        ...existing.history,
        {
          attempt: nextAttempt,
          previous_attempt: previousAttempt,
          source_stage: sourceStage,
          archived_at: new Date().toISOString(),
          findings: assessment.findings.map(item => item.id),
          unmet_criteria: assessment.unmet_criteria.map(
            item => item.criterion
          ),
          test_failures: assessment.test_failures.map(item => item.kind),
          signatures
        }
      ]
    };

    writeJson(fixPlanFile, fixPlan);
    writeJson(remediationFile, remediation, { exclusive: false });

    const updated = updateTask(taskId, "CODE", "running");

    remediation.status = "in_progress";

    writeJson(remediationFile, remediation, { exclusive: false });

    printResult({
      success: true,
      decision: "RETRY",
      task: updated.task,
      source_stage: sourceStage,
      attempt: nextAttempt,
      max_retries: policy.max_retries,
      archive_dir: archiveDir,
      fix_plan_file: fixPlanFile
    });
  }

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    task_id: taskId ?? null,
    archive_started: archiveStarted,
    archive_dir: archiveDir,
    error: errorMessage(error)
  });
}
