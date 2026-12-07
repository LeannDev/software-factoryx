# Desarrollo del plugin

## Tests

No hay `package.json`, build ni linter: los scripts son ESM puros que usan
solo módulos `node:`.

```bash
# Suite completa (crea repos git temporales y ejecuta los scripts reales)
node --test "tests/**/*.test.mjs"

# Más rápido
node --test --test-concurrency=8 "tests/**/*.test.mjs"

# Un archivo o un test puntual
node --test tests/browser.test.mjs
node --test --test-name-pattern="remediation" "tests/**/*.test.mjs"

# Sintaxis de un script
node --check scripts/<script>.mjs
```

`node --test tests/` no funciona en Node 24: usar el glob entre comillas.

Los tests recorren el flujo real con informes JSON de ejemplo en lugar de
agentes, y con ejecutables falsos:

| Falso | Helper | Reemplaza a |
|---|---|---|
| `codex` en `PATH` | `createFakeCodex` | REVIEWER |
| `<repo>/.venv/bin/python` | `useFakePython` | pytest, pytest-django, makemigrations |
| `<repo>/node_modules/@playwright/test/cli.js` | `useBrowserRepo` | Playwright y el fixture |

### Tests con herramientas reales

Se saltean salvo que se indique dónde están las herramientas:

```bash
# Playwright y axe para Node
mkdir -p /tmp/pw && cd /tmp/pw && npm init -y
npm install @playwright/test @axe-core/playwright
PLAYWRIGHT_BROWSERS_PATH=/tmp/pw/browsers npx playwright install chromium

# pytest-playwright para Python (opcional)
python3 -m venv /tmp/pyenv
/tmp/pyenv/bin/pip install pytest pytest-playwright axe-playwright-python

SF_TEST_PLAYWRIGHT_DIR=/tmp/pw SF_TEST_PYTHON_VENV=/tmp/pyenv \
  node --test tests/browser-real.test.mjs
```

## Cambios en el plugin

- Todo cambio en un controlador, una política o un contrato de informe va
  acompañado de su test.
- Las instrucciones de la skill y de los agentes son contratos estrictos:
  si cambia un nombre de archivo o un campo en un script, actualizar
  también `skills/desarrollo/SKILL.md` y el agente afectado.
- Una fase que cambia la máquina de estados o un contrato necesita un
  diseño aprobado antes de implementar (ver [task/](../task/README.md)).

### Agregar una etapa

Tocar en conjunto: `transitions` y los checks de `update-task.mjs`, un
script controlador, su política, el agente (si lo hay) y la sección de la
skill.

### Agregar un perfil de stack

Crear `policies/profiles/<nombre>.json` con el mismo formato que los
existentes (`detect`, `paths`, `tests`, `interpreter`, `checks`,
`test_command`, `env` y, opcionalmente, `browser`). Si el formato de
resultados es TAP o JUnit, no hace falta tocar scripts. Agregar los tests
de detección y de ejecución.
