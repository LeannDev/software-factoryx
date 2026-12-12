// Hook PreToolUse (F6, D4): impide que Claude tome o falsifique la
// decision humana de RISK_ASSESSOR.
//
// - Bloquea cualquier comando Bash que invoque decide.mjs o mencione
//   decision.json. La persona ejecuta decide.mjs en su terminal o con
//   el prefijo "!" de Claude Code.
// - Bloquea las escrituras con herramientas (Write, Edit, ...) sobre los
//   registros de riesgo, decision e integracion.
// - Brain (F7b, D4): bloquea brain-promote.mjs y los comandos que
//   mencionan la bandeja (.factory/brain/), y las escrituras con
//   herramientas sobre ella. Promover o descartar es decision de una
//   persona; para leer la bandeja, brain-inbox.mjs o la herramienta Read.
//
// Codigo de salida 2: Claude Code cancela la herramienta y muestra el
// motivo al modelo. Cualquier otro caso: 0 (permitido).

import fs from "node:fs";

const PROTECTED_FILES = [
  "decision.json",
  "risk.json",
  "escalation.json",
  "main.json",
  "decision-request.md"
];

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

const tool = input?.tool_name;
const params = input?.tool_input ?? {};

if (tool === "Bash") {
  const command = String(params.command ?? "");

  if (/brain-promote\.mjs/.test(command) || /\.factory[\\/]+brain\b/.test(command)) {
    block(
      "Software Factory: promover o descartar entradas del brain lo decide " +
      "una persona. No ejecutar brain-promote.mjs ni modificar la bandeja. " +
      "Para listarla, usar brain-inbox.mjs."
    );
  }

  if (/decide\.mjs/.test(command) || /decision\.json/.test(command)) {
    block(
      "Software Factory: la decision de riesgo solo la toma una persona. " +
      "No ejecutar decide.mjs ni manipular decision.json. Para leer el " +
      "registro, usar la herramienta Read."
    );
  }
} else {
  const file = String(params.file_path ?? params.notebook_path ?? "")
    .replace(/\\/g, "/");

  if (file.includes("/.factory/brain/")) {
    block(
      "Software Factory: la bandeja del brain solo la escriben " +
      "brain-capture.mjs y brain-promote.mjs."
    );
  }

  if (
    file.includes("/.factory/tasks/") &&
    PROTECTED_FILES.some(name => file.endsWith(`/${name}`))
  ) {
    block(
      "Software Factory: los registros de riesgo, decision e integracion " +
      "solo los escriben los scripts del plugin."
    );
  }
}

process.exit(0);
