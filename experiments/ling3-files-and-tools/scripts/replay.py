"""Replay the app's captured ling3 requests (capture-app.jsonl) in variants, straight to :8092.

Variants: template in the user message (as the app sends it) or moved to the system message;
all 43 app tools or 5; with or without the excerpt sentence. 3 runs per turn per variant."""
import collections, copy, json, sys, urllib.request

URL = 'http://127.0.0.1:8092/v1/chat/completions'
HINT = ("- The context may hold only excerpts of the attached files. When the question needs more than the "
        "context shows (a summary of a whole document, a figure or table not shown, or facts from outside it), "
        "call the available tools to read the file or search before answering.\n")
ANCHOR = "- If you don't know the answer, clearly state that.\n"
SHORT = {'view_knowledge_file', 'grep_knowledge_files', 'bash', 'search_web', 'fetch_url'}
RUNS = int(sys.argv[2]) if len(sys.argv) > 2 else 3

caps = [json.loads(l)['body'] for l in open(sys.argv[1])]
turns = [b for b in caps if b.get('tools')]


def variant(body, placement, tools, hint):
    b = copy.deepcopy(body)
    b['stream'] = False
    b.pop('stream_options', None)
    b['max_tokens'] = 4000
    if tools == 'short':
        b['tools'] = [t for t in b['tools'] if t['function']['name'] in SHORT]
    last = b['messages'][-1]
    assert last['role'] == 'user' and ANCHOR in last['content']
    if hint:
        last['content'] = last['content'].replace(ANCHOR, HINT + ANCHOR)
    if placement == 'system':
        text = last['content']
        q = text.rsplit('</attached_files>', 1)
        rag, question = (q[0] + '</attached_files>', q[1].strip()) if len(q) == 2 else (text, '')
        sysm = b['messages'][0]
        assert sysm['role'] == 'system'
        sysm['content'] = sysm['content'] + '\n\n' + rag
        last['content'] = question
    return b


VARIANTS = [
    ('user', 'all', False), ('user', 'all', True),
    ('system', 'all', False), ('system', 'all', True),
    ('user', 'short', False), ('user', 'short', True),
]
summary = collections.OrderedDict()
for placement, tools, hint in VARIANTS:
    name = f"{placement}-msg / {tools} tools / {'sentence' if hint else 'no sentence'}"
    for ti, body in enumerate(turns, 1):
        hits = 0
        for run in range(RUNS):
            req = variant(body, placement, tools, hint)
            r = json.load(urllib.request.urlopen(urllib.request.Request(
                URL, json.dumps(req).encode(), {'content-type': 'application/json'}), timeout=600))
            m = r['choices'][0]['message']
            calls = [t['function']['name'] for t in m.get('tool_calls') or []]
            txt = m.get('content') or ''
            hits += bool(calls)
            print(f"{name} | turn {ti} run {run + 1}: calls={calls or '-'} words={len(txt.split())} "
                  f"markup={'<tool_call>' in txt} prompt={r['usage']['prompt_tokens']}", flush=True)
        summary[(name, ti)] = hits
print('\nSUMMARY (runs with a tool call, of', RUNS, ')')
for (name, ti), h in summary.items():
    print(f'  {name:42s} turn {ti}: {h}/{RUNS}')
