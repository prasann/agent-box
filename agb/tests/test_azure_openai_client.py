from unittest.mock import Mock, patch

import pytest

from ab.core.azure_openai_client import AzureOpenAIClient
from ab.core.config import Settings
from ab.agents.text.checker import GrammarChecker


@pytest.mark.parametrize(
    ("deployment", "parameters"),
    [
        ("gpt-4o", {"temperature": 0.3, "max_tokens": 1000}),
        ("gpt-5-mini", {"max_completion_tokens": 1000}),
        ("o3-mini", {"max_completion_tokens": 1000}),
    ],
)
def test_chat_uses_supported_parameters(deployment, parameters):
    client = AzureOpenAIClient("https://example.openai.azure.com", deployment)
    response = Mock()
    response.json.return_value = {
        "choices": [{"finish_reason": "stop", "message": {"content": "Corrected text"}}]
    }
    messages = [{"role": "user", "content": "Synthetic text"}]
    with patch.object(client, "_token", return_value="test-token"), patch(
        "requests.post", return_value=response
    ) as post:
        assert client.chat(messages, temperature=0.3) == "Corrected text"
    assert post.call_args.kwargs["json"] == {"messages": messages, **parameters}


@pytest.mark.parametrize(
    ("finish_reason", "content"),
    [("length", "Partial"), ("length", ""), ("content_filter", None), ("stop", " ")],
)
def test_chat_rejects_incomplete_or_empty_output(finish_reason, content):
    client = AzureOpenAIClient("https://example.openai.azure.com", "gpt-5-mini")
    response = Mock()
    response.json.return_value = {
        "choices": [{"finish_reason": finish_reason, "message": {"content": content}}]
    }
    with patch.object(client, "_token", return_value="test-token"), patch(
        "requests.post", return_value=response
    ), pytest.raises(
        RuntimeError,
        match="completion-token limit" if finish_reason == "length" else "complete text response",
    ):
        client.generate("Synthetic text")


@pytest.mark.parametrize("mode", ["fix_grammar", "rewrite"])
@pytest.mark.parametrize(
    "text",
    ["She go yesterday.", ("Synthetic reading. " * 400).strip(), "\u65e5\u672c\u8a9e" * 1500],
    ids=["short", "long", "multibyte"],
)
def test_text_budget_covers_reasoning_and_complete_output(mode, text):
    client = AzureOpenAIClient("https://example.openai.azure.com", "gpt-5-mini")
    checker = GrammarChecker(client, Settings(_env_file=None))

    def completion(url, *, json, **kwargs):
        budget = json["max_completion_tokens"]
        response = Mock()
        complete = budget >= 2000 + len(text.encode("utf-8"))
        response.json.return_value = {
            "choices": [{
                "finish_reason": "stop" if complete else "length",
                "message": {"content": text if complete else ""},
            }]
        }
        return response

    with patch.object(client, "_token", return_value="test-token"), patch(
        "requests.post", side_effect=completion
    ):
        assert getattr(checker, mode)(text) == text


@pytest.mark.parametrize("mode", ["fix_grammar", "rewrite"])
def test_text_budget_is_bounded_for_large_inputs(mode):
    client = Mock()
    client.generate.return_value = "Revised text"
    checker = GrammarChecker(client, Settings(_env_file=None))
    getattr(checker, mode)("\U0001f600" * 50_000)
    assert 4000 <= client.generate.call_args.kwargs["max_tokens"] <= 32_768
