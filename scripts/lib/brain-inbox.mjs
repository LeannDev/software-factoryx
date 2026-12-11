// @ts-check
// Bandeja del brain (F7b): lo que la factory aprende de una tarea, como
// entradas candidatas que una persona promueve a docs/brain/ o descarta.
//
// La bandeja vive en .factory/brain/inbox/<task_id>.json, fuera del
// estado de las tareas. Las entradas salen solo de lo que la tarea ya
// registro (sin agentes), en un orden fijo, con un id estable
// <task_id>#<n> que no cambia al volver a capturar.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { REPEATED_PROBLEM_REASON } from "./remediation.mjs";
import { TASK_ID_PATTERN } from "./common.mjs";

export const INBOX_SCHEMA_VERSION = 1;

/** Fuentes, en el orden en que se capturan. */
export const SOURCES = [
  "decision_return",
  "decision_reject",
  "plan_conflict",
  "repeated_problem",
  "deferred_finding",
  "manual_verification"
];

/** Nombre legible de cada fuente. */
export const SOURCE_LABELS = {
  decision_return: "devolucion de la persona (DEVOLVER)",
  decision_reject: "rechazo de la persona (RECHAZAR)",
  plan_conflict: "conflicto del plan declarado por CODE",
  repeated_problem: "problema que reaparecio tras una correccion",
  deferred_finding: "hallazgo diferido por REVIEWER",
  manual_verification: "verificacion manual pendiente de QA"
};

export const ENTRY_STATUSES = ["pending", "promoted", "discarded"];

/** Audiencia sugerida para un problema segun la etapa que lo detecto. */
const STAGE_AUDIENCE = {
  CODE: ["code", "qa"],
  SECURITY: ["code", "security"],
  UI_UX: ["code", "ui-ux"],
  QA: ["code", "qa"],
  REVIEWER: ["code"]
};

const ENTRY_ID_PATTERN = /^(SF-\d{8}-[a-f0-9-]{12})#([1-9]\d{0,3})$/;

/**
 * @typedef {object} Candidate
 * @property {string} key Identifica la entrada entre capturas.
 * @property {string} source
 * @property {"persona" | "agente" | "factory"} author Quien escribio el texto.
 * @property {string[]} audience
 * @property {string} text
 * @property {string} evidence Archivo de la tarea de donde sale.
 */

/**
 * @param {string} value
 * @returns {string}
 */
function shortHash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/**
 * JSON de la tarea, o null si no existe o no se puede leer.
 *
 * @param {string} file
 * @returns {any}
 */
