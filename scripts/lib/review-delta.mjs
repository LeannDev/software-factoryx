// @ts-check
// Delta de REVIEWER: lo que cambio desde la ultima revision de Codex.
//
// Al iniciar cada revision, REVIEWER guarda el contenido de los archivos
// revisados como blobs de Git (git hash-object -w). Solo escribe en la
// base de objetos: no toca el indice ni el working tree, asi que no
// altera el fingerprint. Los identificadores quedan en
// reviewer-snapshot.json (baseline), que la autocorreccion archiva en
// attempts/<nnn>/.
//
// En una revision repetida se compara el baseline actual con el de la
// ultima revision archivada. La politica (rereview) decide que
// severidades bloquean solo si caen en las lineas cambiadas: el resto
// queda diferido y llega a RISK_ASSESSOR como hallazgo no bloqueante.
//
// Si no hay revision anterior, o si falta algun blob (por ejemplo tras
// un git gc), la revision es completa, como la primera.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeReviewedFiles } from "./integrity.mjs";

const OBJECT_ID = /^[0-9a-f]{40,64}$/;

/**
 * @param {string} root
 * @param {string[]} args
 */
function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    maxBuffer: 64 * 1024 * 1024
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

/**
 * Guarda el contenido actual de los archivos del snapshot como blobs.
 *
 * @param {string} root
 * @param {{ files: { file: string }[] }} snapshot
 * @returns {Record<string, string>} archivo -> id del blob.
 */
export function storeBaseline(root, snapshot) {
  /** @type {Record<string, string>} */
  const baseline = {};

  for (const { file } of snapshot.files) {
    const result = git(root, ["hash-object", "-w", "--no-filters", "--", file]);
    const id = result.stdout.trim();

    if (result.status !== 0 || !OBJECT_ID.test(id)) {
      throw new Error(`No fue posible guardar el contenido revisado de ${file}.`);
    }

    baseline[file] = id;
  }

  return baseline;
}

/**
 * Ultima revision de REVIEWER archivada en attempts/, con su baseline.
 *
 * @param {string} taskDir
 * @param {string} taskId
 * @returns {{ attempt: string, baseline: Record<string, string> } | null}
 */
export function findPreviousReview(taskDir, taskId) {
  const attemptsDir = path.join(taskDir, "attempts");

  if (!fs.existsSync(attemptsDir)) {
    return null;
  }

  const attempts = fs.readdirSync(attemptsDir)
    .filter(name => /^\d{3}$/.test(name))
    .sort()
    .reverse();

  for (const attempt of attempts) {
    const file = path.join(attemptsDir, attempt, "reviewer-snapshot.json");

    if (!fs.existsSync(file)) {
      continue;
    }

    let snapshot;

    try {
      snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }

    const baseline = snapshot?.baseline;

    if (
      snapshot?.task_id !== taskId ||
      !baseline ||
      typeof baseline !== "object" ||
      Array.isArray(baseline) ||
      !Object.values(baseline).every(id => typeof id === "string" && OBJECT_ID.test(id))
    ) {
      // La ultima revision no tiene un baseline utilizable: no se
      // compara contra una mas vieja, porque el delta seria incompleto.
      return null;
    }

    return { attempt, baseline };
  }

  return null;
}

/**
 * Rangos de lineas del archivo nuevo tocados por un diff -U0.
 *
 * @param {string} diff
 * @returns {[number, number][]}
 */
function changedRanges(diff) {
  /** @type {[number, number][]} */
  const ranges = [];

  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);

    // count 0: solo se borraron lineas, entre start y start + 1.
    ranges.push(count === 0
      ? [Math.max(1, start), start + 1]
      : [start, start + count - 1]);
  }

  return ranges;
}

/**
 * Compara el baseline actual con el de la revision anterior.
 *
 * @param {string} root
 * @param {{ attempt: string, baseline: Record<string, string> } | null} previous
 * @param {Record<string, string>} current
 * @param {object} [options]
 * @param {string} [options.newFileNote] Texto del diff para un archivo
 *   nuevo, segun quien lo lea (Codex o CODE).
 * @returns {{ delta: any, diff: string | null }}
 */
export function computeDelta(
  root,
  previous,
  current,
  { newFileNote = "archivo nuevo desde la revision anterior: revisarlo completo" } = {}
) {
  if (!previous) {
    return {
      delta: { mode: "full", reason: "Primera revision de REVIEWER en la tarea." },
      diff: null
    };
  }

  const missing = Object.values(previous.baseline)
    .filter(id => git(root, ["cat-file", "-e", `${id}^{blob}`]).status !== 0);

  if (missing.length > 0) {
    return {
      delta: {
        mode: "full",
        reason: "Falta el contenido de la revision anterior en Git: revision completa.",
        previous_attempt: previous.attempt
      },
      diff: null
    };
  }

  /** @type {Record<string, any>} */
  const files = {};
  const sections = [];

  for (const [file, id] of Object.entries(current)) {
    const before = previous.baseline[file];

    if (!before) {
      files[file] = { status: "new" };
      sections.push(`### ${file}\n(${newFileNote})\n`);
      continue;
    }

    if (before === id) {
      files[file] = { status: "unchanged", ranges: [] };
      continue;
    }

    const compact = git(root, ["diff", "--no-color", "--no-ext-diff", "-U0", before, id]);
    const readable = git(root, ["diff", "--no-color", "--no-ext-diff", "-U3", before, id]);

    if (compact.status !== 0 || readable.status !== 0) {
      return {
        delta: {
          mode: "full",
          reason: `No fue posible comparar ${file} con la revision anterior: revision completa.`,
          previous_attempt: previous.attempt
        },
        diff: null
      };
    }

    files[file] = { status: "modified", ranges: changedRanges(compact.stdout) };
    sections.push(`### ${file}\n${readable.stdout}`);
  }

  return {
    delta: {
      mode: "delta",
      previous_attempt: previous.attempt,
      files
    },
    diff: sections.length > 0
      ? sections.join("\n")
      : "(sin cambios desde la revision anterior)\n"
  };
}

/**
 * Indica si un hallazgo cae en lo cambiado desde la revision anterior.
 * Un archivo que no esta en el delta (fuera del snapshot) no cuenta como
 * cambiado.
 *
 * @param {any} delta Resultado de computeDelta (modo "delta").
 * @param {any} finding
 * @param {number} margin Lineas de tolerancia alrededor de cada rango.
 * @param {string} root
 */
export function findingInDelta(delta, finding, margin, root) {
  const normalized = normalizeReviewedFiles(root, [finding.file]).files;
  const entry = normalized.length === 1 ? delta.files[normalized[0]] : undefined;

  if (!entry) {
    return false;
  }

  if (entry.status === "new") {
    return true;
  }

  return entry.ranges.some((/** @type {[number, number]} */ [start, end]) =>
    finding.line >= start - margin && finding.line <= end + margin);
}
