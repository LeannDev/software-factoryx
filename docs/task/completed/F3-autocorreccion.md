# Diseño de F3: autocorrección generalizada

Estado: aprobado e implementado.

## Problema

Hoy solo SECURITY puede devolver trabajo a CODE. Cualquier otro defecto
corregible detiene el flujo:

- CODE escribe pruebas sin poder ejecutarlas. Los errores del propio test
  aparecen recién en QA, después de pagar SECURITY y UI/UX, y QA no tiene
  autocorrección (caso real: 5 de 165 pruebas fallaban por un objeto creado
  en un `vm.Context`).
- UI/UX y QA bloquean por defectos corregibles (contraste del foco, criterio
  no cumplido) sin camino de vuelta.

## Decisiones tomadas

- Presupuesto de **3 reintentos compartidos** por tarea, sin importar qué
  etapa los origine.
- **REVIEWER queda fuera**: `REVIEWER:blocked` sigue siendo terminal, para
  preservar la independencia de la revisión.
- Después de cada corrección se repite **todo** desde SECURITY. Nunca se
  reaudita parcialmente.

## 1. Pruebas en CODE

`finalize-code.mjs` ejecuta el runner determinista de QA (`runQA`, misma
política `policies/qa.json`) cuando la validación de archivos pasa.

- El resultado se guarda en `code.json` como `tests`, con el mismo formato
  que `qa-execution.json`.
- Si el runner falla, CODE termina en `CODE/blocked` aunque el informe del
  agente diga `IMPLEMENTED`.
- Si las pruebas modifican el working tree (el fingerprint cambia durante la
  ejecución), CODE termina bloqueado por integridad.
- El agente CODE sigue sin Bash y sigue declarando `tests_executed: false`:
  ejecuta el controlador, no el agente.
- QA vuelve a ejecutar las pruebas igual, como verificación independiente.

## 2. Clasificación de fallos del runner

`lib/qa-runner.mjs` agrega `issues`, una lista estructurada además de las
`violations` en texto (que se conservan por compatibilidad):

| `kind` | Origen | Reintentable |
|---|---|---|
| `syntax_error` | `node --check` falla | Sí |
| `test_failed` | `fail > 0` | Sí |
| `test_cancelled` | `cancelled > 0` | Sí |
| `test_skipped` / `test_todo` | `skipped` / `todo > 0` | Sí |
| `insufficient_tests` | `pass < minimum_passed_tests` | Sí |
| `missing_tests` | No hay archivos `*.test.*` | Sí, ver 5.3 |
| `timeout` | Tiempo global agotado | No |
| `unparseable_output` | No se pudo leer el resumen TAP | No |

Cada issue de prueba lleva un `detail` con un extracto de la salida, para
dárselo a CODE.

## 3. Máquina de estados

Transiciones nuevas en `update-task.mjs`, todas autorizadas solo por
`remediation.mjs`:

```
CODE:blocked     → CODE:running
SECURITY:blocked → CODE:running   (ya existe)
UI_UX:blocked    → CODE:running
QA:blocked       → CODE:running
```

`REVIEWER:blocked` no tiene salida.

La verificación de `CODE:running` desde un estado `*:blocked` se generaliza.
Hoy está escrita solo para SECURITY. Pasa a exigir:

- `remediation.json` en estado `authorized`, con `retries_used` entre 1 y el
  `max_retries` de la política (hoy el límite `2` está escrito en el código).
- `fix-plan.json` con `source_stage` igual a la etapa bloqueada actual, con el
  mismo intento y el mismo fingerprint.
- El informe normalizado de esa etapa archivado en `attempts/<nnn>/`, con
  decisión `BLOCK` (u `outcome: blocked` en CODE) e integridad válida.

## 4. Controlador `remediation.mjs`

Se reorganiza con un adaptador por etapa de origen. El controlador común:

1. Lee `task.json` y exige `<ETAPA>:blocked` con `ETAPA` en CODE, SECURITY,
   UI_UX o QA.
2. Verifica política, historial, presupuesto, rama, HEAD y main (como hoy).
3. Pide al adaptador los **motivos de detención** y los **ítems
   corregibles**.
4. Si hay motivos de detención o no hay ítems: `STOP`.
5. Si no: archiva, escribe `fix-plan.json` y `remediation.json`, y pasa a
   `CODE:running`. Devuelve `RETRY`.

### Adaptadores

| Origen | Corregible | Detiene el flujo |
|---|---|---|
| CODE | Issues reintentables del runner | Violaciones de política de archivos, informe `BLOCKED`/`FAILED`, `blockers`, integridad, issues no reintentables |
| SECURITY | Hallazgos `HIGH`/`MEDIUM` (como hoy) | `CRITICAL` (revisión humana), auditoría incompleta, archivos sin revisar, integridad |
| UI_UX | Hallazgos bloqueantes (`CRITICAL`/`HIGH`) | Auditoría incompleta, archivos sin revisar, integridad |
| QA, bloqueo del runner | Issues reintentables del runner | Integridad, issues no reintentables |
| QA, bloqueo del agente | Criterios `NOT_MET` y hallazgos bloqueantes | Criterios `NOT_VERIFIED` (hasta F2), evaluación incompleta, archivos sin revisar, integridad |

En todos los casos, un hallazgo sobre un archivo que no está entre los
modificados detiene el flujo (como hoy).

### Archivado

`attempts/<intento anterior>/` guarda todos los informes de la etapa de origen
y de las anteriores: `code-report.json`, `code-validation.json`,
`code.json`, y si existen `security-*`, `ui-ux-*` y `qa-*`, además de
`task.json`, `build.json`, `remediation.json` y el `fix-plan.json` previo.
Después se retiran del directorio activo, para que la nueva vuelta los
regenere (todos se escriben en modo exclusivo).

