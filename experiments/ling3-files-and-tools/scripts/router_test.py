"""Forced tool calls and ling3-as-router, replayed on the app's captured requests (capture-app.jsonl).

  forced  - each captured turn as sent, plus tool_choice "required" (all 43 tools)
  router  - a short, tool-free routing request to ling3: pick A/B/C/D
  e2e     - the router's pick narrows the tools; the main request then gets tool_choice "required"
            (or no tools at all for "answer directly")
Only the first tool call is examined; no tool is executed.
"""
import collections, copy, json, re, sys, time, urllib.request

URL = 'http://127.0.0.1:8092/v1/chat/completions'
RUNS = int(sys.argv[2]) if len(sys.argv) > 2 else 3
MODE = sys.argv[3] if len(sys.argv) > 3 else 'all'
turns = [b for b in (json.loads(l)['body'] for l in open(sys.argv[1])) if b.get('tools')]

# Tools that can actually reach this chat's attached file or the web, i.e. a sensible first step.
READS_FILE = {'bash', 'view', 'view_knowledge_file', 'grep_knowledge_files'}
WEB = {'search_web', 'fetch_url'}
ROUTES = {
    'A': ('read the attached file', READS_FILE),
    'B': ('search the web', WEB),
    'C': ('run code', {'bash'}),
    'D': ('answer directly', set()),
}
ROUTER_SYSTEM = (
    "You decide how an assistant should handle the user's latest message. The assistant can see only a few "
    "short excerpts of the attached file, not the whole file. Choose exactly one option and reply with its "
    "letter only:\n"
    "A) read the attached file (needed to summarize or explain a whole document, or to find something the "
    "excerpts do not show)\n"
    "B) search the web (needed for facts that are not in the file)\n"
    "C) run code (needed for calculations or data analysis)\n"
    "D) answer directly (the excerpts or the conversation already contain everything needed)"
)


def post(body):
    t = time.time()
    r = json.load(urllib.request.urlopen(urllib.request.Request(
        URL, json.dumps(body).encode(), {'content-type': 'application/json'}), timeout=600))
    return r, time.time() - t


def base(body):
    b = copy.deepcopy(body)
    b['stream'] = False
    b.pop('stream_options', None)
    b['max_tokens'] = 4000
    return b


def first_call(r):
    calls = r['choices'][0]['message'].get('tool_calls') or []
    if not calls:
        return None, None
    f = calls[0]['function']
    return f['name'], f['arguments'][:140]


def verdict(name):
    if name is None:
        return 'no call'
    if name in READS_FILE:
        return 'reads file'
    if name in WEB:
        return 'web'
    return 'irrelevant'


def router_request(body):
    msgs = body['messages']
    convo = []
    for m in msgs[1:]:
        text = m['content'] if isinstance(m.get('content'), str) else ''
        if m['role'] == 'user':
            excerpts = '\n'.join(re.findall(r'<source[^>]*>(.*?)</source>', text, re.S))
            question = text.rsplit('</attached_files>', 1)[-1].strip()
            convo.append(f'USER: {question}')
        elif m['role'] == 'assistant':
            convo.append(f'ASSISTANT: {text[:1500]}')
    user = ('Attached file: nihms112297.pdf\n\nExcerpts the assistant can see:\n' + excerpts[:6000] +
            '\n\nConversation:\n' + '\n\n'.join(convo) + '\n\nWhich option (A, B, C or D)?')
    return {'model': body['model'], 'stream': False, 'max_tokens': 3000,
            'messages': [{'role': 'system', 'content': ROUTER_SYSTEM}, {'role': 'user', 'content': user}]}


def route(body):
    r, dt = post(router_request(body))
    txt = (r['choices'][0]['message'].get('content') or '').strip()
    m = re.search(r'\b([ABCD])\b', txt)
    return (m.group(1) if m else '?'), dt, txt[:60]


tally = collections.Counter()
for ti, body in enumerate(turns, 1):
    if MODE in ('all', 'forced'):
        for run in range(RUNS):
            b = base(body)
            b['tool_choice'] = 'required'
            r, dt = post(b)
            name, args = first_call(r)
            tally[('forced', ti, verdict(name))] += 1
            print(f'forced  turn {ti} run {run + 1}: {name} {args} [{verdict(name)}] {dt:.1f}s', flush=True)
    if MODE in ('all', 'router', 'e2e'):
        for run in range(RUNS):
            pick, rdt, raw = route(body)
            tally[('router', ti, pick)] += 1
            line = f'router  turn {ti} run {run + 1}: {pick} ({ROUTES.get(pick, ("?",))[0]}) {rdt:.1f}s raw={raw!r}'
            if MODE in ('all', 'e2e') and pick in ROUTES:
                b = base(body)
                allowed = ROUTES[pick][1]
                if allowed:
                    b['tools'] = [t for t in b['tools'] if t['function']['name'] in allowed]
                    b['tool_choice'] = 'required'
                else:
                    b.pop('tools')
                r, dt = post(b)
                name, args = first_call(r)
                tally[('e2e', ti, verdict(name))] += 1
                line += f' -> main: {name} {args} [{verdict(name)}] {dt:.1f}s'
            print(line, flush=True)
print('\nTALLY')
for k in sorted(tally):
    print(' ', k, tally[k])
