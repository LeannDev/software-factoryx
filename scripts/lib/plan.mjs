// @ts-check
// Lectura tolerante del plan tecnico (plan.md) de Architect.
//
// Los modelos tienden a "corregir" los encabezados: agregan tildes,
// cambian mayusculas o los numeran. Las secciones se comparan por
// su forma normalizada para que esas variaciones no bloqueen el flujo.

export const REQUIRED_PLAN_SECTIONS = [
  "Estado",
  "Objetivo",
  "Contexto del proyecto",
  "Requisitos funcionales",
  "Requisitos no funcionales",
  "Alcance",
  "Fuera de alcance",
  "Archivos afectados",
  "Especialistas necesarios",
  "Plan de implementacion",
  "Estrategia de pruebas",
  "Criterios de aceptacion",
  "Riesgos preliminares",
  "Supuestos y bloqueos"
];

/**
 * Forma comparable de un encabezado: sin tildes, en minusculas,
 * sin numeracion inicial ("3." o "3)"), sin enfasis Markdown,
 * sin ":" final y con espacios colapsados.
 *
 * @param {string} heading
 * @returns {string}
 */
export function normalizeHeading(heading) {
  return heading
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[*_`]/g, "")
    .replace(/^\s*\d+\s*[.)-]?\s*/, "")
    .replace(/\s*:\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @typedef {object} PlanSection
 * @property {string} heading Texto original del encabezado.
 * @property {string} key Encabezado normalizado.
 * @property {string[]} lines Lineas del cuerpo de la seccion.
 */

/**
 * Divide el plan en secciones de nivel 2 ("## ").
 *
 * @param {string} plan
 * @returns {PlanSection[]}
 */
export function parseSections(plan) {
  /** @type {PlanSection[]} */
  const sections = [];
  /** @type {PlanSection | null} */
  let current = null;

  for (const line of plan.split(/\r?\n/)) {
    const match = line.match(/^##\s+(.+?)\s*#*\s*$/);

    if (match && !line.startsWith("###")) {
      current = {
        heading: match[1],
        key: normalizeHeading(match[1]),
        lines: []
      };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }

  return sections;
}

/**
 * Verifica que el plan tenga cada seccion obligatoria exactamente
 * una vez. Devuelve el primer problema encontrado, o null.
 *
 * @param {PlanSection[]} sections
 * @param {string[]} [required]
 * @returns {string | null}
 */
export function findSectionProblem(
  sections,
  required = REQUIRED_PLAN_SECTIONS
) {
  for (const name of required) {
    const count = sections.filter(
      section => section.key === normalizeHeading(name)
    ).length;

    if (count === 0) {
      return `Falta una seccion del plan: ${name}`;
    }

    if (count > 1) {
      return `Seccion duplicada en el plan: ${name}`;
    }
  }

  return null;
}

/**
 * @param {PlanSection[]} sections
 * @param {string} name
 * @returns {PlanSection | undefined}
 */
export function getSection(sections, name) {
  const key = normalizeHeading(name);
  return sections.find(section => section.key === key);
}

/**
 * Estado declarado en la seccion "Estado": la primera linea no
 * vacia, que debe ser READY o BLOCKED (se toleran ** o ` alrededor).
 *
 * @param {PlanSection[]} sections
 * @returns {"READY" | "BLOCKED" | null}
 */
export function readPlanStatus(sections) {
  const section = getSection(sections, "Estado");
  const first = section?.lines.find(line => line.trim() !== "");
  const value = first?.trim().replace(/^[*`]+|[*`]+$/g, "");

  return value === "READY" || value === "BLOCKED" ? value : null;
}

/**
 * Clasificacion UI_UX_REQUIRED de la seccion "Especialistas
 * necesarios". Debe aparecer exactamente una vez; se toleran un
 * marcador de lista y ** o ` alrededor de la linea.
 *
 * @param {PlanSection[]} sections
 * @returns {boolean | null} null si falta, se repite o es invalida.
 */
export function readUiUxFlag(sections) {
  const section = getSection(sections, "Especialistas necesarios");

  if (!section) {
    return null;
  }

  const flags = section.lines
    .map(line =>
      line
        .trim()
        .replace(/^[-*+]\s+/, "")
        .replace(/^[*`]+|[*`]+$/g, "")
        .trim()
    )
    .filter(line => line.startsWith("UI_UX_REQUIRED"));

  if (flags.length !== 1) {
    return null;
  }

  const match = flags[0].match(/^UI_UX_REQUIRED:\s*(true|false)$/);

  return match ? match[1] === "true" : null;
}

/**
 * @typedef {object} AcceptanceCriterion
 * @property {string} id Identificador, por ejemplo CA1.
 * @property {"auto" | "manual"} type
 *   auto: verificable con el runner de pruebas del perfil.
 *   manual: requiere navegador o juicio humano.
 * @property {string} text
 */

// Formato esperado: "- [auto] CA1: texto" o "- [manual] CA2: texto".
// Se toleran "*", "+" o numeracion como marcador, mayusculas en la
// etiqueta, enfasis alrededor del identificador, "-" o "." como
// separador y una etiqueta entre parentesis antes del separador
// ("CA7 (E2E): texto"), que se conserva al principio del texto.
const CRITERION_PATTERN =
  /^\[(auto|manual)\]\s*[*_`]*(CA-?\d+)[*_`]*(?:\s*\(([^()]+)\))?\s*[:.\-–—]\s*(.+)$/i;

/**
 * Lee los criterios de la seccion "Criterios de aceptacion".
 * Solo se consideran los elementos de lista; el resto del texto
 * de la seccion se ignora.
 *
 * @param {PlanSection[]} sections
 * @returns {{ criteria: AcceptanceCriterion[], problems: string[] }}
 */
export function parseAcceptanceCriteria(sections) {
  const section = getSection(sections, "Criterios de aceptacion");
  /** @type {AcceptanceCriterion[]} */
  const criteria = [];
  /** @type {string[]} */
  const problems = [];

  if (!section) {
    return {
      criteria,
      problems: ["Falta una seccion del plan: Criterios de aceptacion"]
    };
  }

  for (const line of section.lines) {
    const item = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/);

    if (!item) {
      continue;
    }

    const content = item[1].trim();
    const match = content.match(CRITERION_PATTERN);

    if (!match) {
      problems.push(`Criterio sin clasificar: ${content}`);
      continue;
    }

    const id = match[2].toUpperCase().replace("-", "");

    if (criteria.some(criterion => criterion.id === id)) {
      problems.push(`Criterio duplicado: ${id}`);
      continue;
    }

    criteria.push({
      id,
      type: /** @type {"auto" | "manual"} */ (match[1].toLowerCase()),
      text: match[3]
        ? `(${match[3].trim()}) ${match[4].trim()}`
        : match[4].trim()
    });
  }

  if (criteria.length === 0 && problems.length === 0) {
    problems.push("El plan no define criterios de aceptacion.");
  } else if (
    problems.length === 0 &&
    !criteria.some(criterion => criterion.type === "auto")
  ) {
    problems.push("El plan debe incluir al menos un criterio [auto].");
  }

  return { criteria, problems };
}

/**
 * Valida un plan para cerrar ARCHITECT con el estado esperado.
 * Devuelve todos los problemas encontrados, en orden fijo.
 *
 * @param {string} plan
 * @param {"READY" | "BLOCKED"} expected
 * @returns {string[]}
 */
export function validatePlan(plan, expected) {
  const sections = parseSections(plan);
  /** @type {string[]} */
  const problems = [];

  const sectionProblem = findSectionProblem(sections);

  if (sectionProblem) {
    problems.push(sectionProblem);
  }

  if (readUiUxFlag(sections) === null) {
    problems.push("Clasificacion UI_UX_REQUIRED invalida.");
  }

  if (readPlanStatus(sections) !== expected) {
    problems.push("El estado del plan no coincide.");
  }

  // Un plan READY debe clasificar cada criterio en [auto] o [manual].
  if (expected === "READY") {
    problems.push(...parseAcceptanceCriteria(sections).problems);
  }

  return problems;
}
