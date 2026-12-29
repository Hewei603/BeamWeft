"""Build the commercial x64 Windows installer using a reviewed CPython environment."""
import argparse
import hashlib
import importlib.metadata as metadata
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(REPO / "backend/scripts"))
from build_desktop_trial import build_interface, runtime_sources
from app.version import APP_VERSION


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def stage_runtime(dest):
    if os.name != "nt" or sys.maxsize < 2**32:
        raise RuntimeError("Use x64 Windows CPython in the project's build environment.")
    base = Path(sys.base_prefix)
    dest.mkdir(parents=True)
    for name in ["python.exe","pythonw.exe","python3.dll",f"python{sys.version_info.major}{sys.version_info.minor}.dll",
                 "vcruntime140.dll","vcruntime140_1.dll","LICENSE.txt"]:
        shutil.copy2(base/name, dest/name)
    for name in ("DLLs","Lib","tcl"):
        shutil.copytree(base/name,dest/name,ignore=shutil.ignore_patterns("site-packages","__pycache__","*.pyc","test","tests","idlelib","ensurepip"))
    target = dest/"Lib/site-packages"
    lines = (REPO/"backend/requirements-desktop.txt").read_text().splitlines()
    queue = [Requirement(line) for line in lines if line.strip() and not line.startswith("#")]
    included = {}
    while queue:
        req = queue.pop()
        dist = metadata.distribution(req.name)
        if req.specifier and not req.specifier.contains(dist.version):
            raise ValueError(f"{req} incompatible with build environment {dist.version}")
        key = canonicalize_name(req.name)
        extras = frozenset(req.extras)
        prev = included.get(key)
        if prev is not None and extras <= prev:
            continue
        included[key] = (prev or frozenset()) | extras
        if prev is None:
            if not dist.files:
                raise ValueError(f"Missing installed wheel RECORD for {key}")
            for record in dist.files:
                rel = Path(record)
                if rel.is_absolute() or ".." in rel.parts or "__pycache__" in rel.parts or rel.name in {"direct_url.json","REQUESTED"}:
                    continue
                # NumPy and SciPy ship their own developer test suites inside their wheels.
                # Keep public numpy.testing and scipy's runtime helpers and datasets.
                if key in {"numpy", "scipy"} and "tests" in rel.parts[:-1]:
                    continue
                if rel.suffix in {".pyc",".pyo"}:
                    continue
                src = Path(dist.locate_file(record))
                if not src.is_file():
                    raise ValueError(f"Missing {key} runtime file: {record}")
                out = target/rel
                out.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(src,out)
        for required in dist.requires or ():
            child = Requirement(required)
            if child.marker is None or any(child.marker.evaluate({"extra":extra}) for extra in ({"", *included[key]})):
                queue.append(child)
    (dest/"packages.json").write_text(json.dumps({k:metadata.version(k) for k in sorted(included)},indent=2),encoding="utf8")


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--public-key",type=Path,default=None,help="Optional Ed25519 public verification key for commercial builds; omit for open-source unlocked build")
    p.add_argument("--webview-sdk",type=Path,required=True,help="Microsoft.Web.WebView2 1.0.3537.50 NUPKG")
    p.add_argument("--webview-offline",type=Path,required=True,help="Microsoft-signed Evergreen Standalone x64 installer")
    p.add_argument("--makensis",required=True,type=Path)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--sign",type=Path,help="Path of signtool.exe; uses the available code signing certificate")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--compile-core", dest="compile_core", action="store_true", default=True)
    mode.add_argument("--pure-python", dest="compile_core", action="store_false", help="Local debug builds only")
    args=p.parse_args()
    if digest(args.webview_sdk)!="5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa":
        raise ValueError("Unexpected Microsoft.Web.WebView2 SDK package")
    verify = "$s=Get-AuthenticodeSignature -LiteralPath $env:BEAMWEFT_WEBVIEW_PACKAGE; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation(,|$)') {exit 1}"
    ps = Path(os.environ["WINDIR"])/"System32/WindowsPowerShell/v1.0"
    subprocess.run([str(ps/"powershell.exe"),"-NoProfile","-Command",verify],check=True,
                   env={**os.environ,"PSModulePath":str(ps/"Modules"),"BEAMWEFT_WEBVIEW_PACKAGE":str(args.webview_offline.resolve())})
    args.output=args.output.resolve()
    args.output.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="beamweft-desktop-") as tmp:
        stage=Path(tmp)/"app"
        stage.mkdir()
        stage_runtime(stage/"runtime")
        for source in runtime_sources():
            if source.suffix == ".bat":
                continue
            target=stage/source.relative_to(REPO)
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(source,target)
        if args.public_key:
            subprocess.run([sys.executable,str(REPO/"backend/scripts/license_issuer.py"),"stage","--public-key",str(args.public_key.resolve()),
                            "--output",str(stage/"backend/app/license_edition.py")],check=True)
        if args.compile_core:
            subprocess.run([sys.executable, str(REPO / "backend/scripts/compile_core.py"),
                            str(stage / "backend"), str(Path(tmp) / "native-build")], check=True)
        # Vite resolves the config's plugins through the parent frontend/node_modules.
        with tempfile.TemporaryDirectory(prefix=".commercial-ui-",dir=REPO/"frontend") as ui:
            build_interface(Path(ui),stage/"frontend/dist")
        shutil.copy2(HERE/"assets/splash.jpg",stage/"splash.jpg")
        icon=Path(tmp)/"beamweft.ico"
        with Image.open(REPO/"frontend/public/beamweft.png") as image:
            image.convert("RGBA").save(icon,sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
        with ZipFile(args.webview_sdk) as package:
            members=["lib/net462/Microsoft.Web.WebView2.Core.dll","lib/net462/Microsoft.Web.WebView2.WinForms.dll","runtimes/win-x64/native/WebView2Loader.dll"]
            for item in members:
                target = stage / (item if item.startswith("runtimes/") else Path(item).name)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(package.read(item))
            for member in package.namelist():
                if Path(member).name.lower() in {"license.txt","license.md","license"}:
                    (stage/"WebView2-SDK-LICENSE.txt").write_bytes(package.read(member))
                    break
        csc=Path(os.environ["WINDIR"])/"Microsoft.NET/Framework64/v4.0.30319/csc.exe"
        exe=stage/"BeamWeft.exe"
        subprocess.run([str(csc),"/nologo","/platform:x64","/target:winexe","/optimize+","/utf8output","/codepage:65001",
                        "/win32manifest:"+str(HERE/"BeamWeft.manifest"),"/win32icon:"+str(icon),"/r:System.Windows.Forms.dll","/r:System.Drawing.dll",
                        "/r:"+str(stage/"Microsoft.Web.WebView2.Core.dll"),"/r:"+str(stage/"Microsoft.Web.WebView2.WinForms.dll"),
                        "/out:"+str(exe),str(HERE/"BeamWeft.cs")],check=True)
        def sign(file):
            if args.sign:
                subprocess.run([str(args.sign),"sign","/a","/fd","SHA256","/tr","http://timestamp.digicert.com","/td","SHA256",str(file)],check=True)
        sign(exe)
        mcp_launcher = stage / "BeamWeft-MCP.exe"
        subprocess.run([str(csc), "/nologo", "/platform:x64", "/target:exe", "/optimize+", "/utf8output",
                        "/codepage:65001", "/win32icon:" + str(icon), "/out:" + str(mcp_launcher),
                        str(HERE / "BeamWeftMcp.cs")], check=True)
        sign(mcp_launcher)
        files=sorted(f for f in stage.rglob("*") if f.is_file())
        content_hash = hashlib.sha256()
        for f in files:
            content_hash.update(f.relative_to(stage).as_posix().encode()+b"\0"+bytes.fromhex(digest(f)))
        build=content_hash.hexdigest()[:16]
        output=args.output/"BeamWeft-Setup-x64.exe"
        subprocess.run([str(args.makensis.resolve()),"/V2","/INPUTCHARSET","UTF8","/DPRODUCT_VERSION="+APP_VERSION,"/DBUILD_ID="+build,
                        "/DSTAGE="+str(stage),"/DICON="+str(icon),"/DWEBVIEW="+str(args.webview_offline.resolve()),"/DOUT="+str(Path(tmp)/output.name),
                        str(HERE/"installer.nsi")],check=True)
        sign(Path(tmp)/output.name)
        shutil.copy2(Path(tmp)/output.name,output)
        (args.output/(output.name+".sha256")).write_text(digest(output)+"  "+output.name+"\n",encoding="ascii")
        print(output,build,flush=True)


if __name__ == "__main__":
    main()
