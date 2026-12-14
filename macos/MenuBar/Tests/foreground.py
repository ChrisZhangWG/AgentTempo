"""From MenuBar run python3 Tests/foreground.py <state backup> <at-core-v3> 12345.
For an actual foreground gate, pass the Codex PID and --real. All writes go to a fixture.
"""
import os,sys,tempfile,json,subprocess as sp,pathlib,uuid
with tempfile.TemporaryDirectory(prefix="at-store-") as d:
 p=pathlib.Path(d);s=json.loads(pathlib.Path(sys.argv[1]).read_text())
 a,b=str(uuid.uuid4()),str(uuid.uuid4())
 s['attention']['unreadSince']={a:123,b:124}
 s['attention']['completionCursors']={a:123,b:124}
 f=p/'core-v1.json';f.write_text(json.dumps(s))
 sp.run(["swiftc","Board.swift","Foreground.swift","Tests/ForegroundCheck.swift","-o",str(p/"visit")],check=True)
 server=sp.Popen([sys.argv[2],'serve-fixture',d],stdout=-1,text=True,env=dict(os.environ,AT_TEST_TOKEN=str(uuid.uuid4())))
 try:
  addr=server.stdout.readline().strip();assert addr.startswith('127.0.0.1:') and not addr.endswith(':4319')
  sp.run([str(p/'visit'),addr.split(':')[1],d,a,b,*sys.argv[3:]],check=True,timeout=20)
  out=json.loads(f.read_bytes());assert a not in out['attention']['unreadSince'] and b in out['attention']['unreadSince'] and out['overview']==s['overview']
  print("PASS persisted and layout unchanged")
 finally:server.terminate();server.wait()
