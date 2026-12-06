import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

const scriptsDir = path.dirname(
  fileURLToPath(import.meta.url)
);

const updateScript = path.join(
  scriptsDir,
  "update-task.mjs"
);

let taskId;
let builderStarted = false;
let branchCreated = false;
let branch;

function updateTask(status) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [updateScript, taskId, "BUILDER", status],
      { encoding: "utf8" }
    )
  );
}

try {
  taskId = process.argv[2];

  if (!taskId || !/^SF-\d{8}-[a-f0-9-]{12}$/.test(taskId)) {
    throw new Error("Identificador de tarea invalido.");
  }

  const projectRoot = git([
    "rev-parse",
    "--show-toplevel"
  ]);

  process.chdir(projectRoot);

  const taskDir = path.join(
    projectRoot,
    ".factory",
    "tasks",
    taskId
  );

  const taskFile = path.join(taskDir, "task.json");
  const planFile = path.join(taskDir, "plan.md");
  const buildFile = path.join(taskDir, "build.json");

  const task = JSON.parse(
    fs.readFileSync(taskFile, "utf8")
  );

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
  updateTask("running");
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

  fs.writeFileSync(
    buildFile,
    JSON.stringify(build, null, 2) + "\n",
    { flag: "wx" }
  );

  // Validar el entorno y registrar la rama en task.json.
  const result = updateTask("pending");

  console.log(JSON.stringify({
    success: true,
    task: result.task,
    build_file: buildFile,
    build
  }, null, 2));

} catch (error) {
  let stateError = null;

  if (builderStarted) {
    try {
      updateTask("failed");
    } catch (updateError) {
      stateError = updateError.message;
    }
  }

  console.error(JSON.stringify({
    success: false,
    task_id: taskId ?? null,
    branch: branch ?? null,
    branch_created: branchCreated,
    error: error.message,
    state_error: stateError
  }, null, 2));

  process.exitCode = 1;
}
