# Configurar un proyecto objetivo

La factory trabaja sobre el repositorio Git desde el que se abre Claude
Code. Este documento describe qué necesita ese proyecto.

## Requisitos mínimos

1. Repositorio Git con rama `main` y working tree limpio al crear una
   tarea.
2. `.factory/` ignorado por Git (en `.gitignore` o `.git/info/exclude`).
   Si no, los archivos de estado rompen los snapshots.
3. Un stack que la factory detecte (ver abajo) y sus herramientas de
   prueba instaladas. La factory **nunca instala dependencias**.

## Detección del perfil

`init-task.mjs` elige el perfil con reglas sobre archivos de la raíz:

| Perfil | Se detecta con | Pruebas |
|---|---|---|
| `node` | `package.json` o archivos `.js/.mjs/.cjs` versionados, sin marcadores de Python | `node --test` sobre `tests/**/*.test.{js,mjs,cjs}` |
| `python-pytest` | `pyproject.toml`, `requirements.txt`, `setup.cfg` o `setup.py`, sin `manage.py` | `pytest` (Flask incluido) |
| `python-django` | `manage.py` y un archivo de dependencias | `pytest` con `pytest-django` |

Si no hay ninguna coincidencia (por ejemplo, un repositorio vacío) o hay
más de una, la tarea no se crea y hay que fijar el perfil con
`factory.config.json`.

Requisitos por perfil:

- **Python**: intérprete en `.venv/bin/python`, `venv/bin/python` o
  `python3`, con `pytest` instalado.
- **Django**: además `pytest-django` y `DJANGO_SETTINGS_MODULE` en
  `pytest.ini`, `pyproject.toml`, `setup.cfg` o `tox.ini`.

## factory.config.json

Archivo opcional, **versionado** en la raíz del proyecto. Puede restringir
lo que permite el perfil, nunca relajar los controles.

```json
{
  "schema_version": 1,
  "profile": "python-django",
  "interpreter": ".venv/bin/python",
  "paths": {
    "allowed": ["shop/**", "accounts/**", "templates/**"],
    "forbidden": ["shop/legacy/**"],
    "sensitive": ["payments/**"]
  },
  "env_passthrough": ["DATABASE_URL"],
  "skip_checks": [],
  "browser": { "enabled": false }
}
```

| Campo | Efecto |
|---|---|
| `profile` | Fija el perfil sin detección. |
| `interpreter` | Ruta relativa dentro del repo o nombre en `PATH`. |
| `paths.allowed` | Reemplaza las rutas que CODE puede modificar. |
| `paths.forbidden`, `paths.sensitive` | Se suman a las del perfil. Las sensibles elevan el riesgo. |
| `env_passthrough` | Variables del entorno que reciben las pruebas. |
| `skip_checks` | Chequeos del perfil que no se ejecutan (por ejemplo, `migrations`). Eleva el riesgo. |
| `browser.enabled` | Habilita la suite de navegador. |

CODE nunca puede modificar `.factory/`, `factory.config.json`, entornos
virtuales, `node_modules/` ni archivos de dependencias o lockfiles.

## Suite de navegador (opcional)

Con `"browser": { "enabled": true }`, CODE escribe pruebas end-to-end y la
factory mide cada una con axe-core, desborde horizontal y capturas en 360,
390, 768, 1024 y 1366 px (`viewports` en `policies/ui-ux.json`; alto fijo de
900 px).

### Node

```bash
npm install -D @playwright/test @axe-core/playwright
npx playwright install chromium
```

- `node_modules/` en `.gitignore`.
- `playwright.config.mjs` con `testDir: "tests/e2e"` y, si hace falta
  servir la aplicación, `webServer` y `baseURL`. Ejemplo para un sitio
  estático en `src/`:

  ```js
  export default {
    testDir: "tests/e2e",
    use: { baseURL: "http://127.0.0.1:4173" },
    webServer: {
      command: "python3 -m http.server 4173 --bind 127.0.0.1 --directory src",
      url: "http://127.0.0.1:4173",
      reuseExistingServer: false
    }
  };
  ```

- Las pruebas importan el fixture de la factory:
  `const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);`

### Python

```bash
pip install pytest-playwright axe-playwright-python
playwright install chromium
```

Las pruebas van en `tests/e2e/test_*.py` y usan el fixture `page`; el
plugin de la factory se carga solo. En Django, usar `live_server`.

### Qué bloquea

- Una prueba end-to-end fallida.
- Violaciones de axe `critical` o `serious`.
- Desborde horizontal en 360 o 390 px (`overflow_viewports`).
- Una prueba sin registros del fixture.
- Un cambio de interfaz sin pruebas end-to-end.

## Reglas de diseño móvil

`policies/ui-ux.json` define en `mobile_design` las reglas que ARCHITECT
planifica, CODE aplica y UI/UX audita en el código nuevo o modificado
(no exigen refactorizar estilos existentes, y se respetan los breakpoints
de un framework de estilos si el proyecto usa uno):

| Regla | Severidad | Contenido |
|---|---|---|
| MOB-001 | LOW | Mobile first: estilos base para 360 px y `@media (min-width)` hacia arriba. |
| MOB-002 | LOW | Breakpoints donde el contenido se aprieta, no por dispositivo; en `em`/`rem`. |
| MOB-003 | LOW | Medidas relativas cuando sea posible (`rem`, `%`, `fr`, `vw`, `dvh`, `clamp()`); `px` para bordes y detalles. |
| MOB-004 | HIGH | Ningún alto en `vh` sin su reemplazo en `dvh`/`svh`. |
| MOB-005 | HIGH | Ningún `font-size` solo en `vw` (debe crecer con el zoom, WCAG 1.4.4). |

Un hallazgo de UI/UX que cita una regla (`"rule": "MOB-004"`) toma la
severidad de la política aunque el agente informe otra: las HIGH bloquean
y vuelven a CODE por autocorrección; las LOW quedan informadas sin subir
el riesgo.

Si los navegadores no están en la ubicación por defecto
(`~/.cache/ms-playwright` en Linux), indicar la ruta con
`PLAYWRIGHT_BROWSERS_PATH` antes de crear la tarea.
