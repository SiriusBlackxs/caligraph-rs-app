#!/usr/bin/env python3
"""Companion Linux Unix Domain Socket AI Bridge for caligraph-rs.

Listens on a private Unix Domain Socket (`$XDG_RUNTIME_DIR/caligraph-ai.sock`
or `/tmp/caligraph-ai-<uid>.sock` with mode 0600) for newline-delimited JSON
payloads (`caligraph-ai-v1`), detects bounding-box proportions and sends stroke
clusters to Gemini (`GEMINI_API_KEY`) when configured.
"""

import json
import math
import os
import re
import socket
import stat
import statistics
import sys
import threading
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
MAX_CONCURRENT_CLIENTS = 8
CLIENT_TIMEOUT_SEC = 10.0
try:
    GEMINI_TIMEOUT_SEC = max(
        1.0, min(15.0, float(os.environ.get("CALIGRAPH_GEMINI_TIMEOUT_SEC", "4.0")))
    )
except ValueError:
    GEMINI_TIMEOUT_SEC = 4.0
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
        and not isinstance(p[0], bool)
        and isinstance(p[1], (int, float))
        and not isinstance(p[1], bool)
        and math.isfinite(p[0])
        and math.isfinite(p[1])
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


def uniform_resample_points(pts, max_points=24):
    valid = [
        p
        for p in pts
        if isinstance(p, (list, tuple))
        and len(p) >= 2
        and isinstance(p[0], (int, float))
        and isinstance(p[1], (int, float))
    ]
    n = len(valid)
    if n <= max_points:
        return [[round(p[0], 1), round(p[1], 1)] for p in valid]
    step = (n - 1) / float(max_points - 1)
    return [
        [round(valid[round(i * step)][0], 1), round(valid[round(i * step)][1], 1)]
        for i in range(max_points)
    ]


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
                "points": uniform_resample_points(pts, 24),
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
        with urllib.request.urlopen(req, timeout=GEMINI_TIMEOUT_SEC) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            candidates = data.get("candidates") if isinstance(data, dict) else None
            if not isinstance(candidates, list) or not candidates:
                return fallback_geometric_analysis(payload)
            parts = candidates[0].get("content", {}).get("parts") if isinstance(candidates[0], dict) else None
            if not isinstance(parts, list) or not parts or not isinstance(parts[0], dict):
                return fallback_geometric_analysis(payload)
            text = parts[0].get("text")
            if not isinstance(text, str) or not text.strip():
                return fallback_geometric_analysis(payload)
            parsed = json.loads(text)
            if not isinstance(parsed, dict):
                return fallback_geometric_analysis(payload)
            return {
                "cluster_id": payload.get("cluster_id", 0),
                "recognized_text": sanitize_recognized_text(parsed.get("recognized_text")),
                "latex": None,
                "confidence": 0.92,
                "stroke_corrections": sanitize_corrections(
                    parsed.get("stroke_corrections", []), valid_ids
                ),
            }
    except (
        urllib.error.URLError,
        KeyError,
        IndexError,
        TypeError,
        ValueError,
        UnicodeDecodeError,
        json.JSONDecodeError,
        TimeoutError,
        OSError,
    ) as exc:
        print(f"[caligraph-ai-daemon] Gemini fallback: {exc}", file=sys.stderr)
        return fallback_geometric_analysis(payload)


def safe_unlink_socket(path):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return
    if stat.S_ISSOCK(st.st_mode):
        os.unlink(path)
    else:
        raise RuntimeError(f"Refusing to remove non-socket path: {path}")


def handle_client(conn, sem):
    try:
        with conn:
            conn.settimeout(CLIENT_TIMEOUT_SEC)
            buf = bytearray()
            too_large = False
            try:
                while b"\n" not in buf:
                    chunk = conn.recv(65536)
                    if not chunk:
                        break
                    if len(buf) + len(chunk) > MAX_REQUEST_BYTES:
                        too_large = True
                        break
                    buf.extend(chunk)
            except socket.timeout:
                print("[caligraph-ai-daemon] client read timeout", file=sys.stderr)
                return

            if too_large:
                print("[caligraph-ai-daemon] payload exceeded limit", file=sys.stderr)
                return
            line = bytes(buf).split(b"\n", 1)[0]
            if not line.strip():
                return
            try:
                payload = json.loads(line.decode("utf-8"))
                if not isinstance(payload, dict):
                    return
                result = query_gemini(payload)
                conn.sendall((json.dumps(result) + "\n").encode("utf-8"))
            except Exception as exc:
                print(f"[caligraph-ai-daemon] error: {exc}", file=sys.stderr)
    finally:
        sem.release()


def main():
    safe_unlink_socket(SOCK_PATH)

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sem = threading.BoundedSemaphore(MAX_CONCURRENT_CLIENTS)
    try:
        old_umask = os.umask(0o077)
        try:
            srv.bind(SOCK_PATH)
        finally:
            os.umask(old_umask)
        os.chmod(SOCK_PATH, 0o600)
        srv.listen(16)
        print(f"[caligraph-ai-daemon] Listening on {SOCK_PATH} (0600)", flush=True)

        while True:
            try:
                conn, _ = srv.accept()
            except OSError as exc:
                print(f"[caligraph-ai-daemon] accept error: {exc}", file=sys.stderr)
                continue
            if not sem.acquire(blocking=False):
                conn.close()
                print("[caligraph-ai-daemon] busy: dropped excess client", file=sys.stderr)
                continue
            t = threading.Thread(target=handle_client, args=(conn, sem), daemon=True)
            t.start()
    finally:
        srv.close()
        try:
            safe_unlink_socket(SOCK_PATH)
        except Exception:
            pass


if __name__ == "__main__":
    main()
