// @ts-check
import { spawnSync } from "node:child_process";
import fs from "node:fs";

/**
 * Campos de policies/reviewer.json que usa la ejecucion de Codex.
 * @typedef {object} CodexPolicy
 * @property {string} sandbox Solo se acepta "read-only".
 * @property {string} approval_policy Solo se acepta "never".
 * @property {string | null} model Modelo de Codex, o null para el predeterminado.
 * @property {number} timeout_ms
 * @property {number} max_output_bytes
 */

/**
 * @typedef {object} CodexExecution
 * @property {string} provider
 * @property {string} runner
 * @property {string | null} configured_model
 * @property {string} sandbox
 * @property {string} approval_policy
 * @property {string} started_at Fecha ISO 8601.
 * @property {number} duration_ms
 * @property {number | null} exit_code
 * @property {NodeJS.Signals | null} signal
 * @property {boolean} timed_out
 * @property {string | null} error
 * @property {boolean} output_exists
 * @property {string} stdout
 * @property {string} stderr
 * @property {boolean} passed Exit code 0, sin error ni senal, y con resultado escrito.
 */

/**
 * Ejecuta codex exec en sandbox read-only, con el prompt por stdin.
 * @param {object} options
 * @param {string} options.root Raiz del proyecto objetivo (cwd de Codex).
 * @param {string} options.prompt
 * @param {string} options.schemaFile Esquema JSON de la salida.
 * @param {string} options.outputFile Archivo de resultado; no debe existir.
 * @param {CodexPolicy} options.policy
 * @returns {CodexExecution}
 */
export function runCodexReview({
  root,
  prompt,
  schemaFile,
  outputFile,
  policy
}) {
  if (fs.existsSync(outputFile)) {
    throw new Error(
      "Ya existe un resultado de Codex."
    );
  }

  if (
    policy.sandbox !== "read-only" ||
    policy.approval_policy !== "never"
  ) {
    throw new Error(
      "Configuracion de ejecucion no autorizada."
    );
  }

  const args = [
    "--ask-for-approval", "never",
    "exec",
    "--sandbox", "read-only",
    "--ephemeral",
    "--output-schema", schemaFile,
    "--output-last-message", outputFile
  ];

  if (policy.model !== null) {
    if (
      typeof policy.model !== "string" ||
      !/^[a-zA-Z0-9._-]+$/.test(policy.model)
    ) {
      throw new Error("Modelo Codex invalido.");
    }

    args.push("--model", policy.model);
  }

  // Leer el prompt desde stdin.
  args.push("-");

  const started = Date.now();

  const result = spawnSync(
    "codex",
    args,
    {
      cwd: root,
      input: prompt,
      encoding: "utf8",
      shell: false,
      timeout: policy.timeout_ms,
      killSignal: "SIGKILL",
      maxBuffer: policy.max_output_bytes,
      env: {
        ...process.env,
        NO_COLOR: "1"
      }
    }
  );

  const outputExists = fs.existsSync(outputFile);
  const error = /** @type {NodeJS.ErrnoException | undefined} */ (result.error);

  const passed =
    result.status === 0 &&
    !error &&
    !result.signal &&
    outputExists;

  return {
    provider: "openai",
    runner: "codex-cli",
    configured_model: policy.model,
    sandbox: policy.sandbox,
    approval_policy: policy.approval_policy,
    started_at: new Date(started).toISOString(),
    duration_ms: Date.now() - started,
    exit_code: result.status,
    signal: result.signal,
    timed_out: error?.code === "ETIMEDOUT",
    error: error?.message ?? null,
    output_exists: outputExists,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    passed
  };
}
