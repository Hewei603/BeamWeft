def test_trial_and_desktop_payloads_include_project_notices():
    from scripts.build_desktop_trial import REPO, runtime_sources

    payload = set(runtime_sources())
    for filename in ("LICENSE", "NOTICE"):
        source = REPO / filename
        assert source in payload
        assert source.read_text(encoding="utf-8").strip()

