"""Build or preview the static BeamWeft site using the desktop release manifest."""
import argparse
import hashlib
import json
import re
import shutil
import tempfile
import zlib
from html import escape
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

WEBSITE = Path(__file__).resolve().parents[1]
RELEASES = "https://github.com/Tundracally/BeamWeft/releases"
DESKTOP_NAME = "BeamWeft-Setup-x64.exe"
MCP_REDIRECT = "skills/beamweft-agent-toolkit/index.html"
WEB_FILES = {".html", ".js", ".mjs", ".css", ".json", ".ico",
             ".svg", ".webp", ".png", ".avif", ".jpg", ".jpeg", ".woff", ".woff2", ".mp4", ".webm", ".mp3"}
ROOT_FILES = {"robots.txt", "sitemap.xml", "llms.txt", "llms-full.txt", "favicon.ico", "manifest.webmanifest", "BingSiteAuth.xml"}
ANCHOR = re.compile(r"<a\b[^>]*>", re.IGNORECASE)
DOWNLOAD = re.compile(r"""\sdata-download\s*=\s*(['"])desktop\1""", re.IGNORECASE)
HREF = re.compile(r"""(\shref\s*=\s*)(['"])(.*?)\2""", re.IGNORECASE)


def digest(path):
    with path.open("rb") as binary:
        return hashlib.file_digest(binary, "sha256").hexdigest()


def validate_release(release):
    """Only allow the public fields used by the site and the official download origin."""
    keys = {"version", "build_id", "tag", "commit", "filename", "url", "sha256"}
    if (not isinstance(release, dict) or set(release) != keys
            or not all(isinstance(value, str) for value in release.values())):
        raise ValueError("Invalid release.json fields.")
    version, tag = release["version"], release["tag"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) or not re.fullmatch(
        rf"beamweft-v{re.escape(version)}(?:-build\.[1-9][0-9]*)?", tag
    ):
        raise ValueError("Release tag does not match the desktop version.")
    for field, length in (("commit", 40), ("build_id", 16), ("sha256", 64)):
        if not re.fullmatch(rf"[0-9a-f]{{{length}}}", release[field]):
            raise ValueError(f"Invalid {field} in release.json.")
    if release["filename"] != DESKTOP_NAME or release["url"] != f"{RELEASES}/download/{tag}/{DESKTOP_NAME}":
        raise ValueError("Expected the Windows installer at the tagged GitHub release URL.")
    return release


def installer_identity(path):
    """Read only the first compressed header of desktop/windows/installer.nsi (Unicode, zlib)."""
    with path.open("rb") as binary:
        prefix = binary.read(1024 * 1024)
    offset = prefix.find(b"\xef\xbe\xad\xdeNullsoftInst")
    if offset >= 0:
        try:
            # The signature is followed by two four-byte sizes and a four-byte block descriptor.
            header = zlib.decompressobj(-15).decompress(prefix[offset + 28:], 2 * 1024 * 1024)
            identities = set(re.findall(r"(\d+\.\d+\.\d+)-([0-9a-f]{16})\b", header.decode("utf-16-le", "ignore")))
            if len(identities) == 1:
                return identities.pop()
        except zlib.error:
            pass
    raise ValueError("Cannot read the desktop version and BUILD_ID from the NSIS installer.")


def write_release(path, installer, version, tag, commit, build_id=None):
    if path.resolve() == installer.resolve():
        raise ValueError("Manifest output must differ from the installer path.")
    actual_version, actual_id = installer_identity(installer)
    if actual_version != version or (build_id and build_id != actual_id):
        raise ValueError("Installer does not match the requested version or BUILD_ID.")
    release = validate_release({
        "version": version, "build_id": actual_id, "tag": tag, "commit": commit,
        "filename": DESKTOP_NAME, "url": f"{RELEASES}/download/{tag}/{DESKTOP_NAME}", "sha256": digest(installer),
    })
    path.write_text(json.dumps(release, indent=2) + "\n", encoding="utf-8")
    return path


def prepare_site(stage, *, base_url=None, installer=None, local=False):
    release = validate_release(json.loads((WEBSITE / "release.json").read_text("utf-8-sig")))
    tag = release["tag"]
    links = {
        **release,
        "page": f"{RELEASES}/tag/{tag}",
        "checksums": f"{RELEASES}/download/{tag}/SHA256SUMS.txt",
    }
    if base_url:
        base = urlsplit(base_url)
        if (base.scheme != "https" or not base.hostname or base.username is not None or base.query or base.fragment
                or any(c.isspace() or c == "\\" for c in base_url)):
            raise ValueError("Expected a public HTTPS base URL without credentials, query or fragment.")
        links["public_base"] = base_url.rstrip("/") + "/"

    redirect = stage / MCP_REDIRECT
    redirect.parent.mkdir(parents=True, exist_ok=True)
    redirect.write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>BeamWeft MCP</title>\n'
        '<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=../../docs/agent-toolkit/">\n'
        '<a href="../../docs/agent-toolkit/">Connect an external agent via MCP</a></html>\n',
        encoding="utf-8",
    )
    (stage / "release.json").write_text(json.dumps(release, indent=2) + "\n", encoding="utf-8")
    if installer is not None:
        if local:
            output = stage / "downloads" / DESKTOP_NAME
            output.parent.mkdir()
            shutil.copyfile(installer, output)
            installer = output
            links["url"] = f"/downloads/{DESKTOP_NAME}"
        if digest(installer) != release["sha256"]:
            raise ValueError("Installer checksum differs from release.json.")
        if installer_identity(installer) != (release["version"], release["build_id"]):
            raise ValueError("Installer version or BUILD_ID differs from release.json.")
    return links


