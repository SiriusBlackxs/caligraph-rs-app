#!/usr/bin/env python3
"""Companion Linux Unix Domain Socket AI Bridge for caligraph-rs.

Listens on a private Unix Domain Socket (`$XDG_RUNTIME_DIR/caligraph-ai.sock`
or `/tmp/caligraph-ai-<uid>.sock` with mode 0600) for newline-delimited JSON
payloads (`caligraph-ai-v1`), detects bounding-box proportions and sends stroke
clusters to Gemini (`GEMINI_API_KEY`) when configured.
"""

import json
import os
import re
import socket
import statistics
import sys
import urllib.error
import urllib.request

DEFAULT_SOCK_DIR = os.environ.get("XDG_RUNTIME_DIR") or "/tmp"
DEFAULT_SOCK_NAME = (
    "caligraph-ai.sock"
    if os.environ.get("XDG_RUNTIME_DIR")
    else f"caligraph-ai-{os.getuid()}.sock"
)
SOCK_PATH = os.environ.get(
    "CALIGRAPH_AI_SOCK", os.path.join(DEFAULT_SOCK_DIR, DEFAULT_SOCK_NAME)
)
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
_RAW_MODEL = os.environ.get("CALIGRAPH_GEMINI_MODEL", "gemini-2.5-flash").strip()
GEMINI_MODEL = (
    _RAW_MODEL if re.fullmatch(r"[a-zA-Z0-9._-]{3,64}", _RAW_MODEL) else "gemini-2.5-flash"
)
MAX_REQUEST_BYTES = 4 * 1024 * 1024
CLIENT_TIMEOUT_SEC = 10.0
ALLOWED_ROLES = {
    "x_height",
    "ascender",
    "descender",
    "cap",
    "operator",
    "accent_dot",
    "diagram",
}


def stroke_bounds(pts):
    valid = [
        p
        for p in pts
        if isinstance(p, (list, tuple))
        and len(p) >= 2
        and isinstance(p[0], (int, float))
        and isinstance(p[1], (int, float))
    ]
    if not valid:
        return 0.0, 0.0, 0.0, 0.0
    xs = [p[0] for p in valid]
    ys = [p[1] for p in valid]
    return min(xs), min(ys), max(xs), max(ys)


def sanitize_recognized_text(raw):
    if not isinstance(raw, str):
        return None
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", raw).strip()[:240]
    return cleaned or None


def fallback_geometric_analysis(payload):
    strokes = payload.get("strokes", [])
    if not isinstance(strokes, list):
        strokes = []
    heights = []
    meta = []
    for st in strokes:
        if not isinstance(st, dict):
            continue
        sid = st.get("id")
        pts = st.get("points", [])
        if not isinstance(sid, int) or not isinstance(pts, list) or len(pts) < 2:
            continue
        x0, y0, x1, y1 = stroke_bounds(pts)
        h = max(y1 - y0, 1.0)
        w = max(x1 - x0, 1.0)
        heights.append(h)
        meta.append((sid, w, h))

    med_h = statistics.median(heights) if heights else 28.0
    corrections = []
    for sid, w, h in meta:
        oversized = h > med_h * 1.45
        role = "operator" if w > h * 2.3 and h < med_h * 0.45 else "x_height"
        corrections.append(
            {
                "id": sid,
                "glyph": "",
                "role": role,
                "oversized_or_misplaced": oversized,
                "target_height_ratio": 0.55 if role == "operator" else 1.0,
            }
        )
    return {
        "cluster_id": payload.get("cluster_id", 0),
        "recognized_text": None,
        "latex": None,
        "confidence": 0.65,
        "stroke_corrections": corrections,
    }


def sanitize_corrections(raw_list, valid_ids):
    if not isinstance(raw_list, list):
        return []
    cleaned = []
    for item in raw_list[:40]:
        if not isinstance(item, dict):
            continue
        sid = item.get("id")
        if not isinstance(sid, int) or sid not in valid_ids:
            continue
        role = item.get("role", "x_height")
        if role not in ALLOWED_ROLES:
            role = "x_height"
        glyph = str(item.get("glyph", ""))[:4].strip()
        ratio = item.get("target_height_ratio", 1.0)
        try:
            ratio_num = max(0.1, min(3.0, float(ratio)))
        except (TypeError, ValueError):
            ratio_num = 1.0
        cleaned.append(
            {
                "id": sid,
                "glyph": glyph,
                "role": role,
                "oversized_or_misplaced": bool(item.get("oversized_or_misplaced", False)),
                "target_height_ratio": round(ratio_num, 3),
            }
        )
    return cleaned


