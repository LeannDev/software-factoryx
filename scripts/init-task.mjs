import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

try {
  const objective = process.argv.slice(2).join(" ").trim();

  if (!objective) {
    throw new Error("El objetivo de la tarea es obligatorio.");
  }

  const projectRoot = git(["rev-parse", "--show-toplevel"]);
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

  const taskDir = path.join(
    projectRoot,
    ".factory",
    "tasks",
    taskId
  );

  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  fs.mkdirSync(taskDir);

  const taskFile = path.join(taskDir, "task.json");

  fs.writeFileSync(
    taskFile,
    JSON.stringify(task, null, 2) + "\n",
    { flag: "wx" }
  );

  console.log(JSON.stringify({
    success: true,
    task_file: taskFile,
    task
  }, null, 2));

} catch (error) {
  console.error(JSON.stringify({
    success: false,
    error: error.message
  }, null, 2));

  process.exitCode = 1;
}
