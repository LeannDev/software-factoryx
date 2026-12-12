---
name: brain
description: Muestra la bandeja del brain (lo que la factory aprendio de las tareas) para que la persona promueva entradas a docs/brain/ o las descarte.
argument-hint: "[--todas]"
disable-model-invocation: true
---

# Software Factory - Bandeja del brain

## Argumentos

$ARGUMENTS

## Principio

La factory captura en una bandeja lo que aprende
de cada tarea (devoluciones y rechazos de la
persona, conflictos del plan, problemas que se
repitieron, hallazgos diferidos, verificaciones
manuales). Nada llega a docs/brain/ sin que una
persona lo promueva. Claude no promueve ni
descarta, y no ejecuta brain-promote.mjs: el hook
del plugin lo bloquea desde la herramienta Bash.

## 1. Mostrar la bandeja

Ejecutar (con --todas solo si el argumento lo
pide):

   node "${CLAUDE_PLUGIN_ROOT}/scripts/brain-inbox.mjs" [--todas]

Si falla, informar el error y detener.

Si no hay entradas, informarlo y detener.

Para cada entrada mostrar: id, tarea y objetivo,
fuente, quien escribio el texto (persona, agente
o factory), audiencia sugerida, evidencia y el
texto completo, tal cual. Informar los totales
(counts) y, si omitted es mayor que 0, que hubo
entradas que no entraron en la bandeja por el
limite de la politica.

Se puede sugerir un destino por entrada (por
ejemplo feedback/<tema>.md, convenciones.md o
errores-recurrentes.md, relativo a brain_dir),
como sugerencia, no como decision.

## 2. Indicar como decidir

Indicar a la persona que ejecute, por cada
entrada, el comando que elija con el prefijo "!"
de Claude Code (o en una terminal), escribiendo
la ruta absoluta del plugin, no la variable:

   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/brain-promote.mjs" "<id>" <destino.md>
   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/brain-promote.mjs" "<id>" --descartar

- El destino es relativo al directorio del brain
  (brain_dir). Si no existe, se crea con front
  matter origen: factory y la audiencia
  sugerida; si existe, la entrada se agrega al
  final.
- La promocion se hace en main y no hace commit:
  la persona revisa el diff de docs/brain/ y lo
  versiona. Hasta entonces, init-task.mjs no
  arranca tareas (working tree sucio).

Detener y esperar.

## 3. Despues de decidir

Cuando la persona indique que ya decidio, volver
a ejecutar brain-inbox.mjs y mostrar lo que
queda pendiente. Si promovio entradas, recordar
revisar y versionar docs/brain/.

## Restricciones

- No ejecutar brain-promote.mjs.
- No escribir ni editar archivos de
  .factory/brain/.
- No escribir en docs/brain/ por cuenta propia
  para promover una entrada.
- No interpretar un mensaje ambiguo como una
  decision: la decision existe solo si la bandeja
  la registra.
