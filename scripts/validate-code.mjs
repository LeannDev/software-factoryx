import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSnapshot } from "./lib/integrity.mjs";

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });
}

try {
  const taskId = process.argv[2];

  if (!taskId || !/^SF-\d{8}-[a-f0-9-]{12}$/.test(taskId)) {
    throw new Error("Identificador de tarea invalido.");
  }

  const pluginRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
  );

  const policy = JSON.parse(
    fs.readFileSync(
      path.join(pluginRoot, "policies", "code.json"),
      "utf8"
    )
  );

  const projectRoot = git([
    "rev-parse",
    "--show-toplevel"
  ]).trim();

  process.chdir(projectRoot);

  const taskDir = path.join(
    projectRoot,
    ".factory",
    "tasks",
    taskId
  );

  const task = JSON.parse(
    fs.readFileSync(
      path.join(taskDir, "task.json"),
      "utf8"
    )
  );

  if (
    task.task_id !== taskId ||
    task.schema_version !== 1 ||
    task.stage !== "CODE" ||
    task.status !== "running"
  ) {
    throw new Error("La tarea no esta en CODE/running.");
  }

  const violations = [];
  const changedFiles = [];

  const branch = git([
    "branch",
    "--show-current"
  ]).trim();

  const head = git(["rev-parse", "HEAD"]).trim();
  const main = git(["rev-parse", "main"]).trim();

  if (branch !== `factory/${taskId}` ||
    branch !== task.branch) {
    violations.push("Rama de trabajo incorrecta.");
  }

  if (head !== task.base_commit) {
    violations.push("HEAD fue modificado.");
  }

  if (main !== task.base_commit) {
    violations.push("MAIN fue modificado.");
  }

  const raw = git([
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames"
  ]);

  const entries = raw.split("\0").filter(Boolean);

  for (const entry of entries) {
    const status = entry.slice(0, 2);
    const file = entry.slice(3);

    changedFiles.push({ status, file });

    if (
      !policy.allowed_prefixes.some(
        prefix => file.startsWith(prefix)
      )
    ) {
      violations.push(
        `Archivo fuera del alcance: ${file}`
      );
    }

    if (status[0] !== " " && status !== "??") {
      violations.push(
        `Cambio en el indice Git: ${file}`
      );
    }

    if (
      status.includes("D") &&
      !policy.allow_file_deletion
    ) {
      violations.push(
        `Eliminacion no permitida: ${file}`
      );
    }

    const absolutePath = path.join(projectRoot, file);

    if (status.includes("D")) {
      continue;
    }

    const stat = fs.lstatSync(absolutePath);

    if (
      stat.isSymbolicLink() &&
      !policy.allow_symbolic_links
    ) {
      violations.push(
        `Enlace simbolico no permitido: ${file}`
      );
    }

    if (!stat.isFile()) {
      violations.push(
        `Tipo de archivo no permitido: ${file}`
      );
      continue;
    }

    const realPath = fs.realpathSync(absolutePath);

    if (
      !realPath.startsWith(
        fs.realpathSync(projectRoot) + path.sep
      )
    ) {
      violations.push(
        `Ruta fuera del proyecto: ${file}`
      );
    }

    if (
      !policy.allow_executable_files &&
      (stat.mode & 0o111) !== 0
    ) {
      violations.push(
        `Archivo ejecutable no permitido: ${file}`
      );
    }

    if (stat.size > policy.max_file_bytes) {
      violations.push(
        `Archivo demasiado grande: ${file}`
      );
    }
  }

  if (
    policy.require_changes &&
    changedFiles.length === 0
  ) {
    violations.push(
      "No se encontraron cambios de implementacion."
    );
  }

  if (
    changedFiles.length > policy.max_changed_files
  ) {
    violations.push(
      "Se excedio el limite de archivos modificados."
    );
  }

  const snapshot = violations.length === 0
    ? createSnapshot(projectRoot)
    : null;

  if ((task.attempt ?? 0) > 0) {
    const fixPlan = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "fix-plan.json"),
        "utf8"
      )
    );

    const remediation = JSON.parse(
      fs.readFileSync(
        path.join(taskDir, "remediation.json"),
        "utf8"
      )
    );

    const remediationPolicyRaw = fs.readFileSync(
      path.join(
        pluginRoot,
        "policies",
        "remediation.json"
      )
    );

    const { sha256 } = await import(
      "./lib/integrity.mjs"
    );

    if (
      fixPlan.task_id !== taskId ||
      fixPlan.attempt !== task.attempt ||
      remediation.task_id !== taskId ||
      remediation.status !== "in_progress" ||
      remediation.retries_used !== task.attempt ||
      fixPlan.previous_fingerprint !==
      remediation.previous_fingerprint ||
      !Array.isArray(fixPlan.allowed_files)
    ) {
      violations.push(
        "Contexto de correccion invalido."
      );
    }

    if (
      remediation.policy_sha256 !==
      sha256(remediationPolicyRaw)
    ) {
      violations.push(
        "La politica de autocorreccion fue modificada."
      );
    }

    const allowedFiles = new Set(
      fixPlan.allowed_files ?? []
    );

    for (const item of changedFiles) {
      if (!allowedFiles.has(item.file)) {
        violations.push(
          `Archivo fuera de la correccion autorizada: ${item.file}`
        );
      }
    }

    if (
      !snapshot ||
      snapshot.fingerprint ===
      fixPlan.previous_fingerprint
    ) {
      violations.push(
        "La correccion no produjo cambios reales."
      );
    }
  }

  const result = {
    attempt: task.attempt ?? 0,
    fingerprint: violations.length === 0
      ? snapshot?.fingerprint ?? null
      : null,
    schema_version: 1,
    task_id: taskId,
    passed: violations.length === 0,
    validated_at: new Date().toISOString(),
    branch,
    head,
    main,
    changed_files: changedFiles,
    violations
  };

  fs.writeFileSync(
    path.join(taskDir, "code-validation.json"),
    JSON.stringify(result, null, 2) + "\n"
  );

  console.log(JSON.stringify(result, null, 2));

  if (!result.passed) {
    process.exitCode = 1;
  }

} catch (error) {
  console.error(JSON.stringify({
    passed: false,
    error: error.message
  }, null, 2));

  process.exitCode = 1;
}
