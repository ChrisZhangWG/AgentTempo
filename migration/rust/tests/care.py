"""Test launchd file events and recovery checks without changing live files."""
import json, os, plistlib, shutil, subprocess as sp, sys, tempfile, time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from care_install import config, DOMAIN

binary = Path(os.environ['CARGO_TARGET_DIR'])/'release/at-care'
rel = Path('Library/Application Support/AgentTempo')
live = Path.home()/rel
def wait(pred):
    for _ in range(100):
        if pred():return
        time.sleep(.2)
    raise TimeoutError('launchd event')
with tempfile.TemporaryDirectory() as temp:
    home = Path(temp).resolve()
    base = home/rel
    runtime = base/'runtime-rust'
    src = home/'Library/CloudStorage/OneDrive-Personal/self tools'
    jj = home/'Documents/DSH/New projects/typing-flow'
    for name,path in [('self-tools',src),('jujian',jj)]:
        for out in (path,runtime/name):
            shutil.copytree(live/'runtime-rust'/name,out)
    cfg=config(home,binary,'sync')
    cfg.pop('StartCalendarInterval')
    cfg['Label'] += '.fixture'+str(os.getpid())
    cfg['ProgramArguments'][:0]=['/usr/bin/env','HOME='+str(home)]
    path=home/'watch.plist'
    path.write_bytes(plistlib.dumps(cfg))
    status=base/'sync-status.json'
    sp.run(['launchctl','bootstrap',DOMAIN,str(path)],check=True)
    try:
        wait(status.exists)
        time.sleep(3.2)
        f=src/'index.html'
        out=runtime/'self-tools/index.html'
        before=f.read_bytes()
        f.write_bytes(before+b'<!-- isolated -->')
        wait(lambda: out.read_bytes()==f.read_bytes())
        assert (runtime/'self-tools.previous/index.html').read_bytes()==before
        print('PASS in-place save and backup',flush=True)
        g=jj/'src/style.css'
        tmp=g.with_suffix('.tmp')
        tmp.write_bytes(g.read_bytes()+b'/* test */')
        tmp.replace(g)
        wait(lambda: (runtime/'jujian/src/style.css').read_bytes()==g.read_bytes())
        print('PASS atomic replacement',flush=True)
        f.write_text('<html>')
        wait(lambda: not json.loads(status.read_text())['self-tools']['ok'])
        assert out.read_bytes()==before+b'<!-- isolated -->'
        f.write_bytes(before)
        wait(lambda: out.read_bytes()==before)
        print('PASS rejected incomplete file and recovered',flush=True)
    finally:
        sp.run(['launchctl','bootout',DOMAIN+'/'+cfg['Label']],check=True)
    p=base/'recovery-status.json'
    for event in ['login','wake']:
        history=json.loads((live/p.name).read_text())
        if event=='login': history['session']='prior'
        else: history['wake']=1
        p.write_text(json.dumps(history))
        sp.run([binary,'check'],env=dict(os.environ,HOME=str(home)),check=True)
        state=json.loads(p.read_text())['events'][event]
        assert state['sse'] and state['remote'] and state['local']
        print('PASS simulated',event)
