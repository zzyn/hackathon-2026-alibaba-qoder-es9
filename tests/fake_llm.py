"""A scripted stand-in for the streaming OpenAI-compatible client, for testing the loop without a model."""
import json
from types import SimpleNamespace as NS


class _Stream:
    def __init__(self, chunks):
        self.chunks = chunks

    def __aiter__(self):
        self._it = iter(self.chunks)
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


def _text(t):
    return [NS(choices=[NS(delta=NS(content=t, tool_calls=None))])]


def _calls(calls):
    tcs = [NS(index=i, id=f"call_{i}", function=NS(name=n, arguments=json.dumps(a, ensure_ascii=False)))
           for i, (n, a) in enumerate(calls)]
    return [NS(choices=[NS(delta=NS(content=None, tool_calls=tcs))])]


class FakeClient:
    """script: list of steps; each step is ("tools", [(name, args), …]) or ("text", str) or a callable(messages)->step."""

    def __init__(self, script):
        self.script = list(script)
        self.seen = []
        self.chat = NS(completions=NS(create=self._create))

    async def _create(self, messages, **kw):
        self.seen.append(list(messages))
        step = self.script.pop(0)
        if callable(step):
            step = step(messages)
        kind, payload = step
        return _Stream(_calls(payload) if kind == "tools" else _text(payload))
