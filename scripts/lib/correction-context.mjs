// @ts-check
// Contexto de una correccion para CODE (fix-plan.json).
//
// Ademas de los problemas a corregir, CODE recibe:
//
// - previous_corrections: que se le pidio en cada correccion anterior y
//   que respondio (resumen, archivos, desviaciones), para no deshacer una
//   correccion previa al hacer la siguiente.
// - last_correction: el diff de lo que cambio en la ultima correccion,
//   para ubicar una regresion. Cada fix-plan guarda en previous_baseline
//   el contenido de partida como blobs de Git (review-delta.mjs); la
//   siguiente correccion lo compara con el estado actual.
// - existing_tests: las pruebas que ya existian en el commit base. Deben
//   seguir pasando y no se modifican para que pasen; related indica las
//   que mencionan algun archivo de la tarea.
// - optional_findings: hallazgos del intento actual que no bloquearon
//   (de cualquier auditoria, incluidos los diferidos de REVIEWER). CODE
//   puede corregirlos si el cambio es pequeno y no amplia el alcance:
//   asi no reaparecen en cada vuelta.
// - plan_conflicts: conflictos del plan que CODE declaro en el intento
//   actual; los decide una persona.
//
// Lo usan remediation.mjs (autocorreccion) y decide.mjs (DEVOLVER).

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { globMatcher } from "./glob.mjs";
import { computeDelta, storeBaseline } from "./review-delta.mjs";

/** Archivo con el diff de la ultima correccion, en el directorio de la tarea. */
export const LAST_CORRECTION_FILE = "last-correction.diff";

const TEXT_LIMIT = 600;
const MAX_ITEMS = 20;
const MAX_EXISTING_TESTS = 40;
const MAX_OPTIONAL_FINDINGS = 15;

/** Informe normalizado de cada auditoria, en orden de ejecucion. */
const AUDIT_REPORTS = [
  ["SECURITY", "security.json"],
  ["UI_UX", "ui-ux.json"],
  ["QA", "qa.json"],
  ["REVIEWER", "reviewer.json"]
];

const SEVERITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

/** @param {unknown} value */
function short(value) {
  const text = String(value ?? "").trim();
  return text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) + " [...]" : text;
}

/** @param {unknown} value */
function strings(value) {
  return Array.isArray(value)
    ? value.filter(item => typeof item === "string").slice(0, MAX_ITEMS).map(short)
    : [];
}

