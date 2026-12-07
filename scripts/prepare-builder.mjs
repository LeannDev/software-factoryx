import fs from "node:fs";
import path from "node:path";
import { git } from "./lib/integrity.mjs";
import {
  assertTaskId,
  errorMessage,
  markFailed,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory,
  updateTask,
  writeJson
} from "./lib/common.mjs";
import { loadTaskProfile } from "./lib/profile.mjs";

const taskId = process.argv[2];
let builderStarted = false;
let branchCreated = false;
let branch;

try {
  assertTaskId(taskId);

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const taskFile = path.join(taskDir, "task.json");
  const planFile = path.join(taskDir, "plan.md");
  const buildFile = path.join(taskDir, "build.json");

  const task = readJson(taskFile);

  if (
    task.schema_version !== 1 ||
    task.task_id !== taskId
  ) {
    throw new Error("Archivo de tarea invalido.");
  }

  if (
    task.stage !== "ARCHITECT" ||
    task.status !== "pending" ||
    task.branch !== null
  ) {
    throw new Error(
      "La tarea no esta preparada para BUILDER."
    );
  }

  if (!fs.existsSync(planFile)) {
    throw new Error("No existe plan.md.");
  }

  // El perfil y el override no pueden cambiar desde INPUT.
  loadTaskProfile(root, task);

  if (fs.existsSync(buildFile)) {
    throw new Error("Ya existe build.json.");
  }

  const currentBranch = git([
    "branch",
    "--show-current"
  ]);

  if (currentBranch !== "main") {
    throw new Error(
      "BUILDER debe inicializarse desde main."
    );
  }

  const changes = git(["status", "--porcelain"]);

  if (changes) {
    throw new Error(
      "El repositorio contiene cambios pendientes."
    );
  }

  const currentCommit = git(["rev-parse", "HEAD"]);

  if (currentCommit !== task.base_commit) {
    throw new Error(
      "Main cambio desde la inicializacion de la tarea."
    );
  }

  branch = `factory/${taskId}`;

  const existingBranch = git([
    "branch",
    "--list",
    branch
  ]);

  if (existingBranch) {
    throw new Error("La rama de trabajo ya existe.");
  }

  // Validar plan y registrar inicio de BUILDER.
  updateTask(taskId, "BUILDER", "running");
  builderStarted = true;

  // Crear y activar la rama de trabajo.
  git([
    "switch",
    "-c",
    branch,
    task.base_commit
  ]);

  branchCreated = true;

  const now = new Date().toISOString();

  const build = {
    schema_version: 1,
    task_id: taskId,
    status: "prepared",
    branch,
    base_commit: task.base_commit,
    prepared_at: now,
    specialists: [],
    results: [],
    errors: []
  };

  writeJson(buildFile, build);

  // Validar el entorno y registrar la rama en task.json.
  const result = updateTask(taskId, "BUILDER", "pending");

  printResult({
    success: true,
    task: result.task,
    build_file: buildFile,
    build
  });

} catch (error) {
  printFailure({
    success: false,
    task_id: taskId ?? null,
    branch: branch ?? null,
    branch_created: branchCreated,
    error: errorMessage(error),
    state_error: builderStarted
      ? markFailed(taskId, "BUILDER")
      : null
  });
}
