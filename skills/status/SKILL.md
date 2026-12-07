---
name: status
description: Muestra el estado del plugin Software Factory y las tareas que esperan una decision humana.
disable-model-invocation: true
---

Informa al usuario:

- Plugin: Software Factory
- Version: 0.1.0
- Orquestador: Claude Code
- Revision independiente: Codex
- Etapas: INPUT hasta MAIN

Despues, si el directorio .factory/tasks existe en
el repositorio actual, listar con Glob los archivos
.factory/tasks/*/task.json, leerlos con Read e
informar una tabla con task_id, etapa, estado y
objetivo.

Destacar las tareas en RISK_ASSESSOR/awaiting_approval:
esperan una decision humana con
/software-factory:decidir <task_id>.

Solo leer archivos. No ejecutar comandos.
No modificar archivos.
No realizar operaciones Git.
