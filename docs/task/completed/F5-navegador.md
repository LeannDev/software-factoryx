# Diseño de F5: Perfil de navegador (Playwright y axe-core)

Estado: aprobado con las recomendaciones (D1 a D6) e implementado.

## Diferencias con la propuesta, decididas al implementar

- **Sin cambio de nombre de política**: `policies/ui-ux.json` pasa a
  `schema_version: 2` con los campos de la sección 2 más
  `overflow_viewports: [320]` (D4: el desborde bloquea solo en el viewport
  mínimo). `qa.json` usa `browser.allowed`, `browser.timeout_ms` y
  `browser.max_output_bytes`.
- **Control cruzado por conteo**: los nombres que Playwright y pytest ponen
  en el JUnit no coinciden exactamente con los del fixture, así que el
  controlador compara, por viewport, la cantidad de pruebas exitosas con
  la de pruebas auditadas; los nombres se usan solo para el detalle.
- **Capturas**: UI/UX recibe los viewports de la primera prueba (por
  nombre), no "la primera que toca un archivo de interfaz": no hay forma
  determinista de saber qué archivos ejercita cada prueba.
- **Los fixtures solo auditan pruebas exitosas**: una prueba fallida ya
  bloquea CODE, y su página puede estar en un estado intermedio.
- En Node, el comando agrega `--workers=1` (orden determinista) y
  `--browser=chromium` (D5: solo Chromium).
- **Costo del fixture** (detectado en la primera corrida real, que agotó
  los 180 s con 20 pruebas): solo la primera prueba auditada toma
  capturas, y un estado de página ya auditado (URL, DOM, medios emulados y
  viewport) reutiliza el resultado de axe. Las mismas 20 pruebas pasaron
  a tardar 59 s. `browser.timeout_ms` sube a 300000.
- **Servidor huérfano**: al agotarse el tiempo, matar al runner dejaba vivo
  el `webServer` de Playwright (corre en otra sesión) y ocupaba el puerto
  para la corrida siguiente. La suite corre a través de
  `scripts/lib/run-tree.mjs`, que termina todo el árbol de procesos. Un
  servidor que no arranca o un puerto ocupado es `environment_error`.
- La validación con herramientas reales se hizo con Playwright 1.65 en
  Node y en Python: los fixtures, la detección de `image-alt`, el desborde
  a 320 px y una prueba que no usa el fixture.

## Problema

Todo lo que solo se comprueba en un navegador queda fuera del flujo
automático:

- Los criterios de frontend (se ve, responde, se adapta a pantallas chicas)
  se clasifican `[manual]`. En QA quedan `NOT_VERIFIED`, y RISK_ASSESSOR
  los trata como riesgo alto (F6, D2: "sí hasta F5"). Casi toda tarea con
  interfaz termina pidiendo a una persona.
- UI/UX audita leyendo el código. No puede medir contraste, el orden real
  del foco ni si la página se desborda en 320 px; sus hallazgos de
  accesibilidad son opiniones, no mediciones.
- `policies/qa.json` ya reserva `browser: { enabled: false }`, sin uso.

Objetivo: que los criterios de frontend puedan ser `[auto]`, que la
accesibilidad básica se mida con axe-core de forma determinista y que UI/UX
audite con evidencia (violaciones medidas y capturas), sin perder ninguna
garantía del flujo.

## Principios

- **Lo mide la factory, no el código bajo prueba.** Las pruebas end-to-end
  las escribe CODE, pero el chequeo de axe, las capturas y el control de
  desborde los ejecuta un componente de la factory, igual en todas las
  pruebas. Si las escribiera CODE, una corrección podría debilitarlas para
  que pasen.
- **Una ejecución por intento.** Los navegadores son caros. El suite se
  ejecuta una vez, al finalizar CODE; UI/UX y QA consumen ese resultado.
  Es válido porque todas las etapas verifican que el fingerprint no cambió
  desde CODE.
- **Nada dentro del repo.** Capturas, resultados de axe e informes van a
  `.factory/tasks/<id>/browser/<intento>/`, que está ignorado por Git y no
  altera el fingerprint. Los directorios que Playwright crea por defecto
  (`test-results/`, `playwright-report/`) se redirigen.
- **La factory nunca instala.** El proyecto trae Playwright, la integración
  de axe y los navegadores; la factory lo verifica y, si falta algo, la
  tarea no arranca.
- **Opt-in por proyecto.** El navegador se habilita en
  `factory.config.json`, porque depende de dependencias que solo el
  proyecto puede traer.

## 1. Flujo

