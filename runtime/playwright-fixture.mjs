// Fixture de Software Factory para pruebas end-to-end con Playwright (F5).
//
// Las pruebas del proyecto lo importan en lugar de @playwright/test:
//
//   const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);
//
// Al terminar cada prueba exitosa que uso la pagina, en cada viewport de
// SF_BROWSER_VIEWPORTS mide el desborde horizontal, y en los de
// SF_BROWSER_AXE_VIEWPORTS ejecuta ademas axe-core (es lo mas lento).
// Las capturas son para UI/UX: las toman las pruebas de los archivos de
// SF_BROWSER_SCREENSHOT_FILES (los specs de la tarea), una por estado de
// pagina distinto en los viewports de axe; sin esa lista, una sola
// prueba en todos los viewports. Un estado de pagina ya auditado (misma
// URL, DOM, medios y viewport) reutiliza el resultado de axe. Las pruebas
// pueden correr en varios workers: las capturas se reservan con archivos
// exclusivos y la cache se escribe de forma atomica.
//
// axe-core no corre en una pagina con JavaScript deshabilitado
// (test.use({ javaScriptEnabled: false })): se audita una copia de su DOM,
// sin scripts, en un contexto aparte que la sirve en la misma URL. Si la
// URL no es http(s) no se puede servir la copia y el registro queda con
// axe false y axe_skipped "javascript_disabled".
//
// Escribe un registro por prueba y viewport en
// SF_BROWSER_ARTIFACTS/axe/, que lee lib/browser-runner.mjs. Resuelve
// @playwright/test y @axe-core/playwright desde el proyecto, para usar la
// misma instancia que el CLI.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const root = process.env.SF_BROWSER_PROJECT_ROOT ?? process.cwd();
const artifacts = process.env.SF_BROWSER_ARTIFACTS;
const viewports = (process.env.SF_BROWSER_VIEWPORTS ?? "360,390,768,1024,1366")
  .split(",")
  .map(Number);
const axeViewports = (process.env.SF_BROWSER_AXE_VIEWPORTS ?? viewports.join(","))
  .split(",")
  .map(Number);

if (!artifacts) {
  throw new Error(
    "SF_BROWSER_ARTIFACTS no esta definido: la suite se ejecuta desde Software Factory."
  );
}

const require = createRequire(path.join(root, "package.json"));
const { test: base, expect } = require("@playwright/test");
const axeModule = require("@axe-core/playwright");
const AxeBuilder = axeModule.default ?? axeModule.AxeBuilder ?? axeModule;

const HEIGHT = 900;
const MAX_NODES = 5;

// Medios emulados que cambian la apariencia sin cambiar el DOM.
const MEDIA_QUERIES = [
  "(prefers-color-scheme: dark)",
  "(prefers-reduced-motion: reduce)",
  "(forced-colors: active)",
  "(prefers-contrast: more)"
];

const screenshotFiles = (process.env.SF_BROWSER_SCREENSHOT_FILES ?? "")
  .split(",")
  .filter(Boolean);

function slug(file, title) {
  return createHash("sha256").update(`${file}\0${title}`).digest("hex").slice(0, 16);
}

// La primera prueba que crea el archivo se queda con la captura, aunque
// las pruebas corran en paralelo.
function claim(name) {
  try {
    fs.closeSync(fs.openSync(path.join(artifacts, "cache", `${name}.claim`), "wx"));
    return true;
  } catch {
    return false;
  }
}

function summarize(results) {
  return results.violations.map(item => ({
    id: item.id,
    impact: item.impact ?? null,
    help: item.help,
    nodes: item.nodes
      .slice(0, MAX_NODES)
      .map(node => [].concat(node.target).join(" "))
  }));
}

// Indica si la pagina ejecuta scripts: con JavaScript deshabilitado los
// listeners no corren (es la comprobacion que hace @axe-core/playwright).
async function runsScripts(page) {
  return page.evaluate(() => {
    let ran = false;
    const target = document.createElement("div");
    target.addEventListener("sf", () => { ran = true; });
    target.dispatchEvent(new Event("sf"));
    return ran;
  });
}