function readOptional(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Directorios de intentos archivados, en orden.
 *
 * @param {string} taskDir
 * @returns {string[]}
 */
function attemptDirs(taskDir) {
  const root = path.join(taskDir, "attempts");

  if (!fs.existsSync(root)) {
    return [];
  }

  return fs.readdirSync(root)
    .filter(name => /^\d{3}$/.test(name))
    .sort()
    .map(name => path.join(root, name));
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Entradas candidatas de una tarea, en orden fijo: por fuente (SOURCES)
 * y, dentro de cada una, por orden de aparicion. Sin repetidas.
 *
 * @param {string} taskDir
 * @returns {Candidate[]}
 */
export function collectCandidates(taskDir) {
  /** @type {Candidate[]} */
  const result = [];
  const seen = new Set();

  /** @param {Candidate} candidate */
  const add = candidate => {
    if (candidate.text.length > 0 && !seen.has(candidate.key)) {
      seen.add(candidate.key);
      result.push(candidate);
    }
  };

  const remediation = readOptional(path.join(taskDir, "remediation.json"));
  const history = Array.isArray(remediation?.history) ? remediation.history : [];
  const archived = attemptDirs(taskDir);

  // 1. Devoluciones de la persona.
  for (const entry of history) {
    if (entry?.human === true) {
      add({
        key: `return:${entry.attempt}`,
        source: "decision_return",
        author: "persona",
        audience: ["architect", "code"],
        text: text(entry.instructions),
        evidence: `remediation.json (intento ${entry.attempt})`
      });
    }
  }

  // 2. Rechazo.
  const decision = readOptional(path.join(taskDir, "decision.json"));

  if (decision?.decision === "REJECT") {
    add({
      key: "reject",
      source: "decision_reject",
      author: "persona",
      audience: ["architect"],
      text: text(decision.reason),
      evidence: "decision.json"
    });
  }

  // 3. Conflictos del plan, de todos los intentos.
  const codeResults = [
    ...archived.map(dir => ({
      file: path.join(dir, "code.json"),
      label: `attempts/${path.basename(dir)}/code.json`
    })),
    { file: path.join(taskDir, "code.json"), label: "code.json" }
  ];

  for (const { file, label } of codeResults) {
    const conflicts = readOptional(file)?.report?.plan_conflicts;

    for (const item of Array.isArray(conflicts) ? conflicts : []) {
      const requirement = text(item?.requirement);
      const conflict = text(item?.conflict);

      add({
        key: `conflict:${shortHash(`${requirement}\n${conflict}`)}`,
        source: "plan_conflict",
        author: "agente",
        audience: ["architect"],
        text: [
          `Requisito: ${requirement}`,
          `Conflicto: ${conflict}`,
          `Evidencia: ${text(item?.evidence)}`
        ].join("\n"),
        evidence: label
      });
    }
  }

  // 4. Problemas que necesitaron mas de una correccion o reaparecieron.
  /** @type {Map<string, { count: number, stage: string }>} */
  const signatures = new Map();

  for (const entry of history) {
    for (const signature of Array.isArray(entry?.signatures) ? entry.signatures : []) {
      const previous = signatures.get(signature);
      signatures.set(signature, {
        count: (previous?.count ?? 0) + 1,
        stage: previous?.stage ?? String(entry.source_stage ?? "")
      });
    }
  }

  const escalations = [
    ...archived.map(dir => path.join(dir, "escalation.json")),
    path.join(taskDir, "escalation.json")
  ];

  for (const file of escalations) {
    const escalation = readOptional(file);

    for (const reason of Array.isArray(escalation?.reasons) ? escalation.reasons : []) {
      if (typeof reason === "string" && reason.startsWith(REPEATED_PROBLEM_REASON)) {
        const signature = reason.slice(REPEATED_PROBLEM_REASON.length);
        const previous = signatures.get(signature);
        signatures.set(signature, {
          count: Math.max(2, (previous?.count ?? 0) + 1),
          stage: previous?.stage ?? String(escalation.source_stage ?? "")
        });
      }
    }
  }

  for (const [signature, { count, stage }] of signatures) {
    if (count >= 2) {
      add({
        key: `repeated:${signature}`,
        source: "repeated_problem",
        author: "factory",
        audience: STAGE_AUDIENCE[/** @type {keyof STAGE_AUDIENCE} */ (stage)] ?? ["code"],
        text: `Etapa ${stage || "desconocida"}: ${signature}`,
        evidence: "remediation.json"
      });
    }
  }

  // 5. Hallazgos diferidos por REVIEWER.
  const reviewer = readOptional(path.join(taskDir, "reviewer.json"));

  for (const finding of Array.isArray(reviewer?.deferred_findings) ? reviewer.deferred_findings : []) {
    const location = finding?.line ? `${finding.file}:${finding.line}` : String(finding?.file ?? "");
    const description = text(finding?.description);

    add({
      key: `deferred:${shortHash(`${finding?.file}\n${finding?.category}\n${description}`)}`,
      source: "deferred_finding",
      author: "agente",
      audience: ["code", "security"],
      text: [
        `${finding?.severity ?? ""} ${finding?.id ?? ""} (${location}) [${finding?.category ?? ""}]: ${description}`.trim(),
        ...(text(finding?.recommendation) ? [`Recomendacion: ${text(finding.recommendation)}`] : [])
      ].join("\n"),
      evidence: "reviewer.json"
    });
  }

  // 6. Verificaciones manuales pendientes.
  const qa = readOptional(path.join(taskDir, "qa.json"));

  for (const item of Array.isArray(qa?.pending_manual_verification) ? qa.pending_manual_verification : []) {
    add({
      key: `manual:${item?.id ?? shortHash(String(item?.criterion))}`,
      source: "manual_verification",
      author: "agente",
      audience: ["qa"],
      text: [
        text(item?.criterion),
        ...(text(item?.evidence) ? [`Evidencia de QA: ${text(item.evidence)}`] : [])
      ].join("\n"),
      evidence: "qa.json"
    });
  }

  return result;
}

/**
 * Recorta un texto a maxBytes sin partir caracteres.
 *
 * @param {string} value
 * @param {number} maxBytes
 * @returns {{ text: string, truncated: boolean }}
 */
export function limitText(value, maxBytes) {
  if (Buffer.byteLength(value) <= maxBytes) {
    return { text: value, truncated: false };
  }

  const marker = "\n[...recortado por max_entry_bytes]";
  let kept = Buffer.from(value).subarray(0, Math.max(0, maxBytes - Buffer.byteLength(marker))).toString("utf8");

  // Un caracter partido queda como U+FFFD al final: se descarta.
  kept = kept.replace(/�+$/, "");

  return { text: kept + marker, truncated: true };
}

/**
 * Agrega a la bandeja de una tarea las candidatas nuevas. Las entradas
 * existentes no cambian. Las que superan max_entries_per_task quedan en
 * omitted (por clave), en el mismo orden fijo.
 *
 * @param {object} options
 * @param {any} options.existing Bandeja actual, o null.
 * @param {{ task_id: string, objective?: string }} options.task
 * @param {Candidate[]} options.candidates
 * @param {{ max_entries_per_task: number, max_entry_bytes: number }} options.limits
 * @param {string} options.now
 * @returns {{ inbox: any, added: string[], omitted: string[] }}
 */
export function mergeInbox({ existing, task, candidates, limits, now }) {
  const inbox = existing ?? {
    schema_version: INBOX_SCHEMA_VERSION,
    task_id: task.task_id,
    objective: String(task.objective ?? ""),
    created_at: now,
    updated_at: now,
    next_index: 1,
    omitted: [],
    entries: []
  };

  const known = new Set(inbox.entries.map((/** @type {any} */ entry) => entry.key));
  const omitted = new Set(inbox.omitted);
  /** @type {string[]} */
  const added = [];

  for (const candidate of candidates) {
    if (known.has(candidate.key)) {
      continue;
    }

    if (inbox.entries.length >= limits.max_entries_per_task) {
      omitted.add(candidate.key);
      continue;
    }

    const limited = limitText(candidate.text, limits.max_entry_bytes);
    const id = `${task.task_id}#${inbox.next_index}`;

    inbox.entries.push({
      id,
      key: candidate.key,
      source: candidate.source,
      author: candidate.author,
      audience: candidate.audience,
      text: limited.text,
      truncated: limited.truncated,
      evidence: candidate.evidence,
      captured_at: now,
      status: "pending"
    });

    inbox.next_index += 1;
    known.add(candidate.key);
    omitted.delete(candidate.key);
    added.push(id);
  }

  inbox.omitted = [...omitted];

  if (added.length > 0 || existing === null) {
    inbox.updated_at = now;
  }

  return { inbox, added, omitted: inbox.omitted };
}

/**
 * @param {any} inbox
 * @param {string} [taskId]
 * @returns {boolean}
 */
export function isValidInbox(inbox, taskId) {
  return (
    inbox?.schema_version === INBOX_SCHEMA_VERSION &&
    typeof inbox.task_id === "string" &&
    TASK_ID_PATTERN.test(inbox.task_id) &&
    (taskId === undefined || inbox.task_id === taskId) &&
    Number.isInteger(inbox.next_index) &&
    Array.isArray(inbox.omitted) &&
    Array.isArray(inbox.entries) &&
    inbox.entries.every((/** @type {any} */ entry) =>
      typeof entry?.id === "string" &&
      entry.id.startsWith(`${inbox.task_id}#`) &&
      typeof entry.key === "string" &&
      SOURCES.includes(entry.source) &&
      typeof entry.text === "string" &&
      Array.isArray(entry.audience) &&
      ENTRY_STATUSES.includes(entry.status))
  );
}

/**
 * Directorio de la bandeja en el proyecto objetivo.
 *
 * @param {string} root
 * @returns {string}
 */
export function inboxDirectory(root) {
  return path.join(root, ".factory", "brain", "inbox");
}

/**
 * @param {string} root
 * @param {string} taskId
 * @returns {string}
 */
export function inboxFile(root, taskId) {
  return path.join(inboxDirectory(root), `${taskId}.json`);
}

/**
 * Lee y valida la bandeja de una tarea; null si no existe.
 *
 * @param {string} root
 * @param {string} taskId
 * @returns {any}
 */
export function readInbox(root, taskId) {
  const file = inboxFile(root, taskId);

  if (!fs.existsSync(file)) {
    return null;
  }

  const stat = fs.lstatSync(file);

  if (!stat.isFile()) {
    throw new Error(`La bandeja de ${taskId} no es un archivo regular.`);
  }

  let inbox;

  try {
    inbox = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`La bandeja de ${taskId} no es JSON valido.`);
  }

  if (!isValidInbox(inbox, taskId)) {
    throw new Error(`La bandeja de ${taskId} es invalida.`);
  }

  return inbox;
}

/**
 * Escribe la bandeja de forma atomica (archivo temporal y rename).
 *
 * @param {string} root
 * @param {any} inbox
 * @returns {string} Ruta escrita.
 */
export function writeInbox(root, inbox) {
  const dir = inboxDirectory(root);
  fs.mkdirSync(dir, { recursive: true });

  const file = inboxFile(root, inbox.task_id);
  const temp = `${file}.tmp-${process.pid}`;

  fs.writeFileSync(temp, JSON.stringify(inbox, null, 2) + "\n", { flag: "wx" });
  fs.renameSync(temp, file);

  return file;
}

/**
 * Bandejas de todas las tareas, ordenadas por task_id.
 *
 * @param {string} root
 * @returns {any[]}
 */
export function readAllInboxes(root) {
  const dir = inboxDirectory(root);

  if (!fs.existsSync(dir)) {
    return [];
  }

  return fs.readdirSync(dir)
    .filter(name => name.endsWith(".json") && TASK_ID_PATTERN.test(name.slice(0, -5)))
    .sort()
    .map(name => readInbox(root, name.slice(0, -5)));
}

/**
 * @param {string} id
 * @returns {{ taskId: string, index: number } | null}
 */
export function parseEntryId(id) {
  const match = ENTRY_ID_PATTERN.exec(String(id ?? ""));
  return match ? { taskId: match[1], index: Number(match[2]) } : null;
}

/**
 * Bloque Markdown que se agrega al archivo del brain al promover.
 *
 * @param {object} options
 * @param {any} options.entry
 * @param {any} options.inbox
 * @param {string} options.date YYYY-MM-DD
 * @param {string | null} options.user
 * @returns {string}
 */
export function renderPromotion({ entry, inbox, date, user }) {
  const objective = String(inbox.objective ?? "").replace(/\s+/g, " ").trim();
  const shortObjective = objective.length > 120 ? `${objective.slice(0, 117)}...` : objective;
  const authors = {
    persona: "una persona",
    agente: "un agente de la factory",
    factory: "la factory (registro determinista)"
  };

  return [
    `## ${entry.id}: ${SOURCE_LABELS[/** @type {keyof SOURCE_LABELS} */ (entry.source)]}`,
    "",
    ...entry.text.split(/\r?\n/).map((/** @type {string} */ line) => line ? `> ${line}` : ">"),
    "",
    `- Tarea: ${inbox.task_id}${shortObjective ? ` (${shortObjective})` : ""}`,
    `- Fuente: ${entry.evidence}`,
    `- Texto escrito por ${authors[/** @type {keyof authors} */ (entry.author)] ?? entry.author}`,
    `- Promovida el ${date}${user ? ` por ${user}` : ""}`,
    ""
  ].join("\n");
}

/**
 * Archivo nuevo del brain para una entrada promovida.
 *
 * @param {string[]} audience
 * @param {string} title
 * @returns {string}
 */
export function newBrainFile(audience, title) {
  return [
    "---",
    `audiencia: [${audience.join(", ")}]`,
    "origen: factory",
    "prioridad: 100",
    "---",
    `# ${title}`,
    ""
  ].join("\n");
}
