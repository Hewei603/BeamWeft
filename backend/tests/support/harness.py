"""Scripted model calls exercising real commands, the database and evidence checks."""
import json

from app.agent import service


def plane_cavity(length=50, radius=100):
    return {"mode": "standing_wave", "wavelength_nm": 1064,
            "elements": [{"name": "M1", "kind": "mirror"}, {"name": "air", "kind": "space", "length_mm": length},
                         {"name": "M2", "kind": "mirror", "radius_mm": radius}]}


class ScriptedProvider:
    def __init__(self, script):
        self.script = iter(script)
        self.messages = []

    async def agent_turn(self, instructions, messages, tools):
        self.messages.append(json.loads(json.dumps(messages)))
        step = next(self.script)
        if isinstance(step, Exception):
            raise step
        name, args = step(messages) if callable(step) else step
        return {"items": [], "calls": [{"id": f"c{len(self.messages)}", "name": name, "arguments": json.dumps(args)}],
                "_usage": {"provider": "script", "model": "test", "input_tokens": 10, "output_tokens": 5}}


def finish_with_evidence(messages):
    outputs = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
    ids = [o["tool_call_id"] for o in outputs if o["result"].get("status", "completed") == "completed"]
    return "finish", {"status": "completed", "summary": "已根据实际计算给出结果。", "evidence_tool_call_ids": ids}


def use_script(monkeypatch, script):
    provider = ScriptedProvider(script)
    monkeypatch.setattr(service, "get_ai_provider", lambda: provider)
    return provider
