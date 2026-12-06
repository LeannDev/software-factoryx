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
- CODE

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

CODE es el unico especialista de implementacion
actualmente habilitado.

Si el plan requiere SECURITY o UI/UX como condiciones
indispensables para implementar, informar el bloqueo
y detener el flujo antes de iniciar CODE.

Si el plan requiere CODE y el entorno esta preparado,
continuar automaticamente a CODE.

No sustituir especialistas no implementados.
No implementar codigo directamente.

## Etapa 4 - CODE

### Condiciones de entrada

Continuar solamente si:

- BUILDER finalizo correctamente.
- La tarea esta en BUILDER/pending.
- El plan requiere implementacion de codigo.
- Existe una rama de trabajo asignada.
- No existen bloqueos pendientes.

### Inicio

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" CODE running

Si falla, detener el flujo.

### Delegacion

Invocar mediante Agent al subagente:

   software-factory:code

Proporcionarle:

- Identificador de tarea.
- Directorio raiz del proyecto.
- Ruta absoluta de task.json.
- Ruta absoluta de plan.md.
- Ruta absoluta de build.json.
- Rama asignada.
- Politica de modificacion de archivos.

Informar que solo puede modificar archivos
dentro de src/ y tests/.

No puede eliminar archivos, modificar configuraciones
ni crear archivos ejecutables o enlaces simbolicos.

Esperar el resultado.

No implementar codigo en lugar del especialista.

### Persistencia

Guardar el objeto JSON devuelto por CODE en:

   .factory/tasks/<task_id>/code-report.json

Utilizar Write.

No alterar las conclusiones del especialista.
No ocultar bloqueos ni errores.

### Validacion y finalizacion

Ejecutar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/finalize-code.mjs" "<task_id>"

Interpretar el resultado.

Si finaliza correctamente, verificar que la tarea
se encuentre en CODE/pending.

Si devuelve blocked o failed, informar el resultado
y detener el flujo.

Si ocurre un error inesperado y la tarea permanece
en CODE/running, intentar registrar:

   node "${CLAUDE_PLUGIN_ROOT}/scripts/update-task.mjs" "<task_id>" CODE failed

Informar cualquier error de actualizacion.

No corregir automaticamente las infracciones.
No eliminar los cambios.
No realizar reintentos automaticos.

### Finalizacion

SECURITY, UI/UX y QA aun no estan implementados.

Detener el flujo despues de CODE.

## Resultado final

Informar:

- Identificador de tarea.
- Objetivo.
- Estado actual.
- Etapa actual.
- Commit base.
- Rama de trabajo.
- Archivo task.json.
- Archivo plan.md.
- Archivo build.json.
- Archivo code.json, si existe.
- Resumen de implementacion.
- Archivos realmente modificados.
- Resultado de la politica de cambios.
- Pruebas creadas.
- Pruebas ejecutadas: no.
- Advertencias.
- Bloqueos o errores.

No declarar la tarea completada ni aprobada.

Indicar que quedan pendientes las siguientes
etapas de validacion.

## Restricciones

- No modificar codigo fuente directamente.
- Delegar la implementacion exclusivamente a CODE.
- No crear ramas fuera de prepare-builder.mjs.
- No ejecutar commits.
- No realizar merges.
- No invocar Codex.
- No invocar agentes distintos de Architect y CODE.
- No ejecutar pruebas ni codigo de la aplicacion.
- No ignorar errores.
- No avanzar a etapas no implementadas.
- No modificar directamente task.json.
- No eliminar ramas.
- No revertir cambios automaticamente.
- No modificar las politicas durante una tarea.

Finalizar despues de CODE o detectar un bloqueo
o error.
