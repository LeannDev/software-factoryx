---
name: decidir
description: Muestra la decision pendiente de una tarea de riesgo alto y, una vez que la persona decidio, continua el flujo.
argument-hint: "<task_id>"
disable-model-invocation: true
---

# Software Factory - Decision humana

## Tarea

$ARGUMENTS

## Principio

La decision sobre una tarea de riesgo alto es
exclusivamente humana. Claude no decide, no
recomienda una opcion como si fuera la decision
y no ejecuta decide.mjs: el hook del plugin
bloquea ese comando desde la herramienta Bash.

## 1. Mostrar la decision pendiente

1. Verificar que el argumento sea un task_id
   con formato SF-YYYYMMDD-<12 hex>. Si no,
   pedirlo y detener.
2. Leer .factory/tasks/<task_id>/task.json con
   la herramienta Read.
3. Si la tarea no esta en
   RISK_ASSESSOR/awaiting_approval, informar el
   estado actual y detener.
4. Leer y mostrar completo
   .factory/tasks/<task_id>/decision-request.md.
5. Explicar las decisiones disponibles:
   - APROBAR: integrar en main. Solo si el
     documento indica que esta disponible.
   - DEVOLVER: volver a CODE con indicaciones
     escritas por la persona.
   - RECHAZAR: terminar la tarea sin integrar.
6. Indicar a la persona que ejecute el comando
   que elija con el prefijo "!" de Claude Code
   (o en una terminal), con su motivo o sus
   indicaciones:

   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.mjs" <task_id> APROBAR "<motivo>"
   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.mjs" <task_id> DEVOLVER "<indicaciones>"
   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.mjs" <task_id> RECHAZAR "<motivo>"

   Si las indicaciones de DEVOLVER requieren
   modificar archivos existentes que la tarea no
   toco (por ejemplo, una prueba previa que las
   indicaciones vuelven obsoleta), la persona los
   autoriza con --permitir, antes del texto:

   ! node "${CLAUDE_PLUGIN_ROOT}/scripts/decide.mjs" <task_id> DEVOLVER --permitir <ruta> "<indicaciones>"

   Si decision-request.md lista archivos que CODE
   no puede modificar, mostrar ese comando con
   esas rutas.

   Escribir la ruta absoluta del plugin, no la
   variable.

7. Detener y esperar a que la persona ejecute
   el comando.

## 2. Continuar despues de la decision

Cuando la persona indique que ya decidio, leer
task.json y decision.json (solo con Read):

- RISK_ASSESSOR/pending con decision APPROVE:
  ejecutar la Etapa 10 - MAIN del orquestador.
- RISK_ASSESSOR/rejected: ejecutar la seccion
  "Captura para el brain" del orquestador,
  informar el rechazo, el motivo y las entradas
  nuevas de la bandeja. Finalizar.
- CODE/running con fix-plan.json cuyo
  source_stage es RISK_ASSESSOR: continuar con
  las secciones "Correccion" y "Nueva auditoria"
  del orquestador, y despues con REVIEWER,
  RISK_ASSESSOR y MAIN, siguiendo todas sus
  reglas.
- Cualquier otro estado: informar y detener.

Las instrucciones del orquestador estan en:

   ${CLAUDE_PLUGIN_ROOT}/skills/desarrollo/SKILL.md

Leerlas antes de continuar y respetar todas sus
restricciones.

## Restricciones

- No ejecutar decide.mjs.
- No escribir decision.json, risk.json,
  escalation.json, decision-request.md ni
  main.json.
- No interpretar un mensaje ambiguo como una
  decision: la decision existe solo si
  decision.json la registra.
