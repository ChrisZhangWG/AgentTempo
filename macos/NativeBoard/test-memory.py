"""Compare the same frozen test board, including window reopens.
For X and AT use verify.sh's environment. Record physical MiB, RSS MiB
and physical MiB per process (app and Rust). No real project edits.
"""
from pathlib import Path
source=Path(__file__).resolve().parent.parent/'NativeLab/tests/run.py'
exec(source.read_text().split("wk=sys.argv")[0])
try:
 time.sleep(2);prev=web();pids=[proc.pid,server.pid]
 def snap(label):
  vals=[sample(p) for p in pids]
  print(label,round(sum(a[0] for a in vals),2),round(sum(a[1] for a in vals),2),[round(a[0],2) for a in vals])
 snap("menu")
 def openboard():
  start=time.monotonic()
  cmd("board")
  for j in range(160):
   a=cmd("js")
   if a[-1]=="5":return round(1000*(time.monotonic()-start),1)
   time.sleep(.005)
  raise Exception(a)
 print('first',openboard());time.sleep(2);snap('open')
 print('drag',len(json.loads(cmd("drag")[0])))
 for i in range(5):cmd('refresh');time.sleep(.35)
 snap('used');cmd('close');time.sleep(3);snap('closed')
 sp.run(['vmmap','-summary',str(proc.pid)],stdout=open(path.parent/'vm','w'))
 lat=[]
 for i in range(8):
  lat.append(openboard());time.sleep(.35);cmd('close');time.sleep(.5)
 print('reopen',lat,statistics.median(lat));time.sleep(3);snap('closed8')
 time.sleep(27);snap('closed30')
finally:
 proc.terminate();server.terminate();proc.wait();server.wait();shutil.rmtree(tmp)
