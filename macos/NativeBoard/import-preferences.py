"""Extract only UI preferences from the previous local board in read-only mode."""
import json, pathlib, plistlib, sqlite3, sys
home=pathlib.Path.home()
out=pathlib.Path(sys.argv[1])
for file in (home/'Library/WebKit/local.agenttempo.menu/WebsiteData/Default').glob('*/*/LocalStorage/localstorage.sqlite3'):
    with sqlite3.connect(file.as_uri()+'?mode=ro',uri=True) as db:
        data={k:v.decode('utf-16-le') if isinstance(v,bytes) else v for k,v in db.execute("select key,value from ItemTable where key in ('agenttempo.theme.v1','agenttempo.stacked-projects.v1')")}
    if not data: continue
    themes=['light','dark','comfort','hkul']
    prefs={'palette':themes.index(data.get('agenttempo.theme.v1','dark')),'stacks':[k for k,v in json.loads(data.get('agenttempo.stacked-projects.v1','{}')).items() if v]}
    with out.open('xb') as f: plistlib.dump(prefs,f)
    print('palette',themes[prefs['palette']],'stacked',len(prefs['stacks']))
    break
