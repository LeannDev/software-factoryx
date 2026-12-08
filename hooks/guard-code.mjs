// Hook PreToolUse: acota lo que el agente CODE puede hacer con sus
// herramientas.
//
// - Bash: solo el runner acotado de la factory, con un identificador
//   de tarea valido y sin nada mas en la linea:
//     node "<plugin>/scripts/run-tests.mjs" <task_id> [--browser]
// - Write, Edit, ...: nada dentro de .factory/ (estado de la tarea y
//   registro de ejecuciones de pruebas).
//
// Los demas agentes y la sesion principal no se ven afectados.
// Codigo de salida 2: Claude Code cancela la herramienta y muestra el
// motivo al modelo. Cualquier otro caso: 0 (permitido).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CODE_AGENT = "software-factory:code";

const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const RUNNER = path.join(PLUGIN_ROOT, "scripts", "run-tests.mjs");

// node <ruta> <task_id> [--browser], con la ruta y el identificador
// opcionalmente entre comillas dobles y sin nada mas.
const COMMAND = /^node[ \t]+(?:"([^"\n]+)"|([^\s"'`$;&|<>()\\]+))[ \t]+("?)(SF-\d{8}-[a-f0-9-]{12})\3(?:[ \t]+--browser)?$/;

/** @param {string} file */
function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return null;
  }
}

/** @param {string} command */
function isRunnerCommand(command) {
  const match = COMMAND.exec(command);

  if (!match) {
    return false;
  }

  const target = match[1] ?? match[2];

  if (!path.isAbsolute(target) || /[`$\\]/.test(target)) {
    return false;
  }

  const expected = realPath(RUNNER);

  return expected !== null && realPath(target) === expected;
}

/** @param {string} message */
function block(message) {
  process.stderr.write(message + "\n");
  process.exit(2);
}

let input;

try {
  input = JSON.parse(fs.readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}

if (input?.agent_type !== CODE_AGENT) {
  process.exit(0);
}

const tool = input.tool_name;
const params = input.tool_input ?? {};

if (tool === "Bash") {
  const command = String(params.command ?? "").trim();

  if (!isRunnerCommand(command)) {
    block(
      "Software Factory: CODE solo puede ejecutar el runner de pruebas, " +
      `sin otros comandos ni argumentos: node "${RUNNER}" <task_id> [--browser]`
    );
  }

  if (params.run_in_background === true) {
    block("Software Factory: ejecutar el runner de pruebas en primer plano.");
  }
} else {
  const file = String(params.file_path ?? params.notebook_path ?? "")
    .replace(/\\/g, "/");

  if (file.includes("/.factory/") || file.startsWith(".factory/")) {
    block(
      "Software Factory: CODE no puede escribir en .factory/: " +
      "el estado de la tarea solo lo escriben los scripts del plugin."
    );
  }
}

process.exit(0);
