# B-105 - Nada comprueba que el orquestador persista los informes sin modificarlos

Estado: abierto (detectado al documentar las [bases](../../bases.md), base 2).

## Síntoma

Los agentes devuelven su informe como texto (`plan.md` en ARCHITECT,
`<etapa>-report.json` en CODE, SECURITY, UI/UX y QA) y el orquestador lo
guarda con Write en `.factory/tasks/<task_id>/`. Los controladores validan
el formato y la política, pero no que el contenido sea el que devolvió el
agente.

## Causa

El orquestador es un modelo y transporta el informe. No hay un canal entre
el subagente y el script que no pase por él.

## Impacto

El orquestador podría, por error o por "corregir" el informe, cambiar una
decisión, una severidad o un hallazgo sin que ningún control lo detecte.
Rompe la base 2 (el estado lo escriben los scripts) y, en consecuencia, la
base 1.

## Caso real

Tarea `SF-20261210-d4d1581f-b72` (proyecto de prueba `factory-lab`).
ARCHITECT escribió los criterios como `- [auto] CA7 (E2E): ...` y
`update-task.mjs` los rechazó ("Criterio sin clasificar"). Para no marcar
ARCHITECT como `failed`, el orquestador ejecutó `sed -i` sobre `plan.md`
para mover la etiqueta (`CA7: (E2E) ...`) y volvió a validar. El contenido
no cambió, pero el mismo mecanismo podía cambiar un `[manual]` por `[auto]`
o un `BLOCKED` por `READY` sin que nada lo detectara.

Arreglos aplicados por este caso:

- `lib/plan.mjs` acepta una etiqueta entre paréntesis antes del separador
  (`CA7 (E2E): ...`).
- `architect-retry.mjs`: si el formato del plan se rechaza, el script
  archiva el plan (`plan-rejected-<n>.md`) y el orquestador vuelve a
  invocar a ARCHITECT con los problemas, dentro de `policies/architect.json`
  `format_retries`. Al agotarse, ARCHITECT queda en `failed`.

## Mitigación actual

- La skill exige persistir el informe tal cual y prohíbe modificarlo
  después.
- `hooks/guard-reports.mjs` bloquea Edit sobre los informes, Write sobre un
  informe que ya existe y los comandos Bash que mencionan un informe dentro
  de `.factory/`. No cubre un Write inicial alterado ni un comando Bash que
  se refiera al informe sin nombrarlo.
- Los controladores validan el formato contra la política, y los informes
  incoherentes con el snapshot o con otras etapas se rechazan.
- REVIEWER no tiene el problema: `reviewer.mjs` lee la salida de Codex
  directamente.

## Posible solución

Que un script obtenga el informe directamente del subagente, sin pasar por
el orquestador. Por ejemplo, un hook al terminar el subagente que extraiga
su respuesta final y la escriba en la tarea, o que registre su hash para
que el controlador lo compare con el archivo persistido.
