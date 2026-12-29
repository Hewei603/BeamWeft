"""Nonlinear phase slope ±1 THz on a 24 ps triangle exceeds 0.5 THz Nyquist on 256 bins.
Require containment, plus a no-change channel control and convergence on 2048 samples."""

import math
import pytest


@pytest.mark.parametrize(
    "trial,uid,det,n,gamma,p,valid",
    [
        ("constant_name", "P-lab", "P-lab", 512, 0.0, 7500.0, True),
        ("constant_wrong", "P-lab", "fundamental", 512, 0.0, 7500.0, False),
        (
            "undersampled",
            "fundamental",
            "fundamental",
            256,
            2e-5,
            48 * math.pi / 0.02,
            False,
        ),
        (
            "resolved",
            "fundamental",
            "fundamental",
            2048,
            2e-5,
            48 * math.pi / 0.02,
            True,
        ),
        ("identity", "fundamental", "fundamental", 512, 0.0, 7500.0, True),
        ("mismatch", "fundamental", "wrong", 512, 0.0, 7500.0, False),
    ],
)
def test_saved(trial, uid, det, n, gamma, p, valid, client):
    case = client.post("/api/cases", json={"title": "Propagation " + trial}).json()[
        "id"
    ]
    base = f"/api/cases/{case}"
    pulse = dict(
        mode="gnlse",
        waveform=dict(
            time_ns=[-0.128, -0.024, 0, 0.024, 0.128],
            channels=[dict(uid=uid, power_w=[0, 0, p, 0, 0], wavelength_nm=1030.0)],
        ),
        length_mm=1000.0 if gamma else 950.0,
        gamma_per_w_mm=gamma,
        steps=1 if gamma else 3,
        window_fs=256000.0,
        samples=n,
    )
    detector = dict(
        channel_uid=det,
        wavelength_nm=1030.0,
        receiver_label="detector",
        registration="same channel and reference plane",
    )

    def stage(key, method, x):
        return dict(uid=key, kind="study", method=method, label="Same", inputs=x)

    graph = dict(
        title="Same-channel propagation",
        nodes=[
            stage("sense", "waveform_receiver_readout", detector),
            stage("kerr", "ultrafast_pulse_propagation", pulse),
        ],
        edges=[
            dict(
                from_node="kerr",
                from_port="power_waveform",
                to_node="sense",
                to_input="waveform",
                registration="at exit z=0",
            )
        ],
    )
    path = base + "/chains"
    saved = client.post(path, json={"graph": graph})
    row = dict(trial=trial, input=graph, response=saved.json(), code=saved.status_code)
    assert saved.status_code == 200, saved.text[:500]
    url = path + "/" + str(saved.json()["id"])
    run = client.post(url + "/run", json={})
    row.update(run=run.json(), http=run.status_code)
    assert run.status_code == 200, run.text[:400]
    stages = {x["uid"]: x for x in run.json()["nodes"]}
    for name, node in stages.items():
        if node.get("study_run_id"):
            row[name] = client.get(
                base + "/studies/runs/" + str(node["study_run_id"])
            ).json()
    row["reread"] = client.get(url + "/runs/" + str(run.json()["id"])).json()
    row["repeated"] = client.post(url + "/run", json={}).json()
    assert run.json()["status"] == row["reread"]["status"] == row["repeated"]["status"]
    if not valid:
        assert run.json()["status"] != "completed"
        assert stages["sense"]["status"] != "completed"
        return
    assert run.json()["status"] == "completed", stages["sense"]["status"]
    out = row["sense"]["output"]
    assert out["channel_uid"] == uid and out["wavelength_nm"] == 1030
    assert out.get("average_power_w") is None
    assert math.isclose(out["energy_j"], p * 24e-12, rel_tol=1e-10)
    assert math.isclose(out["peak_power_w"], p, rel_tol=1e-10)
