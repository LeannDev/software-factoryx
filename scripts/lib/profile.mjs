// @ts-check
// Perfiles por stack (F4): carga, deteccion, override del proyecto,
// verificacion del entorno y reglas de rutas.
//
// Un perfil (policies/profiles/<nombre>.json) declara como detectar
// el stack, que rutas puede tocar CODE, con que interprete se
// ejecutan los chequeos y las pruebas, y en que formato informan.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { PLUGIN_ROOT } from "./common.mjs";
import { globMatcher } from "./glob.mjs";
import { brainDir, isValidBrainDir } from "./brain.mjs";

export const PROFILES_DIR = path.join(PLUGIN_ROOT, "policies", "profiles");

/** Archivo de override, versionado en la raiz del proyecto objetivo. */
export const CONFIG_FILE = "factory.config.json";

/** Marcador del interprete: el mismo Node que ejecuta la factory. */
const NODE_INTERPRETER = "{node}";

/**
 * Rutas que CODE nunca puede tocar, en ningun perfil: el estado de la
 * factory, el override, los entornos y los archivos de dependencias
 * (la factory no instala nada).
 */
export const FACTORY_FORBIDDEN = [
  ".git/**",
  ".factory/**",
  CONFIG_FILE,
  ".venv/**",
  "venv/**",
  "**/node_modules/**",
  "**/package.json",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  "**/bun.lockb",
  "**/requirements*.txt",
  "**/pyproject.toml",
  "**/setup.py",
  "**/setup.cfg",
  "**/Pipfile",
  "**/Pipfile.lock",
  "**/poetry.lock",
  "**/uv.lock"
];

/** Variables del entorno base, que el override no puede reemplazar. */
const BASE_ENV_NAMES = [
  "PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "CI", "NO_COLOR"
];

const PROFILE_KEYS = [
  "schema_version", "name", "description", "detect", "paths", "tests",
  "interpreter", "checks", "test_command", "env", "timeout_ms", "browser"
];

const BROWSER_KEYS = [
  "discovery", "requires", "config_files", "forbidden", "command", "guidance"
];

/** Directorio de los componentes que la factory carga en las pruebas (F5). */
export const RUNTIME_DIR = path.join(PLUGIN_ROOT, "runtime");

const CONFIG_KEYS = [
  "schema_version", "profile", "interpreter", "paths",
  "env_passthrough", "skip_checks", "browser", "brain"
];

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const PROFILE_NAME = /^[a-z][a-z0-9-]*$/;
const PLACEHOLDER = /\{([a-z_]+)\}/g;

/** @param {Buffer | string} content */
function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

/** @param {unknown} value */
function isStringList(value) {
  return Array.isArray(value) &&
    value.every(item => typeof item === "string" && item !== "");
}

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Ruta relativa segura: sin absolutas, sin "..", sin barras invertidas.
 *
 * @param {string} value
 */
function isSafeRelative(value) {
  return value !== "" &&
    !path.isAbsolute(value) &&
    !value.includes("\\") &&
    !value.split("/").includes("..");
}

/**
 * @param {unknown} args
 * @param {string[]} placeholders Marcadores permitidos.
 */
function isValidArgs(args, placeholders) {
  if (!isStringList(args) || /** @type {string[]} */ (args).length === 0) {
    return false;
  }

  return /** @type {string[]} */ (args).every(arg =>
    [...arg.matchAll(PLACEHOLDER)].every(match =>
      placeholders.includes(match[1])
    )
  );
}

/**
 * Problemas de un perfil. Lista vacia si es valido.
 *
 * @param {any} profile
 * @param {string} expectedName
 * @returns {string[]}
 */
