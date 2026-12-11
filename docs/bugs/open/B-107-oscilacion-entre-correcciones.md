# B-107 - La autocorrección no detecta una oscilación entre correcciones

Estado: abierto.

## Síntoma

En `factory-lab`, la tarea `SF-20261211-b491bd8d-b3f` agregaba un texto de
ayuda debajo del botón de tema. El plan lo exigía visible en la barra
inferior fija del móvil (CA4), pero en pantallas bajas esa barra no tiene
lugar para otra fila. Cada corrección arregló un problema y causó el
siguiente:

| Intento | Etapa | Problema | Firma |
|---|---|---|---|
| 1 | CODE | Un e2e existente: la barra tapa el footer. CODE oculta la ayuda con el menú abierto y poca altura. | `test:e2e_failed:...encabezado-inferior.spec.mjs:...footer` |
| 2 | QA | MEDIUM: la regla nueva no tiene prueba. | `finding:QA:src/styles.css:TEST_COVERAGE` |
| 3 | REVIEWER | Ocultar la ayuda no cumple el plan. CODE la hace visible y aprieta los espacios. | `finding:REVIEWER:src/styles.css:CUMPLIMIENTO_DEL_PLAN` |
| final | CODE | Otro e2e existente: el menú se superpone 8 px con el botón. | `test:e2e_failed:...encabezado-inferior.spec.mjs:...menú` |

Las cuatro firmas son distintas, así que `stop_on_repeated_problem` no se
activó. El flujo siguió hasta agotar `max_retries` y escaló con el único
motivo "Límite de reintentos alcanzado".

## Causa

La firma de un problema (`problemSignature`) identifica el síntoma: etapa,
archivo y categoría, o el nombre de la prueba. No identifica la causa, que
fue la misma en las cuatro vueltas: el plan pedía algo que la interfaz no
admite junto a las pruebas existentes.

CODE no declaró el choque en `plan_conflicts`. Lo informó como una
desviación del plan, que no tiene efecto en la autocorrección ni en el
riesgo.

## Impacto

- Se gastan correcciones que no pueden converger: tres intentos completos,
  con auditorías y Codex.
- La persona recibe una escalación con un motivo genérico, en lugar de "el
  plan choca con una prueba existente".
- La tarea no se puede aprobar (`approvable: false`). La única salida es
  RECHAZAR y relanzar.

## Caso relacionado

En `SF-20261211-03127762-d3f`, REVIEWER informó un mismo problema dos
veces:

- En el intento 0 fue REV-001, LOW, no bloqueante. La corrección no tocó
  ese código.
- En una revisión posterior volvió como REV-201, MEDIUM, diferido porque
  quedaba fuera del delta.

Codex cambia el id y la severidad entre revisiones, así que el problema no
se reconoce como el mismo. No hubo oscilación, pero el riesgo cambió sin
que cambiara el código.

## Posible solución

- **Instrucción a CODE.** Si para cumplir el plan tiene que romper una
  prueba existente, o una auditoría lo devuelve al plan, que lo declare en
  `plan_conflicts` en lugar de una desviación. Revisar si
  `conflictsOutsideScope` (B-106) debe escalar también cuando el archivo de
  la prueba está en el alcance de la tarea.
- **Detección en `remediation.mjs`.** Comparar las correcciones entre sí,
  no solo las firmas. Por ejemplo, escalar si una corrección revierte
  líneas que agregó la anterior (`last-correction.diff`), o si dos
  correcciones seguidas tocan el mismo archivo por problemas de etapas
  distintas.
- **Motivo de la escalación.** Indicar la secuencia de problemas para que
  la persona vea la oscilación sin leer `remediation.json`.

Cualquiera de las dos detecciones tiene que seguir siendo determinista, y
hay que medir sus falsos positivos con las tareas del laboratorio.
