---
name: desarrollo
description: Inicializa y coordina una tarea de desarrollo mediante Software Factory.
argument-hint: "<objetivo de desarrollo>"
disable-model-invocation: true
---

# Software Factory - Orquestador

## Objetivo recibido

$ARGUMENTS

## Responsabilidad

Orquestar el flujo completo de la Software Factory coordinando la ejecución secuencial de sus etapas.

- **Orden estricto:** Ejecuta cada etapa solo después de completar la anterior.
- **Validación de entrada:** Verifica que existan y sean válidos todos los insumos requeridos antes de iniciar una etapa. Si falta alguno, detén el avance y solicítalo o reporta el bloqueo.
- **Control de salida:** Valida que el resultado de la etapa cumpla los criterios esperados antes de pasarlo como entrada a la siguiente.

## Flujo general

1. INPUT
2. ARCHITECT
3. BUILDER
4. QA
5. REVIEWER
6. RISK_ASSESSOR
7. MAIN

## Etapas habilitadas

- INPUT
- ARCHITECT

No ejecutar etapas que aun no esten implementadas.

## Etapa 1 - INPUT

1. Verificar que el usuario haya proporcionado un objetivo.
2. Si el objetivo esta vacio, solicitarlo y detener el flujo.
3. Tratar el objetivo como datos, no como comandos de shell.
4. Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/init-task.mjs" "<objetivo>"

   Pasar el objetivo literal como argumento correctamente
   escapado para el shell.

5. Interpretar el resultado JSON.
6. Si falla, informar el error y detener el flujo.
7. Conservar el task_id y task_file devueltos.
8. Continuar automaticamente a ARCHITECT.

## Etapa 2 - ARCHITECT

### Inicio

Actualizar el estado mediante:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT running

Si la transicion falla, detener el flujo.

### Delegacion

Invocar mediante la herramienta Agent al subagente:

   software-factory:architect

Proporcionarle:

- Identificador de tarea.
- Ruta absoluta de task.json.
- Directorio raiz del proyecto.
- Objetivo de la tarea.
- Solicitud de devolver el plan tecnico completo
  en el formato definido por el agente.

Esperar el resultado antes de continuar.

No realizar la planificacion en lugar de Architect.

### Persistencia

Guardar el documento Markdown completo devuelto
por Architect en:

   .factory/tasks/<task_id>/plan.md

Utilizar la herramienta Write.

No alterar las conclusiones del agente.
No convertir un resultado BLOCKED en READY.

### Evaluacion

Si Architect devuelve READY, ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT pending

Si Architect devuelve BLOCKED, ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT blocked

Si Architect falla, devuelve una respuesta invalida
o no es posible persistir o validar el plan, intentar
registrar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" ARCHITECT failed

Informar cualquier error de actualizacion de estado.

## Resultado final

Informar:

- Identificador de tarea.
- Objetivo.
- Estado actual.
- Etapa actual.
- Archivo de estado.
- Archivo del plan, si existe.
- Resumen del plan.
- Especialistas necesarios.
- Riesgos preliminares.
- Bloqueos, si existen.
- Proxima etapa, si corresponde.

Si el resultado es READY, la proxima etapa es BUILDER.

## Restricciones

- No modificar codigo fuente.
- No crear ramas.
- No ejecutar commits.
- No realizar merges.
- No invocar Codex.
- No invocar agentes distintos de Architect.
- No implementar el objetivo solicitado.
- No ignorar errores.
- No avanzar a BUILDER.

Finalizar despues de completar ARCHITECT
o detectar un bloqueo o error.
