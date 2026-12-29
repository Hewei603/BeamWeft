"""Native tool protocols. Keep reasoning items for stateless Responses continuation."""
import asyncio
import json
from functools import wraps

from .base import ModelTurnError
from .task_budget import retry_guard
from ..observability.usage import attach_usage_payload


class _Truncated(ModelTurnError):
    pass


def _bounded_turn(call):
    @wraps(call)
    async def invoke(provider, instructions, messages, tools, **kwargs):
        rounds = [i for i, message in enumerate(messages) if message["role"] == "assistant"]
        if len(rounds) >= 18:
            cutoff = rounds[-4]
            messages = [(_summarize_output(m) if i < cutoff and m["role"] == "tool" else m)
                        for i, m in enumerate(messages)]
        try:
            return await call(provider, instructions, messages, tools, **kwargs)
        except _Truncated:
            reserve = retry_guard.get()
            if reserve:
                reserve()
            correction = "上次工具参数超过输出上限。减少采样或拆分调用，仅提交本步的完整参数。"
            return await call(provider, instructions + "\n" + correction, messages, tools, **kwargs)
    return invoke


def _summarize_output(message):
    content = message.get("content", "")
    if len(content) <= 3000:
        return message
    try:
        data = json.loads(content)
    except ValueError:
        data = {}
    result = data.get("result") if isinstance(data, dict) else {}
    summary = {k: result[k] for k in ("id", "status", "revision_id", "chain_id", "summary", "message",
                                     "verdict", "best_call_id", "baseline_call_id")
               if isinstance(result, dict) and k in result}
    if summary.get("chain_id") and isinstance(result.get("metrics"), dict):
        summary["metrics"] = {k: v["value"] for k, v in result["metrics"].items()
                              if isinstance(v, dict) and "value" in v}
    call_id = data.get("tool_call_id") if isinstance(data, dict) else None
    if call_id:
        summary["read_full"] = {"tool_call_id": call_id}
    receipt = {"tool_call_id": call_id,
               "result": summary, "archived_characters": len(content)}
    return {**message, "content": json.dumps(receipt, ensure_ascii=False)}


@_bounded_turn
async def openai_turn(provider, instructions, messages, tools, *, reasoning_effort=None):
    inputs = []
    for message in messages:
        if message["role"] == "assistant":
            inputs.extend(message["items"])
        elif message["role"] == "tool":
            inputs.append({"type": "function_call_output", "call_id": message["call_id"],
                           "output": message["content"]})
        else:
            content = [{"type": "input_text", "text": message["content"]}]
            for img in message.get("images", []):
                content.extend([{"type": "input_text", "text": f"Attachment #{img['id']}"},
                                {"type": "input_image", "image_url": img["data_url"]}])
            inputs.append({"role": "user", "content": content})
    response = await asyncio.to_thread(
        provider.client.responses.create, model=provider.model, instructions=instructions,
        input=inputs, tools=[{"type": "function", "name": t["name"], "description": t["description"],
                             "parameters": t["parameters"], "strict": False} for t in tools],
        tool_choice="required", parallel_tool_calls=False, store=False,
        include=["reasoning.encrypted_content"], max_output_tokens=7000, timeout=120,
        **({"reasoning": {"effort": reasoning_effort}} if reasoning_effort else {}),
    )
    if getattr(getattr(response, "incomplete_details", None), "reason", None) == "max_output_tokens":
        raise _Truncated("模型工具调用被截断。")
    if response.status != "completed":
        raise ModelTurnError("模型本轮未完整返回。")
    if any(getattr(block, "type", None) == "refusal" for item in response.output
           if item.type == "message" for block in (getattr(item, "content", None) or [])):
        raise ModelTurnError("模型拒绝了本轮请求。", refused=True)
    result = {"items": [item.model_dump(exclude_none=True) for item in response.output],
              "calls": [{"id": item.call_id, "name": item.name, "arguments": item.arguments}
                        for item in response.output if item.type == "function_call"]}
    usage = response.usage
    return attach_usage_payload(result, provider="openai", model=provider.model,
                                usage={"input_tokens": getattr(usage, "input_tokens", 0),
                                       "output_tokens": getattr(usage, "output_tokens", 0)})


