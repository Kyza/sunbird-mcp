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


def invoke_raw(lib, name, payload=b"", declared_length=None):
    """Calls one native export and returns the single raw reply.

    `payload=None` passes a null pointer; `declared_length` lets a test claim a
    different length than the buffer actually has.
    """
    fn = getattr(lib, name)
    fn.restype = None
    fn.argtypes = [ctypes.c_void_p, ctypes.c_size_t, REPLY, ctypes.c_void_p]
    chunks = []
    replies = []

    @REPLY
    def reply(_slot, data, length):
        replies.append(ctypes.string_at(data, length) if length else b"")

    if payload is None:
        ptr = None
        length = 0 if declared_length is None else declared_length
    else:
        if isinstance(payload, str):
            payload = payload.encode("utf-8")
        length = len(payload) if declared_length is None else declared_length
        buf = (ctypes.c_ubyte * max(1, len(payload)))()
        if payload:
            ctypes.memmove(buf, payload, len(payload))
        ptr = ctypes.cast(buf, ctypes.c_void_p)
    fn(ptr, length, reply, None)
    assert len(replies) == 1, f"{name} must reply exactly once, got {len(replies)}"
    chunks.append(replies[0])
    return b"".join(chunks)


def invoke(lib, name, payload=b""):
    return json.loads(invoke_raw(lib, name, payload).decode("utf-8"))


