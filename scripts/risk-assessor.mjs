// RISK_ASSESSOR: clasifica la tarea en riesgo bajo o alto de forma
// determinista, a partir de los informes normalizados (F6).
//
// Entradas posibles:
//   REVIEWER/pending: la implementacion paso todas las etapas.
//   <etapa>/blocked con escalation.json: remediation.mjs escalo la tarea.
//
// Riesgo bajo: RISK_ASSESSOR/pending y la tarea continua a MAIN.
// Riesgo alto: RISK_ASSESSOR/awaiting_approval y decision-request.md
// para la persona que decide.

import fs from "node:fs";
import path from "node:path";
import { createSnapshot, git } from "./lib/integrity.mjs";
import { parseSections, getSection } from "./lib/plan.mjs";
import {
  REMEDIABLE_STAGES,
  STAGE_RESULT,
  attemptCount
} from "./lib/remediation.mjs";
import {
  globToRegExp,
  isValidRiskPolicy
} from "./lib/risk.mjs";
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
  taskDirectory,
  updateTask,
  writeJson
} from "./lib/common.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";

const taskId = process.argv[2];

let started = false;

function readOptional(file) {
  return fs.existsSync(file) ? readJson(file) : null;
}

// Lineas agregadas mas eliminadas de cada archivo modificado.
function changedLines(root, snapshot) {
  let total = 0;

  for (const item of snapshot.files) {
    if (item.status === "??") {
      const content = fs.readFileSync(path.join(root, item.file), "utf8");
      total += content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
      continue;
    }

    const numstat = git(["diff", "--numstat", "HEAD", "--", item.file], root);

    for (const line of numstat.split("\n").filter(Boolean)) {
      const [added, deleted] = line.split("\t");
      total += (Number(added) || 0) + (Number(deleted) || 0);
    }
  }

  return total;
}

function planObjective(taskDir, task) {
  const planFile = path.join(taskDir, "plan.md");

  if (fs.existsSync(planFile)) {
    const section = getSection(
      parseSections(fs.readFileSync(planFile, "utf8")),
      "Objetivo"
    );
    const first = section?.lines.find(line => line.trim() !== "");

    if (first) {
      return first.trim();
    }
  }

  return task.objective;
}

function findingLine(stage, finding) {
  const deferred = finding.deferred
    ? " (diferido: fuera de lo cambiado desde la revision anterior, no bloqueo)"
    : "";

  return `- [${stage}] ${finding.severity} ${finding.id ?? ""} ` +
    `(${finding.file ?? "sin archivo"})${deferred}: ${finding.description ?? ""}`;
}