@_bounded_turn
async def anthropic_turn(provider, instructions, messages, tools):
    native = []
    for message in messages:
        role = message["role"]
        if role == "assistant":
            native.append({"role": role, "content": message["items"]})
        elif role == "tool":
            block = {"type": "tool_result", "tool_use_id": message["call_id"], "content": message["content"]}
            if native and native[-1]["role"] == "user":
                native[-1]["content"].append(block)
            else:
                native.append({"role": "user", "content": [block]})
        else:
            blocks = [{"type": "text", "text": message["content"]}]
            for img in message.get("images", []):
                header, data = img["data_url"].split(",", 1)
                blocks.extend([{"type": "text", "text": f"Attachment #{img['id']}"},
                               {"type": "image", "source": {"type": "base64",
                                "media_type": header[5:].split(";")[0], "data": data}}])
            native.append({"role": "user", "content": blocks})
    response = await asyncio.to_thread(
        provider.client.messages.create, model=provider.model, system=instructions, messages=native,
        tools=[{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools],
        tool_choice={"type": "any", "disable_parallel_tool_use": True}, max_tokens=7000, timeout=120,
    )
    if response.stop_reason == "max_tokens":
        raise _Truncated("模型工具调用被截断。")
    if response.stop_reason == "refusal":
        raise ModelTurnError("模型拒绝了本轮请求。", refused=True)
    result = {"items": [item.model_dump(exclude_none=True) for item in response.content],
              "calls": [{"id": item.id, "name": item.name, "arguments": json.dumps(item.input, ensure_ascii=False)}
                        for item in response.content if item.type == "tool_use"]}
    return attach_usage_payload(result, provider="anthropic", model=provider.model,
                                usage={"input_tokens": response.usage.input_tokens,
                                       "output_tokens": response.usage.output_tokens})


@_bounded_turn
async def compatible_turn(provider, instructions, messages, tools):
    """Chat Completions native tools for configured compatible vendor endpoints."""
    native = [{"role": "system", "content": instructions}]
    for message in messages:
        if message["role"] == "assistant":
            native.extend(message["items"])
        elif message["role"] == "tool":
            native.append({"role": "tool", "tool_call_id": message["call_id"], "content": message["content"]})
        else:
            content = [{"type": "text", "text": message["content"]}]
            content.extend({"type": "image_url", "image_url": {"url": i["data_url"]}} for i in message.get("images", []))
            native.append({"role": "user", "content": content if message.get("images") else message["content"]})
    request = dict(model=provider.model, messages=native,
                   tools=[{"type": "function", "function": t} for t in tools],
                   tool_choice="required", max_tokens=7000, timeout=120)
    # A workbench step commits exactly one decision. Some compatible endpoints
    # reject the optional protocol flag. Retry only an explicit parameter error.
    if not getattr(provider, "_serial_flag_unsupported", False):
        request["parallel_tool_calls"] = False
    try:
        response = await asyncio.to_thread(provider.client.chat.completions.create, **request)
    except Exception as exc:
        if ("parallel_tool_calls" not in request or getattr(exc, "status_code", None) not in (400, 422)
                or "parallel_tool_calls" not in str(exc)):
            raise
        provider._serial_flag_unsupported = True
        request.pop("parallel_tool_calls")
        reserve = retry_guard.get()
        if reserve:
            reserve()
        response = await asyncio.to_thread(provider.client.chat.completions.create, **request)
    choice = response.choices[0]
    if getattr(choice.message, "refusal", None) or choice.finish_reason == "content_filter":
        raise ModelTurnError("模型未获准为本轮请求生成答复。", refused=True)
    if choice.finish_reason == "length":
        raise _Truncated("模型工具调用被截断。")
    result = {"items": [choice.message.model_dump(exclude_none=True)],
              "calls": [{"id": c.id, "name": c.function.name, "arguments": c.function.arguments} for c in choice.message.tool_calls or []]}
    return attach_usage_payload(result, provider="openai_compatible", model=provider.model,
                                usage=response.usage.model_dump() if response.usage else {})
