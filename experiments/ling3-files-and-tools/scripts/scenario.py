import json, sys, urllib.request
URL = 'http://127.0.0.1:8092/v1/chat/completions'
d = json.load(open(sys.argv[1]))[0]
msgs = d['chat']['history']['messages']
src = []
for m in msgs.values():
    if m['role'] == 'assistant' and m.get('sources'):
        for s in m['sources']:
            src += s.get('document', [])
        break
chunks = src[:3]
ctx = '\n'.join(f'<source id="{i+1}" name="nihms112297.pdf">{c}</source>' for i, c in enumerate(chunks))
system = ("Use the context below to answer. Cite sources as [id].\n<context>\n" + ctx + "\n</context>\n"
          "The user attached one file: nihms112297.pdf (file_id 'f1'). Only parts of it are in the context above.")
def fn(name, desc, props, req):
    return {'type': 'function', 'function': {'name': name, 'description': desc,
            'parameters': {'type': 'object', 'properties': props, 'required': req}}}
tools = [
    fn('view_knowledge_file', 'Read the full text of an attached file.', {'file_id': {'type': 'string'}}, ['file_id']),
    fn('grep_knowledge_files', 'Search the attached files for a regex and return matching lines.', {'pattern': {'type': 'string'}}, ['pattern']),
    fn('bash', 'Run a shell command in the sandbox; attached files are under /workspace/uploads.', {'command': {'type': 'string'}}, ['command']),
    fn('search_web', 'Search the web and return result snippets.', {'query': {'type': 'string'}}, ['query']),
    fn('fetch_url', 'Fetch a web page and return its text.', {'url': {'type': 'string'}}, ['url']),
]
questions = {
    'explain': 'Can you explain this paper?',
    'ibuprofen': 'does the use of prophylactic ibuprofen affect the occurrence and severity of side effects?',
}
for qk, q in questions.items():
    for run in range(3):
        body = {'model': 'ling-3.0-tiny', 'stream': False, 'max_tokens': 3000,
                'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': q}], 'tools': tools}
        req = urllib.request.Request(URL, json.dumps(body).encode(), {'content-type': 'application/json'})
        r = json.load(urllib.request.urlopen(req, timeout=300))
        ch = r['choices'][0]; m = ch['message']
        calls = [(t['function']['name'], t['function']['arguments'][:80]) for t in m.get('tool_calls') or []]
        txt = m.get('content') or ''
        print(f"{qk} run{run+1}: finish={ch['finish_reason']} calls={calls} markup_in_text={'<tool_call>' in txt or '<arg_key>' in txt} "
              f"reasoning={len(m.get('reasoning_content') or '')} answer_words={len(txt.split())} prompt_tok={r['usage']['prompt_tokens']}")
        if run == 0 and m.get('reasoning_content'):
            print('   reasoning head:', repr(m['reasoning_content'][:400]))
