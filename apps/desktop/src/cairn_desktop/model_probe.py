"""Explicit, small real model calls from the native settings dialog; never save credentials."""

import json
import math
import time
from pathlib import Path
from typing import cast

import httpx
from cairn_api.knowledge.answer_protocols import (
    AnswerProtocolError,
    build_answer_request,
    extract_answer_text,
)

from cairn_desktop.models import (
    EmbeddingConnection,
    ModelConnection,
    ModelSettingsError,
    prepare_model_update,
)

PROBE_SCHEMA: dict[str, object] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["ok"],
    "properties": {"ok": {"type": "boolean"}},
}


def probe_connection(
    connection: ModelConnection, *, client: httpx.Client | None = None
) -> dict[str, object]:
    owned = client is None
    client = client or httpx.Client(timeout=20.0, follow_redirects=False, trust_env=False)
    connected = False
    try:
        if isinstance(connection, EmbeddingConnection):
            endpoint = str(connection.base_url).rstrip("/") + "/embeddings"
            headers = {"Authorization": "Bearer " + connection.api_key.get_secret_value()}
            body: dict[str, object] = {
                "model": connection.model,
                "input": ["Cairn 连通性测试"],
                "dimensions": 1024,
            }
        else:
            request = build_answer_request(
                protocol=connection.protocol,
                base_url=str(connection.base_url),
                api_key=connection.api_key.get_secret_value(),
                model=connection.model,
                system_prompt='Return only the JSON object {"ok":true}.',
                user_content="Cairn model connection test",
                answer_schema=PROBE_SCHEMA,
                max_output_tokens=128,
            )
            endpoint, headers, body = request.endpoint, request.headers, request.body
        started = time.monotonic()
        with client.stream("POST", endpoint, headers=headers, json=body) as response:
            connected = True
            if response.status_code != 200:
                hints = {
                    401: "请检查 API Key",
                    403: "请检查模型使用权限",
                    404: "请检查协议、服务基础地址和模型名",
                    429: "请检查额度或请求频率",
                }
                return {
                    "connected": True,
                    "callSucceeded": False,
                    "message": f"服务已响应，调用失败（HTTP {response.status_code}）；"
                    + hints.get(response.status_code, "请检查服务状态")
                    + "。",
                }
            raw = bytearray()
            for chunk in response.iter_bytes():
                if len(raw) + len(chunk) > 256 * 1024 or time.monotonic() - started > 20:
                    return {
                        "connected": True,
                        "callSucceeded": False,
                        "message": "服务已响应，但返回内容过大或超时。",
                    }
                raw.extend(chunk)
        payload: object = json.loads(raw)
        if isinstance(connection, EmbeddingConnection):
            if not isinstance(payload, dict):
                raise TypeError("invalid embedding payload")
            raw_data = cast(dict[object, object], payload)["data"]
            if not isinstance(raw_data, list):
                raise TypeError("invalid embedding data list")
            data = cast(list[object], raw_data)
            first = data[0]
            if not isinstance(first, dict):
                raise TypeError("invalid embedding item")
            first_item = cast(dict[object, object], first)
            raw_vector = first_item["embedding"]
            if not isinstance(raw_vector, list):
                raise TypeError("invalid embedding vector")
            vector = cast(list[object], raw_vector)
            valid = (
                len(data) == 1
                and first_item["index"] == 0
                and len(vector) == 1024
                and all(
                    isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                    for v in vector
                )
            )
        else:
            text = extract_answer_text(protocol=connection.protocol, payload=payload)
            decoded: object = json.loads(text)
            if isinstance(decoded, dict):
                decoded_map = cast(dict[object, object], decoded)
                valid = set(decoded_map) == {"ok"} and decoded_map["ok"] is True
            else:
                valid = False
        return {
            "connected": True,
            "callSucceeded": valid,
            "message": "服务连通，实际调用成功"
            + ("（1024维）" if isinstance(connection, EmbeddingConnection) else "")
            + "；配置尚未保存。"
            if valid
            else "服务已响应，但返回格式或向量维数不符合要求；请检查协议和模型。",
        }
    except httpx.TimeoutException:
        return {
            "connected": connected,
            "callSucceeded": False,
            "message": "调用超时；请检查网络或服务响应时间。",
        }
    except httpx.HTTPError:
        return {
            "connected": connected,
            "callSucceeded": False,
            "message": "网络请求失败；请检查服务地址、网络连接和 TLS 证书。",
        }
    except (ValueError, KeyError, TypeError, IndexError, OverflowError, AnswerProtocolError):
        return {
            "connected": connected,
            "callSucceeded": False,
            "message": "服务已响应，但返回格式不符合所选协议；请检查协议和模型。",
        }
    finally:
        if owned:
            client.close()


def probe_model_settings(directory: Path, payload: object) -> dict[str, object]:
    if not isinstance(payload, dict):
        raise ModelSettingsError("测试请求格式无效。")
    request = cast(dict[object, object], payload)
    if set(request) != {"configuration", "kind", "modelId"}:
        raise ModelSettingsError("测试请求格式无效。")
    models = prepare_model_update(directory, request["configuration"])
    connection: ModelConnection | None
    if request["kind"] == "embedding":
        connection = models.embedding
    elif request["kind"] == "answer":
        connection = next(
            (item for item in models.answer_models if item.id == request["modelId"]), None
        )
    else:
        raise ModelSettingsError("请选择要测试的模型用途。")
    if connection is None:
        raise ModelSettingsError("请先填写并启用要测试的模型。")
    return probe_connection(connection)