function buildRequest(risk, task) {
  const decide = path.join(PLUGIN_ROOT, "scripts", "decide.mjs");
  const lines = [
    `# Decision requerida: ${taskId}`,
    "",
    `- Objetivo: ${risk.objective}`,
    `- Rama: ${task.branch}`,
    `- Commit base: ${task.base_commit}`,
    `- Intento: ${risk.attempt}`,
    risk.escalated
      ? `- Escalada desde: ${risk.source_stage}`
      : "- Paso todas las etapas, incluida REVIEWER.",
    "",
    "## Por que requiere una decision",
    "",
    ...risk.factors.map(factor => `- ${factor.detail}`),
    ""
  ];

  if (risk.escalation) {
    lines.push("## Motivos de la escalacion", "");
    lines.push(...risk.escalation.reasons.map(reason => `- ${reason}`), "");

    const open = [
      ...risk.escalation.findings.map(item =>
        findingLine(risk.source_stage, item)
      ),
      ...risk.escalation.unmet_criteria.map(item =>
        `- Criterio ${item.id ?? ""} ${item.status}: ${item.criterion}`
      ),
      ...risk.escalation.test_failures.map(item =>
        `- Prueba (${item.kind}): ${String(item.detail ?? "").split("\n")[0]}`
      )
    ];

    if (open.length > 0) {
      lines.push("## Problemas abiertos", "", ...open, "");
    }
  }

  if (risk.pending_manual_verification.length > 0) {
    lines.push("## Verificaciones manuales pendientes", "");
    lines.push(
      ...risk.pending_manual_verification.map(item =>
        `- ${item.criterion} (${item.evidence})`
      ),
      ""
    );
  }

  if (risk.plan_conflicts.length > 0) {
    lines.push(
      "## Conflictos del plan declarados por CODE",
      "",
      "CODE no pudo cumplir estos requisitos sin contradecir otra",
      "restriccion. Para resolverlos, DEVOLVER con indicaciones (por",
      "ejemplo, cual de las dos reglas prevalece) o APROBAR sin ellos.",
      "",
      ...risk.plan_conflicts.flatMap((/** @type {any} */ item) => [
        `- Requisito: ${item.requirement}`,
        `  Conflicto: ${item.conflict}`,
        `  Evidencia: ${item.evidence}`
      ]),
      ""
    );
  }

  // F7 (D3): el brain recortado no sube el riesgo, pero se informa.
  const brainOmitted = [...new Set(
    Object.values(task.brain?.agents ?? {})
      .flatMap((/** @type {any} */ agent) => agent?.omitted ?? [])
  )].sort();
  const brainIgnored = task.brain?.ignored ?? [];

  if (brainOmitted.length > 0 || brainIgnored.length > 0) {
    lines.push(
      "## Brain del proyecto",
      "",
      "Los agentes trabajaron sin estos archivos del brain:",
      "",
      ...brainOmitted.map(file => `- ${file} (omitido por tamano)`),
      ...brainIgnored.map((/** @type {any} */ item) => `- ${item.path} (ignorado: ${item.reason})`),
      ""
    );
  }

  if (risk.findings.length > 0) {
    lines.push("## Hallazgos registrados", "");
    lines.push(
      ...risk.findings.map(item => findingLine(item.stage, item)),
      ""
    );
  }

  lines.push(
    "## Archivos modificados",
    "",
    ...risk.changed_files.map(file => `- ${file}`),
    "",
    "## Decisiones disponibles",
    "",
    "Solo una persona puede decidir. Ejecutar en una terminal, o en",
    "Claude Code con el prefijo `!`:",
    ""
  );

  if (risk.approvable) {
    lines.push(
      "Aprobar e integrar en main:",
      "",
      `    node "${decide}" ${taskId} APROBAR "<motivo>"`,
      ""
    );
  } else {
    lines.push(
      "APROBAR no esta disponible: la implementacion no completo",
      "todas las auditorias (QA y REVIEWER).",
      ""
    );
  }

  const outOfScope = risk.escalation?.out_of_scope_files ?? [];
  const permit = (outOfScope.length > 0 ? outOfScope : ["<ruta>"])
    .map((/** @type {string} */ file) => `--permitir ${file}`)
    .join(" ");

  lines.push(
    "Devolver a CODE con indicaciones:",
    "",
    `    node "${decide}" ${taskId} DEVOLVER "<indicaciones para CODE>"`,
    "",
    outOfScope.length > 0
      ? "CODE no puede modificar estos archivos existentes y un fallo depende de ellos: " +
        outOfScope.join(", ") + ". Si las indicaciones lo requieren, autorizarlos:"
      : "Si las indicaciones requieren modificar archivos existentes que la tarea no toco " +
        "(por ejemplo, una prueba previa), autorizarlos con --permitir:",
    "",
    `    node "${decide}" ${taskId} DEVOLVER ${permit} "<indicaciones para CODE>"`,
    "",
    "Rechazar la tarea:",
    "",
    `    node "${decide}" ${taskId} RECHAZAR "<motivo>"`,
    ""
  );

  return lines.join("\n");
}

