// Captura del brain (F7b): escribe en la bandeja lo que la factory
// aprendio de una tarea, para que una persona lo promueva a docs/brain/.
//
// Uso: brain-capture.mjs <task_id>
//
// La skill lo ejecuta al terminar el flujo, con la tarea en un estado
// final: integrada (MAIN), rechazada, esperando decision, bloqueada o
// fallida. Es determinista: solo usa lo que la tarea ya registro.
//
// Escribe .factory/brain/inbox/<task_id>.json. Si la tarea ya tenia
// bandeja, agrega solo las entradas nuevas (por ejemplo, el rechazo
// despues de una captura en espera de decision). Si no hay nada que
// capturar, no escribe nada. No cambia el estado de la tarea.

import path from "node:path";
import { readBrainPolicy } from "./lib/brain.mjs";
import {
  collectCandidates,
  inboxFile,
  mergeInbox,
  readInbox,
  writeInbox
} from "./lib/brain-inbox.mjs";
import {
  assert,
  assertTaskId,
  errorMessage,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory
} from "./lib/common.mjs";

const taskId = process.argv[2];

/**
 * Estado final para el orquestador: la tarea no sigue sola.
 *
 * @param {any} task
 * @returns {boolean}
 */
function isFinalState(task) {
  if (task.status === "running") {
    return false;
  }

  if (task.status === "pending") {
    return task.stage === "MAIN";
  }

  return true;
}

try {
  assertTaskId(taskId);

  const root = projectRoot();
  const taskDir = taskDirectory(root, taskId);
  const task = readJson(path.join(taskDir, "task.json"));

  assert(task.task_id === taskId, "Archivo de tarea invalido.");
  assert(
    isFinalState(task),
    `La tarea sigue en curso (${task.stage}/${task.status}): ` +
    "la captura se hace al terminar el flujo."
  );

  const { policy } = readBrainPolicy();
  const existing = readInbox(root, taskId);
  const omittedBefore = existing?.omitted.length ?? 0;
  const candidates = collectCandidates(taskDir);

  const { inbox, added, omitted } = mergeInbox({
    existing,
    task,
    candidates,
    limits: policy.inbox,
    now: new Date().toISOString()
  });

  let file = null;

  if (added.length > 0 || (existing !== null && omitted.length !== omittedBefore)) {
    file = writeInbox(root, inbox);
  } else if (existing !== null) {
    file = inboxFile(root, taskId);
  }

  printResult({
    success: true,
    task_id: taskId,
    inbox_file: file,
    new_entries: inbox.entries
      .filter((/** @type {any} */ entry) => added.includes(entry.id))
      .map((/** @type {any} */ entry) => ({
        id: entry.id,
        source: entry.source,
        audience: entry.audience
      })),
    total_entries: inbox.entries.length,
    pending_entries: inbox.entries.filter((/** @type {any} */ entry) => entry.status === "pending").length,
    omitted: omitted.length
  });

} catch (error) {
  printFailure({
    success: false,
    task_id: taskId ?? null,
    error: errorMessage(error)
  });
}
