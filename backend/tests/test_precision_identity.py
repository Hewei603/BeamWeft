def test_precision_backend_participates_in_receipt_and_cache(monkeypatch):
    import mpmath

    from app import solver_receipt as identity
    from app.physics.tmm import solve_stack

    def receipt():
        return identity.solver_receipt("compute_coating", "builtin", "1", compute=solve_stack)

    prior = receipt()
    assert prior["runtime"]["mpmath"] == mpmath.__version__
    monkeypatch.setitem(identity._RUNTIME, "mpmath", "changed")
    assert prior["sha256"] != receipt()["sha256"]
    assert identity.solver_cache_key(prior) != identity.solver_cache_key(receipt())
