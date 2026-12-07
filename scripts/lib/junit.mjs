// @ts-check
// Parser minimo de JUnit XML (pytest --junitxml), sin dependencias.
//
// Solo lee <testsuite> (contadores) y <testcase> con sus elementos
// <failure>, <error> y <skipped>. No es un parser XML general: si la
// estructura no es la esperada devuelve null y el runner informa
// unparseable_output.

const DETAIL_LIMIT = 4000;

/** @param {string} text */
function decode(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * @param {string} source Atributos de una etiqueta.
 * @returns {Record<string, string>}
 */
function attributes(source) {
  /** @type {Record<string, string>} */
  const result = {};

  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
    result[match[1]] = decode(match[3] ?? match[4] ?? "");
  }

  return result;
}

/** @param {string} text */
function truncate(text) {
  return text.length > DETAIL_LIMIT
    ? text.slice(0, DETAIL_LIMIT) + "\n[...recortado]"
    : text;
}

/**
 * @param {string | undefined} value
 * @returns {number | null}
 */
function count(value) {
  if (value === undefined || value === "") {
    return 0;
  }

  return /^\d+$/.test(value) ? Number(value) : null;
}

/**
 * @typedef {{ kind: string, detail: string, file?: string }} Failure
 * @typedef {{
 *   counts: { tests: number, pass: number, fail: number,
 *             cancelled: number, skipped: number, todo: number },
 *   failures: Failure[],
 *   skipped: string[],
 *   cases: { name: string, status: "passed" | "failed" | "skipped" }[]
 * }} JunitResult
 */

/**
 * @param {string} xml
 * @returns {JunitResult | null}
 */
export function parseJunit(xml) {
  if (typeof xml !== "string" || !/<testsuite\b/.test(xml)) {
    return null;
  }

  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0 };

  for (const match of xml.matchAll(/<testsuite\b([^>]*)>/g)) {
    const attrs = attributes(match[1]);

    for (const key of /** @type {const} */ (["tests", "failures", "errors", "skipped"])) {
      const value = count(attrs[key]);

      if (value === null) {
        return null;
      }

      totals[key] += value;
    }
  }

  /** @type {Failure[]} */
  const failures = [];
  /** @type {string[]} */
  const skipped = [];
  /** @type {JunitResult["cases"]} */
  const testCases = [];

  const cases = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;

  for (const match of xml.matchAll(cases)) {
    const attrs = attributes(match[1]);
    const body = match[2] ?? "";
    const name = [attrs.classname, attrs.name].filter(Boolean).join("::");

    const problem = body.match(
      /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/
    );

    if (problem) {
      const problemAttrs = attributes(problem[2]);
      const message = problemAttrs.message ?? "";
      const collection =
        problem[1] === "error" && /^collection failure/i.test(message);

      testCases.push({ name, status: "failed" });
      failures.push({
        kind: collection ? "collection_error" : "test_failed",
        detail: truncate(
          [name, message, decode(problem[3] ?? "").trim()]
            .filter(Boolean)
            .join("\n")
        ),
        ...(attrs.file ? { file: attrs.file } : {})
      });
      continue;
    }

    const skip = body.match(/<skipped\b([^>]*?)(?:\/>|>([\s\S]*?)<\/skipped>)/);

    if (skip) {
      const message = attributes(skip[1]).message ?? "";
      skipped.push([name, message].filter(Boolean).join(": "));
      testCases.push({ name, status: "skipped" });
    } else {
      testCases.push({ name, status: "passed" });
    }
  }

  const fail = totals.failures + totals.errors;
  const pass = totals.tests - fail - totals.skipped;

  if (pass < 0) {
    return null;
  }

  return {
    counts: {
      tests: totals.tests,
      pass,
      fail,
      cancelled: 0,
      skipped: totals.skipped,
      todo: 0
    },
    failures,
    skipped,
    cases: testCases
  };
}
