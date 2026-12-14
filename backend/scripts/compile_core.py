"""Build native solver modules inside an isolated distribution staging tree."""
import argparse
from contextlib import chdir
import os
import shutil
from pathlib import Path
import sys

def compile_staged(root, scratch, stable=False):
    if sys.platform != "win32" or sys.maxsize <= 2**32:
        raise RuntimeError("Native release builds require x64 Windows CPython and MSVC C++ Build Tools. Use --pure-python for local debugging.")
    try:
        from Cython.Build import cythonize
        from setuptools import Distribution, Extension
        from setuptools.command.build_ext import build_ext
    except ImportError as exc:
        raise RuntimeError("Install Cython and setuptools in the build environment, or select --pure-python for local debugging.") from exc
    root = root.resolve()
    app = root / "app"
    sources = [app / "commercial_license.py", app / "license_edition.py",
               *sorted(p for p in (app / "physics").glob("*.py") if p.name != "__init__.py")]
    scratch = scratch.resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    extensions = []
    for src in sources:
        name = ".".join(src.relative_to(root).with_suffix("").parts)
        relative = Path("src") / src.relative_to(root)
        staged_source = scratch / relative
        staged_source.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, staged_source)
        extensions.append(Extension(name, [str(relative)], py_limited_api=stable,
                                    define_macros=[("Py_LIMITED_API", "0x030B0000")] if stable else [],
                                    extra_link_args=["/Brepro"], extra_compile_args=["/utf-8"]))
    # Relative source and C paths keep MSVC's import-library path below MAX_PATH.
    with chdir(scratch):
        compiled = cythonize(extensions, build_dir="c",
                             compiler_directives={"language_level": 3, "annotation_typing": False,
                                                  "infer_types": False, "binding": True}, quiet=True)
        command = build_ext(Distribution({"ext_modules": compiled}))
        command.ensure_finalized()
        command.build_temp = str(scratch / "objects")
        command.build_lib = str(root)
        command.parallel = min(4, os.cpu_count() or 1)
        try:
            command.run()
        except Exception as exc:
            raise RuntimeError("Native compilation failed. Verify MSVC x64 Build Tools and Windows SDK; use --pure-python only for local debugging.") from exc
    for src, extension in zip(sources, extensions):
        binary = Path(command.get_ext_fullpath(extension.name))
        if not binary.is_file():
            raise RuntimeError(f"Compiler did not produce {extension.name}")
        if stable:
            binary.replace(src.with_suffix(".abi3.pyd"))
        src.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--stable", action="store_true")
    args = parser.parse_args()
    compile_staged(args.root, args.scratch, args.stable)
