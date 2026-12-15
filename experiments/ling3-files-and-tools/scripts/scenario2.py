import json, sys, re, urllib.request, collections
URL = 'http://127.0.0.1:8092/v1/chat/completions'
mode = sys.argv[2]  # template5 | templateall
d = json.load(open(sys.argv[1]))[0]
src = []
for m in d['chat']['history']['messages'].values():
    if m['role'] == 'assistant' and m.get('sources'):
        for s in m['sources']: src += s.get('document', [])
        break
ctx = '\n'.join(f'<source id="1" name="nihms112297.pdf">{c}</source>' for c in src[:3])
tpl = open(sys.argv[3]).read()
system = tpl.replace('{{CONTEXT}}', ctx)
helpers = {'configured_timeout'}
real = [s for s in json.load(open('builtin-specs.json')) if s['name'] not in helpers]
byname = {s['name']: s for s in real}
if mode == 'template5':
    names = ['view_knowledge_file', 'grep_knowledge_files', 'bash', 'search_web', 'fetch_url']
else:
    names = [s['name'] for s in real]
tools = [{'type': 'function', 'function': byname[n]} for n in names]
qs = {'explain': 'Can you explain this paper?',
      'ibuprofen': 'does the use of prophylactic ibuprofen affect the occurrence and severity of side effects?'}
for qk, q in qs.items():
    tally = collections.Counter()
    for run in range(3):
        body = {'model': 'ling-3.0-tiny', 'stream': False, 'max_tokens': 3000,
                'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': q}], 'tools': tools}
        r = json.load(urllib.request.urlopen(urllib.request.Request(URL, json.dumps(body).encode(), {'content-type': 'application/json'}), timeout=300))
        ch = r['choices'][0]; m = ch['message']
        calls = [t['function']['name'] for t in m.get('tool_calls') or []]
        txt = m.get('content') or ''
        print(f"{mode} {qk} run{run+1}: calls={calls or '-'} markup_in_text={'<tool_call>' in txt or '<arg_key>' in txt} reasoning={len(m.get('reasoning_content') or '')} answer_words={len(txt.split())} prompt_tok={r['usage']['prompt_tokens']}", flush=True)
