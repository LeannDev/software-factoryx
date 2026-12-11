// Hook PreToolUse (B-105): impide modificar los informes de los agentes
// una vez guardados.
//
// El orquestador guarda cada informe (plan.md, <etapa>-report.json) una
// sola vez con Write, tal como lo devolvio el agente. Este guardia:
//
// - Bloquea Edit, MultiEdit y NotebookEdit sobre esos informes.
// - Bloquea Write sobre un informe que ya existe. Los scripts que abren
//   un nuevo intento (remediation.mjs, decide.mjs, architect-retry.mjs)
//   archivan y eliminan el informe anterior, asi que el Write legitimo
//   siempre crea el archivo.
// - Bloquea cualquier escritura con herramientas sobre el contexto del
//   brain de la tarea (brain/<agente>.md): lo escribe init-task.mjs.
// - Bloquea los comandos Bash que mencionan un informe dentro de
//   .factory/ (por el comando o por el directorio de trabajo). Para
//   leerlos se usa la herramienta Read.
//
// La deteccion en Bash es una mitigacion, no una garantia: un comando
// puede referirse a un informe sin nombrarlo (por ejemplo con un glob).
//
// Codigo de salida 2: Claude Code cancela la herramienta y muestra el
// motivo al modelo. Cualquier otro caso: 0 (permitido).

import fs from "node:fs";

const REPORT_NAME = /^(plan\.md|[a-z-]+-report\.json)$/;
const REPORT_MENTION = /(^|[^\w.-])(plan\.md|[a-z-]+-report\.json)(?![\w.-])/;
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "NotebookEdit"]);

function block(message) {
  process.stderr.write(message + "\n");
  process.exit(2);
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isTaskReport(file) {
  const parts = file.replace(/\\/g, "/").split("/");
  const name = parts.at(-1) ?? "";

  return (
    REPORT_NAME.test(name) &&
    parts.length >= 4 &&
    parts.at(-4) === ".factory" &&
    parts.at(-3) === "tasks"
  );
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isBrainContext(file) {
  const parts = file.replace(/\\/g, "/").split("/");

  return (
    parts.length >= 5 &&
    parts.at(-5) === ".factory" &&
    parts.at(-4) === "tasks" &&
    parts.at(-2) === "brain" &&
    (parts.at(-1) ?? "").endsWith(".md")
  );
}

let input;

try {
  input = JSON.parse(fs.readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}

const tool = input?.tool_name;
const params = input?.tool_input ?? {};

if (tool === "Bash") {
  const command = String(params.command ?? "");
  const cwd = String(input?.cwd ?? "").replace(/\\/g, "/");
  const inFactory =
    /(^|\/)\.factory(\/|$)/.test(cwd) || /\.factory/.test(command);

  if (inFactory && REPORT_MENTION.test(command)) {
    block(
      "Software Factory: los informes de los agentes (plan.md, " +
      "<etapa>-report.json) no se manipulan desde Bash. Para leerlos, " +
      "usar la herramienta Read. Si un validador rechaza un informe, no " +
      "corregirlo: seguir el procedimiento de la skill."
    );
  }
} else {
  const file = String(params.file_path ?? params.notebook_path ?? "");

  if (isBrainContext(file)) {
    block(
      "Software Factory: el contexto del brain de la tarea lo escribe " +
      "init-task.mjs y no se modifica."
    );
  }

  if (isTaskReport(file)) {
    if (EDIT_TOOLS.has(tool)) {
      block(
        "Software Factory: los informes de los agentes se guardan tal " +
        "cual y no se editan. Si un validador lo rechaza, seguir el " +
        "procedimiento de la skill."
      );
    }

    if (tool === "Write" && fs.existsSync(file)) {
      block(
        "Software Factory: el informe ya existe y no se sobrescribe. " +
        "Solo un script del plugin abre un nuevo intento."
      );
    }
  }
}

process.exit(0);
