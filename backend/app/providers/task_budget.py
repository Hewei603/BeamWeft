"""Per-task token governor shared by decisions, reviews, extraction and retries."""
from __future__ import annotations

from contextvars import ContextVar

# Carries the in-flight reservation across awaitables, never across tasks.
retry_guard = ContextVar("agent_retry_guard", default=None)


class BudgetLimit(RuntimeError):
    """The next request does not fit. Keep the committed scientific evidence."""


class TaskBudget:
    """Always measure usage. Enforce a cumulative cap only when requested."""

    def __init__(self, limit=None):
        self.limit = limit
        self.input = self.output = self.calls = self.estimated = 0
        self.stopped = False

    def reserve(self, predicted, output):
        if self.stopped or (self.limit is not None and self.input + self.output + predicted + output > self.limit):
            self.stopped = True
            raise BudgetLimit("已暂停后续模型请求。")
        self.calls += 1
        self.input += predicted
        self.output += output
        self.estimated += 1

    def settle(self, predicted, output, usage):
        # Missing metering is accounted conservatively, not reported as free.
        if usage.get("input_tokens") and usage.get("output_tokens") is not None:
            self.input += usage["input_tokens"] - predicted
            self.output += usage["output_tokens"] - output
            self.estimated -= 1

    def receipt(self):
        return {"limit":self.limit, "input":self.input, "output":self.output, "calls":self.calls,
                "estimated_calls":self.estimated, "stopped":self.stopped}


class MeteredProvider:
    """Wrap a task-local client and account for every model operation."""

    def __init__(self, provider, budget, estimate):
        self.provider, self.budget, self.estimate = provider, budget, estimate
        # The factory constructs one client per task. Disable the SDK's
        # hidden network retries, keeping only accounted protocol retries.
        client = getattr(provider, "client", None)
        if client is not None and hasattr(client, "max_retries"):
            client.max_retries = 0

    async def agent_turn(self, instructions, messages, tools):
        image_count = sum(len(m.get("images", [])) for m in messages)
        text = [{k:v for k, v in m.items() if k != "images"} for m in messages]
        predicted = (self.estimate(instructions) + self.estimate(text) + self.estimate(tools)
                     + 12 * (len(messages) + len(tools)) + 2048 * image_count)
        # All native tool adapters cap the answer at 7000. Charge every
        # retry before sending it, even when a truncated response lacks usage.
        def before_attempt():
            self.budget.reserve(predicted, 7000)
        before_attempt()
        token = retry_guard.set(before_attempt)
        try:
            turn = await self.provider.agent_turn(instructions, messages, tools)
            self.budget.settle(predicted, 7000, turn.get("_usage") or {})
            return turn
        finally:
            retry_guard.reset(token)

    async def extract_design_facts(self, context, images):
        predicted = self.estimate(context) + 2048 * (1 + len(images))
        self.budget.reserve(predicted, 8000)
        result = await self.provider.extract_design_facts(context, images)
        self.budget.settle(predicted, 8000, result.get("_usage") or {})
        return result