export function profileProblems(profile, expectedName) {
  const problems = [];
  const check = (/** @type {unknown} */ ok, /** @type {string} */ message) => {
    if (!ok) problems.push(message);
  };

  if (!isPlainObject(profile)) {
    return ["El perfil no es un objeto."];
  }

  check(profile.schema_version === 1, "schema_version debe ser 1.");
  check(profile.name === expectedName, "El nombre no coincide con el archivo.");
  check(
    Object.keys(profile).every(key => PROFILE_KEYS.includes(key)),
    "Campos desconocidos en el perfil."
  );

  const detect = profile.detect;
  check(
    isPlainObject(detect) &&
    ["all", "any", "any_extension", "none"].every(key =>
      Array.isArray(detect[key]) &&
      detect[key].every((/** @type {unknown} */ item) =>
        typeof item === "string" && item !== "")
    ) &&
    detect.all.every(isSafeRelative) &&
    detect.any.every(isSafeRelative) &&
    detect.none.every(isSafeRelative),
    "Reglas de deteccion invalidas."
  );

  const paths = profile.paths;
  check(
    isPlainObject(paths) &&
    isStringList(paths.allowed) && paths.allowed.length > 0 &&
    isStringList(paths.forbidden) &&
    isStringList(paths.sensitive),
    "Rutas del perfil invalidas."
  );

  const tests = profile.tests;
  check(
    isPlainObject(tests) &&
    isStringList(tests.source_extensions) &&
    isStringList(tests.discovery) && tests.discovery.length > 0 &&
    isStringList(tests.new_file_patterns) &&
    isStringList(tests.guidance) &&
    (tests.discovery_exclude === undefined ||
      isStringList(tests.discovery_exclude)),
    "Configuracion de pruebas invalida."
  );

  const interpreter = profile.interpreter;
  check(
    isPlainObject(interpreter) &&
    isStringList(interpreter.candidates) &&
    interpreter.candidates.length > 0 &&
    Array.isArray(interpreter.requires) &&
    interpreter.requires.every((/** @type {any} */ item) =>
      isPlainObject(item) &&
      isValidArgs(item.args, []) &&
      typeof item.message === "string"
    ) &&
    Array.isArray(interpreter.requires_text) &&
    interpreter.requires_text.every((/** @type {any} */ item) =>
      isPlainObject(item) &&
      isStringList(item.files) &&
      item.files.every(isSafeRelative) &&
      typeof item.text === "string" && item.text !== "" &&
      typeof item.message === "string"
    ),
    "Configuracion del interprete invalida."
  );

  const names = new Set();
  check(
    Array.isArray(profile.checks) &&
    profile.checks.every((/** @type {any} */ item) => {
      const valid =
        isPlainObject(item) &&
        typeof item.name === "string" &&
        PROFILE_NAME.test(item.name) &&
        !names.has(item.name) &&
        typeof item.issue === "string" &&
        (
          (item.kind === "per_file" &&
            isStringList(item.extensions) &&
            isValidArgs(item.args, ["file"])) ||
          (item.kind === "once" && isValidArgs(item.args, []))
        ) &&
        (item.match === undefined || (
          Array.isArray(item.match) &&
          item.match.every((/** @type {any} */ rule) =>
            isPlainObject(rule) &&
            typeof rule.stdout === "string" && rule.stdout !== "" &&
            typeof rule.issue === "string")
        ));

      names.add(item?.name);
      return valid;
    }),
    "Chequeos del perfil invalidos."
  );

  const command = profile.test_command;
  check(
    isPlainObject(command) &&
    isValidArgs(command.args, ["report", "test_files"]) &&
    command.args.includes("{test_files}") &&
    ["tap", "junit"].includes(command.format) &&
    (command.format !== "junit" ||
      command.args.some((/** @type {string} */ arg) =>
        arg.includes("{report}"))) &&
    Array.isArray(command.no_tests_exit_codes) &&
    command.no_tests_exit_codes.every(Number.isInteger),
    "Comando de pruebas invalido."
  );

  const env = profile.env;
  check(
    isPlainObject(env) &&
    isPlainObject(env.set) &&
    Object.entries(env.set).every(([name, value]) =>
      ENV_NAME.test(name) &&
      !BASE_ENV_NAMES.includes(name) &&
      typeof value === "string") &&
    isStringList(env.passthrough) &&
    env.passthrough.every((/** @type {string} */ name) =>
      ENV_NAME.test(name) && !BASE_ENV_NAMES.includes(name)),
    "Entorno del perfil invalido."
  );

  check(
    profile.browser === undefined || browserProblems(profile.browser).length === 0,
    `Bloque browser invalido: ${
      profile.browser === undefined ? "" : browserProblems(profile.browser).join(" ")
    }`
  );

  check(
    profile.timeout_ms === undefined ||
    (Number.isInteger(profile.timeout_ms) && profile.timeout_ms > 0),
    "timeout_ms invalido."
  );

  return problems;
}

