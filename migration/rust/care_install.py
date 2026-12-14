"""Install two short-lived macOS jobs after building at-care in release mode."""
import os, plistlib, shutil, subprocess as sp
from pathlib import Path

DOMAIN = 'gui/' + str(os.getuid())

def config(home, binary, job):
    base = home / 'Library/Application Support/AgentTempo'
    sync = job == 'sync'
    label = 'local.agenttempo.' + job
    cfg = dict(Label=label, RunAtLoad=True, LimitLoadToSessionType='Aqua',
               ProcessType='Background', ThrottleInterval=3,
               ProgramArguments=[str(binary), 'sync' if sync else 'check'],
               StandardErrorPath=str(base / (job + '.err')),
               StartCalendarInterval=[dict(Minute=m) for m in range(0,60,15 if sync else 5)])
    if sync:
        watch = set()
        for name, source in [('self-tools','Library/CloudStorage/OneDrive-Personal/self tools'),
                             ('jujian','Documents/DSH/New projects/typing-flow')]:
            root = base / 'runtime-rust' / name
            watch.update(str(home / source / p.relative_to(root)) for p in root.rglob('*') if not p.name.startswith('.'))
            watch.add(str(home/source))
        cfg['WatchPaths'] = sorted(watch)
    return cfg

if __name__ == '__main__':
    os.umask(0o077)
    home = Path.home()
    binary = home / 'Library/Application Support/AgentTempo/bin/at-care'
    tmp = binary.with_suffix('.install')
    shutil.copyfile(Path(os.environ['CARGO_TARGET_DIR'])/'release/at-care', tmp)
    tmp.chmod(0o700)
    sp.run(['codesign','--force','--sign','-',str(tmp)],check=True)
    sp.run(['codesign','--verify','--strict',str(tmp)],check=True)
    tmp.replace(binary)
    for job in ('sync','recovery'):
        cfg = config(home, binary, job)
        path = home / 'Library/LaunchAgents' / (cfg['Label']+'.plist')
        tmp = path.with_suffix('.install')
        tmp.write_bytes(plistlib.dumps(cfg))
        sp.run(['plutil','-lint',str(tmp)],check=True)
        target = DOMAIN+'/'+cfg['Label']
        if sp.run(['launchctl','print',target],capture_output=True).returncode == 0:
            sp.run(['launchctl','bootout',target],check=True)
        tmp.replace(path)
        sp.run(['launchctl','bootstrap',DOMAIN,str(path)],check=True)
