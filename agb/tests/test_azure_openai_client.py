from unittest.mock import Mock, patch

import pytest

from ab.core.azure_openai_client import AzureOpenAIClient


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
    ), pytest.raises(RuntimeError, match="complete text response"):
        client.generate("Synthetic text")
