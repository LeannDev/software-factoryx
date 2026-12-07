// Hook PreToolUse (F6, D4): impide que Claude tome o falsifique la
// decision humana de RISK_ASSESSOR.
//
// - Bloquea cualquier comando Bash que invoque decide.mjs o mencione
//   decision.json. La persona ejecuta decide.mjs en su terminal o con
//   el prefijo "!" de Claude Code.
// - Bloquea las escrituras con herramientas (Write, Edit, ...) sobre los
//   registros de riesgo, decision e integracion.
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