def http(method, url, headers=None, body=None, timeout=10):
    request = urllib.request.Request(
        url, data=body, headers=headers or {}, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            headers = {key.lower(): value for key, value in response.headers.items()}
            return response.status, headers, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        headers = {key.lower(): value for key, value in error.headers.items()}
        return error.code, headers, error.read().decode("utf-8")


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


def assert_unreachable(base, token):
    try:
        status, _, body = http(
            "GET", f"{base}/health", {"Authorization": f"Bearer {token}"}, timeout=1
        )
    except (urllib.error.URLError, ConnectionError, TimeoutError):
        return
    raise AssertionError(f"server still answers after stop: {status} {body}")


def verifier_for(token):
    return hashlib.sha512(token.encode()).hexdigest()


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: native-smoke.py <libsunbird_mcp.so>")
    lib = ctypes.CDLL(sys.argv[1])
    lib.sunbird_native_init.restype = ctypes.c_int
    lib.sunbird_native_init.argtypes = [ctypes.c_void_p]
    lib.sunbird_native_unload.restype = None
    lib.sunbird_native_unload.argtypes = []
    assert lib.sunbird_native_init(None) == 0

    # Before start: status is not running, next is null, stop is idempotent.
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": False,
        "port": None,
        "keys": 0,
    }
    assert invoke(lib, "sunbird_mcp_next") is None
    assert invoke(lib, "sunbird_mcp_stop") == {"ok": True}

    # Invalid arguments and malformed configs use the failure shape and never start a server.
    for payload in ["", "not json", "{", '{"port":70000}']:
        failed = invoke(lib, "sunbird_mcp_start", payload)
        assert failed.get("ok") is False and "error" in failed, failed
    failed = invoke(lib, "sunbird_mcp_start", b"\xff\xfe")
    assert failed.get("ok") is False and "error" in failed, failed
    failed = json.loads(invoke_raw(lib, "sunbird_mcp_start", None).decode())
    assert failed.get("ok") is False and "error" in failed, failed
    failed = json.loads(invoke_raw(lib, "sunbird_mcp_start", None, 5).decode())
    assert failed.get("ok") is False and "error" in failed, failed
    failed = json.loads(invoke_raw(lib, "sunbird_mcp_start", None, 2**64 - 1).decode())
    assert failed.get("ok") is False and "error" in failed, failed

    failed = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"keys": [{"name": "bad", "verifier": "abcd"}]}),
    )
    assert failed.get("ok") is False and "128 hex digits" in failed["error"], failed

    failed = invoke(lib, "sunbird_mcp_set_keys", json.dumps({"keys": []}))
    assert failed.get("ok") is False and "not started" in failed["error"], failed
    failed = invoke(lib, "sunbird_mcp_result", "not json")
    assert failed.get("ok") is False and "invalid result" in failed["error"], failed
    failed = invoke(lib, "sunbird_mcp_result", json.dumps({"id": "x", "ok": True}))
    assert failed.get("ok") is False and "not started" in failed["error"], failed
    assert invoke(lib, "sunbird_mcp_status")["running"] is False

    # A port already held by someone else fails with a clear error and leaves the bridge stopped.
    occupied = socket.socket()
    occupied.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    occupied.bind(("127.0.0.1", 0))
    occupied.listen(1)
    busy_port = occupied.getsockname()[1]
    failed = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": busy_port, "keys": []}),
    )
    assert failed.get("ok") is False, failed
    assert f"127.0.0.1:{busy_port}" in failed["error"], failed
    assert invoke(lib, "sunbird_mcp_status")["running"] is False
    occupied.close()

    port = free_port()
    base = f"http://127.0.0.1:{port}"
    token = "sbmcp_test_key_123"
    started = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": port, "keys": [{"name": "test", "verifier": verifier_for(token)}]}),
    )
    assert started == {
        "ok": True,
        "port": port,
        "url": f"http://127.0.0.1:{port}/mcp",
        "keys": 1,
    }, started
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": True,
        "port": port,
        "keys": 1,
    }

    # API-key auth at the MCP boundary.
    status, headers, body = http("GET", f"{base}/health")
    assert status == 401, (status, body)
    assert headers.get("www-authenticate") == "Bearer", headers
    assert json.loads(body) == {"error": "unauthorized"}, body
    status, _, _ = http("GET", f"{base}/health", {"Authorization": "Bearer wrong"})
    assert status == 401, status
    status, _, _ = http("GET", f"{base}/health", {"Authorization": "Basic " + token})
    assert status == 401, status
    status, _, body = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 200, (status, body)
    health = json.loads(body)
    assert health["keys"] == 1 and health["tools"] == 19 and health["port"] == port, health

    # A bad start config while running leaves the current server and keys untouched.
    failed = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": port, "keys": [{"name": "bad", "verifier": "zz"}]}),
    )
    assert failed.get("ok") is False, failed
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 200, status
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 200, status

    # Replacing the verifier list with an invalid one is refused; an empty list fails closed.
    failed = invoke(
        lib,
        "sunbird_mcp_set_keys",
        json.dumps({"keys": [{"name": "bad", "verifier": "zz"}]}),
    )
    assert failed.get("ok") is False, failed
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 200, status
    assert invoke(lib, "sunbird_mcp_set_keys", json.dumps({"keys": []})) == {
        "ok": True,
        "count": 0,
    }
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 401, status
    assert invoke(lib, "sunbird_mcp_status")["keys"] == 0
    assert invoke(
        lib,
        "sunbird_mcp_set_keys",
        json.dumps({"keys": [{"name": "test", "verifier": verifier_for(token)}]}),
    ) == {"ok": True, "count": 1}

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
    replaced = invoke(
        lib,
        "sunbird_mcp_set_keys",
        json.dumps({"keys": [{"name": "other", "verifier": verifier_for(other)}]}),
    )
    assert replaced == {"ok": True, "count": 1}, replaced
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {token}"})
    assert status == 401, status
    status, _, body = http("GET", f"{base}/health", {"Authorization": f"Bearer {other}"})
    assert status == 200, (status, body)

    # Starting again on the same port replaces the server (reload in place).
    reloaded_key = "sbmcp_reloaded_key_789"
    restarted = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({
            "port": port,
            "keys": [{"name": "reloaded", "verifier": verifier_for(reloaded_key)}],
        }),
    )
    assert restarted == {
        "ok": True,
        "port": port,
        "url": f"http://127.0.0.1:{port}/mcp",
        "keys": 1,
    }, restarted
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {other}"})
    assert status == 401, status
    status, _, _ = http("GET", f"{base}/health", {"Authorization": f"Bearer {reloaded_key}"})
    assert status == 200, status
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": True,
        "port": port,
        "keys": 1,
    }

    # Stop releases the port, is idempotent, and status reflects it.
    assert invoke(lib, "sunbird_mcp_stop") == {"ok": True}
    assert_unreachable(base, reloaded_key)
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": False,
        "port": None,
        "keys": 0,
    }
    assert invoke(lib, "sunbird_mcp_stop") == {"ok": True}

    # Init is safe to call again (Sunbird calls it on reload), and port 0 reports the real port.
    assert lib.sunbird_native_init(None) == 0
    ephemeral = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": 0, "keys": [{"name": "ephemeral", "verifier": verifier_for(reloaded_key)}]}),
    )
    assert ephemeral.get("ok") is True, ephemeral
    actual_port = ephemeral["port"]
    assert actual_port != 0, ephemeral
    assert ephemeral["url"] == f"http://127.0.0.1:{actual_port}/mcp", ephemeral
    status, _, body = http(
        "GET",
        f"http://127.0.0.1:{actual_port}/health",
        {"Authorization": f"Bearer {reloaded_key}"},
    )
    assert status == 200, (status, body)
    assert invoke(lib, "sunbird_mcp_status")["port"] == actual_port

    lib.sunbird_native_unload()
    assert_unreachable(f"http://127.0.0.1:{actual_port}", reloaded_key)
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": False,
        "port": None,
        "keys": 0,
    }

    # A Sunbird reload calls init again after unload; the same port can be bound again.
    assert lib.sunbird_native_init(None) == 0
    reloaded = invoke(
        lib,
        "sunbird_mcp_start",
        json.dumps({"port": actual_port, "keys": [{"name": "after-unload", "verifier": verifier_for(reloaded_key)}]}),
    )
    assert reloaded.get("ok") is True, reloaded
    status, _, body = http(
        "GET",
        f"http://127.0.0.1:{actual_port}/health",
        {"Authorization": f"Bearer {reloaded_key}"},
    )
    assert status == 200, (status, body)
    lib.sunbird_native_unload()
    assert_unreachable(f"http://127.0.0.1:{actual_port}", reloaded_key)
    lib.sunbird_native_unload()
    assert invoke(lib, "sunbird_mcp_status") == {
        "ok": True,
        "running": False,
        "port": None,
        "keys": 0,
    }
    print("smoke: PASS")


if __name__ == "__main__":
    main()
