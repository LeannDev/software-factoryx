// Promocion del brain (F7b): una persona pasa una entrada de la bandeja
// a docs/brain/, o la descarta.
//
// Uso: brain-promote.mjs <entrada> <destino>
//      brain-promote.mjs <entrada> --descartar
//
// <entrada> es el id de la bandeja (<task_id>#<n>). <destino> es un
// archivo .md relativo al directorio del brain (por ejemplo
// feedback/cookies.md). Si no existe, se crea con front matter
// origen: factory y la audiencia sugerida; si existe, la entrada se
// agrega al final.
//
// Solo una persona debe ejecutarlo: el hook del plugin lo bloquea desde
// la herramienta Bash del modelo. No hace commit: la persona revisa el
// diff y lo versiona. Exige estar en main, para no tocar el working tree
// de una tarea en curso.

import fs from "node:fs";
import path from "node:path";
import { git } from "./lib/integrity.mjs";
import {
  brainDir,
  isValidBrainDir,
  parseFrontMatter,
  readBrainPolicy
} from "./lib/brain.mjs";
import {
  newBrainFile,
  parseEntryId,
  readInbox,
  renderPromotion,
  writeInbox
} from "./lib/brain-inbox.mjs";
import { readProjectConfig } from "./lib/profile.mjs";
import {
  assert,
  errorMessage,
  printFailure,
  printResult,
  projectRoot
} from "./lib/common.mjs";

const DISCARD = "--descartar";
const USAGE =
  "Uso: brain-promote.mjs <task_id>#<n> <destino.md> | <task_id>#<n> --descartar";

const [entryId, target, ...extra] = process.argv.slice(2);

/**
 * @param {string} root
 * @returns {string | null}
 */
function gitUser(root) {
  try {
    return git(["config", "user.name"], root) || null;
  } catch {
    return null;
  }
}

/**
 * Problema del destino relativo al brain, o null.
 *
 * @param {string} value
 * @returns {string | null}
 */
function destinationProblem(value) {
  if (
    value.length === 0 ||
    value.includes("\\") ||
    path.posix.isAbsolute(value) ||
    path.posix.normalize(value) !== value ||
    value.startsWith("./") ||
    value.split("/").some(part => part === ".." || part.startsWith("."))
  ) {
    return `Destino invalido: ${value}. Usar una ruta relativa al brain, sin .. ni componentes ocultos.`;
  }

  if (!value.endsWith(".md")) {
    return `El destino debe ser un archivo .md: ${value}`;
  }

  return null;
}

/**
 * Rechaza enlaces simbolicos en la ruta, desde la raiz del repo.
 *
 * @param {string} root
 * @param {string} relative
 */
function assertNoSymlinks(root, relative) {
  let current = root;

  for (const part of relative.split("/")) {
    current = path.join(current, part);

    if (!fs.existsSync(current)) {
      return;
    }

    assert(
      !fs.lstatSync(current).isSymbolicLink(),
      `La ruta del destino contiene un enlace simbolico: ${path.relative(root, current)}`
    );
  }
}

try {
  const parsed = parseEntryId(entryId);

  assert(parsed !== null && typeof target === "string" && extra.length === 0, USAGE);

  const root = projectRoot();

  process.chdir(root);

  const inbox = readInbox(root, parsed.taskId);

  assert(inbox !== null, `No hay bandeja para la tarea ${parsed.taskId}.`);

  const entry = inbox.entries.find((/** @type {any} */ item) => item.id === entryId);

  assert(entry, `No existe la entrada ${entryId}.`);
  assert(
    entry.status === "pending",
    `La entrada ${entryId} ya fue ${entry.status === "promoted" ? "promovida" : "descartada"}.`
  );

  const now = new Date().toISOString();
  const user = gitUser(root);
  const warnings = [];
  let destination = null;
  let created = false;

  if (target === DISCARD) {
    entry.status = "discarded";
  } else {
    const problem = destinationProblem(target);
    assert(problem === null, problem ?? "");

    const branch = git(["branch", "--show-current"], root);
    assert(
      branch === "main",
      `La promocion se hace en main (rama actual: ${branch || "ninguna"}), ` +
      "para no modificar el working tree de una tarea."
    );

    const { policy } = readBrainPolicy();
    const dir = brainDir(readProjectConfig(root));

    assert(isValidBrainDir(dir), `Directorio del brain invalido: ${dir}`);

    destination = path.posix.join(dir, target);
    assertNoSymlinks(root, destination);

    const file = path.join(root, destination);
    const block = renderPromotion({
      entry,
      inbox,
      date: now.slice(0, 10),
      user
    });

    let content;

    if (fs.existsSync(file)) {
      assert(fs.lstatSync(file).isFile(), `El destino no es un archivo regular: ${destination}`);

      const current = fs.readFileSync(file, "utf8");
      const front = parseFrontMatter(current, policy.agents);

      if ("problem" in front) {
        warnings.push(
          `${destination} tiene front matter invalido (${front.problem}): ` +
          "la factory lo ignora hasta que se corrija."
        );
      } else {
        const audience = front.meta.audiencia;
        const missing = audience.includes("todos")
          ? []
          : entry.audience.filter((/** @type {string} */ agent) => !audience.includes(agent));

        if (missing.length > 0) {
          warnings.push(
            `${destination} no llega a ${missing.join(", ")} (audiencia sugerida de la entrada).`
          );
        }
      }

      content = `${current}${current.endsWith("\n") ? "" : "\n"}\n${block}`;
    } else {
      const title = path.posix.basename(target, ".md").replace(/[-_]+/g, " ");
      content = `${newBrainFile(entry.audience, title)}\n${block}`;
      created = true;
    }

    assert(
      Buffer.byteLength(content) <= policy.max_file_bytes,
      `${destination} superaria max_file_bytes (${policy.max_file_bytes}) y la ` +
      "factory lo ignoraria: elegir otro destino."
    );

    fs.mkdirSync(path.dirname(file), { recursive: true });
    assertNoSymlinks(root, destination);
    fs.writeFileSync(file, content, { flag: created ? "wx" : "w" });

    entry.status = "promoted";
    entry.promoted_to = destination;
  }

  entry.resolved_at = now;
  entry.resolved_by = user;
  inbox.updated_at = now;
  writeInbox(root, inbox);

  printResult({
    success: true,
    entry: entryId,
    action: entry.status,
    destination,
    created,
    warnings
  });

} catch (error) {
  printFailure({ success: false, entry: entryId ?? null, error: errorMessage(error) });
}
