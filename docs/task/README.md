# Tareas del proyecto

Cada mejora de la factory se documenta como una tarea.

| Carpeta | Contenido |
|---|---|
| [pending/](pending/) | Tareas abiertas: qué falta, por qué y cómo cerrarla. |
| [completed/](completed/) | Diseños aprobados e implementados, con las diferencias decididas al implementar. |

Convenciones:

- Las tareas pendientes se numeran (`001-...md`) y tienen las secciones
  Contexto, Qué hacer y Criterio de cierre.
- Una fase grande (que cambia la máquina de estados o un contrato) tiene un
  diseño con decisiones pendientes (D1, D2, ...) que se aprueba antes de
  implementar. Al cerrarla, el diseño pasa a `completed/` con su estado
  actualizado.
- Al cerrar una tarea pendiente, moverla a `completed/` con `git mv` y
  actualizar el [roadmap](../roadmap/roadmap.md).
