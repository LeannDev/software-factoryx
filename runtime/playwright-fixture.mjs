// Fixture de Software Factory para pruebas end-to-end con Playwright (F5).
//
// Las pruebas del proyecto lo importan en lugar de @playwright/test:
//
//   const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);
//
// Al terminar cada prueba exitosa que uso la pagina, en cada viewport de
// SF_BROWSER_VIEWPORTS mide el desborde horizontal, y en los de
// SF_BROWSER_AXE_VIEWPORTS ejecuta ademas axe-core (es lo mas lento).
// Solo una prueba toma capturas (UI/UX usa unas pocas), y un estado de
// pagina ya auditado (misma URL, DOM, medios y viewport) reutiliza el
// resultado de axe en lugar de repetirlo. Las pruebas pueden correr en
// varios workers: la captura se reserva con un archivo exclusivo y la
// cache se escribe de forma atomica. Escribe un registro por prueba y viewport en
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

function slug(file, title) {
  return createHash("sha256").update(`${file}\0${title}`).digest("hex").slice(0, 16);
}

// La primera prueba que crea el archivo toma las capturas, aunque las
// pruebas corran en paralelo.
function claimScreenshots() {
  try {
    fs.closeSync(fs.openSync(path.join(artifacts, "cache", "screenshots.claim"), "wx"));
    return true;
  } catch {
    return false;
  }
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

  const takeScreenshots = claimScreenshots();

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

    if (runAxe) {
      const key = createHash("sha256")
        .update(JSON.stringify([page.url(), width, state.media, state.html]))
        .digest("hex");
      const cacheFile = path.join(artifacts, "cache", `${key}.json`);

      violations = readCache(cacheFile);

      if (violations === null) {
        const results = await new AxeBuilder({ page }).analyze();
        violations = results.violations.map(item => ({
          id: item.id,
          impact: item.impact ?? null,
          help: item.help,
          nodes: item.nodes
            .slice(0, MAX_NODES)
            .map(node => [].concat(node.target).join(" "))
        }));
        writeAtomic(cacheFile, JSON.stringify(violations));
      }
    }

    const overflow = state.overflow;
    const screenshot = takeScreenshots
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
        axe: runAxe,
        violations,
        screenshot
      }, null, 2)
    );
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