// Copia sin scripts de una pagina con JavaScript deshabilitado, servida en
// su misma URL dentro de un contexto con JavaScript (axe lo necesita).
// noscript pasa a div: con JavaScript habilitado no se mostraria.
async function openCopy(page, html, media) {
  const url = page.url();

  if (!/^https?:/i.test(url)) {
    return null;
  }

  const body = "<!doctype html>" + html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<noscript\b/gi, "<div data-sf-noscript")
    .replace(/<\/noscript>/gi, "</div>");

  // Playwright Test aplica las opciones de test.use() tambien a los
  // contextos nuevos: JavaScript se habilita de forma explicita.
  const context = await page.context().browser().newContext({
    javaScriptEnabled: true,
    viewport: page.viewportSize(),
    colorScheme: media[0] ? "dark" : "light",
    reducedMotion: media[1] ? "reduce" : "no-preference",
    forcedColors: media[2] ? "active" : "none",
    contrast: media[3] ? "more" : "no-preference"
  });
  const copy = await context.newPage();

  await copy.route("**/*", route => {
    const request = route.request();

    if (request.resourceType() === "script") {
      return route.abort();
    }

    if (request.isNavigationRequest() && request.url() === url) {
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
    }

    return route.continue();
  });
  await copy.goto(url);
  return { context, page: copy };
}

function readCache(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeAtomic(file, content) {
  const temporary = `${file}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, file);
}

async function audit(page, testInfo) {
  const file = path.relative(root, testInfo.file).split(path.sep).join("/");
  const title = testInfo.titlePath.slice(1).join(" › ");
  const id = slug(file, title);

  fs.mkdirSync(path.join(artifacts, "axe"), { recursive: true });
  fs.mkdirSync(path.join(artifacts, "screenshots"), { recursive: true });
  fs.mkdirSync(path.join(artifacts, "cache"), { recursive: true });

  // Sin specs de la tarea, una sola prueba toma las capturas de todos los
  // viewports (comportamiento anterior).
  const taskTest = screenshotFiles.includes(file);
  const fallbackScreenshots = screenshotFiles.length === 0 && claim("screenshots");
  const javascript = await runsScripts(page);
  let copy;

  try {
    for (const width of viewports) {
      const runAxe = axeViewports.includes(width);

      await page.setViewportSize({ width, height: HEIGHT });
      await page.waitForLoadState("networkidle").catch(() => {});

      const state = await page.evaluate(([queries, withHtml]) => ({
        overflow:
          document.documentElement.scrollWidth > document.documentElement.clientWidth,
        html: withHtml ? document.documentElement.outerHTML : "",
        media: queries.map(query => window.matchMedia(query).matches)
      }), [MEDIA_QUERIES, runAxe]);

      let violations = [];
      let axe = runAxe;
      let axeSkipped = null;
      let key = null;

      if (runAxe) {
        key = createHash("sha256")
          .update(JSON.stringify([page.url(), width, state.media, javascript, state.html]))
          .digest("hex");
        const cacheFile = path.join(artifacts, "cache", `${key}.json`);

        violations = readCache(cacheFile);

        if (violations === null && javascript) {
          violations = summarize(await new AxeBuilder({ page }).analyze());
          writeAtomic(cacheFile, JSON.stringify(violations));
        } else if (violations === null) {
          if (copy === undefined) {
            copy = await openCopy(page, state.html, state.media);
          }

          if (copy) {
            await copy.page.setViewportSize({ width, height: HEIGHT });
            violations = summarize(await new AxeBuilder({ page: copy.page }).analyze());
            writeAtomic(cacheFile, JSON.stringify(violations));
          } else {
            violations = [];
            axe = false;
            axeSkipped = "javascript_disabled";
          }
        }
      }

      const overflow = state.overflow;
      const takeScreenshot = fallbackScreenshots ||
        (taskTest && key !== null && claim(`screenshot-${key}`));
      const screenshot = takeScreenshot
        ? `screenshots/${id}-${width}.png`
        : null;

      if (screenshot) {
        await page.screenshot({
          path: path.join(artifacts, screenshot),
          fullPage: true,
          animations: "disabled"
        });
      }

      fs.writeFileSync(
        path.join(artifacts, "axe", `${id}-${width}.json`),
        JSON.stringify({
          schema_version: 1,
          test: title,
          file,
          viewport: width,
          url: page.url(),
          overflow,
          javascript,
          axe,
          ...(axeSkipped ? { axe_skipped: axeSkipped } : {}),
          violations,
          screenshot
        }, null, 2)
      );
    }
  } finally {
    await copy?.context.close();
  }
}

export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await use(page);

    // Solo se auditan las pruebas exitosas: una fallida ya bloquea.
    if (testInfo.status === "passed" && !page.isClosed()) {
      await audit(page, testInfo);
    }
  }
});

export { expect };
