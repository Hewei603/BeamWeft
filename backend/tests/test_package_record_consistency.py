"""Both representations of a scientific result must agree on import."""
import json
import zipfile

import pytest

from app.auth.security import Principal
from app.case_package import PackageError, write_package
from app.models import ExperimentCase, GeneratedContent
from app.open_case import open_package


@pytest.mark.parametrize("changed", ["manifest", "standalone", "type", "reordered", "legacy"])
def test_record_consistency(db, tmp_path, changed):
    case = ExperimentCase(title="交接", cavity_type="custom", goal="")
    db.add(case)
    db.flush()
    study = GeneratedContent(case_id=case.id, content_type="scientific_study",
                             content={"output": {"power_w": 1, "radius_mm": .32}})
    db.add(study)
    db.flush()
    original = tmp_path / "source.beamweft"
    write_package(db, case, original, Principal("reviewer", "user"), opening_study_id=study.id)
    member = f"generated/scientific_study-{study.id}.json"
    with zipfile.ZipFile(original) as z:
        files = {key: z.read(key) for key in z.namelist()}
    manifest = json.loads(files["manifest.json"])
    separate = json.loads(files[member])
    if changed == "legacy":
        manifest.pop("package_format")
        manifest.pop("history_sha256")
        files.pop(member)
    else:
        if changed == "manifest":
            manifest["generated_contents"][0]["content"]["output"]["radius_mm"] = .64
        elif changed == "standalone":
            separate["output"]["radius_mm"] = .64
        elif changed == "type":
            separate["output"]["power_w"] = True
        else:
            separate["output"] = dict(reversed(list(separate["output"].items())))
        files[member] = json.dumps(separate)
    files["manifest.json"] = json.dumps(manifest)
    incoming = tmp_path / "received.beamweft"
    with zipfile.ZipFile(incoming, "w") as z:
        for name, value in files.items():
            z.writestr(name, value)
    root = tmp_path / "workspace"
    if changed in {"reordered", "legacy"}:
        _, marker = open_package(incoming, root)
        assert marker["case_id"] == case.id
    else:
        with pytest.raises(PackageError, match="记录不一致"):
            open_package(incoming, root)
        assert list(root.iterdir()) == []