/** @param {string} file */
function readOptional(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** @param {number} attempt */
function pad(attempt) {
  return String(attempt).padStart(3, "0");
}

/**
 * Descripcion breve de cada problema de un fix-plan.
 *
 * @param {any} fixPlan
 * @returns {string[]}
 */
function problemsOf(fixPlan) {
  const findings = (fixPlan.findings ?? []).map((/** @type {any} */ item) =>
    `${item.id ?? ""} ${item.severity ?? ""} ${item.file ?? ""}` +
    `${item.line ? `:${item.line}` : ""}: ${item.description ?? ""}`);

  const criteria = (fixPlan.unmet_criteria ?? []).map((/** @type {any} */ item) =>
    `${item.id ?? item.criterion ?? ""} ${item.status ?? ""}: ${item.criterion ?? ""}`);

  const failures = (fixPlan.test_failures ?? []).map((/** @type {any} */ item) =>
    `${item.kind ?? ""} ${item.file ?? ""}: ` +
    String(item.detail ?? "").split(/\r?\n/)[0]);

  return [...findings, ...criteria, ...failures]
    .slice(0, MAX_ITEMS)
    .map(item => short(item.replace(/\s+/g, " ")));
}

/**
 * Correcciones anteriores (1..attempt): el fix-plan de cada una y la
 * respuesta de CODE. La del intento actual esta en el directorio de la
 * tarea; las anteriores, en attempts/<nnn>/.
 *
 * @param {string} taskDir
 * @param {number} attempt Intento actual de la tarea.
 */
function previousCorrections(taskDir, attempt) {
  const entries = [];

  for (let number = 1; number <= attempt; number += 1) {
    const dir = number === attempt
      ? taskDir
      : path.join(taskDir, "attempts", pad(number));
    const fixPlan = readOptional(path.join(dir, "fix-plan.json"));

    if (!fixPlan || fixPlan.attempt !== number) {
      continue;
    }

    const report = readOptional(path.join(dir, "code-report.json"));

    entries.push({
      attempt: number,
      source_stage: fixPlan.source_stage,
      ...(fixPlan.human_instructions
        ? { human_instructions: short(fixPlan.human_instructions) }
        : {}),
      problems: problemsOf(fixPlan),
      code_response: report
        ? {
            status: report.status,
            summary: short(report.summary),
            files_modified: strings(report.files_modified),
            files_created: strings(report.files_created),
            deviations: strings(report.deviations)
          }
        : null
    });
  }

  return entries;
}

/**
 * Diff de la ultima correccion: desde el contenido de partida guardado en
 * el fix-plan actual hasta el estado actual.
 *
 * @param {string} root
 * @param {string} taskDir
 * @param {number} attempt
 * @param {Record<string, string>} baseline Contenido actual.
 * @returns {{ summary: any, diff: string } | null}
 */
function lastCorrection(root, taskDir, attempt, baseline) {
  if (attempt < 1) {
    return null;
  }

  const fixPlan = readOptional(path.join(taskDir, "fix-plan.json"));
  const previous = fixPlan?.previous_baseline;

  if (
    fixPlan?.attempt !== attempt ||
    !previous ||
    typeof previous !== "object" ||
    Array.isArray(previous)
  ) {
    return null;
  }

  const { delta, diff } = computeDelta(
    root,
    { attempt: pad(attempt), baseline: previous },
    baseline,
    { newFileNote: "archivo creado en la ultima correccion" }
  );

  if (delta.mode !== "delta" || diff === null) {
    return null;
  }

  /** @type {Record<string, string>} */
  const files = {};
  const reverted = [];

  for (const [file, entry] of Object.entries(delta.files)) {
    if (entry.status !== "unchanged") {
      files[file] = entry.status;
    }
  }

  for (const file of Object.keys(previous)) {
    if (!(file in baseline)) {
      files[file] = "reverted";
      reverted.push(`### ${file}\n(volvio al contenido del commit base en la ultima correccion)\n`);
    }
  }

  return {
    summary: {
      attempt,
      files,
      diff_file: path.join(taskDir, LAST_CORRECTION_FILE)
    },
    diff: [diff, ...reverted].join("\n")
  };
}

/**
 * Pruebas que existian en el commit base, segun el descubrimiento del
 * perfil. related: mencionan el nombre de algun archivo de la tarea.
 *
 * @param {string} root
 * @param {string} baseCommit
 * @param {any} profile
 * @param {string[]} taskFiles
 */
function existingTests(root, baseCommit, profile, taskFiles) {
  const listing = spawnSync(
    "git",
    ["ls-tree", "-r", "--name-only", baseCommit],
    { cwd: root, encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024 }
  );

  if (listing.error || listing.status !== 0) {
    return null;
  }

  const isUnit = globMatcher(profile.tests?.discovery ?? []);
  const isE2e = globMatcher(profile.browser?.discovery ?? []);
  const names = [...new Set(taskFiles.map(file => path.basename(file)))];

  const files = listing.stdout
    .split("\n")
    .filter(Boolean)
    .map(file => ({
      file,
      kind: profile.browser && isE2e(file)
        ? "e2e"
        : isUnit(file) ? "unit" : null
    }))
    .filter(item => item.kind !== null)
    .map(item => {
      let content = "";

      try {
        content = fs.readFileSync(path.join(root, item.file), "utf8");
      } catch {
        // Un archivo ilegible no se marca como relacionado.
      }

      return {
        ...item,
        related: names.some(name =>
          name !== path.basename(item.file) && content.includes(name))
      };
    })
    .sort((a, b) =>
      Number(b.related) - Number(a.related) ||
      Number(b.kind === "e2e") - Number(a.kind === "e2e") ||
      a.file.localeCompare(b.file));

  return {
    base_commit: baseCommit,
    total: files.length,
    truncated: files.length > MAX_EXISTING_TESTS,
    files: files.slice(0, MAX_EXISTING_TESTS)
  };
}

/**
 * Hallazgos del intento actual que no estan entre los obligatorios. Los
 * informes del directorio de la tarea son todos del intento actual: la
 * correccion anterior archivo y retiro los de su intento. INFO no se
 * incluye.
 *
 * @param {string} taskDir
 * @param {number} attempt
 * @param {{ stage: string, id: string }[]} required
 */
function optionalFindings(taskDir, attempt, required) {
  const isRequired = (/** @type {string} */ stage, /** @type {any} */ finding) =>
    required.some(item => item.stage === stage && item.id === finding.id);

  const found = [];

  for (const [stage, name] of AUDIT_REPORTS) {
    const result = readOptional(path.join(taskDir, name));

    if (!result || result.attempt !== attempt) {
      continue;
    }

    for (const finding of result.report?.findings ?? []) {
      if (
        !finding ||
        typeof finding !== "object" ||
        !SEVERITY_ORDER.includes(finding.severity) ||
        isRequired(stage, finding)
      ) {
        continue;
      }

      found.push({
        stage,
        id: String(finding.id ?? ""),
        severity: finding.severity,
        file: String(finding.file ?? ""),
        ...(Number.isInteger(finding.line) ? { line: finding.line } : {}),
        description: short(finding.description),
        recommendation: short(finding.recommendation)
      });
    }
  }

  return found
    .sort((a, b) =>
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
    .slice(0, MAX_OPTIONAL_FINDINGS);
}

/**
 * Conflictos del plan que CODE declaro en el intento actual.
 *
 * @param {string} taskDir
 * @param {number} attempt
 */
function currentPlanConflicts(taskDir, attempt) {
  const code = readOptional(path.join(taskDir, "code.json"));

  if (!code || code.attempt !== attempt) {
    return [];
  }

  return (code.report?.plan_conflicts ?? []).slice(0, MAX_ITEMS);
}

/**
 * Arma el contexto de la proxima correccion. Leer antes de archivar los
 * informes del intento actual; escribir el diff (si lo hay) despues de
 * archivar, en LAST_CORRECTION_FILE.
 *
 * @param {object} options
 * @param {string} options.root
 * @param {string} options.taskDir
 * @param {any} options.task task.json actual.
 * @param {any} options.profile Perfil efectivo de la tarea.
 * @param {{ files: { file: string }[] }} options.current Snapshot actual.
 * @param {string | null} options.sourceStage Etapa de los hallazgos
 *   obligatorios.
 * @param {{ id: string }[]} options.requiredFindings Hallazgos que CODE
 *   debe corregir (no se repiten como opcionales).
 */
export function buildCorrectionContext({
  root,
  taskDir,
  task,
  profile,
  current,
  sourceStage,
  requiredFindings
}) {
  const attempt = task.attempt ?? 0;
  const baseline = storeBaseline(root, current);
  const last = lastCorrection(root, taskDir, attempt, baseline);

  return {
    fields: {
      previous_baseline: baseline,
      previous_corrections: previousCorrections(taskDir, attempt),
      last_correction: last?.summary ?? null,
      existing_tests: existingTests(
        root,
        task.base_commit,
        profile,
        current.files.map(item => item.file)
      ),
      optional_findings: optionalFindings(
        taskDir,
        attempt,
        requiredFindings.map(item => ({
          stage: String(sourceStage),
          id: item.id
        }))
      ),
      plan_conflicts: currentPlanConflicts(taskDir, attempt)
    },
    diff: last?.diff ?? null
  };
}

/** Restriccion del fix-plan sobre las pruebas existentes. */
export const EXISTING_TESTS_CONSTRAINT =
  "Las pruebas de existing_tests existian antes de la tarea: deben seguir " +
  "pasando. No modificarlas para que pasen: si fallan, corregir el codigo, " +
  "salvo que el plan cambie el comportamiento que verifican (explicarlo en deviations).";

/** Restriccion del fix-plan sobre los hallazgos opcionales. */
export const OPTIONAL_FINDINGS_CONSTRAINT =
  "optional_findings son opcionales: corregir solo los que requieran un " +
  "cambio pequeno y local, dentro de los archivos autorizados y sin " +
  "contradecir el plan. Primero los problemas obligatorios.";
