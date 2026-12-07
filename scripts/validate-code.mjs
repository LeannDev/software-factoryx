import fs from "node:fs";
import path from "node:path";
import {
  createSnapshot,
  git,
  sha256
} from "./lib/integrity.mjs";
import {
  assertTaskId,
  errorMessage,
  policyFile,
  printFailure,
  printResult,
  projectRoot,
  readJson,
  taskDirectory,
  writeJson
} from "./lib/common.mjs";
import { attemptCount } from "./lib/remediation.mjs";
import {
  allowedPathMatcher,
  loadTaskProfile,
  newTestFileMatcher
} from "./lib/profile.mjs";

try {
  const taskId = process.argv[2];

  assertTaskId(taskId);

  const policy = readJson(policyFile("code.json"));

  if (policy.schema_version !== 2) {
    throw new Error("Politica CODE invalida.");
  }

  const root = projectRoot();

  process.chdir(root);

  const taskDir = taskDirectory(root, taskId);

  const task = readJson(path.join(taskDir, "task.json"));

  if (
    task.task_id !== taskId ||
    task.schema_version !== 1 ||
    task.stage !== "CODE" ||
    task.status !== "running"
  ) {
    throw new Error("La tarea no esta en CODE/running.");
  }

  // Las rutas permitidas y los archivos de pruebas vienen del perfil.
  const profile = loadTaskProfile(root, task);
  const isAllowedPath = allowedPathMatcher(profile);
  const isNewTestFile = newTestFileMatcher(profile);

  const violations = [];
  const changedFiles = [];

  const branch = git(["branch", "--show-current"]);
  const head = git(["rev-parse", "HEAD"]);
  const main = git(["rev-parse", "main"]);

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

    if (!isAllowedPath(file)) {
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

    const absolutePath = path.join(root, file);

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
        fs.realpathSync(root) + path.sep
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
    ? createSnapshot(root)
    : null;

  if ((task.attempt ?? 0) > 0) {
    const fixPlan = readJson(path.join(taskDir, "fix-plan.json"));
    const remediation = readJson(path.join(taskDir, "remediation.json"));

    const remediationPolicyRaw = fs.readFileSync(
      policyFile("remediation.json")
    );

    if (
      fixPlan.task_id !== taskId ||
      fixPlan.attempt !== task.attempt ||
      remediation.task_id !== taskId ||
      remediation.status !== "in_progress" ||
      attemptCount(remediation) !== task.attempt ||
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
      const newTestFile =
        fixPlan.allow_new_test_files === true &&
        item.status === "??" &&
        isNewTestFile(item.file);

      // Devolucion humana: puede requerir archivos nuevos. Siguen
      // sujetos a las rutas del perfil y a los limites de policies/code.json.
      const newFile =
        fixPlan.allow_new_files === true &&
        item.status === "??";

      if (!allowedFiles.has(item.file) && !newTestFile && !newFile) {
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

  writeJson(
    path.join(taskDir, "code-validation.json"),
    result,
    { exclusive: false }
  );

  printResult(result);

  if (!result.passed) {
    process.exitCode = 1;
  }

} catch (error) {
  printFailure({
    passed: false,
    error: errorMessage(error)
  });
}