def query_gemini(payload):
    if not GEMINI_API_KEY:
        return fallback_geometric_analysis(payload)

    raw_strokes = payload.get("strokes", [])
    if not isinstance(raw_strokes, list):
        return fallback_geometric_analysis(payload)

    strokes = raw_strokes[:40]
    summary = []
    valid_ids = set()
    for st in strokes:
        if not isinstance(st, dict):
            continue
        sid = st.get("id")
        pts = st.get("points", [])
        if not isinstance(sid, int) or not isinstance(pts, list) or not pts:
            continue
        x0, y0, x1, y1 = stroke_bounds(pts)
        valid_ids.add(sid)
        summary.append(
            {
                "id": sid,
                "min_x": round(x0, 1),
                "min_y": round(y0, 1),
                "max_x": round(x1, 1),
                "max_y": round(y1, 1),
                "points": [[round(p[0], 1), round(p[1], 1)] for p in pts[:20]],
            }
        )

    if not summary:
        return fallback_geometric_analysis(payload)

    prompt = (
        "Analyze these handwritten strokes (ids + sampled coordinates). "
        "Infer recognized_text and return JSON matching keys: "
        "recognized_text (string), stroke_corrections (array of "
        "{id, glyph (1 char), role (x_height|ascender|descender|cap|operator|accent_dot|diagram), "
        "oversized_or_misplaced (bool), target_height_ratio (number)}).\n"
        + json.dumps(summary)
    )

    body = json.dumps(
        {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json"},
        }
    ).encode("utf-8")

    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{GEMINI_MODEL}:generateContent"
    )
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(text)
            return {
                "cluster_id": payload.get("cluster_id", 0),
                "recognized_text": sanitize_recognized_text(parsed.get("recognized_text")),
                "latex": None,
                "confidence": 0.92,
                "stroke_corrections": sanitize_corrections(
                    parsed.get("stroke_corrections", []), valid_ids
                ),
            }
    except (urllib.error.URLError, KeyError, json.JSONDecodeError, TimeoutError) as exc:
        print(f"[caligraph-ai-daemon] Gemini fallback: {exc}", file=sys.stderr)
        return fallback_geometric_analysis(payload)


def main():
    if os.path.exists(SOCK_PATH):
        os.unlink(SOCK_PATH)

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        old_umask = os.umask(0o077)
        try:
            srv.bind(SOCK_PATH)
        finally:
            os.umask(old_umask)
        os.chmod(SOCK_PATH, 0o600)
        srv.listen(8)
        print(f"[caligraph-ai-daemon] Listening on {SOCK_PATH} (0600)", flush=True)

        while True:
            conn, _ = srv.accept()
            with conn:
                conn.settimeout(CLIENT_TIMEOUT_SEC)
                buf = bytearray()
                too_large = False
                try:
                    while not buf.endswith(b"\n"):
                        chunk = conn.recv(65536)
                        if not chunk:
                            break
                        if len(buf) + len(chunk) > MAX_REQUEST_BYTES:
                            too_large = True
                            break
                        buf.extend(chunk)
                except socket.timeout:
                    print("[caligraph-ai-daemon] client read timeout", file=sys.stderr)
                    continue

                if too_large:
                    print("[caligraph-ai-daemon] payload exceeded limit", file=sys.stderr)
                    continue
                if not buf.strip():
                    continue
                try:
                    payload = json.loads(buf.decode("utf-8"))
                    if not isinstance(payload, dict):
                        continue
                    result = query_gemini(payload)
                    conn.sendall((json.dumps(result) + "\n").encode("utf-8"))
                except Exception as exc:
                    print(f"[caligraph-ai-daemon] error: {exc}", file=sys.stderr)
    finally:
        srv.close()
        if os.path.exists(SOCK_PATH):
            os.unlink(SOCK_PATH)


if __name__ == "__main__":
    main()
