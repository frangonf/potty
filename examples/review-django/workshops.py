"""A single offline reviewer can reserve one seat in each synthetic class."""
import json
import os
from pathlib import Path
import secrets
import sqlite3
import sys
from wsgiref.simple_server import make_server

# The pinned /usr/local/bin/python3 uses -P. Add just our built ZIP, never
# the current working directory. All modules come from locked Nix sources.
root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "modules.zip"))

import django
from django.conf import settings

settings.configure(
    SECRET_KEY=secrets.token_urlsafe(48),
    ALLOWED_HOSTS=["localhost", "127.0.0.1"],
    ROOT_URLCONF=__name__,
    INSTALLED_APPS=[],
    USE_I18N=False,
    TIME_ZONE="UTC",
    DATABASES={
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": root / "workshops.sqlite3",
        },
    },
)
django.setup()

from django.core.wsgi import get_wsgi_application
from django.db import connection, models
from django.http import JsonResponse
from django.urls import path
from django.views.decorators.http import require_GET, require_POST


class Workshop(models.Model):
    title = models.CharField(max_length=60)
    starts = models.CharField(max_length=5)
    seats = models.PositiveSmallIntegerField()
    booked = models.PositiveSmallIntegerField()
    held = models.BooleanField(default=False)

    class Meta:
        app_label = "clay"
        db_table = "workshops"


@require_GET
def listing(request):
    request.get_host()
    return JsonResponse({
        "workshops": list(Workshop.objects.order_by("id").values()),
        "django": django.get_version(),
        "compiled": django.__file__.endswith(".pyc"),
        "sqlite": sqlite3.sqlite_version,
        "arch": os.uname().machine,
    })


@require_POST
def reserve(request, key):
    request.get_host()
    # This fixture has no accounts, sessions, cross-origin API or cookies.
    # Require explicit JSON requests and reject ordinary form submissions.
    if request.headers.get("X-Workshop-Action") != "seat":
        return JsonResponse({"error": "Missing action"}, status=403)
    if request.content_type != "application/json" or len(request.body) > 64:
        return JsonResponse({"error": "Expected a small JSON body"}, status=400)
    try:
        data = json.loads(request.body)
    except ValueError:
        data = None
    if not isinstance(data, dict) or set(data) != {"held"} or type(data["held"]) is not bool:
        return JsonResponse({"error": "Expected a boolean seat choice"}, status=400)
    if not 1 <= key <= 3:
        return JsonResponse({"error": "No such workshop"}, status=404)
    item = Workshop.objects.get(pk=key)
    if data["held"] and item.booked >= item.seats:
        return JsonResponse({"error": "This class is full"}, status=409)
    item.held = data["held"]
    item.save(update_fields=["held"])
    return JsonResponse({"held": item.held})


urlpatterns = [
    path("workshops", listing),
    path("workshops/<int:key>", reserve),
]


if __name__ == "__main__":
    if Workshop._meta.db_table not in connection.introspection.table_names():
        with connection.schema_editor() as editor:
            editor.create_model(Workshop)
        Workshop.objects.bulk_create([
            Workshop(title="Hand-thrown bowls", starts="09:30", seats=8, booked=4),
            Workshop(title="Glaze and colour", starts="12:00", seats=6, booked=6),
            Workshop(title="Pinch pots", starts="15:30", seats=10, booked=5),
        ])
    with make_server("127.0.0.1", int(os.environ["PORT"]), get_wsgi_application()) as httpd:
        httpd.serve_forever()
