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

## Mitigación actual

- La skill exige persistir el informe tal cual.
- Los controladores validan el formato contra la política, y los informes
  incoherentes con el snapshot o con otras etapas se rechazan.
- REVIEWER no tiene el problema: `reviewer.mjs` lee la salida de Codex
  directamente.

## Posible solución

Que un script obtenga el informe directamente del subagente, sin pasar por
el orquestador. Por ejemplo, un hook al terminar el subagente que extraiga
su respuesta final y la escriba en la tarea, o que registre su hash para
que el controlador lo compare con el archivo persistido.
