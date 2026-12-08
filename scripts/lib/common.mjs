// @ts-check
// Utilidades compartidas por los controladores de Software Factory.

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Directorio scripts/ del plugin. */
export const SCRIPTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

/** Raiz del plugin (contiene policies/, prompts/, schemas/). */
export const PLUGIN_ROOT = path.dirname(SCRIPTS_DIR);

// Registro de las ejecuciones de run-tests.mjs (runner acotado de CODE).
export const TEST_RUNS_FILE = "test-runs.json";

export const TASK_ID_PATTERN = /^SF-\d{8}-[a-f0-9-]{12}$/;

/**
 * @param {unknown} condition
 * @param {string} message
 * @returns {asserts condition}
 */
export function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/**
 * @param {unknown} taskId
 * @returns {asserts taskId is string}
 */
export function assertTaskId(taskId) {
  assert(
    typeof taskId === "string" && TASK_ID_PATTERN.test(taskId),
    "Identificador de tarea invalido."
  );
}

/**
 * @param {string} file
 * @returns {any}
 */
export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * Escribe JSON con formato estable. Por defecto falla si el
 * archivo ya existe, para no sobrescribir registros.
 *
 * @param {string} file
 * @param {unknown} data
 * @param {{ exclusive?: boolean }} [options]
 */
export function writeJson(file, data, { exclusive = true } = {}) {
  fs.writeFileSync(
    file,
    JSON.stringify(data, null, 2) + "\n",
    { flag: exclusive ? "wx" : "w" }
  );
}

/**
 * Raiz del repositorio Git del proyecto objetivo.
 *
 * @param {string} [cwd]
 * @returns {string}
 */
export function projectRoot(cwd = process.cwd()) {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  }).trim();
}

/**
 * @param {string} root
 * @param {string} taskId
 * @returns {string}
 */
export function taskDirectory(root, taskId) {
  return path.join(root, ".factory", "tasks", taskId);
}

/**
 * @param {string} name Nombre del archivo dentro de policies/.
 * @returns {string}
 */
export function policyFile(name) {
  return path.join(PLUGIN_ROOT, "policies", name);
}

/**
 * Registra una transicion mediante update-task.mjs.
 *
 * @param {string} taskId
 * @param {string} stage
 * @param {string} status
 * @returns {any} Resultado JSON de update-task.mjs.
 */
export function updateTask(taskId, stage, status) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(SCRIPTS_DIR, "update-task.mjs"), taskId, stage, status],
      { encoding: "utf8" }
    )
  );
}

/**
 * Intenta registrar <stage>/failed tras un error inesperado.
 * Devuelve el mensaje de error de la transicion, o null.
 *
 * @param {string} taskId
 * @param {string} stage
 * @returns {string | null}
 */
export function markFailed(taskId, stage) {
  try {
    updateTask(taskId, stage, "failed");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Agrega el resultado de una etapa a build.json.
 *
 * @param {object} options
 * @param {string} options.taskDir
 * @param {string} options.taskId
 * @param {string} options.specialist
 * @param {Record<string, unknown>} options.entry Campos del resultado.
 * @param {boolean} [options.register] Registrar al especialista.
 */
export function recordBuildResult({
  taskDir,
  taskId,
  specialist,
  entry,
  register = true
}) {
  const buildFile = path.join(taskDir, "build.json");
  const build = readJson(buildFile);

  assert(
    build.task_id === taskId &&
    Array.isArray(build.specialists) &&
    Array.isArray(build.results),
    "Archivo build.json invalido."
  );

  if (register && !build.specialists.includes(specialist)) {
    build.specialists.push(specialist);
  }

  build.results.push({
    specialist,
    ...entry,
    finished_at: new Date().toISOString()
  });

  writeJson(buildFile, build, { exclusive: false });
}

/**
 * Imprime un resultado JSON en stdout.
 *
 * @param {unknown} result
 */
export function printResult(result) {
  console.log(JSON.stringify(result, null, 2));
}

/**
 * Imprime un error JSON en stderr y marca el proceso como fallido.
 *
 * @param {Record<string, unknown>} payload
 */
export function printFailure(payload) {
  console.error(JSON.stringify(payload, null, 2));
  process.exitCode = 1;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
