// @ts-check
// Definiciones compartidas de RISK_ASSESSOR, decide.mjs y MAIN (F6).

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

/** Archivos de RISK_ASSESSOR y de la decision humana. */
export const RISK_FILES = [
  "escalation.json",
  "risk.json",
  "decision-request.md",
  "decision.json"
];

/** Decisiones humanas: palabra de entrada y codigo registrado. */
export const DECISIONS = {
  APROBAR: "APPROVE",
  DEVOLVER: "RETURN",
  RECHAZAR: "REJECT"
};

/**
 * @param {any} policy Contenido de policies/risk.json.
 * @returns {boolean}
 */
export function isValidRiskPolicy(policy) {
  const high = policy?.high_risk;
  const isCount = (/** @type {unknown} */ value) =>
    Number.isInteger(value) && /** @type {number} */ (value) >= 0;

  return (
    policy?.schema_version === 1 &&
    isCount(policy.max_human_returns) &&
    policy.max_human_returns <= 5 &&
    high && typeof high === "object" &&
    // Una escalacion siempre requiere a una persona.
    high.escalated === true &&
    typeof high.human_returned === "boolean" &&
    typeof high.pending_manual_verification === "boolean" &&
    Array.isArray(high.finding_severities) &&
    high.finding_severities.every(
      (/** @type {string} */ item) => SEVERITIES.includes(item)
    ) &&
    isCount(high.max_retries_for_low) &&
    isCount(high.max_changed_files) &&
    isCount(high.max_changed_lines) &&
    Array.isArray(high.sensitive_paths) &&
    high.sensitive_paths.every(
      (/** @type {unknown} */ item) => typeof item === "string" && item !== ""
    )
  );
}

/**
 * @param {any} policy Contenido de policies/main.json.
 * @returns {boolean}
 */
export function isValidMainPolicy(policy) {
  return (
    policy?.schema_version === 1 &&
    policy.merge_strategy === "ff-only" &&
    policy.allow_push === false &&
    policy.require_main_unchanged === true &&
    Number.isInteger(policy.commit_title_max_length) &&
    policy.commit_title_max_length >= 20 &&
    typeof policy.commit_trailer === "string" &&
    /^[A-Za-z][A-Za-z-]*$/.test(policy.commit_trailer)
  );
}

/**
 * Convierte un patron glob simple en una expresion regular.
 * Soporta "**" (cualquier cantidad de directorios), "*" y "?".
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  let source = "";

  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];

    if (char === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }

  return new RegExp(`^${source}$`);
}