/**
 * Problemas del bloque "browser" de un perfil (F5).
 *
 * @param {any} browser
 * @returns {string[]}
 */
function browserProblems(browser) {
  const problems = [];
  const check = (/** @type {unknown} */ ok, /** @type {string} */ message) => {
    if (!ok) problems.push(message);
  };

  if (!isPlainObject(browser)) {
    return ["No es un objeto."];
  }

  check(
    Object.keys(browser).every(key => BROWSER_KEYS.includes(key)),
    "Campos desconocidos."
  );
  check(
    isStringList(browser.discovery) && browser.discovery.length > 0,
    "discovery invalido."
  );
  check(
    Array.isArray(browser.requires) &&
    browser.requires.every((/** @type {any} */ item) =>
      isPlainObject(item) &&
      typeof item.message === "string" &&
      (
        (typeof item.file === "string" && isSafeRelative(item.file) &&
          item.args === undefined) ||
        (item.file === undefined && isValidArgs(item.args, []))
      )),
    "requires invalido."
  );
  check(
    isStringList(browser.config_files) &&
    browser.config_files.length > 0 &&
    browser.config_files.every(isSafeRelative),
    "config_files invalido."
  );
  check(isStringList(browser.forbidden), "forbidden invalido.");
  check(isStringList(browser.guidance), "guidance invalido.");

  const command = browser.command;
  check(
    isPlainObject(command) &&
    isValidArgs(command.args, [
      "artifacts", "report", "test_files", "runtime", "workers", "global_timeout_ms"
    ]) &&
    command.args.includes("{test_files}") &&
    command.format === "junit" &&
    isPlainObject(command.env) &&
    Object.entries(command.env).every(([name, value]) =>
      ENV_NAME.test(name) &&
      !BASE_ENV_NAMES.includes(name) &&
      !name.startsWith("SF_") &&
      typeof value === "string" &&
      isValidArgs([value], ["artifacts", "report", "runtime"])) &&
    [...command.args, ...Object.values(command.env)].some(
      (/** @type {string} */ arg) => arg.includes("{report}")
    ),
    "command invalido."
  );

  return problems;
}

/** @returns {string[]} Nombres de los perfiles disponibles. */
export function listProfiles() {
  return fs.readdirSync(PROFILES_DIR)
    .filter(file => file.endsWith(".json"))
    .map(file => file.slice(0, -".json".length))
    .sort();
}

/**
 * Carga y valida un perfil del plugin.
 *
 * @param {string} name
 * @returns {{ profile: any, sha256: string }}
 */
export function loadProfile(name) {
  if (typeof name !== "string" || !PROFILE_NAME.test(name) ||
      !listProfiles().includes(name)) {
    throw new Error(`Perfil desconocido: ${name}.`);
  }

  const raw = fs.readFileSync(path.join(PROFILES_DIR, `${name}.json`));
  const profile = JSON.parse(raw.toString("utf8"));
  const problems = profileProblems(profile, name);

  if (problems.length > 0) {
    throw new Error(`Perfil ${name} invalido: ${problems.join(" ")}`);
  }

  return { profile, sha256: sha256(raw) };
}

/**
 * Problemas de factory.config.json. Lista vacia si es valido.
 *
 * @param {any} config
 * @returns {string[]}
 */
