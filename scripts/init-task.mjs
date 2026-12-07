import fs from "node:fs";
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
    approval: "not_evaluated"
  };

  const taskDir = taskDirectory(root, taskId);

  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  fs.mkdirSync(taskDir);

  const taskFile = path.join(taskDir, "task.json");

  writeJson(taskFile, task);

  printResult({
    success: true,
    task_file: taskFile,
    task
  });

} catch (error) {
  printFailure({
    success: false,
    error: errorMessage(error)
  });
}
