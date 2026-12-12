// @ts-check
// Definiciones compartidas de la autocorreccion (F3, F3.1).

import { ISSUE_KINDS } from "./qa-runner.mjs";

/** Etapas que pueden devolver trabajo a CODE, en orden de ejecucion. */
export const REMEDIABLE_STAGES = ["CODE", "SECURITY", "UI_UX", "QA", "REVIEWER"];

/** Informes de cada etapa, en orden de ejecucion. */
export const STAGE_FILES = {
  CODE: ["code-report.json", "code-validation.json", "code.json"],
  SECURITY: ["security-snapshot.json", "security-report.json", "security.json"],
  UI_UX: ["ui-ux-snapshot.json", "ui-ux-report.json", "ui-ux.json"],
  QA: ["qa-snapshot.json", "qa-execution.json", "qa-report.json", "qa.json"],
  REVIEWER: [
    "reviewer-snapshot.json",
    "reviewer-execution.json",
    "reviewer-report.json",
    "reviewer.json",
    "reviewer-delta.json",
    "reviewer-delta.diff"
  ]
};

/** Informe normalizado de cada etapa. */
export const STAGE_RESULT = {
  CODE: "code.json",
  SECURITY: "security.json",
  UI_UX: "ui-ux.json",
  QA: "qa.json",
  REVIEWER: "reviewer.json"
};

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

/**
 * @param {unknown} value
 * @param {string[]} allowed
 */
function isSubset(value, allowed) {
  return (
    Array.isArray(value) &&
    value.every(item => allowed.includes(item))
  );
}

/**
 * @param {any} policy Contenido de policies/remediation.json.
 * @returns {boolean}
 */
export function isValidRemediationPolicy(policy) {
  const stages = policy?.stages;

  return (
    policy?.schema_version === 2 &&
    typeof policy.enabled === "boolean" &&
    Number.isInteger(policy.max_retries) &&
    policy.max_retries >= 0 &&
    policy.max_retries <= 5 &&
    Number.isInteger(policy.max_feedback_bytes) &&
    policy.max_feedback_bytes > 0 &&
    policy.require_complete_audit === true &&
    policy.require_integrity === true &&
    policy.require_full_reaudit === true &&
    policy.allow_scope_expansion === false &&
    typeof policy.allow_new_test_files === "boolean" &&
    typeof policy.stop_on_repeated_problem === "boolean" &&
    stages && typeof stages === "object" &&
    JSON.stringify(Object.keys(stages).sort()) ===
      JSON.stringify([...REMEDIABLE_STAGES].sort()) &&
    isSubset(stages.CODE.retryable_issues, ISSUE_KINDS) &&
    isSubset(stages.QA.retryable_issues, ISSUE_KINDS) &&
    // CODE no puede corregir un tiempo agotado ni un entorno incompleto.
    ["timeout", "environment_error"].every(kind =>
      !stages.CODE.retryable_issues.includes(kind) &&
      !stages.QA.retryable_issues.includes(kind)
    ) &&
    ["SECURITY", "UI_UX", "QA", "REVIEWER"].every(stage =>
      isSubset(stages[stage].retryable_severities, SEVERITIES) &&
      isSubset(stages[stage].human_review_severities, SEVERITIES)
    ) &&
    stages.SECURITY.human_review_severities.includes("CRITICAL") &&
    stages.REVIEWER.human_review_severities.includes("CRITICAL") &&
    isSubset(stages.QA.retryable_criteria, ["NOT_MET", "NOT_VERIFIED"])
  );
}

/**
 * Indica si el informe archivado de la etapa de origen acredita un
 * bloqueo valido sobre el fingerprint que se va a corregir.
 *
 * @param {string} stage
 * @param {any} result Informe normalizado archivado.
 * @param {string} taskId
 * @param {string} fingerprint
 * @returns {boolean}
 */
export function isValidBlockedResult(stage, result, taskId, fingerprint) {
  if (result?.task_id !== taskId || result.outcome !== "blocked") {
    return false;
  }

  if (stage === "CODE") {
    return (
      result.validation?.passed === true &&
      result.validation.fingerprint === fingerprint &&
      result.tests?.executed === true &&
      result.tests.integrity?.passed === true
    );
  }

  return (
    result.decision === "BLOCK" &&
    result.integrity?.passed === true &&
    result.integrity.after === fingerprint
  );
}

