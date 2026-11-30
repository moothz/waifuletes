#!/usr/bin/env python3
"""
Microsserviço visual de revisão de duplicatas do Waifuletes (porta padrão 5577).
Usa apenas biblioteca padrão do Python 3 (zero dependências externas).

Uso:
  python3 duplicate-remover/server.py
  PORT=5577 HOST=0.0.0.0 python3 duplicate-remover/server.py
"""

import json
import mimetypes
import os
import sys
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
REPO_DIR = BASE_DIR.parent
MEDIA_DIR = Path(os.environ.get("MEDIA_DIR", str(REPO_DIR / "media"))).resolve()
REPORT_PATH = Path(
    os.environ.get("REPORT_PATH", str(REPO_DIR / "api/scripts/dedup_round2_report.json"))
).resolve()
DECISIONS_PATH = Path(
    os.environ.get("DECISIONS_PATH", str(REPO_DIR / "api/scripts/dedup_round2_decisions.json"))
).resolve()
INDEX_HTML_PATH = BASE_DIR / "index.html"

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "5577"))

_lock = threading.Lock()
_report_cache = {"mtime": None, "data": None}


def load_report():
    if not REPORT_PATH.exists():
        return None
    mtime = REPORT_PATH.stat().st_mtime
    with _lock:
        if _report_cache["mtime"] == mtime and _report_cache["data"] is not None:
            return _report_cache["data"]
        with open(REPORT_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        _report_cache["mtime"] = mtime
        _report_cache["data"] = data
        return data


def load_decisions():
    if not DECISIONS_PATH.exists():
        return {
            "ignoredPairs": {},
            "ignoredSeries": {},
            "bookmarkIndex": None,
            "updatedAt": None,
        }
    try:
        with open(DECISIONS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        data.setdefault("ignoredPairs", {})
        data.setdefault("ignoredSeries", {})
        data.setdefault("bookmarkIndex", None)
        return data
    except Exception:
        return {
            "ignoredPairs": {},
            "ignoredSeries": {},
            "bookmarkIndex": None,
            "updatedAt": None,
        }


def save_decisions(data):
    data["updatedAt"] = datetime.now(timezone.utc).isoformat()
    DECISIONS_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = DECISIONS_PATH.with_suffix(".json.tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, DECISIONS_PATH)


def is_series_ignored_for_action(act, ignored_series):
    return (
        act.get("loserSeries") in ignored_series
        or act.get("winnerSeries") in ignored_series
    )


def filter_actions(actions, decisions, flt, search, series_filter):
    ignored_pairs = decisions.get("ignoredPairs", {})
    ignored_series = decisions.get("ignoredSeries", {})
    q = (search or "").strip().lower()
    sf = (series_filter or "").strip()

    out = []
    for act in actions:
        pair_key = act.get("pairKey", "")
        is_ign_pair = pair_key in ignored_pairs
        is_ign_series = is_series_ignored_for_action(act, ignored_series)
        is_ign = is_ign_pair or is_ign_series

        if flt == "fuzzy":
            if act.get("matchKind") not in ("FUZZY_EDIT", "FUZZY_SUBSET"):
                continue
        elif flt == "crossovers":
            if act.get("matchKind") not in ("CROSSOVER_FRANCHISE", "CROSSOVER_GACHA"):
                continue
        elif flt == "divorces":
            if not act.get("divorces"):
                continue
        elif flt == "migrations":
            if not act.get("migration"):
                continue
        elif flt == "investments":
            if not act.get("investmentRefunds"):
                continue
        elif flt == "same_series":
            if act.get("matchKind") != "EXACT_SAME_SERIES":
                continue
        elif flt == "exact":
            if act.get("matchKind") != "EXACT_MAPPED_SERIES":
                continue
        elif flt == "ignored":
            if not is_ign:
                continue
        elif flt == "active_only":
            if is_ign:
                continue

        if sf:
            if (
                act.get("loserSeries") != sf
                and act.get("winnerSeries") != sf
                and act.get("targetSeries") != sf
            ):
                continue

        if q:
            hay = " ".join(
                [
                    str(act.get("index", "")),
                    act.get("winnerName", ""),
                    act.get("loserName", ""),
                    act.get("winnerSeries", ""),
                    act.get("loserSeries", ""),
                    act.get("targetSeries", ""),
                    act.get("note", ""),
                    act.get("winnerOwner") or "",
                    act.get("loserOwner") or "",
                ]
            ).lower()
            if q not in hay:
                continue

        enriched = dict(act)
        enriched["ignored"] = is_ign_pair
        enriched["ignoredBySeries"] = is_ign_series
        enriched["ignoreNote"] = (
            ignored_pairs.get(pair_key, {}).get("note", "") if is_ign_pair else ""
        )
        out.append(enriched)
    return out


def build_player_ranking(report, decisions):
    ignored_pairs = decisions.get("ignoredPairs", {})
    ignored_series = decisions.get("ignoredSeries", {})
    players = {}

    for act in report.get("actions", []):
        if act.get("pairKey", "") in ignored_pairs:
            continue
        if is_series_ignored_for_action(act, ignored_series):
            continue

        for d in act.get("divorces", []):
            uid = d.get("userId", "")
            if not uid:
                continue
            p = players.setdefault(
                uid,
                {
                    "userId": uid,
                    "userName": d.get("userName") or uid,
                    "divorceZinthos": 0,
                    "divorceCount": 0,
                    "investmentZinthos": 0,
                    "investmentCount": 0,
                    "totalZinthos": 0,
                    "items": [],
                },
            )
            comp = int(d.get("compensation") or 0)
            p["divorceZinthos"] += comp
            p["divorceCount"] += 1
            p["totalZinthos"] += comp
            p["items"].append(
                {
                    "index": act.get("index"),
                    "type": "DIVORCE",
                    "characterName": d.get("characterName"),
                    "characterSeries": d.get("characterSeries"),
                    "rarity": d.get("rarity"),
                    "multiplier": d.get("multiplier"),
                    "amount": comp,
                    "matchKind": act.get("matchKind"),
                }
            )

        for inv in act.get("investmentRefunds", []):
            uid = inv.get("userId", "")
            if not uid:
                continue
            p = players.setdefault(
                uid,
                {
                    "userId": uid,
                    "userName": inv.get("userName") or uid,
                    "divorceZinthos": 0,
                    "divorceCount": 0,
                    "investmentZinthos": 0,
                    "investmentCount": 0,
                    "totalZinthos": 0,
                    "items": [],
                },
            )
            amt = int(inv.get("refundAmount") or 0)
            p["investmentZinthos"] += amt
            p["investmentCount"] += 1
            p["totalZinthos"] += amt
            p["items"].append(
                {
                    "index": act.get("index"),
                    "type": "INVESTMENT",
                    "characterName": inv.get("characterName"),
                    "characterSeries": act.get("loserSeries"),
                    "shares": inv.get("shares"),
                    "amount": amt,
                    "matchKind": act.get("matchKind"),
                }
            )

    ranking = list(players.values())
    for p in ranking:
        p["items"].sort(key=lambda x: (-x["amount"], x.get("index") or 0))
    ranking.sort(key=lambda x: (-x["divorceZinthos"], -x["totalZinthos"], x["userName"].lower()))

    total_divorce_zinthos = sum(p["divorceZinthos"] for p in ranking)
    total_divorces = sum(p["divorceCount"] for p in ranking)
    total_inv_zinthos = sum(p["investmentZinthos"] for p in ranking)
    return {
        "totalPlayers": len(ranking),
        "totalDivorceZinthos": total_divorce_zinthos,
        "totalDivorces": total_divorces,
        "totalInvestmentZinthos": total_inv_zinthos,
        "ranking": ranking,
    }


def build_issues_markdown(report, decisions):
    ignored_pairs = decisions.get("ignoredPairs", {})
    ignored_series = decisions.get("ignoredSeries", {})
    lines = [
        f"## Revisão de Duplicatas — Problemas Marcados",
        f"- **Pares ignorados:** {len(ignored_pairs)}",
        f"- **Séries ignoradas:** {len(ignored_series)}",
        f"- **Parei no índice:** #{decisions.get('bookmarkIndex') or 'não marcado'}",
        "",
    ]

    if ignored_series:
        lines.append("### Séries marcadas como erradas / ignoradas")
        for en, info in sorted(ignored_series.items()):
            note = f" — *Nota:* {info.get('note')}" if info.get("note") else ""
            lines.append(f"- `{en}` → `{info.get('target', '?')}`{note}")
        lines.append("")

    if ignored_pairs:
        lines.append("### Pares marcados como errados / ignorados")
        items = sorted(ignored_pairs.items(), key=lambda kv: kv[1].get("index") or 999999)
        for pk, info in items:
            idx = info.get("index", "?")
            kind = info.get("matchKind", "?")
            wn = info.get("winnerName", "?")
            ws = info.get("winnerSeries", "?")
            ln = info.get("loserName", "?")
            ls = info.get("loserSeries", "?")
            note = f" — *Nota:* {info.get('note')}" if info.get("note") else ""
            lines.append(
                f"- **#{idx}** `[{kind}]` **{wn}** ({ws}) × **{ln}** ({ls}) (`{pk}`){note}"
            )
        lines.append("")

    if not ignored_series and not ignored_pairs:
        lines.append("_Nenhum item marcado como ignorado ainda._")

    return "\n".join(lines)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Log conciso apenas para API/erros
        if args and isinstance(args[0], str) and args[0].startswith("GET /media/"):
            return
        sys.stderr.write(f"[{self.log_date_time_string()}] {format % args}\n")

    def _send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, text, content_type="text/plain; charset=utf-8", status=200):
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/" or path == "/index.html":
            if not INDEX_HTML_PATH.exists():
                self._send_text("index.html não encontrado", status=404)
                return
            html = INDEX_HTML_PATH.read_text(encoding="utf-8")
            self._send_text(html, content_type="text/html; charset=utf-8")
            return

        if path.startswith("/media/"):
            rel = unquote(path[len("/media/"):]).lstrip("/")
            self._serve_media(rel)
            return

        if path == "/api/summary":
            report = load_report()
            if report is None:
                self._send_json(
                    {
                        "ready": False,
                        "error": f"Relatório ainda não gerado em {REPORT_PATH}",
                    },
                    status=503,
                )
                return
            with _lock:
                decisions = load_decisions()

            actions = report.get("actions", [])
            # Conta ações por série EN
            counts_by_en = {}
            for a in actions:
                ls = a.get("loserSeries", "")
                counts_by_en[ls] = counts_by_en.get(ls, 0) + 1

            ignored_series = decisions.get("ignoredSeries", {})
            mapped_series = []
            for ms in report.get("mappedSeries", []):
                en = ms.get("en", "")
                mapped_series.append(
                    {
                        **ms,
                        "actionCount": counts_by_en.get(en, 0),
                        "ignored": en in ignored_series,
                        "ignoreNote": ignored_series.get(en, {}).get("note", ""),
                    }
                )
            mapped_series.sort(key=lambda x: (-x["actionCount"], x["en"].lower()))

            # Recalcula contadores de filtro
            counts = {
                "all": len(actions),
                "fuzzy": sum(1 for a in actions if a.get("matchKind") in ("FUZZY_EDIT", "FUZZY_SUBSET")),
                "crossovers": sum(
                    1 for a in actions if a.get("matchKind") in ("CROSSOVER_FRANCHISE", "CROSSOVER_GACHA")
                ),
                "divorces": sum(1 for a in actions if a.get("divorces")),
                "migrations": sum(1 for a in actions if a.get("migration")),
                "investments": sum(1 for a in actions if a.get("investmentRefunds")),
                "same_series": sum(1 for a in actions if a.get("matchKind") == "EXACT_SAME_SERIES"),
                "exact": sum(1 for a in actions if a.get("matchKind") == "EXACT_MAPPED_SERIES"),
                "ignored": sum(
                    1
                    for a in actions
                    if a.get("pairKey") in decisions.get("ignoredPairs", {})
                    or is_series_ignored_for_action(a, ignored_series)
                ),
            }

            self._send_json(
                {
                    "ready": True,
                    "generatedAt": report.get("generatedAt"),
                    "inflationMultiplier": report.get("inflationMultiplier"),
                    "summary": report.get("summary", {}),
                    "filterCounts": counts,
                    "decisions": {
                        "ignoredPairsCount": len(decisions.get("ignoredPairs", {})),
                        "ignoredSeriesCount": len(ignored_series),
                        "bookmarkIndex": decisions.get("bookmarkIndex"),
                        "updatedAt": decisions.get("updatedAt"),
                    },
                    "mappedSeries": mapped_series,
                }
            )
            return

        if path == "/api/items":
            report = load_report()
            if report is None:
                self._send_json({"error": "Relatório não encontrado"}, status=503)
                return
            qs = parse_qs(parsed.query)
            flt = qs.get("filter", ["all"])[0]
            search = qs.get("search", [""])[0]
            series_filter = qs.get("series", [""])[0]
            page = max(1, int(qs.get("page", ["1"])[0]))
            page_size = min(200, max(5, int(qs.get("pageSize", ["24"])[0])))

            with _lock:
                decisions = load_decisions()
            filtered = filter_actions(
                report.get("actions", []), decisions, flt, search, series_filter
            )
            total = len(filtered)
            total_pages = max(1, (total + page_size - 1) // page_size)
            page = min(page, total_pages)
            start = (page - 1) * page_size
            end = start + page_size

            self._send_json(
                {
                    "total": total,
                    "page": page,
                    "pageSize": page_size,
                    "totalPages": total_pages,
                    "bookmarkIndex": decisions.get("bookmarkIndex"),
                    "items": filtered[start:end],
                }
            )
            return

        if path == "/api/ranking":
            report = load_report()
            if report is None:
                self._send_json({"error": "Relatório não encontrado"}, status=503)
                return
            with _lock:
                decisions = load_decisions()
            self._send_json(build_player_ranking(report, decisions))
            return

        if path == "/api/export-issues":
            report = load_report()
            with _lock:
                decisions = load_decisions()
            md = build_issues_markdown(report, decisions)
            self._send_json({"markdown": md})
            return

        self._send_text("Not found", status=404)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json_body()
        except Exception as e:
            self._send_json({"error": f"JSON inválido: {e}"}, status=400)
            return

        if path == "/api/ignore-pair":
            pair_key = str(body.get("pairKey", "")).strip()
            if not pair_key:
                self._send_json({"error": "pairKey obrigatório"}, status=400)
                return
            ignored = bool(body.get("ignored", True))
            note = str(body.get("note", "")).strip()
            meta = body.get("meta") or {}

            with _lock:
                decisions = load_decisions()
                if ignored:
                    decisions["ignoredPairs"][pair_key] = {
                        "index": meta.get("index"),
                        "matchKind": meta.get("matchKind"),
                        "winnerName": meta.get("winnerName"),
                        "winnerSeries": meta.get("winnerSeries"),
                        "loserName": meta.get("loserName"),
                        "loserSeries": meta.get("loserSeries"),
                        "note": note,
                        "at": datetime.now(timezone.utc).isoformat(),
                    }
                else:
                    decisions["ignoredPairs"].pop(pair_key, None)
                save_decisions(decisions)

            self._send_json(
                {
                    "ok": True,
                    "pairKey": pair_key,
                    "ignored": ignored,
                    "ignoredPairsCount": len(decisions["ignoredPairs"]),
                }
            )
            return

        if path == "/api/ignore-series":
            en_series = str(body.get("enSeries", "")).strip()
            if not en_series:
                self._send_json({"error": "enSeries obrigatório"}, status=400)
                return
            ignored = bool(body.get("ignored", True))
            note = str(body.get("note", "")).strip()
            target = str(body.get("target", "")).strip()

            with _lock:
                decisions = load_decisions()
                if ignored:
                    decisions["ignoredSeries"][en_series] = {
                        "target": target,
                        "note": note,
                        "at": datetime.now(timezone.utc).isoformat(),
                    }
                else:
                    decisions["ignoredSeries"].pop(en_series, None)
                save_decisions(decisions)

            self._send_json(
                {
                    "ok": True,
                    "enSeries": en_series,
                    "ignored": ignored,
                    "ignoredSeriesCount": len(decisions["ignoredSeries"]),
                }
            )
            return

        if path == "/api/bookmark":
            idx = body.get("index")
            with _lock:
                decisions = load_decisions()
                decisions["bookmarkIndex"] = int(idx) if idx is not None else None
                save_decisions(decisions)
            self._send_json({"ok": True, "bookmarkIndex": decisions["bookmarkIndex"]})
            return

        self._send_json({"error": "Endpoint não encontrado"}, status=404)

    def _serve_media(self, rel_path):
        # Evita path traversal (mantendo suporte ao symlink media/characters -> /mnt/ks500gb/waifus)
        if ".." in Path(rel_path).parts or rel_path.startswith("/"):
            self._send_text("Forbidden", status=403)
            return
        candidate = MEDIA_DIR / rel_path
        if not candidate.exists() or not candidate.is_file():
            fallback = MEDIA_DIR / "default.jpg"
            if fallback.exists():
                candidate = fallback
            else:
                self._send_text("Not found", status=404)
                return
        ctype, _ = mimetypes.guess_type(str(candidate))
        if not ctype:
            ctype = "application/octet-stream"
        try:
            data = candidate.read_bytes()
        except Exception:
            self._send_text("Read error", status=500)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(data)


def main():
    print(f"🚀 Duplicate Remover UI iniciando em http://{HOST}:{PORT}")
    print(f"   Relatório: {REPORT_PATH}")
    print(f"   Decisões:  {DECISIONS_PATH}")
    print(f"   Media dir: {MEDIA_DIR}")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n👋 Encerrando Duplicate Remover UI.")
        server.server_close()


if __name__ == "__main__":
    main()
