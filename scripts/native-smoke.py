#!/usr/bin/env python3
"""End-to-end check of the native bridge: dlopen the cdylib, start it through the
Sunbird native ABI, act as the JS plugin through the poll/result exports, and drive
the real MCP server over HTTP."""

import ctypes
import hashlib
import json
import socket
import sys
import threading
import time
import urllib.error
import urllib.request

REPLY = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.POINTER(ctypes.c_ubyte), ctypes.c_size_t)


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def invoke(lib, name, payload=""):
    fn = getattr(lib, name)
    fn.restype = None
    fn.argtypes = [ctypes.c_void_p, ctypes.c_size_t, REPLY, ctypes.c_void_p]
    chunks = []

    @REPLY
    def reply(_slot, data, length):
        chunks.append(ctypes.string_at(data, length))

    encoded = payload.encode("utf-8")
    buf = (ctypes.c_ubyte * max(1, len(encoded)))()
    if encoded:
        ctypes.memmove(buf, encoded, len(encoded))
    fn(ctypes.cast(buf, ctypes.c_void_p), len(encoded), reply, None)
    text = b"".join(chunks).decode("utf-8")
    return json.loads(text)


def http(method, url, headers=None, body=None, timeout=10):
    request = urllib.request.Request(
        url, data=body, headers=headers or {}, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read().decode("utf-8")


def json_of(text):
    text = text.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        payload = None
        for line in reversed(text.splitlines()):
            if line.startswith("data: "):
                candidate = line[6:].strip()
                if not candidate:
                    continue
                try:
                    payload = json.loads(candidate)
                    break
                except json.JSONDecodeError:
                    continue
        if payload is None:
            raise AssertionError(f"no JSON in response: {text}")
        return payload


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: native-smoke.py <libsunbird_mcp.so>")
    lib = ctypes.CDLL(sys.argv[1])
    lib.sunbird_native_init.restype = ctypes.c_int
    lib.sunbird_native_init.argtypes = [ctypes.c_void_p]
    lib.sunbird_native_unload.restype = None
    lib.sunbird_native_unload.argtypes = []
    assert lib.sunbird_native_init(None) == 0

    port = free_port()
    base = f"http://127.0.0.1:{port}"
    token = "sbmcp_test_key_123"
    verifier = hashlib.sha256(token.encode()).hexdigest()
    started = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": port, "keys": [{"name": "test", "verifier": verifier}]}),
    )
    assert started.get("ok") is True, started
    assert started["port"] == port, started

    # API-key auth at the MCP boundary.
    status, _, _ = http("GET", f"{base}/health")
    assert status == 401, status
    status, _, _ = http("GET", f"{base}/health", {"Authorization": "Bearer wrong"})
    assert status == 401, status
    status, _, body = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 200, (status, body)
    health = json.loads(body)
    assert health["keys"] == 1 and health["tools"] == 19, health

    # MCP initialize without a key is refused, with a key gets a session.
    init_payload = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "native-smoke", "version": "1"},
        },
    }).encode()
    status, _, _ = http("POST", f"{base}/mcp", {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}, init_payload)
    assert status == 401, status

    auth = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    status, headers, body = http("POST", f"{base}/mcp", auth, init_payload)
    assert status == 200, (status, body)
    session = headers.get("mcp-session-id") or headers.get("Mcp-Session-Id")
    assert session, headers
    protocol = json_of(body)["result"]["protocolVersion"]
    session_headers = dict(auth)
    session_headers["mcp-session-id"] = session
    session_headers["mcp-protocol-version"] = protocol
    status, _, body = http(
        "POST",
        f"{base}/mcp",
        session_headers,
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}).encode(),
    )
    assert status < 300, (status, body)

    status, _, body = http(
        "POST",
        f"{base}/mcp",
        session_headers,
        json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}).encode(),
    )
    assert status == 200, (status, body)
    tools = [tool["name"] for tool in json_of(body)["result"]["tools"]]
    assert len(tools) == 19, tools
    assert tools[:3] == ["discord", "ui", "messages"], tools

    # Act as the JS plugin while the MCP call is in flight.
    seen = []
    stop = threading.Event()

    def poller():
        while not stop.is_set():
            op = invoke(lib, "sunbird_mcp_next")
            if isinstance(op, dict) and "id" in op:
                seen.append(op)
                result = {
                    "id": op["id"],
                    "ok": True,
                    "value": {"status": 200, "ok": True, "body": {"id": "7", "username": "tester"}},
                }
                posted = invoke(lib, "sunbird_mcp_result", json.dumps(result))
                assert posted.get("ok") is True, posted
                return
            time.sleep(0.005)

    thread = threading.Thread(target=poller, daemon=True)
    thread.start()
    status, _, body = http(
        "POST",
        f"{base}/mcp",
        session_headers,
        json.dumps({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "discord", "arguments": {"method": "get", "path": "/users/@me"}},
        }).encode(),
    )
    thread.join(timeout=5)
    stop.set()
    assert status == 200, (status, body)
    result = json_of(body)["result"]
    assert result["isError"] is False, result
    answer = json.loads(result["content"][0]["text"])
    assert answer == {"status": 200, "ok": True, "body": {"id": "7", "username": "tester"}}, answer
    assert seen and seen[0]["op"] == "call" and seen[0]["args"]["path"] == "discord.get", seen

    # Invalid arguments come back as a Tool error, not a crash.
    status, _, body = http(
        "POST",
        f"{base}/mcp",
        session_headers,
        json.dumps({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "discord", "arguments": {"method": "get"}},
        }).encode(),
    )
    bad = json_of(body)["result"]
    assert bad["isError"] is True and "path" in bad["content"][0]["text"], bad

    # Replacing the verifier list revokes the old key and accepts the new one.
    other = "sbmcp_other_key_456"
    other_verifier = hashlib.sha256(other.encode()).hexdigest()
    replaced = invoke(
        lib,
        "sunbird_mcp_set_keys",
        json.dumps({"keys": [{"name": "other", "verifier": other_verifier}]}),
    )
    assert replaced == {"ok": True, "count": 1}, replaced
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 401, status
    status, _, body = http("GET", f"{base}/health", {"Authorization": f"Bearer {other}"})
    assert status == 200, (status, body)

    lib.sunbird_native_unload()
    try:
        http("GET", f"{base}/health", {"Authorization": f"Bearer {other}"}, timeout=1)
        raise AssertionError("server still answers after unload")
    except urllib.error.URLError:
        pass
    print("smoke: PASS")


if __name__ == "__main__":
    main()
