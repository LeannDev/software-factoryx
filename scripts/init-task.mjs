import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { git } from "./lib/integrity.mjs";
import {
  errorMessage,
  printFailure,
  printResult,
  projectRoot,
  taskDirectory,
  writeJson
} from "./lib/common.mjs";
import { prepareProfile, profileSummary } from "./lib/profile.mjs";
import { prepareBrain } from "./lib/brain.mjs";

try {
  const objective = process.argv.slice(2).join(" ").trim();

  if (!objective) {
    throw new Error("El objetivo de la tarea es obligatorio.");
  }

  const root = projectRoot();
  const branch = git(["branch", "--show-current"]);

  if (branch !== "main") {
    throw new Error("La tarea debe inicializarse desde main.");
  }

  const changes = git(["status", "--porcelain"]);

  if (changes) {
    throw new Error("El repositorio contiene cambios pendientes.");
  }

  // Perfil del stack: se detecta y se verifica el entorno antes de
  // crear la tarea, para no gastar en ARCHITECT si falta algo.
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-init-"));
  let profile;

  try {
    profile = prepareProfile(root, tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const baseCommit = git(["rev-parse", "HEAD"]);
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replaceAll("-", "");
  const taskId = `SF-${date}-${randomUUID().slice(0, 12)}`;

  const task = {
    schema_version: 1,
    task_id: taskId,
    objective,
    status: "pending",
    stage: "INPUT",
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    base_commit: baseCommit,
    branch: null,
    risk_level: "unassessed",
    approval: "not_evaluated",
    profile: profile.record
  };

  const taskDir = taskDirectory(root, taskId);

  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  fs.mkdirSync(taskDir);

  // Brain del proyecto (F7): se lee desde el commit base y queda
  // registrado con sus sha256 antes de escribir task.json.
  const brain = prepareBrain({
    root,
    commit: baseCommit,
    dir: profile.effective.brain_dir,
    taskDir
  });

  task.brain = brain.record;

  const taskFile = path.join(taskDir, "task.json");

  writeJson(taskFile, task);

  const summaryFile = path.join(taskDir, "profile-summary.md");

  fs.writeFileSync(summaryFile, profileSummary(profile.effective), {
    flag: "wx"
  });

  printResult({
    success: true,
    task_file: taskFile,
    profile_summary_file: summaryFile,
    brain_files: brain.files,
    warnings: brain.warnings,
    task
  });

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