/**
 * Firma estable de un problema, para detectar si reaparece despues de
 * una correccion. No usa identificadores (QA-001, REV-002) ni lineas,
 * porque cambian entre ejecuciones.
 *
 *   hallazgo: etapa, archivo y categoria.
 *   criterio: identificador del plan (CA1).
 *   fallo de prueba: tipo, archivo y nombre de la prueba.
 *
 * @param {"finding" | "criterion" | "test"} type
 * @param {string} stage Etapa de origen.
 * @param {any} item
 * @returns {string}
 */
export function problemSignature(type, stage, item) {
  if (type === "finding") {
    return `finding:${stage}:${item.file}:${item.category ?? ""}`;
  }

  if (type === "criterion") {
    return `criterion:${item.id ?? item.criterion}`;
  }

  const first = String(item.detail ?? "").split(/\r?\n/)[0];
  const name = first.replace(/^\s*not ok \d+\s*-?\s*/, "").trim();

  return `test:${item.kind}:${item.file ?? ""}:${name}`;
}

/**
 * Intentos de correccion de la tarea: automaticos (retries_used) mas
 * devoluciones humanas desde RISK_ASSESSOR (human_returns). Es el valor
 * de task.attempt y el numero de entradas del historial.
 *
 * @param {any} remediation Contenido de remediation.json.
 * @returns {number}
 */
export function attemptCount(remediation) {
  return (remediation?.retries_used ?? 0) + (remediation?.human_returns ?? 0);
}

/**
 * Motivos de detencion tecnicos: los informes no coinciden con el codigo
 * o con el entorno, asi que una persona no puede decidir con ellos. El
 * resto de los motivos se escala a RISK_ASSESSOR.
 */
const TECHNICAL_REASONS = [
  "Error de integridad.",
  "El entorno Git fue modificado.",
  "La tarea usa una version anterior de la autocorreccion.",
  // El interprete o una dependencia del perfil no estan disponibles.
  "Fallo no corregible: environment_error"
];

/**
 * @param {string} reason
 * @returns {boolean}
 */
export function isTechnicalReason(reason) {
  return TECHNICAL_REASONS.some(prefix => reason.startsWith(prefix));
}

/** Prefijo del motivo de escalacion por un problema que reaparece. */
export const REPEATED_PROBLEM_REASON = "Problema repetido tras una correccion: ";

/** Prefijo del motivo de escalacion por un conflicto fuera de la correccion (B-106). */
export const OUT_OF_SCOPE_REASON =
  "Conflicto declarado por CODE con un archivo que no puede modificar: ";

const PATH_PATTERN = /[A-Za-z0-9_\-][A-Za-z0-9_.\-/]*\.[A-Za-z0-9]+/g;

/**
 * Archivos que impiden corregir un fallo de pruebas porque CODE declaro
 * un conflicto sobre ellos (plan_conflicts) y quedan fuera de los que la
 * correccion puede modificar (B-106). Reintentar no puede resolverlo:
 * la siguiente correccion solo autoriza los archivos ya modificados.
 *
 * Un archivo cuenta si: el fallo lo nombra (campo file o texto del
 * detalle), algun conflicto lo nombra, no esta entre los modificados y
 * existia en el commit base.
 *
 * @param {object} options
 * @param {any[]} options.planConflicts plan_conflicts del informe de CODE.
 * @param {any[]} options.failures Fallos de pruebas corregibles.
 * @param {Set<string>} options.changedFiles Archivos modificados por la tarea.
 * @param {(file: string) => boolean} options.existsAtBase
 * @returns {string[]} Rutas ordenadas, sin repetir.
 */
export function conflictsOutsideScope({
  planConflicts,
  failures,
  changedFiles,
  existsAtBase
}) {
  const texts = (Array.isArray(planConflicts) ? planConflicts : [])
    .map(item => [item?.requirement, item?.conflict, item?.evidence]
      .map(value => String(value ?? ""))
      .join("\n"));

  if (texts.length === 0) {
    return [];
  }

  const conflictPaths = new Set(
    texts.flatMap(text => text.match(PATH_PATTERN) ?? [])
  );

  const result = new Set();

  for (const failure of failures) {
    const detail = String(failure?.detail ?? "");
    const candidates = typeof failure?.file === "string" && failure.file
      ? [failure.file]
      : [...conflictPaths].filter(file => detail.includes(file));

    for (const file of candidates) {
      if (
        !changedFiles.has(file) &&
        texts.some(text => text.includes(file)) &&
        existsAtBase(file)
      ) {
        result.add(file);
      }
    }
  }

  return [...result].sort();
}
