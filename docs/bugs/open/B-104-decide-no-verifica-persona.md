# B-104 - decide.mjs no puede comprobar que lo ejecuta una persona

Estado: abierto (limitación aceptada en F6, D4).

## Síntoma

Un script no puede distinguir si lo ejecuta una persona o el modelo.

## Mitigación actual

- La skill `decidir` tiene `disable-model-invocation: true`.
- El hook `hooks/guard-decision.mjs` bloquea `decide.mjs` desde Bash y las
  escrituras sobre `risk.json`, `decision.json`, `escalation.json`,
  `main.json` y `decision-request.md`.
- La persona ejecuta `decide.mjs` con el prefijo `!` o en una terminal.