export function configProblems(config) {
  const problems = [];
  const check = (/** @type {unknown} */ ok, /** @type {string} */ message) => {
    if (!ok) problems.push(message);
  };

  if (!isPlainObject(config)) {
    return ["El archivo no contiene un objeto."];
  }

  check(config.schema_version === 1, "schema_version debe ser 1.");

  const unknown = Object.keys(config).filter(key => !CONFIG_KEYS.includes(key));
  check(unknown.length === 0, `Campos desconocidos: ${unknown.join(", ")}.`);

  check(
    config.profile === undefined ||
    (typeof config.profile === "string" && PROFILE_NAME.test(config.profile)),
    "profile invalido."
  );

  check(
    config.interpreter === undefined || (
      typeof config.interpreter === "string" &&
      config.interpreter !== "" &&
      (
        (!config.interpreter.includes("/") &&
          /^[A-Za-z0-9._-]+$/.test(config.interpreter)) ||
        (config.interpreter.includes("/") &&
          isSafeRelative(config.interpreter))
      )
    ),
    "interpreter debe ser una ruta relativa dentro del repositorio o un nombre sin barras."
  );

  const paths = config.paths;
  check(
    paths === undefined || (
      isPlainObject(paths) &&
      Object.keys(paths).every(key =>
        ["allowed", "forbidden", "sensitive"].includes(key)) &&
      ["allowed", "forbidden", "sensitive"].every(key =>
        paths[key] === undefined || isStringList(paths[key])) &&
      (paths.allowed === undefined || paths.allowed.length > 0)
    ),
    "paths invalido."
  );

  check(
    config.env_passthrough === undefined || (
      isStringList(config.env_passthrough) &&
      config.env_passthrough.every((/** @type {string} */ name) =>
        ENV_NAME.test(name) && !BASE_ENV_NAMES.includes(name))
    ),
    "env_passthrough invalido."
  );

  check(
    config.skip_checks === undefined || isStringList(config.skip_checks),
    "skip_checks invalido."
  );

  check(
    config.browser === undefined || (
      isPlainObject(config.browser) &&
      Object.keys(config.browser).every(key => key === "enabled") &&
      typeof config.browser.enabled === "boolean"
    ),
    "browser invalido: solo admite {\"enabled\": true|false}."
  );

  check(
    config.brain === undefined || (
      isPlainObject(config.brain) &&
      Object.keys(config.brain).every(key => key === "dir") &&
      isValidBrainDir(config.brain.dir)
    ),
    "brain invalido: solo admite {\"dir\": \"<ruta relativa>\"}, fuera de .git/ y .factory/."
  );

  return problems;
}

/**
 * @param {string} root
 * @param {string[]} args
 */
function gitOutput(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    shell: false
  });

  return result.status === 0 ? result.stdout : null;
}

/**
 * Lee factory.config.json si existe. Tiene que estar versionado y sin
 * cambios: el override es parte del proyecto, no del entorno local.
 *
 * @param {string} root
 * @returns {{ config: any, sha256: string } | null}
 */
export function readProjectConfig(root) {
  const file = path.join(root, CONFIG_FILE);

  if (!fs.existsSync(file)) {
    return null;
  }

  const stat = fs.lstatSync(file);

  if (!stat.isFile()) {
    throw new Error(`${CONFIG_FILE} debe ser un archivo regular.`);
  }

  if (gitOutput(root, ["ls-files", "--error-unmatch", "--", CONFIG_FILE]) === null) {
    throw new Error(`${CONFIG_FILE} debe estar versionado en Git.`);
  }

  if (gitOutput(root, ["status", "--porcelain", "--", CONFIG_FILE]) !== "") {
    throw new Error(`${CONFIG_FILE} tiene cambios sin commit.`);
  }

  const raw = fs.readFileSync(file);
  let config;

  try {
    config = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error(`${CONFIG_FILE} no es JSON valido.`);
  }

  const problems = configProblems(config);

  if (problems.length > 0) {
    throw new Error(`${CONFIG_FILE} invalido: ${problems.join(" ")}`);
  }

  return { config, sha256: sha256(raw) };
}

/**
 * @param {string} root
 * @returns {string[]} Archivos versionados del proyecto.
 */
function trackedFiles(root) {
  const output = gitOutput(root, ["ls-files", "-z"]);
  return output === null ? [] : output.split("\0").filter(Boolean);
}

/**
 * @param {string} root
 * @param {any} detect
 * @param {() => string[]} tracked
 */
