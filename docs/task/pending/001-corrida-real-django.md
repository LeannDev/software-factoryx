# 001 - Corrida real del flujo sobre un proyecto Django

Fase: F4. Estado: pendiente.

## Contexto

Los perfiles `python-pytest` y `python-django` se probaron con un
intérprete falso y, para el camino JUnit, con pytest real en un entorno
virtual. El flujo completo con agentes nunca corrió sobre un proyecto
Django.

## Qué hacer

1. Preparar un proyecto Django con `.venv`, `pytest`, `pytest-django` y
   `DJANGO_SETTINGS_MODULE` en `pytest.ini`.
2. Ejecutar `/software-factory:desarrollo` con un objetivo que cambie un
   modelo (para ejercitar `missing_migration`) y una vista.
3. Revisar que `task.json` registre `python-django`, que CODE escriba la
   migración y que RISK_ASSESSOR marque `migrations/` y `models.py` como
   rutas sensibles.

## Criterio de cierre

La tarea llega a RISK_ASSESSOR sin errores de la factory, y los problemas
encontrados quedan registrados en [bugs](../../bugs/).
