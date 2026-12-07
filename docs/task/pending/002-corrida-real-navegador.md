# 002 - Corrida real del flujo con la suite de navegador

Fase: F5. Estado: en curso (proyecto de prueba `factory-lab`).

## Contexto

Los fixtures de `runtime/` se probaron con Playwright, pytest-playwright y
axe-core reales. La primera corrida completa con agentes detectó dos
defectos, ya corregidos: el costo del fixture (la suite superaba los 180 s)
y el servidor de Playwright huérfano tras un corte por tiempo (ver
[bugs/resolved](../../bugs/resolved/)).

## Qué hacer

1. Retomar la tarea `SF-20261207-0f81889b-4ef` de `factory-lab` con
   DEVOLVER, o relanzar el objetivo.
2. Verificar que existan `browser/<intento>/` con registros y capturas, que
   UI/UX reciba las capturas y que QA use los resultados end-to-end.

## Criterio de cierre

Una tarea con cambios de interfaz llega a MAIN o a una decisión humana con
la suite de navegador ejecutada y auditada.