function matchesDetection(root, detect, tracked) {
  const exists = (/** @type {string} */ file) =>
    fs.existsSync(path.join(root, file));

  if (!detect.all.every(exists) || detect.none.some(exists)) {
    return false;
  }

  if (detect.any.length === 0 && detect.any_extension.length === 0) {
    return true;
  }

  return detect.any.some(exists) ||
    (detect.any_extension.length > 0 &&
      tracked().some(file =>
        detect.any_extension.includes(path.extname(file).toLowerCase())));
}

/**
 * Elige el perfil del proyecto: el de factory.config.json o la unica
 * coincidencia de las reglas de deteccion.
 *
 * @param {string} root
 * @returns {{ name: string, config: { config: any, sha256: string } | null, candidates: string[] }}
 */
export function detectProfile(root) {
  const config = readProjectConfig(root);
  const names = listProfiles();

  if (config?.config.profile !== undefined) {
    if (!names.includes(config.config.profile)) {
      throw new Error(
        `${CONFIG_FILE} indica un perfil desconocido: ${config.config.profile}. ` +
        `Perfiles disponibles: ${names.join(", ")}.`
      );
    }

    return { name: config.config.profile, config, candidates: [config.config.profile] };
  }

  /** @type {string[] | null} */
  let tracked = null;
  const listTracked = () => (tracked ??= trackedFiles(root));

  const candidates = names.filter(name =>
    matchesDetection(root, loadProfile(name).profile.detect, listTracked)
  );

  if (candidates.length !== 1) {
    const detail = candidates.length === 0
      ? "No se detecto el stack del proyecto."
      : `El proyecto coincide con varios perfiles: ${candidates.join(", ")}.`;

    throw new Error(
      `${detail} Fijar el perfil con un ${CONFIG_FILE} versionado en la ` +
      `raiz, por ejemplo {"schema_version": 1, "profile": "node"}. ` +
      `Perfiles disponibles: ${names.join(", ")}.`
    );
  }

  return { name: candidates[0], config, candidates };
}

/**
 * @param {string} file
 */
function isExecutableFile(file) {
  try {
    const stat = fs.statSync(file);
    fs.accessSync(file, fs.constants.X_OK);
    return stat.isFile();
  } catch {
    return false;
  }
}

/**
 * Resuelve el interprete: el primer candidato que existe. Devuelve la
 * forma a registrar ("{node}", ruta relativa al repo o ruta absoluta
 * encontrada en PATH), o null.
 *
 * @param {string} root
 * @param {string[]} candidates
 * @returns {string | null}
 */
export function resolveInterpreter(root, candidates) {
  for (const candidate of candidates) {
    if (candidate === NODE_INTERPRETER) {
      return candidate;
    }

    // Ruta absoluta: solo la registrada por init-task tras buscar en PATH.
    if (path.isAbsolute(candidate)) {
      if (isExecutableFile(candidate)) {
        return candidate;
      }
      continue;
    }

    if (candidate.includes("/")) {
      if (isSafeRelative(candidate) && isExecutableFile(path.join(root, candidate))) {
        return candidate;
      }
      continue;
    }

    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      if (dir && path.isAbsolute(dir) && isExecutableFile(path.join(dir, candidate))) {
        return path.join(dir, candidate);
      }
    }
  }

  return null;
}

/**
 * Ruta ejecutable del interprete registrado.
 *
 * @param {string} root
 * @param {string} interpreter
 * @returns {string}
 */
export function interpreterPath(root, interpreter) {
  if (interpreter === NODE_INTERPRETER) {
    return process.execPath;
  }

  return path.isAbsolute(interpreter)
    ? interpreter
    : path.join(root, interpreter);
}

/**
 * Combina el perfil con el override del proyecto. El override puede
 * restringir, nunca relajar: "allowed" reemplaza, "forbidden" y
 * "sensitive" se suman, y las prohibiciones de la factory siempre
 * aplican.
 *
 * @param {any} profile
 * @param {any} config Contenido de factory.config.json, o null.
 * @param {string} interpreter Interprete resuelto.
 * @returns {any}
 */