def render_page(page, relative, links):
    """Resolve the same release in documentation, translated strings, search, and JSON-LD."""
    def fill(match):
        field = match.group(1)
        if field not in links:
            raise ValueError(f"Unknown release field {field} in {relative}.")
        return links[field]

    page = re.sub(r"{{release\.(\w+)}}", fill, page)
    latest = f"{RELEASES}/latest"
    page = page.replace(f"{latest}/download/{DESKTOP_NAME}", links["url"])
    page = page.replace(f"{latest}/download/SHA256SUMS.txt", links["checksums"])
    page = re.sub(re.escape(latest) + r"""(?=["'<\s)\]?#]|$)""", links["page"], page)
    if relative.suffix != ".html":
        return page

    def replace(match):
        tag = match.group()
        if not DOWNLOAD.search(tag):
            return tag
        if not HREF.search(tag):
            raise ValueError("A data-download link is missing its href.")
        url = escape(links["url"], quote=True)
        return HREF.sub(lambda href: href.group(1) + '"' + url + '"', tag, count=1)

    page = ANCHOR.sub(replace, page)
    if relative == Path("index.html") and links.get("public_base"):
        base = escape(links["public_base"], quote=True)
        share = (f'<link rel="canonical" href="{base}">\n'
                 f'  <meta property="og:url" content="{base}">\n'
                 f'  <meta property="og:image" content="{base}assets/hero/one-beam-og.webp">\n'
                 f'  <meta name="twitter:image" content="{base}assets/hero/one-beam-og.webp">\n')
        page = page.replace("</head>", share + "</head>", 1)
    return page


PUBLIC_TOOLS_FILES = {"index.html", "calculators.js"}
PUBLIC_SUBDIRS = ("assets", "kb", "benchmarks", "tools", "docs")


def is_home_asset(relative):
    if not relative.parts or any(part.startswith(".") for part in relative.parts):
        return False
    if len(relative.parts) == 1:
        return relative.name in ROOT_FILES or relative.suffix.lower() in {".html", ".js", ".mjs", ".css"}
    head = relative.parts[0]
    if head == "assets":
        if relative.suffix.lower() == ".beamweft":
            return relative.as_posix() in {
                "assets/workbench-2/Yb-YAG-1030.beamweft",
                "assets/workbench-2/Ti-Sapphire-800.beamweft",
            }
        return (
            relative.suffix.lower() in WEB_FILES | {".glb"}
            or relative.name.lower().endswith(("ofl.txt", "-license.txt"))
        )
    if head in {"kb", "benchmarks"}:
        return relative.suffix.lower() in WEB_FILES
    if head == "docs":
        if relative.parent == Path("docs/assets") and relative.suffix.lower() == ".png":
            return False
        return relative.suffix.lower() in WEB_FILES | {".pdf"}
    if head == "tools":
        return len(relative.parts) == 2 and relative.name in PUBLIC_TOOLS_FILES
    return False


def verify_page_files(stage):
    """Catch links to an asset or page that the public export would otherwise omit."""
    class References(HTMLParser):
        def __init__(self):
            super().__init__()
            self.urls = []

        def handle_starttag(self, tag, attrs):
            for key, value in attrs:
                if not value:
                    continue
                if key in {"href", "src", "poster"}:
                    self.urls.append(value)
                if tag == "video" and key in {"data-desktop", "data-mobile"}:
                    self.urls.append(value)
                if key == "srcset" and not value.startswith("data:"):
                    self.urls.extend(item.split()[0] for item in value.split(",") if item.strip())

    for page in stage.rglob("*.html"):
        references = References()
        references.feed(page.read_text("utf-8"))
        for url in references.urls:
            link = urlsplit(url)
            if link.netloc or link.scheme or not link.path:
                continue
            path = unquote(link.path)
            target = ((stage / path.lstrip("/")) if path.startswith("/") else (page.parent / path)).resolve()
            if target.is_dir():
                target = target / "index.html"
            if not target.is_relative_to(stage) or not target.is_file():
                raise ValueError(f'{page.relative_to(stage)} links to a missing public file: {url}')