```
CODE ──► finalize-code ──► pruebas unitarias ──► suite de navegador ──► code.json
                                                    │
                                                    ├─ e2e (JUnit)
                                                    ├─ axe por prueba y viewport ──► bloquea si serious/critical
                                                    ├─ desborde horizontal a 320 px
                                                    └─ capturas
                                                         │
          SECURITY ──► UI/UX (violaciones restantes + hasta 3 capturas)
                              ──► QA (resultados e2e para criterios [auto])
```

Si falla algo del navegador, CODE queda bloqueado y entra a la
autocorrección como cualquier fallo de pruebas, antes de gastar en las
auditorías.

## 2. Configuración

### En el perfil (`policies/profiles/*.json`)

Bloque opcional `browser`, con el mismo formato que `test_command`:

```json
"browser": {
  "discovery": ["tests/e2e/**/*.spec.mjs"],
  "requires": [
    { "file": "node_modules/@playwright/test/package.json",
      "message": "Falta @playwright/test (npm i -D @playwright/test)." },
    { "file": "node_modules/@axe-core/playwright/package.json",
      "message": "Falta @axe-core/playwright (npm i -D @axe-core/playwright)." }
  ],
  "config_files": ["playwright.config.js", "playwright.config.mjs", "playwright.config.ts"],
  "command": {
    "args": ["node_modules/@playwright/test/cli.js", "test",
             "--reporter=junit", "--retries=0", "--output={artifacts}/results",
             "{test_files}"],
    "env": { "PLAYWRIGHT_JUNIT_OUTPUT_NAME": "{report}" },
    "format": "junit"
  },
  "guidance": ["..."]
}
```

- **Node**: `@playwright/test` y `@axe-core/playwright`. El proyecto aporta
  `playwright.config.*` con `baseURL` y, si hace falta, `webServer`. Las
  pruebas se llaman `tests/e2e/**/*.spec.mjs`, que `node --test` no
  recolecta (busca `*.test.*`).
- **Python y Django**: `pytest-playwright` y `axe-playwright-python`. En
  Django, `live_server` de `pytest-django` y
  `DJANGO_ALLOW_ASYNC_UNSAFE=true` en el entorno del comando. Las pruebas
  van en `tests/e2e/test_*.py`; el descubrimiento unitario agrega
  `tests.discovery_exclude: ["tests/e2e/**"]` para no ejecutarlas dos veces.
- `playwright.config.*`, `pytest.ini` y `conftest.py` de la raíz pasan a
  rutas prohibidas para CODE cuando el navegador está habilitado: el
  servidor y la configuración de la suite son del proyecto.

### En el proyecto (`factory.config.json`)

```json
{ "schema_version": 1, "browser": { "enabled": true } }
```

Sin esta línea el perfil se comporta como en F4 aunque tenga bloque
`browser` (ver D1).

### En las políticas

- `policies/qa.json`: `browser.enabled` deja de ser `false` fijo. Pasa a
  `browser: { "allowed": true, "timeout_ms": 180000, "max_output_bytes": ... }`:
  es el interruptor global de la factory y el presupuesto de tiempo.
- `policies/ui-ux.json`: `axe_blocking_impacts: ["critical", "serious"]`,
  `viewports: [320, 768, 1280]`, `max_screenshots: 3`,
  `require_e2e_for_interface_changes: true`.

## 3. La medición: fixture de la factory

El componente que mide vive en el plugin (`runtime/`) y se carga en cada
prueba end-to-end:

- **Node** (`runtime/playwright-fixture.mjs`): exporta `test` y `expect`
  extendidos de `@playwright/test`, que resuelve desde el `node_modules`
  del proyecto con `createRequire`. Las pruebas lo importan con
  `const { test, expect } = await import(process.env.SF_BROWSER_FIXTURE);`.
  No hay otra forma en Playwright de agregar un fixture sin tocar el
  archivo de prueba.
- **Python** (`runtime/sf_browser.py`): plugin de pytest que se carga con
  `-p sf_browser` y `PYTHONPATH` apuntando a `runtime/`. Envuelve el
  fixture `page` de pytest-playwright, así que se aplica solo, sin
  cooperación de las pruebas.

Al terminar cada prueba que usó `page`, el fixture:

1. Desactiva animaciones (`reducedMotion: "reduce"`, capturas con
   `animations: "disabled"`).
2. Para cada viewport de la política (320, 768, 1280): ajusta el tamaño,
   espera a que la red quede inactiva, mide `scrollWidth > clientWidth`
   (desborde horizontal), ejecuta axe sobre la página y toma una captura.
3. Escribe un registro JSON por prueba y viewport en
   `$SF_BROWSER_ARTIFACTS/axe/` con el nombre de la prueba, la URL, las
   violaciones de axe (regla, impacto, selectores, resumen) y el desborde.