export function effectiveProfile(profile, config, interpreter, browsersPath = null) {
  const paths = config?.paths ?? {};
  const browserEnabled = config?.browser?.enabled === true;

  if (browserEnabled && !profile.browser) {
    throw new Error(
      `${CONFIG_FILE} habilita el navegador, pero el perfil ${profile.name} no lo soporta.`
    );
  }

  const browser = browserEnabled
    ? { ...profile.browser, browsers_path: browsersPath }
    : null;
  const unknownChecks = (config?.skip_checks ?? []).filter(
    (/** @type {string} */ name) =>
      !profile.checks.some((/** @type {any} */ item) => item.name === name)
  );

  if (unknownChecks.length > 0) {
    throw new Error(
      `${CONFIG_FILE} omite chequeos que el perfil no tiene: ${unknownChecks.join(", ")}.`
    );
  }

  const brain = brainDir(config);

  return {
    name: profile.name,
    description: profile.description,
    brain_dir: brain,
    paths: {
      allowed: paths.allowed ?? profile.paths.allowed,
      forbidden: [
        ...FACTORY_FORBIDDEN,
        // El brain lo escriben la persona y la promocion (F7), nunca CODE.
        `${brain}/**`,
        ...profile.paths.forbidden,
        // La configuracion de la suite de navegador es del proyecto.
        ...(browser?.forbidden ?? []),
        ...(paths.forbidden ?? [])
      ],
      sensitive: [...profile.paths.sensitive, ...(paths.sensitive ?? [])]
    },
    tests: profile.tests,
    interpreter,
    requires: profile.interpreter.requires,
    requires_text: profile.interpreter.requires_text,
    checks: profile.checks,
    skip_checks: config?.skip_checks ?? [],
    test_command: profile.test_command,
    env: {
      set: profile.env.set,
      passthrough: [
        ...new Set([...profile.env.passthrough, ...(config?.env_passthrough ?? [])])
      ]
    },
    timeout_ms: profile.timeout_ms ?? null,
    browser
  };
}

/**
 * Directorio de navegadores de Playwright: PLAYWRIGHT_BROWSERS_PATH o
 * la ubicacion por defecto del sistema. Hace falta registrarlo porque
 * los procesos usan un HOME temporal.
 *
 * @returns {string}
 */
export function defaultBrowsersPath() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    return path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  }

  if (process.platform === "win32") {
    return path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "ms-playwright"
    );
  }

  return path.join(os.homedir(), ".cache", "ms-playwright");
}

/**
 * Comprueba lo que la suite de navegador necesita. Devuelve los
 * problemas encontrados; nunca instala nada.
 *
 * @param {string} root
 * @param {any} effective
 * @param {string} tempDir
 * @returns {string[]}
 */
export function browserEnvironmentProblems(root, effective, tempDir) {
  const browser = effective.browser;

  if (!browser) {
    return [];
  }

  const problems = [];
  const executable = interpreterPath(root, effective.interpreter);
  const env = profileEnv(effective, tempDir);

  for (const requirement of browser.requires) {
    if (requirement.file !== undefined) {
      if (!fs.existsSync(path.join(root, requirement.file))) {
        problems.push(requirement.message);
      }
      continue;
    }

    const result = spawnSync(executable, requirement.args, {
      cwd: root,
      env,
      encoding: "utf8",
      shell: false,
      timeout: 30000,
      killSignal: "SIGKILL"
    });

    if (result.status !== 0 || result.error) {
      problems.push(requirement.message);
    }
  }

  if (!browser.config_files.some((/** @type {string} */ file) =>
    fs.existsSync(path.join(root, file)))) {
    problems.push(
      `Falta la configuracion de la suite de navegador (${browser.config_files.join(", ")}).`
    );
  }

  const browsers = browser.browsers_path;
  const hasChromium =
    typeof browsers === "string" &&
    fs.existsSync(browsers) &&
    fs.statSync(browsers).isDirectory() &&
    fs.readdirSync(browsers).some(name => name.startsWith("chromium"));

  if (!hasChromium) {
    problems.push(
      `No se encontro Chromium de Playwright en ${browsers}. Instalarlo con ` +
      "\"npx playwright install chromium\" o \"playwright install chromium\", " +
      "o indicar la ruta con PLAYWRIGHT_BROWSERS_PATH."
    );
  }

  return problems;
}

