"""Release check for tuple arity in a homogeneous grazing-incidence stack."""
import importlib.util
from pathlib import Path
import shutil

import numpy as np
import pytest

from app.physics import tmm


@pytest.mark.parametrize("angle", [-90., 90.])
@pytest.mark.parametrize("pol", ["s", "p"])
def test_matched_grazing_keeps_amplitudes_optional(angle, pol):
    args = (np.array([1.5 + 0j]), np.array([97.]), 1031., angle, pol, 1.5, 1.5)
    assert tmm.solve_RT(*args) == (0., 1., 0.)
    assert tmm.solve_RT(*args, amplitudes=True) == (0., 1., 0., 0j, 1 + 0j)


@pytest.mark.skipif(importlib.util.find_spec("Cython") is None, reason="Cython release dependency unavailable")
def test_tmm_cython_translates_in_release_mode(tmp_path):
    from Cython.Build import cythonize

    source = tmp_path / "tmm.py"
    shutil.copyfile(Path(__file__).resolve().parents[1] / "app/physics/tmm.py", source)
    cythonize(str(source), quiet=True, compiler_directives={
        "language_level": 3, "annotation_typing": False, "infer_types": False, "binding": True,
    })
    assert source.with_suffix(".c").stat().st_size > 0