### `fix-plan.json` (schema_version 2)

```json
{
  "schema_version": 2,
  "task_id": "SF-...",
  "attempt": 2,
  "source_stage": "QA",
  "previous_fingerprint": "...",
  "original_plan": "plan.md",
  "allowed_files": ["src/main.js", "tests/main.test.mjs"],
  "allow_new_test_files": true,
  "findings": [],
  "unmet_criteria": [],
  "test_failures": [
    { "kind": "test_failed", "detail": "not ok 3 - envio valido ..." }
  ],
  "constraints": ["..."]
}
```

Los extractos de salida se recortan a `max_feedback_bytes` para acotar los
tokens que recibe CODE.

### `remediation.json` (schema_version 2)

Igual que hoy, más `source_stage` en cada entrada de `history`. Las tareas
creadas antes de F3 (schema 1) no pueden usar la autocorrección nueva: el
controlador devuelve `STOP` con un motivo explícito.

## 5. Política `policies/remediation.json` (schema_version 2)

```json
{
  "schema_version": 2,
  "enabled": true,
  "max_retries": 3,
  "max_feedback_bytes": 20000,
  "require_complete_audit": true,
  "require_integrity": true,
  "require_full_reaudit": true,
  "allow_scope_expansion": false,
  "allow_new_test_files": true,
  "stages": {
    "CODE": {
      "retryable_issues": ["syntax_error", "test_failed", "test_cancelled",
        "test_skipped", "test_todo", "insufficient_tests", "missing_tests"]
    },
    "SECURITY": {
      "retryable_severities": ["HIGH", "MEDIUM"],
      "human_review_severities": ["CRITICAL"]
    },
    "UI_UX": {
      "retryable_severities": ["CRITICAL", "HIGH"],
      "human_review_severities": []
    },
    "QA": {
      "retryable_issues": ["syntax_error", "test_failed", "test_cancelled",
        "test_skipped", "test_todo", "insufficient_tests", "missing_tests"],
      "retryable_severities": ["CRITICAL", "HIGH", "MEDIUM"],
      "human_review_severities": [],
      "retryable_criteria": ["NOT_MET"]
    }
  }
}
```

### 5.3 Archivos de prueba nuevos durante una corrección

Hoy una corrección solo puede tocar los archivos ya modificados
(`allow_scope_expansion: false`). Con `allow_new_test_files: true`, CODE puede
además **crear** archivos de prueba nuevos (`tests/**/*.test.{js,mjs,cjs}`),
pero no otros archivos. Así puede resolver `missing_tests` o agregar pruebas
de regresión, sin ampliar el alcance del código de producción.
`validate-code.mjs` aplica la regla.

## 6. Cambios en agentes y skill

- `agents/code.md`, modo de corrección: el `fix-plan` puede venir de CODE,
  SECURITY, UI/UX o QA, con hallazgos, criterios no cumplidos o fallos de
  pruebas. Se agregan instrucciones para cada tipo, y la regla de que las
  pruebas no se debilitan ni se borran para que pasen.
- `skills/desarrollo/SKILL.md`:
  - CODE: si `finalize-code.mjs` devuelve `blocked`, ir a Autocorrección
    (hoy detiene el flujo).
  - UI/UX y QA: si devuelven `BLOCK`, ir a Autocorrección (hoy detienen el
    flujo).
  - Autocorrección se generaliza: después de corregir, siempre se repite
    SECURITY → UI/UX → QA.
  - El "Resultado final" informa la etapa de origen de cada reintento.

## 7. Pruebas

- Runner: cada `kind` de issue se clasifica bien.
- CODE: una prueba fallida deja `CODE/blocked` con `code.json.tests`. Una
  corrección exitosa pasa a `CODE/pending` y sigue el flujo normal.
- Ciclos completos con aprobación final: CODE → CODE, SECURITY → CODE,
  UI/UX → CODE y QA → CODE (bloqueo del agente y bloqueo del runner).
- Presupuesto compartido: tres reintentos de etapas distintas y el cuarto
  devuelve `STOP`.
- Casos no reintentables por etapa: `CRITICAL` de seguridad, `NOT_VERIFIED`,
  integridad, `timeout`, informe `BLOCKED` de CODE.
- `update-task.mjs` rechaza `CODE:running` desde un bloqueo sin la
  autorización del controlador.
- Archivos de prueba nuevos permitidos en corrección; otros archivos nuevos,
  rechazados.
- REVIEWER bloqueado no puede pasar a CODE.

Para simular un fallo de QA cuando CODE ya pasó, las pruebas usan un archivo
marcador fuera del repositorio que el test crea entre ambas etapas.

## 8. Orden de implementación

1. Clasificación de issues en `qa-runner.mjs`.
2. Pruebas en `finalize-code.mjs`.
3. Política v2 y `remediation.mjs` con adaptadores.
4. Transiciones y verificaciones en `update-task.mjs`.
5. Archivos de prueba nuevos en `validate-code.mjs`.
6. `agents/code.md` y la skill.
7. Tests de cada paso, con la suite completa en verde al final.

## Fuera de alcance

- REVIEWER dentro de la autocorrección.
- Criterios `[auto]`/`[manual]` (F2): hasta entonces, `NOT_VERIFIED` detiene
  el flujo. Ya implementado: ver F2 en `docs/roadmap/plan-mejoras.md`.
- Migrar tareas en curso creadas antes de F3.