Así el chequeo es el mismo en todas las pruebas y CODE no puede filtrarlo.

### Controles cruzados del controlador

- Cada prueba e2e que pasó en el JUnit tiene que tener sus registros de
  axe para todos los viewports. Una prueba sin registros (por ejemplo,
  porque importó `@playwright/test` directamente en lugar del fixture) es
  `unaudited_e2e_test`.
- Si cambiaron archivos de interfaz (la misma detección que UI/UX) y no
  hay pruebas e2e, es `missing_e2e_tests`.
- Los registros son un artefacto que leen el controlador y los agentes;
  no se confía en lo que la prueba informe por stdout.

Límite honesto: una prueba ejecuta código arbitrario y podría escribir
registros falsos en el directorio de artefactos. Lo mismo vale hoy para
cualquier prueba unitaria que manipule el runner. La defensa es la misma:
el modelo que escribe las pruebas no es adversario, y SECURITY y REVIEWER
leen las pruebas. El controlador además rechaza pruebas que mencionen
`SF_BROWSER_ARTIFACTS`.

## 4. Ejecución (`lib/browser-runner.mjs`)

Se llama desde `finalize-code.mjs`, después de las pruebas unitarias y
solo si pasaron:

1. Verificar el entorno: archivos `requires`, un `config_files` presente,
   y el directorio de navegadores de Playwright.
2. Ejecutar `browser.command` con el intérprete del perfil, sin shell, con
   `{artifacts}` = `.factory/tasks/<id>/browser/<intento>/`, `{report}`
   dentro de ese directorio y el entorno mínimo más `SF_BROWSER_FIXTURE`,
   `SF_BROWSER_ARTIFACTS`, `SF_BROWSER_VIEWPORTS` y
   `PLAYWRIGHT_BROWSERS_PATH`.
3. Interpretar el JUnit con `lib/junit.mjs` y leer los registros de axe.
4. Devolver `browser` dentro de `code.json.tests`, con contadores,
   violaciones agrupadas por regla y las rutas de las capturas.

`PLAYWRIGHT_BROWSERS_PATH` es necesario porque el runner usa un `HOME`
temporal: sin él, Playwright no encuentra los navegadores instalados en
`~/.cache/ms-playwright`. `init-task.mjs` resuelve la ruta (variable de
entorno o la ubicación por defecto del sistema), verifica que contenga un
navegador y la registra en `task.profile.browsers_path`.

Tipos de issue nuevos:

| Tipo | Origen | Autocorrección |
|---|---|---|
| `e2e_failed` | una prueba e2e falla | reintentable |
| `a11y_violation` | axe informa una violación con impacto bloqueante | reintentable |
| `responsive_overflow` | desborde horizontal en algún viewport | reintentable |
| `missing_e2e_tests` | cambió la interfaz y no hay pruebas e2e | reintentable |
| `unaudited_e2e_test` | una prueba e2e sin registros del fixture | reintentable |

Un navegador ausente o una dependencia faltante es `environment_error`
(técnico, `STOP`), como en F4. La firma de `a11y_violation` para detectar
problemas repetidos es regla de axe más prueba; la de
`responsive_overflow`, prueba más viewport.

## 5. Consumo en UI/UX y QA

**UI/UX** (`ui-ux.mjs start`):

- Lee `code.json.tests.browser` y escribe en `ui-ux-snapshot.json` las
  violaciones no bloqueantes (`moderate`, `minor`) y hasta
  `max_screenshots` capturas: una por viewport de la primera prueba que
  toca un archivo de interfaz.
- `agents/ui-ux.md`: las violaciones medidas por axe son hechos, no
  hipótesis; revisar las capturas con Read (puede leer imágenes);
  convertir en hallazgos solo lo que se ve o se mide. Un hallazgo puede
  citar una regla de axe como evidencia.
- La decisión de requerir UI/UX no cambia.

**QA**:

- `qa-execution.json` incluye los resultados e2e del intento.
- `agents/qa.md`: un criterio `[auto]` de frontend se da por `MET` solo si
  una prueba e2e lo verifica y pasó.
- `agents/architect.md`: con el navegador habilitado (lo indica
  `profile-summary.md`), los criterios de interacción, navegación,
  responsive y accesibilidad básica son `[auto]`. `[manual]` queda para el
  juicio estético.

**RISK_ASSESSOR**: sin cambios de lógica. Con menos criterios `[manual]`,
el factor `pending_manual_verification` deja de disparar en la mayoría de
las tareas con interfaz (ver D6).

## 6. Cambios por archivo

