"""BeamWeft 2.0 Headless MCP Server — 15 laser-physics-intuitive atomic tools.

Replaces 110 flat operations and 100 KB raw array dumps with 15 crisp, compact,
context-friendly tools operating on the single Unified Optical Bench JSON model,
with optional instant push to the live local 3D/2D optical bench viewer.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .bench import (
    OpticalBench,
    lookup_material_atomic,
    run_coating_atomic,
    run_misalignment_atomic,
    run_nonlinear_crystal_atomic,
    run_parameter_scan_atomic,
    run_thermal_cavity_atomic,
)
from .viewer import LiveViewerServer, discover_live_viewer

TOOL_NAMES = (
    "bench_create",
    "bench_inspect",
    "bench_set_elements",
    "bench_add_stage",
    "bench_remove_stage",
    "bench_solve",
    "bench_save_load",
    "solve_thermal_cavity",
    "solve_nonlinear_crystal",
    "probe_bench",
    "scan_parameter",
    "analyze_misalignment",
    "analyze_coating",
    "lookup_material",
    "viewer_open",
)


class HeadlessMCPEngine:
    """Stateful single-bench engine backing the 15 Headless MCP tools."""

    def __init__(self, *, bench_file: str | Path | None = None, auto_viewer: bool = False, viewer_port: int = 0):
        self._viewer_server: LiveViewerServer | None = None
        self._viewer_port = viewer_port
        if bench_file and Path(bench_file).is_file():
            self.bench = OpticalBench.load_json(bench_file)
        else:
            self.bench = OpticalBench()
        if auto_viewer:
            self.viewer_open(open_browser=True)

    def viewer_open(self, *, port: int = 0, open_browser: bool = True) -> dict[str, Any]:
        """Launch or connect to the local live 3D/2D optical bench viewer and sync state."""
        existing = discover_live_viewer()
        if existing and self._viewer_server is None:
            self.bench.viewer_url = existing
            synced = self.bench.sync_viewer(url=existing)
            return {"url": existing, "launched": False, "synced": synced, "mode": "existing_viewer"}
        if self._viewer_server is None:
            self._viewer_server = LiveViewerServer(
                port=port or self._viewer_port,
                initial_state=self.bench.viewer_snapshot(),
            )
            url = self._viewer_server.start(open_browser=open_browser)
            self.bench.viewer_url = url
            return {"url": url, "launched": True, "synced": True, "mode": "embedded_viewer"}
        self._viewer_server.publish(self.bench.viewer_snapshot())
        return {"url": self._viewer_server.url, "launched": False, "synced": True, "mode": "embedded_viewer"}

    def shutdown(self) -> None:
        if self._viewer_server is not None:
            self._viewer_server.stop()
            self._viewer_server = None


def build_fastmcp_server(*, bench_file: str | Path | None = None, auto_viewer: bool = False, viewer_port: int = 0):
    """Build the MCP stdio server exposing the 15 unified laser-physics tools (supports mcp 1.x and 2.x)."""
    try:
        from mcp.server.mcpserver import MCPServer
    except ImportError:
        from mcp.server.fastmcp import FastMCP as MCPServer
    from mcp.types import ToolAnnotations

    engine = HeadlessMCPEngine(bench_file=bench_file, auto_viewer=auto_viewer, viewer_port=viewer_port)
    server = MCPServer(
        "BeamWeft",
        instructions=(
            "BeamWeft 2.0 unified headless laser & optical bench MCP (15 atomic tools). "
            "Build any laser on ONE continuous optical bench: start with bench_create, "
            "place elements with bench_set_elements or grow stages with bench_add_stage "
            "(oscillator -> fold/relay -> KTP SHG -> LBO SFG -> UV delivery), "
            "solve coupled thermal/Q-switch/nonlinear/2D-walkoff physics with bench_solve, "
            "inspect mode matching and spot sizes with probe_bench, and open the live 3D/2D "
            "optical breadboard canvas with viewer_open. All responses are compact summaries."
        ),
        log_level="WARNING",
    )
    ro = ToolAnnotations(readOnlyHint=True, openWorldHint=False)
    rw = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)

    @server.tool(annotations=rw)
    def bench_create(title: str = "Laser Optical Bench", wavelength_nm: float = 1064.0, open_viewer: bool = False) -> dict[str, Any]:
        """Create or reset the unified optical bench (blank canvas) with title and primary wavelength (nm)."""
        state = engine.bench.reset(title=title, wavelength_nm=wavelength_nm)
        if open_viewer:
            state["viewer"] = engine.viewer_open(open_browser=True)
        return state

    @server.tool(annotations=ro)
    def bench_inspect() -> dict[str, Any]:
        """Inspect current bench stages, elements, z coordinates, wavelengths, and latest solved metrics (compact)."""
        return engine.bench.inspect()

    @server.tool(annotations=rw)
    def bench_set_elements(
        elements: list[dict[str, Any]],
        mode: str = "standing_wave",
        wavelength_nm: float | None = None,
        stage_uid: str = "bench_main",
        label: str | None = None,
        operation: str | None = None,
        pump: dict[str, Any] | None = None,
        fiber: dict[str, Any] | None = None,
        input_radius_mm: float | None = None,
        inputs: dict[str, Any] | None = None,
        thermal: bool | None = None,
    ) -> dict[str, Any]:
        """Set elements on the bench (mirrors, lenses, spaces, gain/endcap/nonlinear media, 45° fold mirrors).
        Supports native fiber={core_diameter_um, na} for single-pass sources and coaxial StagePump through M1 & endcaps.
        """
        return engine.bench.set_elements(
            elements,
            mode=mode,
            wavelength_nm=wavelength_nm,
            stage_uid=stage_uid,
            label=label,
            operation=operation,
            pump=pump,
            fiber=fiber,
            input_radius_mm=input_radius_mm,
            inputs=inputs,
            thermal=thermal,
        )

    @server.tool(annotations=rw)
    def bench_add_stage(stage: dict[str, Any], replace: bool = True) -> dict[str, Any]:
        """Append or update a physical stage on the continuous bench.
        stage.type accepts: oscillator | amplifier | conversion | shg | sfg | thg | compressor | delivery.
        """
        return engine.bench.add_stage(stage, replace=replace)

    @server.tool(annotations=rw)
    def bench_remove_stage(uid: str) -> dict[str, Any]:
        """Remove a stage from the bench by its uid."""
        return engine.bench.remove_stage(uid)

    @server.tool(annotations=rw)
    def bench_solve(include_spatial: bool = True) -> dict[str, Any]:
        """Solve the full coupled bench (cold ABCD, coaxial pump, composite-crystal thermal resonator,
        active/passive Q-switching, SHG/SFG nonlinear cascade, and 2D spatial walkoff) and sync live 3D/2D viewer.
        """
        return engine.bench.solve(include_spatial=include_spatial)

    @server.tool(annotations=rw)
    def bench_save_load(action: str, path: str) -> dict[str, Any]:
        """Save ('save') or load ('load') the unified optical bench JSON file (100% compatible with Desktop Workbench)."""
        act = action.strip().lower()
        if act == "save":
            saved = engine.bench.save_json(path)
            return {"action": "save", "path": saved, "stage_count": len(engine.bench.stages)}
        if act == "load":
            engine.bench = OpticalBench.load_json(path, viewer_url=engine.bench.viewer_url)
            engine.bench.sync_viewer()
            return {"action": "load", "path": str(Path(path).resolve()), **engine.bench.inspect()}
        raise ValueError("action must be 'save' or 'load'.")

    @server.tool(annotations=ro)
    def solve_thermal_cavity(params: dict[str, Any], include_profiles: bool = False) -> dict[str, Any]:
        """Solve an end-pumped thermal resonator directly (CW or active/passive Q-switch; supports bare rods
        and diffusion-bonded composite crystals via front_endcap_mm / rear_endcap_mm / end_face_constraint).
        """
        return run_thermal_cavity_atomic(params, include_profiles=include_profiles)

    @server.tool(annotations=ro)
    def solve_nonlinear_crystal(params: dict[str, Any], include_tuning: bool = False) -> dict[str, Any]:
        """Solve crystal phase-matching angles (theta, phi), d_eff, walk-off, refractive indices, and acceptance bandwidth
        for KTP, LBO, BBO, BiBO, KDP, DKDP, MgO:PPLN, etc.
        """
        return run_nonlinear_crystal_atomic(params, include_tuning=include_tuning)

    @server.tool(annotations=ro)
    def probe_bench(z_mm: float | list[float] | None = None, stage_uid: str | None = None) -> dict[str, Any]:
        """Probe spot sizes (w_T, w_S, d_1e2, d_FWHM, d90), pump-to-cavity mode overlap, circulating power, and irradiance."""
        return engine.bench.probe(z_mm=z_mm, stage_uid=stage_uid)

    @server.tool(annotations=ro)
    def scan_parameter(
        element_index: int = 0,
        parameter: str = "length_mm",
        start: float = 20.0,
        stop: float = 200.0,
        count: int = 25,
        stage_uid: str | None = None,
    ) -> dict[str, Any]:
        """Run a fast 1D parameter scan on an element of the bench and return stability intervals & compact summary."""
        return run_parameter_scan_atomic(
            engine.bench,
            stage_uid=stage_uid,
            element_index=element_index,
            parameter=parameter,
            start=start,
            stop=stop,
            count=count,
        )

    @server.tool(annotations=ro)
    def analyze_misalignment(params: dict[str, Any]) -> dict[str, Any]:
        """Compute cavity closed-ray trajectory and sensitivity to mirror tilt (µrad) and lens decenter (µm)."""
        return run_misalignment_atomic(params)

    @server.tool(annotations=ro)
    def analyze_coating(params: dict[str, Any]) -> dict[str, Any]:
        """Evaluate thin-film TMM mirror/AR coating reflectance, transmittance, and phase across wavelengths and AOI."""
        return run_coating_atomic(params)

    @server.tool(annotations=ro)
    def lookup_material(query: str = "", wavelength_nm: float | None = None, temperature_c: float = 20.0) -> dict[str, Any]:
        """Search materials, Sellmeier refractive indices n(lambda, T), gain medium presets, and nonlinear crystals
        using relevance-ranked multi-word OR matching.
        """
        return lookup_material_atomic(query=query, wavelength_nm=wavelength_nm, temperature_c=temperature_c)

    @server.tool(annotations=rw)
    def viewer_open(port: int = 0, open_browser: bool = True) -> dict[str, Any]:
        """Open (or sync with) the live local 3D/2D optical bench viewer in the browser."""
        return engine.viewer_open(port=port, open_browser=open_browser)

    return server, engine


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="beamweft-mcp", description="BeamWeft 2.0 Headless MCP stdio server")
    parser.add_argument("--bench", type=str, default=None, help="Optional bench JSON file to preload")
    parser.add_argument("--viewer", action="store_true", help="Automatically open the live 3D/2D viewer")
    parser.add_argument("--port", type=int, default=0, help="Port for live viewer (0 = auto)")
    args = parser.parse_args(argv)
    server, engine = build_fastmcp_server(bench_file=args.bench, auto_viewer=args.viewer, viewer_port=args.port)
    try:
        server.run(transport="stdio")
    finally:
        engine.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
