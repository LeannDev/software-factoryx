import { spawnSync } from "node:child_process";
import fs from "node:fs";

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

  const passed =
    result.status === 0 &&
    !result.error &&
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
    timed_out: result.error?.code === "ETIMEDOUT",
    error: result.error?.message ?? null,
    output_exists: outputExists,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    passed
  };
}