- `runtime/playwright-fixture.mjs`, `runtime/sf_browser.py`: nuevos.
- `scripts/lib/browser-runner.mjs`: nuevo.
- `scripts/lib/profile.mjs`: bloque `browser` del perfil, `browser` y
  `discovery_exclude` en la validación, `browser.enabled` en el override,
  `browsers_path` en el registro, rutas prohibidas extra.
- `scripts/lib/qa-runner.mjs`: `discovery_exclude`; nuevos `ISSUE_KINDS`.
- `scripts/finalize-code.mjs`: llamar al runner de navegador.
- `scripts/ui-ux.mjs`: violaciones y capturas en el snapshot.
- `scripts/qa.mjs`: resultados e2e en `qa-execution.json`.
- `scripts/lib/remediation.mjs`: firmas de los issues nuevos.
- `policies/profiles/*.json`, `policies/qa.json`, `policies/ui-ux.json`,
  `policies/remediation.json`.
- Agentes `architect`, `code`, `ui-ux`, `qa`; skill; `CLAUDE.md`;
  `docs/roadmap/plan-mejoras.md`.

## 7. Tests

- Un `node_modules/@playwright/test/cli.js` falso dentro del repo de
  prueba (ignorado por Git), que escribe un JUnit y registros de axe según
  la configuración de la prueba, como el intérprete falso de F4.
- Cubren: suite que pasa, prueba e2e fallida, violación `serious` que
  bloquea y `moderate` que llega a UI/UX, desborde a 320, prueba sin
  registros, interfaz modificada sin e2e, navegador ausente
  (`environment_error` y `STOP`), opt-in desactivado, capturas acotadas por
  la política, ningún archivo nuevo en el repo después de la suite,
  autocorrección de cada issue y detección de repetición.
- El fixture real se prueba con Playwright real solo si la máquina lo tiene
  (hoy no lo tiene, ni para Node ni para Python); se saltea si no.

## 8. Orden de implementación

1. Validación del bloque `browser` y el opt-in en `profile.mjs`;
   `discovery_exclude`. Sin cambio de comportamiento con el opt-in
   apagado.
2. `browser-runner.mjs` con el CLI falso, y su integración en
   `finalize-code.mjs`.
3. Fixture de Node y prueba con Playwright real (saltable).
4. Consumo en UI/UX y QA; autocorrección.
5. Fixture de Python y perfiles `python-*`.
6. Agentes, skill y documentación. Corrida real sobre un proyecto con
   interfaz.

## Decisiones pendientes

- **D1. Activación.** Propuesta: opt-in explícito con
  `"browser": { "enabled": true }` en `factory.config.json`. La
  alternativa, activarlo solo si `@playwright/test` está instalado, es más
  cómoda pero implícita: un proyecto que trae Playwright para otra cosa
  pasaría a exigir pruebas e2e en cada cambio de interfaz.
- **D2. Dónde se ejecuta.** Propuesta: en `finalize-code.mjs`, una vez por
  intento, con los artefactos reutilizados por UI/UX y QA. Da la
  respuesta más temprana y la más barata. La alternativa, ejecutarlo en
  UI/UX, deja pasar a SECURITY código que todavía no se probó en un
  navegador.
- **D3. Quién mide.** Propuesta: el fixture de la factory, con los
  controles cruzados de la sección 3. En Node exige que las pruebas
  importen el fixture con `process.env.SF_BROWSER_FIXTURE`; la alternativa
  sin ese requisito es que CODE escriba sus propias llamadas a axe, que una
  corrección puede debilitar.
- **D4. Qué bloquea.** Propuesta: violaciones de axe `critical` y
  `serious` en cualquier viewport, desborde horizontal a 320 px, y toda
  prueba e2e fallida. `moderate` y `minor` llegan a UI/UX como evidencia.
- **D5. Dependencias del proyecto** (decisión pendiente 4 del plan).
  Confirmar que los proyectos objetivo pueden traer como dependencias de
  desarrollo `@playwright/test` y `@axe-core/playwright` (Node) o
  `pytest-playwright` y `axe-playwright-python` (Python), con los
  navegadores instalados (`npx playwright install chromium` o
  `playwright install chromium`). Propuesta: solo Chromium; Firefox y
  WebKit triplican el tiempo sin cambiar lo que mide axe.
- **D6. Verificaciones manuales pendientes en RISK_ASSESSOR.** F6 las
  dejó como riesgo alto "hasta F5". Propuesta: mantenerlas así. Con el
  navegador habilitado, las que queden `[manual]` son juicio estético que
  nadie comprobó, y siguen mereciendo a una persona; lo que cambia es que
  van a ser muchas menos. La alternativa es bajarlas a riesgo bajo cuando
  el proyecto tiene el navegador habilitado.
