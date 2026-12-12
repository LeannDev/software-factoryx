// Bandeja del brain (F7b): lista las entradas que esperan revision.
//
// Uso: brain-inbox.mjs [--todas]
//
// Solo lectura. Sin opciones, lista las entradas pendientes de todas las
// tareas; con --todas, tambien las promovidas y descartadas. La promocion
// la hace una persona con brain-promote.mjs.

import { brainDir } from "./lib/brain.mjs";
import { inboxDirectory, readAllInboxes } from "./lib/brain-inbox.mjs";
import { readProjectConfig } from "./lib/profile.mjs";
import {
  assert,
  errorMessage,
  printFailure,
  printResult,
  projectRoot
} from "./lib/common.mjs";

const args = process.argv.slice(2);

try {
  assert(
    args.length === 0 || (args.length === 1 && args[0] === "--todas"),
    "Uso: brain-inbox.mjs [--todas]"
  );

  const all = args[0] === "--todas";
  const root = projectRoot();
  const inboxes = readAllInboxes(root);
  const counts = { pending: 0, promoted: 0, discarded: 0 };
  const entries = [];

  for (const inbox of inboxes) {
    for (const entry of inbox.entries) {
      counts[entry.status] += 1;

      if (all || entry.status === "pending") {
        entries.push({
          id: entry.id,
          task_id: inbox.task_id,
          objective: inbox.objective,
          status: entry.status,
          source: entry.source,
          author: entry.author,
          audience: entry.audience,
          evidence: entry.evidence,
          text: entry.text,
          ...(entry.promoted_to ? { promoted_to: entry.promoted_to } : {})
        });
      }
    }
  }

  printResult({
    success: true,
    inbox_dir: inboxDirectory(root),
    brain_dir: brainDir(readProjectConfig(root)),
    counts,
    omitted: inboxes.reduce((total, inbox) => total + inbox.omitted.length, 0),
    entries
  });

} catch (error) {
  printFailure({ success: false, error: errorMessage(error) });
}
