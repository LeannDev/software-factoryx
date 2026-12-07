// Ejecuta un comando y, si se agota el tiempo, termina todo su arbol de
// procesos (F5).
//
// Uso: node run-tree.mjs <timeout_ms> <ejecutable> [argumentos...]
//
// Playwright lanza el servidor de playwright.config (webServer) en su
// propia sesion: si se mata solo al runner, el servidor queda huerfano y
// ocupa el puerto en la proxima corrida. Por eso, al vencer el tiempo, se
// toma la lista de descendientes (antes de matar a nadie, mientras siguen
// colgando del runner) y se termina a todos.
//
// Codigos de salida propios: 124 tiempo agotado, 127 ejecutable inexistente.
// En esos casos tambien escribe un marcador en stderr.

import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Ruta de este script, para ejecutarlo como proceso intermedio. */
export const RUN_TREE = fileURLToPath(import.meta.url);

export const TIMEOUT_MARKER = "[sf-run-tree] timeout";
export const MISSING_MARKER = "[sf-run-tree] missing";

/**
 * @param {number} root
 * @returns {number[]} Descendientes de root, segun ps.
 */
function descendants(root) {
  let output = "";

  try {
    output = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid="], {
      encoding: "utf8"
    });
  } catch {
    return [];
  }

  /** @type {Map<number, number[]>} */
  const children = new Map();

  for (const line of output.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);

    if (Number.isInteger(pid) && Number.isInteger(ppid)) {
      children.set(ppid, [...(children.get(ppid) ?? []), pid]);
    }
  }

  const result = [];
  const pending = [root];

  while (pending.length > 0) {
    const current = /** @type {number} */ (pending.pop());

    for (const child of children.get(current) ?? []) {
      result.push(child);
      pending.push(child);
    }
  }

  return result;
}

/** @param {number} pid */
function killTree(pid) {
  for (const target of [...descendants(pid), pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      // El proceso ya termino.
    }
  }
}

if (process.argv[1] === RUN_TREE) {
  const [timeoutArg, executable, ...args] = process.argv.slice(2);
  const timeout = Number(timeoutArg);
  let timedOut = false;

  const child = spawn(executable, args, { stdio: "inherit", shell: false });

  const timer = setTimeout(() => {
    timedOut = true;

    if (child.pid !== undefined) {
      killTree(child.pid);
    }
  }, timeout);

  child.on("error", error => {
    clearTimeout(timer);
    process.stderr.write(
      `\n${/** @type {any} */ (error).code === "ENOENT" ? MISSING_MARKER : error.message}\n`
    );
    process.exit(127);
  });

  child.on("exit", (code, signal) => {
    clearTimeout(timer);

    if (timedOut) {
      process.stderr.write(`\n${TIMEOUT_MARKER}\n`);
      process.exit(124);
    }

    process.exit(code ?? (signal ? 128 : 1));
  });
}
