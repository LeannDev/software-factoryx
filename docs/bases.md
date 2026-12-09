# Bases de Software Factory

Las bases son las reglas que no se negocian. Antes de modificar o crear
cualquier pieza de la factory (script, política, agente, skill, perfil),
hay que comprobar que la cumpla. Si un cambio necesita romper una base, se
discute la base primero; no se hace una excepción en silencio.

Este documento es la versión general. El detalle de cada base (reglas
concretas y cómo verificarlas) se agrega después.

## 1. Determinista

Con las mismas entradas, la factory toma la misma decisión.

- El estado, las transiciones, la clasificación del riesgo y la decisión de
  cada etapa (`PASS`, `BLOCK`, `RETRY`, `ESCALATE`, `STOP`) los define
  código con políticas versionadas, nunca el criterio de un modelo.
- Los agentes aportan evidencia (planes, informes, hallazgos). Los scripts
  la validan y deciden.
- Cada decisión se puede auditar: queda registrada con sus entradas en
  `.factory/tasks/<task_id>/`.

## 2. Programática

El trabajo avanza por scripts con contratos explícitos, no por
instrucciones sueltas.

- Cada paso es un script que recibe argumentos, lee y escribe archivos con
  formato definido (JSON validado, Markdown con secciones obligatorias) e
  imprime un resultado JSON.
- El orquestador solo invoca y transporta: no implementa, no audita y no
  corrige.
- Ningún paso depende de que un modelo "recuerde" algo: lo que hace falta
  saber está en archivos.

## 3. Con contexto: nunca a ciegas

Ningún agente trabaja sin el contexto que necesita.

- El conocimiento vive en archivos, no en la memoria de una sesión.
- Antes de planificar, implementar o auditar, cada agente recibe el
  contexto pertinente (hoy: `profile-summary.md`, `plan.md`, `fix-plan.json`
  y el historial de correcciones).
- Lo que se aprende en una tarea (decisiones, conflictos, errores
  recurrentes) tiene que quedar disponible para las siguientes.

### El *brain*

Es la base de conocimiento del **proyecto objetivo**: su arquitectura,
convenciones, decisiones y errores recurrentes.

- **Arquitectura por capas.** Combina archivos versionados, bases de
  conocimiento, servidores MCP y motores de memoria persistente. Se
  construye por etapas, de menos a más, empezando por la capa más simple:
  archivos Markdown versionados en el proyecto.
- **Quién escribe.** La factory, de forma programática (por ejemplo, al
  cerrar una tarea), y una persona, a modo de *feedback*. Cada entrada deja
  constancia de su origen.
- **Cómo se consulta.** ARCHITECT y los auditores reciben archivos
  Markdown. La selección de qué reciben tiene que ser determinista
  (base 1).
- **Formato abierto.** Markdown plano y legible, para que más adelante se
  pueda usar con herramientas como Obsidian sin migrar el contenido.
- Las capas siguientes (búsqueda, MCP, memoria persistente) se agregan sin
  romper las bases 1 y 2: lo que llegue a un agente tiene que poder
  reproducirse y quedar registrado en la tarea.

**Estado: parcial.** El contexto por tarea existe. El *brain* no está
implementado todavía.

## 4. La persona interviene solo en riesgo alto

- Todo bloqueo se corrige automáticamente o llega a RISK_ASSESSOR como
  decisión. Ningún bloqueo que se pueda corregir termina la tarea.
- Solo una persona aprueba, devuelve o rechaza un riesgo alto; ningún
  script ni agente puede hacerlo por ella.

## 5. Se integra exactamente lo que se verificó

- Cada etapa posterior a CODE comprueba que el working tree no cambió desde
  la anterior. MAIN integra el snapshot auditado y nada más.
- Todo cambio en la factory va acompañado de su test, y la suite tiene que
  quedar en verde.

## Referencias

- Principio rector y reparto de responsabilidades:
  [architecture/overview.md](architecture/overview.md).
- Garantías entre etapas: [architecture/flowchart.md](architecture/flowchart.md).
- Principios por fase (históricos): [F4](task/completed/F4-perfiles-por-stack.md),
  [F5](task/completed/F5-navegador.md),
  [F6](task/completed/F6-risk-assessor-y-main.md).
