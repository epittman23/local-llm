"""Per-turn metrics for Open WebUI-style chat exports (local-llm app).

Usage: python3 -I metrics.py EXPORT.json [EXPORT.json ...]
Follows the active branch (history.currentId back to the root) and prints one
row per assistant turn. Speed columns are llama.cpp timings of the final LLM call only. Wall time is not in the export; pass it via
--wall id_prefix=seconds (taken from chat_message.updated_at - created_at).
"""
import json, re, sys

def text(o):
    return "".join(c.get("text", "") for c in o.get("content", []))

def active_path(msgs, cur):
    path = []
    while cur:
        path.append(msgs[cur]); cur = msgs[cur].get("parentId")
    return path[::-1]

def main(argv):
    wall = dict(a.split("=", 1) for a in argv if "=" in a and not a.endswith(".json"))
    files = [a for a in argv if a.endswith(".json")]
    cols = ["chat", "turn", "model", "msg_id", "answer_words", "answer_chars", "reasoning_chars",
            "tool_calls", "tool_failures", "tool_names", "prompt_tokens", "cached_tokens",
            "completion_tokens", "reasoning_tokens", "gen_tok_s", "prompt_tok_s", "cost_usd",
            "rag_chunks", "citation_markers", "distinct_citations", "wall_s"]
    print("\t".join(cols))
    for f in files:
        chat = json.load(open(f))[0]
        h = chat["chat"]["history"]
        turn = 0
        for m in active_path(h["messages"], h["currentId"]):
            if m["role"] != "assistant":
                turn += 1; continue
            out = m.get("output") or []
            calls = [o for o in out if o.get("type") == "function_call"]
            reasoning = sum(len(text(o)) for o in out if o.get("type") == "reasoning")
            u = m.get("usage") or {}
            ans = m["content"]
            cites = re.findall(r"\[(\d+)\]", ans)
            chunks = sum(len(s.get("metadata", [])) for s in (m.get("sources") or [])
                         if s.get("source", {}).get("type") == "file")
            w = next((v for k, v in wall.items() if m["id"].startswith(k)), "")
            row = [chat["title"][:24], turn, m.get("model"), m["id"][:8], len(ans.split()), len(ans), reasoning,
                   len(calls), sum(1 for c in calls if c.get("status") == "failed"),
                   ",".join(sorted({c["name"] for c in calls})),
                   u.get("prompt_tokens"), (u.get("prompt_tokens_details") or {}).get("cached_tokens"),
                   u.get("completion_tokens"), (u.get("completion_tokens_details") or {}).get("reasoning_tokens", ""),
                   round(u["predicted_per_second"], 1) if "predicted_per_second" in u else "",
                   round(u["prompt_per_second"], 1) if "prompt_per_second" in u else "",
                   u.get("cost", ""), chunks, len(cites), len(set(cites)), w]
            print("\t".join(map(str, row)))

if __name__ == "__main__":
    main(sys.argv[1:])
