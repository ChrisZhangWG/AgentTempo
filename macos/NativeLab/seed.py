"""Populate a private fixture. No production writes or symlinks."""
import json,os,sys,pathlib
root=pathlib.Path.home()/'Library/Application Support/AgentTempoNativeLab/Seed'
root.mkdir(parents=True,mode=0o700,exist_ok=False)
src=pathlib.Path(sys.argv[1])
data=json.loads((src/'sessions').read_bytes())
(root/'core-v1.json').write_bytes((src/'core-v1.json').read_bytes())
c=root/'.codex'
(c/'sessions').mkdir(parents=True)
def save(name,obj): (c/name).write_text(json.dumps(obj,ensure_ascii=False))
save('app.json',dict(ok=True,threads=[t for t in data['threads'] if not t.get('hostId')]))
save('remote.json',dict(threads=[t for t in data['threads'] if t.get('hostId')],sources=data['sources']['remote'],projects=[p for p in data['projects'] if p['root'].startswith('ssh:')]))
save('.codex-global-state.json',{'local-projects':{p['id']:dict(id=p['id'],name=p['name'],rootPaths=p.get('roots',[p['root']])) for p in data['projects'] if p.get('id') and not p['root'].startswith('ssh:')}})
