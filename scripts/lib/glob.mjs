// @ts-check
// Patrones glob simples para rutas relativas del proyecto objetivo.

/**
 * Convierte un patron glob simple en una expresion regular.
 * Soporta "**" (cualquier cantidad de directorios), "*" y "?".
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  let source = "";

  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];

    if (char === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }

  return new RegExp(`^${source}$`);
}

/**
 * Devuelve una funcion que indica si una ruta coincide con
 * alguno de los patrones.
 *
 * @param {string[]} patterns
 * @returns {(file: string) => boolean}
 */
export function globMatcher(patterns) {
  const expressions = patterns.map(globToRegExp);
  return file => expressions.some(expression => expression.test(file));
}

/**
 * Parte fija de un patron, antes del primer comodin, hasta el
 * ultimo separador ("tests/**\/*.test.js" -> "tests").
 *
 * @param {string} pattern
 * @returns {string}
 */
export function globBase(pattern) {
  const wildcard = pattern.search(/[*?]/);
  const fixed = wildcard === -1 ? pattern : pattern.slice(0, wildcard);
  const slash = fixed.lastIndexOf("/");
  return slash === -1 ? "" : fixed.slice(0, slash);
}
