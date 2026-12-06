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
- BUILDER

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

## Etapa 3 - BUILDER

### Condiciones de entrada

Continuar automaticamente a BUILDER solamente si:

- ARCHITECT ha finalizado correctamente.
- El plan tiene estado READY.
- La tarea se encuentra en ARCHITECT/pending.
- No existen bloqueos ni errores pendientes.

Si alguna condicion no se cumple, detener el flujo.

### Preparacion del entorno

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/prepare-builder.mjs" "<task_id>"

Interpretar el resultado JSON del script.

No crear ramas mediante comandos Git independientes.
El script es responsable de preparar y validar el entorno.

Si el script falla:

- Informar el error.
- Informar si se creo una rama.
- Informar cualquier error de actualizacion del estado.
- No eliminar ramas.
- No reintentar automaticamente.
- Detener el flujo.

Si el script finaliza correctamente:

- Conservar la rama devuelta.
- Conservar la ruta de build.json.
- Verificar que la tarea este en BUILDER/pending.

### Coordinacion de especialistas

Leer la seccion Especialistas necesarios de plan.md.

Informar los especialistas que deberan intervenir.

Actualmente CODE, SECURITY y UI/UX no estan
implementados.

No invocarlos.
No sustituirlos.
No implementar el objetivo.

Finalizar despues de preparar el entorno de BUILDER.

## Resultado final

Informar:

- Identificador de tarea.
- Objetivo.
- Estado actual.
- Etapa actual.
- Commit base.
- Rama de trabajo, si existe.
- Archivo de estado.
- Archivo del plan, si existe.
- Archivo build.json, si existe.
- Resumen del plan.
- Especialistas necesarios.
- Riesgos preliminares.
- Bloqueos o errores, si existen.
- Proxima etapa, si corresponde.

Si BUILDER finalizo correctamente, la proxima
etapa es CODE.

## Restricciones

- No modificar codigo fuente.
- No crear ramas fuera de prepare-builder.mjs.
- No ejecutar commits.
- No realizar merges.
- No invocar Codex.
- No invocar agentes distintos de Architect.
- No implementar el objetivo solicitado.
- No ignorar errores.
- No avanzar a CODE.
- No modificar directamente task.json.
- No eliminar ramas.

Finalizar despues de completar la preparacion
de BUILDER o detectar un bloqueo o error.