TEXT_CONTENT = {".html", ".js", ".json", ".txt"}


def build(output, *, base_url=None, installer=None):
    output = output.resolve()
    if output.suffix.lower() != ".zip":
        raise ValueError("The static site output must be a .zip archive.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".beamweft-site-") as temporary:
        work = Path(temporary)
        stage = work / "static"
        links = prepare_site(stage, base_url=base_url, installer=installer)
        if not (WEBSITE / "index.html").is_file():
            raise FileNotFoundError("The website needs index.html.")
        sources = [*WEBSITE.iterdir()]
        for subdir in PUBLIC_SUBDIRS:
            folder = WEBSITE / subdir
            if folder.is_dir():
                sources.extend(folder.rglob("*"))
        for path in sources:
            relative = path.relative_to(WEBSITE)
            if not is_home_asset(relative) or not path.is_file():
                continue
            if not path.resolve().is_relative_to(WEBSITE):
                raise ValueError(f"Website asset resolves outside the project: {relative}")
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if relative.suffix in TEXT_CONTENT:
                rendered = render_page(path.read_text("utf-8"), relative, links)
                target.write_text(rendered, encoding="utf-8")
            else:
                shutil.copyfile(path, target)
        completed = work / "complete.zip"
        verify_page_files(stage)
        with ZipFile(completed, "w", ZIP_DEFLATED) as bundle:
            for file in sorted(stage.rglob("*")):
                if file.is_file():
                    if file.suffix.lower() in {".pyz", ".ps1", ".exe", ".zip"}:
                        raise ValueError(f"Installer found in the public site: {file}")
                    bundle.write(file, file.relative_to(stage).as_posix())
        completed.replace(output)
    return output


def preview_handler(stage, links):
    """Serve published source assets live, with a separate root for generated files."""
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(stage), **kwargs)

        def translate_path(self, path):
            relative = Path(unquote(urlsplit(path).path).strip("/"))
            if ".." not in relative.parts and not relative.anchor:
                for candidate in (relative, relative / "index.html"):
                    source = WEBSITE / candidate
                    if (is_home_asset(candidate) and source.is_file()
                            and source.resolve().is_relative_to(WEBSITE)):
                        return str(source)
            return super().translate_path(path)

        def send_head(self):
            path = Path(self.translate_path(self.path))
            if path.suffix in TEXT_CONTENT and path.is_relative_to(WEBSITE) and path.is_file():
                try:
                    content = render_page(path.read_text("utf-8"), path.relative_to(WEBSITE), links)
                except (OSError, ValueError) as error:
                    self.send_error(503, explain=str(error))
                    return None
                body = content.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", self.guess_type(str(path)) + "; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                return BytesIO(body)
            return super().send_head()

        def end_headers(self):
            if urlsplit(self.path).path.endswith(".exe"):
                self.send_header("Content-Disposition", "attachment")
            self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        def list_directory(self, path):
            self.send_error(404)

    return Handler


def preview(port, installer=None):
    with tempfile.TemporaryDirectory(prefix="beamweft-official-site-") as temporary:
        stage = Path(temporary)
        links = prepare_site(stage, installer=installer, local=True)
        with ThreadingHTTPServer(("127.0.0.1", port), preview_handler(stage, links)) as server:
            print(f"http://127.0.0.1:{server.server_port}/", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    manifest = commands.add_parser("manifest", help="Record the final installer and immutable release identity.")
    manifest.add_argument("--installer", type=Path, required=True)
    manifest.add_argument("--version", required=True)
    manifest.add_argument("--tag", required=True)
    manifest.add_argument("--commit", required=True, help="Full Git commit of the desktop sources.")
    manifest.add_argument("--build-id", help="Check the BUILD_ID reported by the Windows build.")
    manifest.add_argument("--output", type=Path, default=WEBSITE / "release.json")
    package = commands.add_parser("build", help="Export the public static website.")
    package.add_argument("--output", type=Path, default=WEBSITE / "release/BeamWeft-Website.zip")
    package.add_argument("--base-url", help="Official HTTPS website directory for canonical and social links.")
    package.add_argument("--installer", type=Path, help="Check the installer against release.json before export.")
    local = commands.add_parser("preview", help="Serve the live site on loopback.")
    local.add_argument("--port", type=int, default=49270)
    local.add_argument("--installer", type=Path, help="Serve this verified Windows installer locally.")
    args = parser.parse_args()
    try:
        if args.action == "manifest":
            print(write_release(args.output, args.installer, args.version, args.tag, args.commit, args.build_id))
        elif args.action == "preview":
            preview(args.port, args.installer)
        else:
            print(build(args.output, base_url=args.base_url, installer=args.installer))
    except (OSError, ValueError, BadZipFile) as error:
        parser.exit(1, f"BeamWeft website: {error}\n")


if __name__ == "__main__":
    main()
