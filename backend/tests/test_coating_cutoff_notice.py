"""An explicit numeric cutoff differs from a matched path near grazing."""
import math

import pytest

from app.physics.coating_tool import evaluate_coating


@pytest.mark.parametrize("pol", ["s", "p"])
def test_prescribed_cutoff_and_matched_path_are_distinguished(pol):
    def evaluate(angle, ns):
        result = evaluate_coating({
            "mode": "exact_stack", "polarization": pol, "aoi_deg": angle,
            "query_wavelengths_nm": [633], "stack": {"incident": 1.5, "substrate": ns, "layers": []},
        })
        assert result["status"] == "completed"
        return result["query_results"][0]["T"], result["warnings"]

    incident = 1.5
    index = incident * math.sin(math.radians(45.))
    t, warnings = evaluate(45., index)
    assert t == 0.
    assert any("临界" in w for w in warnings)
    # Changing the actual exit medium by a single representable step matters.
    assert evaluate(45., math.nextafter(index, math.inf))[0] > 0.
    assert evaluate(45., math.nextafter(index, 0.))[0] == 0.
    t, warnings = evaluate(89.9999999, incident)
    assert t == pytest.approx(1, abs=2e-14, rel=0)
    assert not any("临界" in w for w in warnings)