/**
 * Entorno minimo de los procesos del perfil. HOME y TMPDIR apuntan a
 * un directorio temporal fuera del repositorio.
 *
 * @param {any} effective
 * @param {string} tempDir
 * @returns {Record<string, string>}
 */
export function profileEnv(effective, tempDir) {
  /** @type {Record<string, string>} */
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: tempDir,
    TMPDIR: tempDir,
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
    CI: "true",
    NO_COLOR: "1",
    ...effective.env.set
  };

  for (const name of effective.env.passthrough) {
    if (process.env[name] !== undefined) {
      env[name] = process.env[name];
    }
  }

  return env;
}

/**
 * Comprueba que el entorno tiene lo que el perfil necesita. Devuelve
 * los problemas encontrados; nunca instala nada.
 *
 * @param {string} root
 * @param {any} effective
 * @param {string} tempDir
 * @returns {string[]}
 */
export function environmentProblems(root, effective, tempDir) {
  const executable = interpreterPath(root, effective.interpreter);

  if (!isExecutableFile(executable)) {
    return [`No se encontro el interprete ${effective.interpreter}.`];
  }

  const problems = [];
  const env = profileEnv(effective, tempDir);

  for (const requirement of effective.requires) {
    const result = spawnSync(executable, requirement.args, {
      cwd: root,
      env,
      encoding: "utf8",
      shell: false,
      timeout: 30000,
      killSignal: "SIGKILL"
    });

    if (result.status !== 0 || result.error) {
      problems.push(requirement.message);
    }
  }

  for (const requirement of effective.requires_text) {
    const found = requirement.files.some((/** @type {string} */ file) => {
      const absolute = path.join(root, file);
      return fs.existsSync(absolute) &&
        fs.lstatSync(absolute).isFile() &&
        fs.readFileSync(absolute, "utf8").includes(requirement.text);
    });

    if (!found) {
      problems.push(requirement.message);
    }
  }

  return problems;
}

/**
 * Detecta el perfil, resuelve el interprete y verifica el entorno.
 * Es lo que hace init-task.mjs antes de crear la tarea.
 *
 * @param {string} root
 * @param {string} tempDir
 * @returns {{ record: any, effective: any }}
 */
export function prepareProfile(root, tempDir) {
  const detected = detectProfile(root);
  const { profile, sha256: profileSha } = loadProfile(detected.name);
  const config = detected.config?.config ?? null;
  const candidates = config?.interpreter
    ? [config.interpreter]
    : profile.interpreter.candidates;
  const interpreter = resolveInterpreter(root, candidates);

  if (interpreter === null) {
    throw new Error(
      `No se encontro el interprete del perfil ${profile.name}. ` +
      `Candidatos: ${candidates.join(", ")}.`
    );
  }

  const browsersPath = config?.browser?.enabled === true
    ? defaultBrowsersPath()
    : null;
  const effective = effectiveProfile(profile, config, interpreter, browsersPath);
  const problems = [
    ...environmentProblems(root, effective, tempDir),
    ...browserEnvironmentProblems(root, effective, tempDir)
  ];

  if (problems.length > 0) {
    throw new Error(
      `El entorno no cumple el perfil ${profile.name}: ${problems.join(" ")}`
    );
  }

  return {
    record: {
      name: profile.name,
      sha256: profileSha,
      interpreter,
      config_sha256: detected.config?.sha256 ?? null,
      browsers_path: browsersPath
    },
    effective
  };
}

/**
 * Perfil efectivo de una tarea, verificando que ni el perfil ni el
 * override cambiaron desde que se creo.
 *
 * @param {string} root
 * @param {any} task Contenido de task.json.
 * @returns {any}
 */
