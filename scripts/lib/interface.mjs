// @ts-check
// Politica UI/UX y deteccion de archivos de interfaz, compartidas por
// ui-ux.mjs y la suite de navegador (F5).

import path from "node:path";

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

/** Impactos de axe-core, de mayor a menor. */
export const AXE_IMPACTS = ["critical", "serious", "moderate", "minor"];

/**
 * @param {any} policy Contenido de policies/ui-ux.json.
 * @returns {boolean}
 */
export function isValidUiUxPolicy(policy) {
  const isPositiveInts = (/** @type {unknown} */ value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(item => Number.isInteger(item) && item > 0);

  return (
    policy?.schema_version === 2 &&
    policy.execution === "conditional" &&
    policy.allow_code_modifications === false &&
    policy.block_on_incomplete_audit === true &&
    Array.isArray(policy.interface_extensions) &&
    policy.interface_extensions.length > 0 &&
    policy.interface_extensions.every(
      (/** @type {unknown} */ item) => typeof item === "string" && item.startsWith(".")
    ) &&
    Array.isArray(policy.interface_path_segments) &&
    policy.interface_path_segments.every(
      (/** @type {unknown} */ item) => typeof item === "string" && item.length > 0
    ) &&
    JSON.stringify(policy.allowed_severities) === JSON.stringify(SEVERITIES) &&
    JSON.stringify(policy.blocking_severities) ===
      JSON.stringify(["CRITICAL", "HIGH"]) &&
    // Suite de navegador.
    Array.isArray(policy.axe_blocking_impacts) &&
    policy.axe_blocking_impacts.includes("critical") &&
    policy.axe_blocking_impacts.every(
      (/** @type {string} */ item) => AXE_IMPACTS.includes(item)
    ) &&
    isPositiveInts(policy.viewports) &&
    isPositiveInts(policy.overflow_viewports) &&
    policy.overflow_viewports.every(
      (/** @type {number} */ item) => policy.viewports.includes(item)
    ) &&
    Number.isInteger(policy.max_screenshots) &&
    policy.max_screenshots >= 0 &&
    policy.max_screenshots <= 10 &&
    typeof policy.require_e2e_for_interface_changes === "boolean"
  );
}

/**
 * Archivos de interfaz entre los modificados: por extension o por un
 * segmento de la ruta (components, templates, ...).
 *
 * @param {string[]} files
 * @param {any} policy
 * @returns {string[]}
 */
export function interfaceFiles(files, policy) {
  return files.filter(file => {
    const normalized = file.toLowerCase();

    return (
      policy.interface_extensions.includes(path.extname(normalized)) ||
      normalized.split("/").some(segment =>
        policy.interface_path_segments.includes(segment)
      )
    );
  });
}
