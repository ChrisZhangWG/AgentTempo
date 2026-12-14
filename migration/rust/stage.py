"""Stage only runtime resources. No change to the source UI or board."""
from pathlib import Path
import os,shutil,sys
out=Path(sys.argv[1]).resolve(strict=True)
src=Path.home()/'Library/CloudStorage/OneDrive-Personal/self tools'
jj=Path.home()/'Documents/DSH/New projects/typing-flow'
os.umask(0o077)
def stage(p,d):
 if not p.is_file() or p.is_symlink():raise RuntimeError('Invalid release resource')
 d.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(p,d)
out.chmod(0o700)
for p in [src/'index.html',*(src/'assets').rglob('*'),*(src/'tools/still-reader/local-dist').rglob('*'),*(src/'tools').glob('*.js'),*(src/'tools').glob('*.html')]:
 if p.is_file() and not p.name.startswith('.') and '_before_' not in p.name:
  stage(p,out/'self-tools'/p.relative_to(src))
stage(src/'tools/still-reader/scripts/edge-speech.py',out/'edge-speech.py')
for rel in ['index.html','favicon.svg','src/style.css',*['src/'+s+'.js' for s in ['app','engine','corpus','pinyin','feedback','input-view','self-tools','storage']]]:
 stage(jj/rel,out/'jujian'/rel)
# Copy only AT's existing API settings, not the rest of the project environment.
for name in ['.env','.env.local']:
 f=Path(__file__).resolve().parents[2]/name
 if not f.is_file():continue
 lines=[line for line in f.read_text().splitlines() if line.partition('=')[0].strip() in {'OPENAI_API_KEY','OPENAI_BASE_URL','AGENTTEMPO_OPENAI_MODEL_FAST','AGENTTEMPO_OPENAI_MODEL_DEEP'}]
 if lines:
  dst=out/name
  if dst.is_symlink():raise RuntimeError('Invalid config path')
  dst.write_text('\n'.join(lines)+'\n')
  dst.chmod(0o600)
