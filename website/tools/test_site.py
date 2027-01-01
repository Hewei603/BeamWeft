"""Offline website release checks. All inputs are temporary, including the test installer."""
import hashlib
import importlib.util
import json
import tempfile
import unittest
import zlib
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("beamweft_website", Path(__file__).with_name("site.py"))
website = importlib.util.module_from_spec(spec)
spec.loader.exec_module(website)

TAG = "beamweft-v2.0.0-build.3"
PAGE = f"{website.RELEASES}/tag/{TAG}"
URL = f"{website.RELEASES}/download/{TAG}/{website.DESKTOP_NAME}"
LATEST = f"{website.RELEASES}/latest"
LATEST_INSTALLER = f"{LATEST}/download/{website.DESKTOP_NAME}"
HOME = (
    '<!doctype html><head><script type="application/ld+json">'
    f'{{"downloadUrl": "{LATEST_INSTALLER}"}}'
    '</script></head><a href="desktop" data-download="desktop">Workbench</a>'
    f'<a href="{LATEST}">See notes</a>'
)
COMMIT = "c" * 40
BUILD_ID = "1234fedcba987654"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.source = self.root / "website"
        self.stage = self.root / "preview"
        self.docs = self.source / "docs" / "agent-toolkit"
        self.docs.mkdir(parents=True)
        self.installer = self.root / website.DESKTOP_NAME
        header = ("2.0.0-" + BUILD_ID + "\0").encode("utf-16-le")
        self.binary = b"MZ" + b"\xef\xbe\xad\xdeNullsoftInst" + bytes(12) + zlib.compress(header, wbits=-15)
        self.installer.write_bytes(self.binary)
        self.sha = hashlib.sha256(self.binary).hexdigest()
        self.manifest = self.source / "release.json"
        website.write_release(self.manifest, self.installer, "2.0.0", TAG, COMMIT)
        (self.source / "index.html").write_text(HOME, encoding="utf-8")
        (self.docs / "index.html").write_text(
            '<a data-download="desktop" href="download">Get BeamWeft</a>'
            '<a href="{{release.page}}">{{release.build_id}}</a>', encoding="utf-8")
        site = patch.object(website, "WEBSITE", self.source)
        site.start()
        self.addCleanup(site.stop)

    def public(self, **options):
        archive = website.build(self.root / "dist" / "site.zip", **options)
        return ZipFile(archive)

    def test_public_release_pins_the_same_metadata_on_every_page(self):
        (self.source / "llms.txt").write_text("{{release.url}}\n{{release.sha256}}")
        (self.source / "i18n.js").write_text(f'const download = "{LATEST_INSTALLER}"')
        (self.source / "docs" / "search-index.json").write_text('["{{release.build_id}}","{{release.page}}"]')
        with self.public(base_url="https://example.org/beamweft", installer=self.installer) as bundle:
            page = bundle.read("index.html").decode()
            self.assertIn('href="https://example.org/beamweft/"', page)
            self.assertIn(f'"downloadUrl": "{URL}"', page)
            self.assertIn(f'href="{URL}"', page)
            self.assertIn(f'href="{PAGE}"', page)
            self.assertNotIn(LATEST, page)
            self.assertIn(f'href="{URL}"', bundle.read("docs/agent-toolkit/index.html").decode())
            self.assertEqual(bundle.read("i18n.js").decode(), f'const download = "{URL}"')
            self.assertEqual(json.loads(bundle.read("docs/search-index.json")), [BUILD_ID, PAGE])
            self.assertEqual(bundle.read("llms.txt").decode().splitlines(), [URL, self.sha])
            self.assertEqual(json.loads(bundle.read("release.json")), {
                "version": "2.0.0", "tag": TAG, "commit": COMMIT, "build_id": BUILD_ID,
                "sha256": self.sha, "filename": self.installer.name, "url": URL,
            })

    def test_downloads_and_exported_project_use_the_installer_version(self):
        root = Path(__file__).resolve().parents[1]
        for name in ("cavity-export.js", "i18n.js", "i18n-de.js", "i18n-ja.js", "llms.txt"):
            (self.source / name).write_bytes((root / name).read_bytes())
        with self.public(installer=self.installer) as bundle:
            version = json.loads(bundle.read("release.json"))["version"]
            self.assertIn(f"app_version: '{version}'", bundle.read("cavity-export.js").decode())
            for name in ("i18n.js", "i18n-de.js", "i18n-ja.js", "llms.txt"):
                self.assertIn(f"BeamWeft {version}", bundle.read(name).decode(), name)

    def test_invalid_manifest_or_private_link_is_rejected(self):
        release = json.loads(self.manifest.read_bytes())
        for changes in ({"tag": "beamweft-v2.0.1"}, {"commit": "short"}, {"sha256": "z" * 64},
                        {"url": URL + "?key=secret"}, {"build_id": "fake"}, {"private": "value"},
                        {"filename": "../other.exe"}, {"url": URL.replace("github.com", "example.org")}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                website.validate_release({**release, **changes})
        for base in ("http://localhost", "https://user@host", "https://host/?secret=123"):
            with self.subTest(base=base), self.assertRaises(ValueError):
                self.public(base_url=base)

    def test_identity_mismatch_does_not_overwrite_manifest(self):
        previous = self.manifest.read_bytes()
        for version, build_id in (("2.0.1", BUILD_ID), ("2.0.0", "0" * 16)):
            with self.assertRaisesRegex(ValueError, "does not match"):
                website.write_release(self.manifest, self.installer, version, TAG, COMMIT, build_id)
        self.installer.write_bytes(b"unrelated binary")
        with self.assertRaisesRegex(ValueError, "NSIS"):
            website.write_release(self.manifest, self.installer, "2.0.0", TAG, COMMIT)
        self.assertEqual(previous, self.manifest.read_bytes())

    def test_local_mirror_and_public_build_verify_installer_if_supplied(self):
        self.installer.write_bytes(self.binary + b"unexpected data")
        with self.assertRaisesRegex(ValueError, "checksum"):
            website.prepare_site(self.stage, installer=self.installer, local=True)
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.public(installer=self.installer)

    def test_build_id_must_match_even_if_file_hash_is_correct(self):
        release = json.loads(self.manifest.read_bytes())
        self.manifest.write_text(json.dumps({**release, "build_id": "0" * 16}))
        with self.assertRaisesRegex(ValueError, "BUILD_ID"):
            self.public(installer=self.installer)

    def test_preview_without_windows_installer_uses_official_download(self):
        self.installer.unlink()
        links = website.prepare_site(self.stage, local=True)
        self.assertEqual(links["url"], URL)
        self.assertFalse((self.stage / "downloads").exists())

    def test_preview_and_download_over_loopback(self):
        links = website.prepare_site(self.stage, installer=self.installer, local=True)
        handler = website.preview_handler(self.stage, links)
        handler.log_message = lambda *args: None
        with website.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                conn = HTTPConnection("127.0.0.1", server.server_port, timeout=4)
                local = f"/downloads/{self.installer.name}"
                for route, status, expected in (
                    ("/?lang=en", 200, local.encode()),
                    ("/docs/agent-toolkit/", 200, local.encode()),
                    ("/release.json", 200, self.sha.encode()),
                    ("/" + website.MCP_REDIRECT, 200, b"../../docs/agent-toolkit/"),
                    (local, 200, self.binary),
                    ("/tools/site.py", 404, b"404"),
                ):
                    conn.request("GET", route)
                    response = conn.getresponse()
                    self.assertEqual(response.status, status, route)
                    self.assertIn(expected, response.read())
                conn.close()
            finally:
                server.shutdown()
                thread.join()

    def test_portable_public_site(self):
        (self.source / "debug.json").write_text("{}")
        assets = self.source / "assets"
        assets.mkdir()
        (assets / "unused.pyz").write_bytes(b"excluded")
        (assets / "optic.webp").write_bytes(b"asset")
        (assets / "font-OFL.txt").write_bytes(b"license")
        with self.public() as bundle:
            names = bundle.namelist()
            self.assertNotIn("debug.json", names)
            self.assertIn("assets/optic.webp", names)
            self.assertIn("assets/font-OFL.txt", names)
            self.assertFalse(any(name.lower().endswith((".pyz", ".ps1", ".exe", ".zip")) for name in names))
            self.assertIn(b'content="0;url=../../docs/agent-toolkit/"', bundle.read(website.MCP_REDIRECT))
            self.assertEqual([p for p in names if p.startswith("skills/")], [website.MCP_REDIRECT])

    def test_reject_unknown_release_field(self):
        (self.source / "index.html").write_text("{{release.private_key}}")
        with self.assertRaisesRegex(ValueError, "Unknown release field"):
            self.public()

    def test_only_published_examples_are_distributed(self):
        samples = self.source / "assets" / "workbench-2"
        samples.mkdir(parents=True)
        published = ["Ti-Sapphire-800.beamweft", "Yb-YAG-1030.beamweft"]
        for name in published + ["local-draft.beamweft"]:
            (samples / name).write_bytes(b"fixture")
        (self.source / "assets" / published[0]).write_bytes(b"private copy")
        with self.public() as bundle:
            self.assertCountEqual(
                [path for path in bundle.namelist() if path.endswith(".beamweft")],
                [f"assets/workbench-2/{name}" for name in published],
            )

    def test_missing_asset_never_replaces_working_export(self):
        with self.public():
            pass
        exported = self.root / "dist/site.zip"
        original = exported.read_bytes()
        (self.source / "index.html").write_text(HOME + '<img src="./missing.webp">', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "missing.webp"):
            self.public()
        self.assertEqual(exported.read_bytes(), original)

    def test_docs_center_packaged_and_verified(self):
        docs_dir = self.source / "docs"
        (docs_dir / "assets").mkdir(parents=True)
        (docs_dir / "index.html").write_text(
            '<a href="/docs/assets/guide.pdf">PDF</a><script src="/docs/docs.js"></script>',
            encoding="utf-8",
        )
        (docs_dir / "docs.js").write_text("// docs runtime", encoding="utf-8")
        (docs_dir / "solvers-data.json").write_text('{"count":65}', encoding="utf-8")
        (docs_dir / "search-index.json").write_text("[]", encoding="utf-8")
        (docs_dir / "assets" / "guide.pdf").write_bytes(b"%PDF-1.4\n")
        with self.public() as bundle:
            names = set(bundle.namelist())
            self.assertIn("docs/index.html", names)
            self.assertIn("docs/solvers-data.json", names)
            self.assertIn("docs/search-index.json", names)
            self.assertIn("docs/assets/guide.pdf", names)


if __name__ == "__main__":
    unittest.main()
