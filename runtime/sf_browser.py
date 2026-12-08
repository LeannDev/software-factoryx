"""Plugin de pytest de Software Factory para pruebas end-to-end (F5).

Se carga con ``-p sf_browser`` y ``PYTHONPATH`` apuntando a runtime/.
Al terminar cada prueba exitosa que usa el fixture ``page`` de
pytest-playwright, en cada viewport de SF_BROWSER_VIEWPORTS: mide el
desborde horizontal y ejecuta axe-core (axe-playwright-python). Solo la
primera prueba auditada toma capturas, y un estado de pagina ya auditado
(misma URL, DOM, medios y viewport) reutiliza el resultado de axe. Escribe un registro por prueba y viewport en
SF_BROWSER_ARTIFACTS/axe/, que lee lib/browser-runner.mjs.
"""

import hashlib
import json
import os
import pathlib

import pytest

HEIGHT = 900
MAX_NODES = 5

# Medios emulados que cambian la apariencia sin cambiar el DOM.
MEDIA_QUERIES = [
    "(prefers-color-scheme: dark)",
    "(prefers-reduced-motion: reduce)",
    "(forced-colors: active)",
    "(prefers-contrast: more)",
]

STATE_SCRIPT = """queries => ({
  overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  html: document.documentElement.outerHTML,
  media: queries.map(query => window.matchMedia(query).matches)
})"""


def _viewports():
    raw = os.environ.get("SF_BROWSER_VIEWPORTS", "360,390,768,1024,1366")
    return [int(value) for value in raw.split(",") if value]


def _artifacts():
    value = os.environ.get("SF_BROWSER_ARTIFACTS")
    if not value:
        raise RuntimeError(
            "SF_BROWSER_ARTIFACTS no esta definido: la suite se ejecuta desde Software Factory."
        )
    return pathlib.Path(value)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    setattr(item, "sf_report_" + report.when, report)


def _audit(page, item):
    from axe_playwright_python.sync_playwright import Axe

    artifacts = _artifacts()
    root = pathlib.Path(os.environ.get("SF_BROWSER_PROJECT_ROOT", os.getcwd()))
    file = pathlib.Path(str(item.fspath)).resolve().relative_to(root.resolve()).as_posix()
    title = item.name
    ident = hashlib.sha256(f"{file}\0{item.nodeid}".encode()).hexdigest()[:16]

    (artifacts / "axe").mkdir(parents=True, exist_ok=True)
    (artifacts / "screenshots").mkdir(parents=True, exist_ok=True)
    (artifacts / "cache").mkdir(parents=True, exist_ok=True)

    # Las pruebas corren en serie: la primera auditada toma las capturas.
    take_screenshots = not any((artifacts / "screenshots").iterdir())
    axe = Axe()

    for width in _viewports():
        page.set_viewport_size({"width": width, "height": HEIGHT})
        try:
            page.wait_for_load_state("networkidle")
        except Exception:
            pass

        state = page.evaluate(STATE_SCRIPT, MEDIA_QUERIES)
        key = hashlib.sha256(
            json.dumps([page.url, width, state["media"], state["html"]]).encode()
        ).hexdigest()
        cache_file = artifacts / "cache" / f"{key}.json"

        if cache_file.exists():
            violations = json.loads(cache_file.read_text())
        else:
            results = axe.run(page).response
            violations = [
                {
                    "id": violation["id"],
                    "impact": violation.get("impact"),
                    "help": violation.get("help", ""),
                    "nodes": [
                        " ".join(node.get("target", []))
                        for node in violation.get("nodes", [])[:MAX_NODES]
                    ],
                }
                for violation in results.get("violations", [])
            ]
            cache_file.write_text(json.dumps(violations))

        overflow = state["overflow"]
        screenshot = f"screenshots/{ident}-{width}.png" if take_screenshots else None
        if screenshot:
            page.screenshot(
                path=str(artifacts / screenshot), full_page=True, animations="disabled"
            )

        record = {
            "schema_version": 1,
            "test": title,
            "file": file,
            "viewport": width,
            "url": page.url,
            "overflow": bool(overflow),
            "violations": violations,
            "screenshot": screenshot,
        }

        (artifacts / "axe" / f"{ident}-{width}.json").write_text(
            json.dumps(record, indent=2)
        )


@pytest.fixture(autouse=True)
def _sf_browser_audit(request):
    # Pedir page aqui (y no despues) hace que este fixture dependa de el:
    # su cierre corre antes que el de page, con la pagina todavia abierta.
    if "page" not in request.fixturenames:
        yield
        return

    page = request.getfixturevalue("page")
    page.emulate_media(reduced_motion="reduce")
    yield

    report = getattr(request.node, "sf_report_call", None)
    if report is not None and report.passed and not page.is_closed():
        _audit(page, request.node)