try {
  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));
  const profile = loadTaskProfile(root, task);
  const attempt = task.attempt ?? 0;

  assert(
    task.task_id === taskId && task.schema_version === 1,
    "Archivo de tarea invalido."
  );

  const policy = readJson(policyFile("risk.json"));

  assert(isValidRiskPolicy(policy), "Politica de riesgo invalida.");

  const riskFile = path.join(taskDir, "risk.json");
  const requestFile = path.join(taskDir, "decision-request.md");

  assert(!fs.existsSync(riskFile), "Ya existe un registro RISK_ASSESSOR.");

  const current = createSnapshot(root);

  assert(
    current.branch === `factory/${taskId}` &&
    current.branch === task.branch &&
    current.head === task.base_commit,
    "El entorno de RISK_ASSESSOR no es valido."
  );

  const reports = Object.fromEntries(
    REMEDIABLE_STAGES.map(stage => [
      stage,
      readOptional(path.join(taskDir, STAGE_RESULT[stage]))
    ])
  );

  let escalation = null;
  let approvable = false;

  if (task.stage === "REVIEWER" && task.status === "pending") {
    const review = reports.REVIEWER;

    assert(
      REMEDIABLE_STAGES.every(stage =>
        reports[stage]?.task_id === taskId &&
        reports[stage].attempt === attempt &&
        reports[stage].outcome === "pending"
      ) &&
      review.decision === "PASS" &&
      review.integrity?.after === current.fingerprint,
      "Los informes no coinciden con la implementacion."
    );

    approvable = true;

  } else {
    assert(
      REMEDIABLE_STAGES.includes(task.stage) && task.status === "blocked",
      "La tarea no esta lista para RISK_ASSESSOR."
    );

    escalation = readJson(path.join(taskDir, "escalation.json"));

    assert(
      escalation.task_id === taskId &&
      escalation.decision === "ESCALATE" &&
      escalation.attempt === attempt &&
      escalation.source_stage === task.stage &&
      escalation.fingerprint === current.fingerprint,
      "Escalacion invalida."
    );

    // D1: solo se puede aprobar si la implementacion completo todas
    // las auditorias y el unico bloqueo es de una revision completa.
    const review = reports.REVIEWER;

    approvable =
      task.stage === "REVIEWER" &&
      review?.decision === "BLOCK" &&
      review.integrity?.passed === true &&
      review.integrity.after === current.fingerprint &&
      review.report?.review_status === "COMPLETED" &&
      Array.isArray(review.missing_files) &&
      review.missing_files.length === 0;
  }

  updateTask(taskId, "RISK_ASSESSOR", "running");
  started = true;

  const high = policy.high_risk;
  const factors = [];
  const add = (id, detail) => factors.push({ id, detail });

  const remediation = readOptional(path.join(taskDir, "remediation.json"));
  const retries = remediation?.retries_used ?? 0;
  const humanReturns = remediation?.human_returns ?? 0;

  assert(attemptCount(remediation) === attempt, "El contador de intentos no coincide.");

  if (escalation) {
    add("escalated", `La autocorreccion escalo la tarea desde ${escalation.source_stage}.`);
  }

  const planConflicts = reports.CODE?.report?.plan_conflicts ?? [];

  if (high.plan_conflicts && planConflicts.length > 0) {
    add(
      "plan_conflicts",
      `CODE declaro ${planConflicts.length} conflicto(s) del plan: decidir como resolverlos.`
    );
  }

  if (high.human_returned && humanReturns > 0) {
    add("human_returned", `Una persona la devolvio a CODE ${humanReturns} vez/veces: confirmar el resultado.`);
  }

  const pendingManual = reports.QA?.pending_manual_verification ?? [];

  if (high.pending_manual_verification && pendingManual.length > 0) {
    add(
      "pending_manual_verification",
      `Verificaciones manuales pendientes: ${pendingManual.map(item => item.id).join(", ")}.`
    );
  }

  const findings = [];

  // REVIEWER: hallazgos MEDIUM que una revision repetida no bloqueo por
  // estar fuera de lo cambiado (review-delta.mjs).
  const deferredIds = new Set(
    (reports.REVIEWER?.deferred_findings ?? []).map(
      (/** @type {any} */ item) => item.id
    )
  );

  for (const stage of ["SECURITY", "UI_UX", "QA", "REVIEWER"]) {
    for (const finding of reports[stage]?.report?.findings ?? []) {
      findings.push({
        stage,
        ...finding,
        ...(stage === "REVIEWER" && deferredIds.has(finding.id)
          ? { deferred: true }
          : {})
      });
    }
  }

  const relevant = findings.filter(item =>
    high.finding_severities.includes(item.severity)
  );

  if (!escalation && relevant.length > 0) {
    add(
      "findings",
      `Hallazgos ${high.finding_severities.join("/")} no bloqueantes: ` +
      relevant.map(item => `${item.stage} ${item.id}`).join(", ") + "."
    );
  }

  if (retries > high.max_retries_for_low) {
    add("retries", `Uso ${retries} correcciones automaticas (limite para riesgo bajo: ${high.max_retries_for_low}).`);
  }

  const changedFiles = current.files.map(item => item.file);

  if (changedFiles.length > high.max_changed_files) {
    add("changed_files", `Modifica ${changedFiles.length} archivos (limite: ${high.max_changed_files}).`);
  }

  const lines = changedLines(root, current);

  if (lines > high.max_changed_lines) {
    add("changed_lines", `Modifica ${lines} lineas (limite: ${high.max_changed_lines}).`);
  }

  // Rutas sensibles de la politica, del perfil y del override.
  const patterns = [...high.sensitive_paths, ...profile.paths.sensitive]
    .map(globToRegExp);
  const sensitive = changedFiles.filter(file =>
    patterns.some(pattern => pattern.test(file))
  );

  if (sensitive.length > 0) {
    add("sensitive_paths", `Toca rutas sensibles: ${sensitive.join(", ")}.`);
  }

  if (high.skipped_checks && profile.skip_checks.length > 0) {
    add(
      "skipped_checks",
      `factory.config.json omite chequeos del perfil: ${profile.skip_checks.join(", ")}.`
    );
  }

  const ux = reports.UI_UX;

  if (ux?.required === true && ux.decision === "SKIPPED") {
    add("ui_ux_skipped", "UI/UX se omitio aunque el plan lo requeria.");
  }

  const level = factors.length > 0 ? "HIGH" : "LOW";

  const risk = {
    schema_version: 1,
    task_id: taskId,
    attempt,
    assessed_at: new Date().toISOString(),
    level,
    escalated: escalation !== null,
    source_stage: escalation?.source_stage ?? "REVIEWER",
    approvable,
    fingerprint: current.fingerprint,
    objective: planObjective(taskDir, task),
    factors,
    escalation: escalation && {
      reasons: escalation.reasons,
      findings: escalation.findings,
      unmet_criteria: escalation.unmet_criteria,
      test_failures: escalation.test_failures,
      out_of_scope_files: Array.isArray(escalation.out_of_scope_files)
        ? escalation.out_of_scope_files
        : []
    },
    pending_manual_verification: pendingManual,
    plan_conflicts: planConflicts,
    findings,
    retries_used: retries,
    human_returns: humanReturns,
    changed_files: changedFiles,
    changed_lines: lines
  };

  writeJson(riskFile, risk);

  if (level === "HIGH") {
    fs.writeFileSync(requestFile, buildRequest(risk, task), { flag: "wx" });
  }

  const updated = updateTask(
    taskId,
    "RISK_ASSESSOR",
    level === "HIGH" ? "awaiting_approval" : "pending"
  );
  started = false;

  printResult({
    success: true,
    decision: level === "HIGH" ? "HUMAN_APPROVAL_REQUIRED" : "AUTO_APPROVED",
    level,
    approvable,
    factors,
    task: updated.task,
    risk_file: riskFile,
    decision_request_file: level === "HIGH" ? requestFile : null
  });

} catch (error) {
  printFailure({
    success: false,
    decision: "ERROR",
    error: errorMessage(error),
    state_error: started ? markFailed(taskId, "RISK_ASSESSOR") : null
  });
}
