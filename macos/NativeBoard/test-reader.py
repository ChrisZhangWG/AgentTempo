"""Run with X=<fresh test build parent> AT=<AT support directory>, argument native."""
from pathlib import Path
source=Path(__file__).resolve().parent.parent/'NativeLab/tests/run.py'
exec(source.read_text().split("wk=sys.argv")[0])
try:
 def require(q,result='1'):
  val=cmd(q)
  print(q[:24],val,flush=True)
  assert val[0]==result
 def snap(label):
  ids=[proc.pid,server.pid,*sorted(web()-prev)]
  values=[round(sample(pid)[0],2) for pid in ids]
  print(label,values,round(sum(values),1),flush=True)
 def wait(s=.45):time.sleep(s)
 store=path/'FixtureReader/reader.json'
 assert not store.exists()
 store.parent.mkdir(exist_ok=True)
 store.write_text(json.dumps({'still-reader-draft':'Testing the integrated Reader.','still-reader-writing-draft':'Saved sample'}))
 prev=web()
 wait(2);snap('idle')
 cmd('board');wait(1);snap('board')
 require('reader','true');wait(.75);snap('read')
 assert int(cmd("active")[1])>3
 require('js:return d.body.textContent.includes("Testing the integrated Reader")')
 require('js:d.querySelectorAll(".modes button")[1].click();return true')
 wait()
 require('js:return d.querySelector(".writing-textarea").value==="Saved sample"')
 cmd('reader-photo')
 require('js:let t=d.querySelector(".writing-textarea");Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,"value").set.call(t,"New draft 测试");t.dispatchEvent(new w.Event("input",{bubbles:true}));return true')
 wait()
 assert json.loads(store.read_text())['still-reader-writing-draft']=="New draft 测试"
 require('js:d.querySelector(".routes button").click();return true')
 wait();assert cmd("active")[0]=="false"
 for i in range(5):
  require('reader','true');require('js:return d.querySelector(".writing-textarea").value==="New draft 测试"')
  require('back','true')
 require('finish','true')
 wait(4);snap('closed')
 cmd("board");wait();require('reader','true');wait()
 require('js:d.querySelectorAll(".modes button")[1].click();return true')
 wait();require('js:return d.querySelector(".writing-textarea").value==="New draft 测试"')
 require('finish','true');wait(10);snap("closed10");wait(21);snap("closed31")
finally:
 proc.terminate();server.terminate();proc.wait();server.wait();shutil.rmtree(tmp)
