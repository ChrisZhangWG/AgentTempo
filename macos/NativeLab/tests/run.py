import sys,os,ctypes as c,subprocess as sp,time,json,pathlib,tempfile,shutil,statistics,uuid
lib=c.CDLL(None)
ratio=(c.c_uint32*2)();lib.mach_timebase_info(c.byref(ratio))
def sample(pid):
 a=(c.c_uint64*32)()
 if lib.proc_pid_rusage(pid,2,c.byref(a))!=0:return (0,0,0)
 return (a[9]/1048576,a[8]/1048576,(a[2]+a[3])*ratio[0]/ratio[1]/1e9)
def web():
 return set(int(a.split()[0]) for a in sp.check_output(['ps','-axo','pid=,comm='],text=True).splitlines() if 'com.apple.WebKit.' in a and 'XPCServices' in a)
path=pathlib.Path(os.environ['X'])/sys.argv[1]
at=pathlib.Path(os.environ['AT'])
tmp=pathlib.Path(tempfile.mkdtemp(prefix='at-store-'))
src=pathlib.Path.home()/'Library/Application Support/AgentTempoNativeLab/Seed'
shutil.copytree(src,tmp,dirs_exist_ok=True)
server=sp.Popen([at/'bin/at-core-v3','serve-fixture',tmp],env=dict(os.environ,AT_TEST_TOKEN=str(uuid.uuid4())),stdout=-1,text=True)
addr=server.stdout.readline().strip()
assert addr.startswith('127.0.0.1:') and not addr.endswith(':4319')
if sys.argv[1]=="web":(path/'Board.html').write_bytes((path/'Board.origin').read_bytes().replace(b"127.0.0.1:4319",addr.encode()))
proc=sp.Popen([path/'bench',addr],stdin=-1,stdout=-1,text=True)
t0=time.monotonic()
def cmd(x):
 proc.stdin.write(x+'\n');proc.stdin.flush()
 while True:
  a=proc.stdout.readline()
  if not a:raise RuntimeError('closed')
  if a.startswith('PASS') or a.startswith('FAIL'):print(a.strip(),flush=True)
  if a.startswith('RESULT'):return a.split()[1:]
wk=sys.argv[1]=='web'
try:
 time.sleep(2);prev=web();pids=[proc.pid,server.pid]
 def snap(label):
  vals=[sample(p) for p in pids]
  print(label,round(sum(a[0] for a in vals),2),round(sum(a[1] for a in vals),2),[round(a[0],2) for a in vals])
 if '--check' in sys.argv:
  cmd('board');time.sleep(2)
  assert cmd('verify')==['pass']
  sys.exit(0)
 snap('menu')
 start=time.monotonic();cmd('board')
 while True:
  view=' '.join(cmd('js'))
  if ('connected",8,' in view if wk else view=='22 5 8 5'):break
  if time.monotonic()-start>6:raise Exception(view)
  time.sleep(.01)
 print('ready',round((time.monotonic()-start)*1000),view)
 if wk:cmd("eval document.querySelector('.theme-switch button:nth-child(2)').click()")
 time.sleep(3)
 if wk:
  new=sorted(web()-prev)
  print(sp.check_output(['ps','-p',','.join(map(str,new)),'-o','pid=,comm='],text=True))
  assert len(new)==3
  pids+=new
 snap('open')
 cmd('photo')
 def cpu():return sum(sample(p)[2] for p in pids)
 for j in range(3):
  start=time.monotonic();base=cpu()
  a=json.loads(cmd('drag')[0]);load=(cpu()-base)/(time.monotonic()-start)*100
  gaps=sorted(y-x for x,y in zip(a,a[1:]))
  if gaps:print('drag',len(a),round(a[-1]-a[0]),round(gaps[int(.95*len(gaps))],2),sum(g>25 for g in gaps),round(load,2))
  else:print('missing')
  time.sleep(.45)
 snap('dragged')
 for i in range(12):cmd("refresh");time.sleep(.35)
 time.sleep(1);snap('refresh')
 cmd('close');time.sleep(10);snap('closed')
finally:
 proc.terminate();server.terminate();proc.wait();server.wait();shutil.rmtree(tmp)
