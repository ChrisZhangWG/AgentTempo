(()=>{
const layer=document.createElement('canvas'), mirror=document.createElement('div')
layer.id='sage-layer';layer.setAttribute('aria-hidden','true')
mirror.setAttribute('aria-hidden','true')
mirror.style.cssText='position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;user-select:none'
document.body.append(mirror)
let frame,active
const update=()=>{if(!frame)frame=requestAnimationFrame(render)}
const resize=new ResizeObserver(update)
function clear(){
 if(active){active.removeAttribute('data-sage');active=null;resize.disconnect();layer.remove();layer.width=0;mirror.textContent=''}
}
function render(){
 frame=0
 const t=document.activeElement,s=getSelection(),write=t?.matches('.writing-textarea')
 let root=write?t:s?.anchorNode?.parentElement?.closest('.reading-column,.cm-scroller')
 if(!root||!root.isConnected||matchMedia('(forced-colors: active)').matches||
 (write?t.selectionStart===t.selectionEnd:(!s.rangeCount||s.isCollapsed||!root.contains(s.focusNode))))return clear()
 if(active!==root){clear();active=root;resize.observe(root);root.parentElement.append(layer)}
 const box=root.getBoundingClientRect(),style=getComputedStyle(root),lh=parseFloat(style.lineHeight)
 let ranges=[],dx=0,dy=0
 if(write){
  for(const k of ['font','fontFamily','fontSize','fontWeight','fontStyle','fontVariant','lineHeight','letterSpacing','wordSpacing','textIndent','textAlign','padding','direction','tabSize','whiteSpace','overflowWrap','wordBreak','textTransform'])mirror.style[k]=style[k]
  mirror.style.width=t.clientWidth+'px'
  if(mirror.textContent!==t.value)mirror.textContent=t.value
  let r=new Range();r.setStart(mirror.firstChild,t.selectionStart);r.setEnd(mirror.firstChild,t.selectionEnd);ranges=[r]
  dx=box.left+t.clientLeft-t.scrollLeft;dy=box.top+t.clientTop-t.scrollTop
 }else{
  const a=s.getRangeAt(0),walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  for(let n;n=walker.nextNode();){
   if(!a.intersectsNode(n)||!n.length)continue
   let r=new Range();r.selectNodeContents(n)
   if(n===a.startContainer)r.setStart(n,a.startOffset)
   if(n===a.endContainer)r.setEnd(n,a.endOffset)
   if(!r.collapsed)ranges.push(r)
  }
 }
 const top=Math.max(0,box.top),bottom=Math.min(innerHeight,box.bottom)
 if(bottom<=top)return clear()
 const rows=[]
 for(let r of ranges)for(let b of r.getClientRects()){
  let y=b.top+dy+b.height/2,h=write?lh:parseFloat(getComputedStyle(r.startContainer.parentElement).lineHeight)||lh
  if(!b.width||y+h<top||y-h>bottom)continue
  let l=b.left+dx-3,x=b.right+dx+3,last=rows.at(-1)
  if(last&&Math.abs(last.y-y)<h*.3){last.l=Math.min(l,last.l);last.r=Math.max(x,last.r)}
  else rows.push({l,r:x,y,t:y-h/2,b:y+h/2})
 }
 // Keep the backing store proportional to the visible selection, including antialiasing.
 if(!rows.length)return clear()
 let left=innerWidth,right=0,upper=bottom,lower=top
 for(const row of rows){
  left=Math.min(left,row.l);right=Math.max(right,row.r)
  upper=Math.min(upper,row.t);lower=Math.max(lower,row.b)
 }
 left=Math.max(0,Math.floor(left)-1);upper=Math.max(top,Math.floor(upper)-1)
 const scale=devicePixelRatio,w=Math.min(innerWidth,Math.ceil(right)+1)-left,h=Math.min(bottom,Math.ceil(lower)+1)-upper
 if(w<=0||h<=0)return clear()
 layer.style.cssText='pointer-events:none;position:fixed;left:'+left+'px;z-index:1;top:'+upper+'px;width:'+w+'px;height:'+h+'px'
 const width=Math.ceil(w*scale),height=Math.ceil(h*scale)
 if(layer.width!==width)layer.width=width
 if(layer.height!==height)layer.height=height
 const c=layer.getContext('2d')
 c.setTransform(1,0,0,1,0,0);c.clearRect(0,0,width,height)
 c.scale(scale,scale);c.translate(-left,-upper)
 c.fillStyle=root.closest('.theme-dark,.theme-night')?'#435c50':'#B9CDBF'
 function draw(group){
  const pts=[]
  for(let a of group)pts.push([a.r,a.t],[a.r,a.b])
  for(let a of group.reverse())pts.push([a.l,a.b],[a.l,a.t])
  let p=pts.filter(([x,y],i)=>!i||x!==pts[i-1][0]||y!==pts[i-1][1])
  const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])
  c.beginPath();c.moveTo((p[0][0]+p.at(-1)[0])/2,p[0][1])
  p.forEach((a,i)=>{let b=p[(i+1)%p.length];c.arcTo(...a,...b,Math.min(6,dist(a,b)/2,dist(a,p.at(i-1))/2))})
  c.closePath();c.fill()
 }
 let group=[]
 for(let a of rows){
  let prev=group.at(-1)
  if(prev){
   if(Math.abs(prev.b-a.t)>3||a.r<=prev.l||a.l>=prev.r){draw(group);group=[]}
   else{prev.b=a.t=(a.t+prev.b)/2;for(let k of ['l','r'])if(Math.abs(prev[k]-a[k])<5)a[k]=prev[k]}
  }
  group.push(a)
 }
 if(group.length)draw(group)
 root.setAttribute('data-sage','')
}
for(let name of ['selectionchange','select','input','focusin','focusout','pointerup','keyup','resize','scroll'])window.addEventListener(name,()=>{if(active||!['scroll','resize'].includes(name))update()},true)
new MutationObserver(entries=>{if(active&&entries.some(e=>e.target!==layer))update()}).observe(document.querySelector('#root'),{childList:true,subtree:true,attributes:true,attributeFilter:['class','style']})
document.fonts.addEventListener('loadingdone',update)
window.addEventListener("sage-clear",()=>{if(frame)cancelAnimationFrame(frame); frame=0;clear()})
})()
