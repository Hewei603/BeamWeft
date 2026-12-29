import json

import pytest

from app.desktop_ui import DISTRIBUTION_MARKER, asset_hashes, desktop_assets
from app.version import APP_VERSION


@pytest.mark.parametrize("schema,version", [
    (1, APP_VERSION), (True, APP_VERSION), (2.0, APP_VERSION),
    (2, "0.0.0-synthetic"), (2, None), (3, APP_VERSION),
])
def test_desktop_rejects_incompatible_ui_even_if_all_hashes_match(tmp_path, schema, version):
    frontend = tmp_path / "frontend"
    dist = frontend / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<head></head>", encoding="utf-8")
    marker = dist / DISTRIBUTION_MARKER
    manifest = {"format": schema, "version": version, "sha256": asset_hashes(dist)}
    marker.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError):
        desktop_assets(tmp_path / "data", frontend)
    manifest.update(format=2, version=APP_VERSION)
    marker.write_text(json.dumps(manifest), encoding="utf-8")
    assert desktop_assets(tmp_path / "data", frontend) == dist
    (dist / "index.html").write_text("changed", encoding="utf-8")
    with pytest.raises(ValueError):
        desktop_assets(tmp_path / "data", frontend)

