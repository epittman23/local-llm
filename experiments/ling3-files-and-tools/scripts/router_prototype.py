"""Router prototype, replayed on the app's captured ling3 requests.

Per turn: ling3 picks a route with a one-letter grammar (temperature 0, no tools), then the harness acts:
  A read the attached file -> the retrieved excerpts are replaced by the file's full text, the way
                              full-context mode sends it (one <source> holding the app's own extraction)
  B search the web         -> not implemented here (logged; request sent unchanged)
  C run code / D answer    -> request sent unchanged
The main request keeps the app's 43 tools. Turn 2 carries this run's own turn-1 answer as history.
Usage: router_prototype.py capture-app.jsonl full-context-export.json runs out.json
"""
import copy, json, re, sys, time, urllib.request

URL = 'http://127.0.0.1:8092/v1/chat/completions'
cap, full_export, RUNS, OUT = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
turns = [b for b in (json.loads(l)['body'] for l in open(cap)) if b.get('tools')]
msgs = json.load(open(full_export))[0]['chat']['history']['messages']
FULL = next(s['document'][0] for m in msgs.values() if m['role'] == 'assistant' for s in m.get('sources', []))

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
        URL, json.dumps(body).encode(), {'content-type': 'application/json'}), timeout=900))
    return r, time.time() - t


def route(body):
    convo, excerpts = [], ''
    for m in body['messages'][1:]:
        text = m['content'] if isinstance(m.get('content'), str) else ''
        if m['role'] == 'user':
            if '<source' in text:
                excerpts = '\n'.join(re.findall(r'<source[^>]*>(.*?)</source>', text, re.S))
            convo.append('USER: ' + text.rsplit('</attached_files>', 1)[-1].strip())
        elif m['role'] == 'assistant':
            convo.append('ASSISTANT: ' + text[:1500])
    user = ('Attached file: nihms112297.pdf\n\nExcerpts the assistant can see:\n' + excerpts[:6000] +
            '\n\nConversation:\n' + '\n\n'.join(convo) + '\n\nWhich option (A, B, C or D)?')
    req = {'model': body['model'], 'stream': False, 'max_tokens': 4, 'temperature': 0,
           'grammar': 'root ::= [ABCD]',
           'messages': [{'role': 'system', 'content': ROUTER_SYSTEM}, {'role': 'user', 'content': user}]}
    r, dt = post(req)
    m = r['choices'][0]['message']
    return (m.get('content') or m.get('reasoning_content') or '?').strip(), dt


def act(body, letter):
    b = copy.deepcopy(body)
    b['stream'] = False
    b.pop('stream_options', None)
    b['max_tokens'] = 6000
    if letter == 'A':
        last = b['messages'][-1]
        new, n = re.subn(r'<context>.*?</context>',
                         lambda _: '<context>\n<source id="1" name="nihms112297.pdf">' + FULL + '</source>\n</context>',
                         last['content'], count=1, flags=re.S)
        assert n == 1
        last['content'] = new
    return b


results = []
for run in range(1, RUNS + 1):
    history_answer = None
    for ti, body in enumerate(turns, 1):
        body = copy.deepcopy(body)
        if ti == 2 and history_answer is not None:
            a = [i for i, m in enumerate(body['messages']) if m['role'] == 'assistant']
            body['messages'][a[-1]]['content'] = history_answer
        letter, rdt = route(body)
        r, dt = post(act(body, letter))
        m = r['choices'][0]['message']
        answer = m.get('content') or ''
        calls = [t['function']['name'] for t in m.get('tool_calls') or []]
        history_answer = answer
        rec = {'run': run, 'turn': ti, 'route': letter, 'router_s': round(rdt, 2), 'main_s': round(dt, 1),
               'prompt_tokens': r['usage']['prompt_tokens'], 'tool_calls': calls,
               'finish': r['choices'][0]['finish_reason'], 'words': len(answer.split()), 'answer': answer}
        results.append(rec)
        print(f"run {run} turn {ti}: route {letter} ({rdt:.2f}s) main {dt:.1f}s prompt {rec['prompt_tokens']} "
              f"calls {calls or '-'} words {rec['words']} finish {rec['finish']}", flush=True)
        json.dump(results, open(OUT, 'w'), indent=1)
