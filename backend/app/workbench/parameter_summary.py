"""Readable numerical inputs taken from the frozen solver record, never model prose."""
import math


def numerical_input_summary(inputs, schema, *, authored=None, connections=None):
    rows = []
    missing = object()

    def resolve(spec, depth=0):
        if depth > 12:
            return {}
        ref = spec.get("$ref", "")
        if ref.startswith("#/"):
            target = schema
            for part in ref[2:].split("/"):
                target = target.get(part.replace("~1", "/").replace("~0", "~"), {})
            return {**resolve(target, depth+1), **{k:v for k,v in spec.items() if k != "$ref"}}
        return spec

    def add(value, spec, path, label, supplied, linked, depth=0):
        if depth > 8:
            return
        spec = resolve(spec)
        variants = [resolve(v) for v in [*spec.get("anyOf", []), *spec.get("oneOf", [])]]
        if isinstance(value, dict):
            def matches_branch(candidate):
                properties = candidate.get("properties", {})
                if not properties:
                    return False
                for key, declaration in properties.items():
                    declared = resolve(declaration)
                    if key in value and (("const" in declared and value[key] != declared["const"])
                        or ("enum" in declared and value[key] not in declared["enum"])):
                        return False
                return True
            candidates = [v for v in [spec, *variants] if matches_branch(v)]
            object_spec = max(candidates, key=lambda v:len(set(value) & set(v["properties"])), default={})
            # Only schema-defined nested properties are engineering parameters.
            for key, child in object_spec.get("properties", {}).items():
                if key in value:
                    child = resolve(child)
                    add(value[key], child, path+"."+key, label+" · "+(child.get("title") or key),
                        supplied.get(key, missing) if isinstance(supplied,dict) else missing, linked, depth+1)
            return
        if isinstance(value, list) and 0 < len(value) <= 32 and any(isinstance(v,dict) for v in value):
            array_spec = next((v for v in [spec, *variants] if v.get("items")), {})
            for index, child in enumerate(value):
                add(child, array_spec.get("items", {}), path+"."+str(index), label+f" [{index+1}]",
                    supplied[index] if isinstance(supplied,list) and index<len(supplied) else missing, linked, depth+1)
            return
        scalar = type(value) in (int, float) and math.isfinite(value)
        series = isinstance(value, list) and 0 < len(value) <= 32 and all(
            type(item) in (int, float) and math.isfinite(item) for item in value)
        # Free text, originals and arbitrary objects belong in the full record;
        # this table is for parameters, not copied documents or possible secrets.
        choices = spec.get("enum", [])
        if "const" in spec:
            choices = [*choices, spec["const"]]
        for variant in variants:
            choices = [*choices, *variant.get("enum", [])]
        if not (scalar or series or type(value) is bool or (isinstance(value, str) and value in choices)):
            return
        origin = "关联记录" if linked else "历史记录" if authored is None else "本次提供" if supplied is not missing else "方法默认"
        rows.append({"field": path, "label": label, "value": value, "origin": origin})

    for key, value in inputs.items():
        spec = resolve(schema.get("properties", {}).get(key, {}))
        add(value, spec, key, spec.get("title") or key,
            authored.get(key, missing) if isinstance(authored,dict) else missing, key in (connections or {}))
    return rows


def frozen_input_summary(record):
    """Upgrade presentation of an immutable record without inventing its authored fields."""
    rows = numerical_input_summary(record.get("inputs", {}), record.get("definition", {}).get("inputs", {}),
                                   connections=record.get("connections"))
    previous = {row["field"]:row for row in record.get("input_summary", [])}
    return [{**row, "origin":previous.get(row["field"], {}).get("origin", row["origin"])} for row in rows]