export function loadTaskProfile(root, task) {
  const record = task?.profile;

  if (!isPlainObject(record)) {
    throw new Error(
      "La tarea fue creada antes de los perfiles por stack (F4) y no " +
      "registra un perfil. Crear una tarea nueva."
    );
  }

  const { profile, sha256: profileSha } = loadProfile(record.name);

  if (profileSha !== record.sha256) {
    throw new Error(`El perfil ${record.name} fue modificado durante la tarea.`);
  }

  const config = readProjectConfig(root);

  if ((config?.sha256 ?? null) !== (record.config_sha256 ?? null)) {
    throw new Error(`${CONFIG_FILE} fue modificado durante la tarea.`);
  }

  if (typeof record.interpreter !== "string" ||
      resolveInterpreter(root, [record.interpreter]) !== record.interpreter) {
    throw new Error(`No se encontro el interprete ${record.interpreter}.`);
  }

  return effectiveProfile(
    profile,
    config?.config ?? null,
    record.interpreter,
    record.browsers_path ?? null
  );
}

/**
 * Indica si CODE puede modificar una ruta segun el perfil.
 *
 * @param {any} effective
 * @returns {(file: string) => boolean}
 */
export function allowedPathMatcher(effective) {
  const allowed = globMatcher(effective.paths.allowed);
  const forbidden = globMatcher(effective.paths.forbidden);
  return file => allowed(file) && !forbidden(file);
}

/**
 * Indica si una ruta nueva es un archivo de pruebas permitido.
 *
 * @param {any} effective
 * @returns {(file: string) => boolean}
 */
export function newTestFileMatcher(effective) {
  const tests = globMatcher(effective.tests.new_file_patterns);
  const allowed = allowedPathMatcher(effective);
  return file => tests(file) && allowed(file);
}

/**
 * @param {any} effective
 * @returns {string[]}
 */
function browserSummary(effective) {
  if (!effective.browser) {
    return [
      "## Navegador",
      "",
      "No habilitado: los criterios que requieren un navegador son [manual].",
      ""
    ];
  }

  return [
    "## Navegador (habilitado)",
    "",
    ...effective.browser.guidance.map((/** @type {string} */ line) => `- ${line}`),
    "",
    "Archivos de pruebas end-to-end:",
    "",
    ...effective.browser.discovery.map((/** @type {string} */ item) => `- \`${item}\``),
    "",
    "Al terminar cada prueba que usa la pagina, la factory mide el desborde",
    "horizontal en cada viewport, ejecuta axe-core en los viewports de",
    "auditoria y toma capturas. Las violaciones critical y serious, el",
    "desborde en el viewport minimo y las pruebas fallidas bloquean CODE.",
    "La suite tiene un tiempo limite: al agotarse, informa las pruebas que",
    "pasaron, las que fallaron y las que no llegaron a ejecutarse.",
    ""
  ];
}

/**
 * Resumen del perfil para los agentes (profile-summary.md).
 *
 * @param {any} effective
 * @returns {string}
 */
export function profileSummary(effective) {
  const list = (/** @type {string[]} */ items) =>
    items.length > 0 ? items.map(item => `- \`${item}\``) : ["- (ninguna)"];

  const checks = effective.checks.map((/** @type {any} */ item) =>
    `- ${item.name}${effective.skip_checks.includes(item.name)
      ? " (omitido por factory.config.json)"
      : ""}`
  );

  return [
    `# Perfil del proyecto: ${effective.name}`,
    "",
    effective.description,
    "",
    "## Rutas que CODE puede modificar",
    "",
    ...list(effective.paths.allowed),
    "",
    "## Rutas prohibidas (tienen prioridad)",
    "",
    ...list(effective.paths.forbidden),
    "",
    "## Rutas sensibles (permitidas, elevan el riesgo)",
    "",
    ...list(effective.paths.sensitive),
    "",
    "## Pruebas",
    "",
    ...effective.tests.guidance.map((/** @type {string} */ line) => `- ${line}`),
    "",
    "Archivos de pruebas que se ejecutan:",
    "",
    ...list(effective.tests.discovery),
    "",
    "## Chequeos deterministas",
    "",
    ...(checks.length > 0 ? checks : ["- (ninguno)"]),
    "",
    ...browserSummary(effective),
  ].join("\n");
}
