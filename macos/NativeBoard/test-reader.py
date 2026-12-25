"""Run with X=<fresh test build parent> AT=<AT support directory>, argument native."""
from pathlib import Path
source=Path(__file__).resolve().parent.parent/'NativeLab/tests/run.py'
exec(source.read_text().split("wk=sys.argv")[0])
try:
 def require(q,result='1'):
  val=cmd(q)
  print(q[:24],val,flush=True)
  assert val[0]==result
 def verify_navigation():
  require('js:let a=[...d.querySelectorAll(".routes button,.board-find")].map(b=>b.getBoundingClientRect());return d.querySelector(".chrome").offsetHeight===52&&a.length===4&&a.every((r,i)=>r.x===[203,283,355,425][i]&&r.width===[72,64,64,36][i]&&r.y===11&&r.height===30)&&d.querySelector(".actions").getBoundingClientRect().x>=461')
 def snap(label):
  ids=[proc.pid,server.pid,*sorted(web()-prev)]
  values=[round(sample(pid)[0],2) for pid in ids]
  print(label,values,round(sum(values),1),flush=True)
 def wait(s=.45):time.sleep(s)
 store=path/'FixtureReader/reader.json'
 assert not store.exists()
 store.parent.mkdir(exist_ok=True)
 draft="### 1. 必须完成\n\n- First **item**\n- 中文测试\n- [x] Checked"
 store.write_text(json.dumps({'still-reader-draft':'Testing the integrated Reader.\n\n第二段，测试朗读。\n\nLast paragraph.','still-reader-writing-draft':draft,'still-reader-preferences':json.dumps({'theme':'night'})}))
 prev=web()
 wait(2);snap('idle')
 cmd('board');wait(1);snap('board')
 require('write','true');wait(.75)
 require('js:return w.name==="write" && !!d.querySelector(".workspace-write.theme-night[data-loaded]") && d.activeElement.matches(".cm-content")')
 verify_navigation()
 print("PASS direct Write launch with saved theme and keyboard focus")
 require('js:return d.querySelector(".md-h3")?.textContent==="1. 必须完成"&&d.querySelectorAll(".md-item").length===3&&d.querySelector(".md-StrongEmphasis")?.textContent==="item"')
 require('back','true')
 require('read','true');wait();snap('read')
 assert int(cmd("active")[1])>3
 verify_navigation()
 require('js:let s=w.getSelection(),r=d.createRange();r.selectNodeContents(d.querySelector(".sentence"));s.removeAllRanges();s.addRange(r);return !s.isCollapsed')
 wait()
 require('js:let c=d.querySelector("#sage-layer");return !!c&&c.width>0&&c.width<w.innerWidth*w.devicePixelRatio&&c.height>0')
 require('js:w.dispatchEvent(new w.Event("sage-clear"));w.getSelection().removeAllRanges();return !d.querySelector("#sage-layer")')
 require('js:return d.body.textContent.includes("Testing the integrated Reader")')
 def cursor(i):
  require('js:let p=d.querySelectorAll("[data-paragraph-index]")['+str(i)+'],e=p.querySelector(".sentence"),r=e.getBoundingClientRect();e.dispatchEvent(new w.MouseEvent("click",{bubbles:true,detail:1,clientX:r.left+16,clientY:r.top+8}));return true')
  wait(.12)
  require('js:let a=d.querySelectorAll(".reading-cursor-marker"),h=d.querySelectorAll(".reading-cursor-hint");return a.length===1&&h.length===1&&a[0].closest("[data-paragraph-index]").dataset.paragraphIndex==="%d"&&w.getComputedStyle(h[0]).visibility==="visible"&&w.getComputedStyle(a[0],"::after").content==="none"'%i)
 for i in [0,2,1,0,2]:cursor(i)
 cmd('reader-photo')
 wait(1.25)
 require('js:return w.getComputedStyle(d.querySelector(".reading-cursor-hint")).visibility==="hidden"&&!!d.querySelector(".reading-cursor-marker")')
 cursor(1)
 require('js:w.dispatchEvent(new w.Event("scroll"));return w.getComputedStyle(d.querySelector(".reading-cursor-hint")).visibility==="hidden"')
 print("PASS single cursor hint, timeout, scroll, preserved reading position")
 require('back','true')
 require('write','true')
 wait()
 require('js:return d.querySelector(".md-h3")?.textContent==="1. 必须完成"&&d.querySelectorAll(".md-item").length===3&&d.querySelector(".md-StrongEmphasis")?.textContent==="item"')
 cmd('reader-photo')
 require('js:d.querySelector(".md-source").click();return true')
 wait()
 require('js:return Array.from(d.querySelectorAll(".cm-line"),l=>l.textContent).join("\\n")==='+json.dumps(draft))
 require('js:d.querySelector(".md-source").click();return true')
 wait()
 require('js:return d.querySelectorAll(".md-marker").length===3 && !!d.querySelector(".md-h3")')
 require('js:d.querySelector(".cm-content").focus();d.execCommand("selectAll");return d.execCommand("delete")')
 wait()
 require('js:let l=d.querySelector(".cm-line");return !!l.querySelector(".cm-placeholder")&&l.getBoundingClientRect().height<=parseFloat(w.getComputedStyle(l).lineHeight)+1')
 require('js:return d.execCommand("insertText",false,"New draft 测试")')
 wait()
 assert json.loads(store.read_text())['still-reader-writing-draft']=="New draft 测试"
 require('js:d.querySelector(".routes button").click();return true')
 wait();assert cmd("active")[0]=="false"
 for i in range(5):
  require('reader','true');require('js:return d.querySelector(".cm-content").textContent==="New draft 测试"')
  require('back','true')
 require('finish','true')
 wait(4);snap('closed')
 cmd("board");wait();require('reader','true');wait()
 require('back','true')
 require('write','true')
 wait();require('js:return d.querySelector(".cm-content").textContent==="New draft 测试"')
 require('finish','true');wait(10);snap("closed10");wait(21);snap("closed31")
finally:
 proc.terminate();server.terminate();proc.wait();server.wait();shutil.rmtree(tmp)
