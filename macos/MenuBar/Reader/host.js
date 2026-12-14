;(() => {
  const bridge = window.webkit?.messageHandlers?.reader
  if (!bridge) return
  const board = document.getElementById("root")
  let frame, loading, active = false, requested = false, focus
  const style = document.createElement("style")
  style.textContent = `
  #studio-app #workspace-tabs{display:flex;align-items:center;gap:2px;background:color-mix(in srgb,currentColor 4%,transparent);border:1px solid var(--line);padding:3px;border-radius:10px;margin-left:6px}
  #studio-app #workspace-tabs button{height:28px;display:flex;align-items:center;gap:7px;border-radius:7px;font-size:14px;font-weight:600;padding:0 14px;color:var(--muted)}
  #studio-app #workspace-tabs button:hover{background:var(--soft)}
  #studio-app #workspace-tabs [aria-pressed=true]{background:color-mix(in srgb,var(--surface),currentColor 10%);color:inherit;box-shadow:0 1px 3px #0001}
  #workspace-tabs svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round}
  #studio-app #at-reader{position:fixed;inset:0;width:100%;height:100%;z-index:20000;border:none;background:var(--canvas)}
  @media(max-width:1410px){#studio-app .toolbar-actions :is(.refresh-copy,.alert-summary-copy,.self-tools-link > span:nth-child(2),.self-tools-link > span:last-child){display:none!important}
  #studio-app .toolbar-actions :is(.self-tools-link,.notification-menu > summary,.live-button){width:30px!important;padding:0!important;justify-content:center}}
  @media(max-width:1140px){#studio-app #workspace-tabs button{padding:0 8px}#studio-app .topbar .studio-project-controls>button:first-child{min-width:104px}#studio-app .studio-project-controls kbd{display:none}}
  @media(max-width:1040px){#studio-app #workspace-tabs svg{display:none}#studio-app #workspace-tabs button{font-size:13px;padding:0 6px}#studio-app .topbar{gap:6px!important}}
  `
  document.head.append(style)
  function geometry() {
    if(!active) return
    const bar = frame.contentDocument.querySelector('.chrome')
    if(!bar)return
    const boxes=Array.from(bar.querySelectorAll("button"),node=>node.getBoundingClientRect()).filter(r=>r.width&&r.height).map(r=>[r.left,r.top,r.width,r.height])
    const r=bar.getBoundingClientRect()
    window.webkit.messageHandlers.titlebar.postMessage([[innerWidth,Math.max(0,r.bottom)],...boxes])
  }
  function showBoard(){
    requested=false
    if(!active)return
    frame.contentWindow.dispatchEvent(new Event("at-suspend"))
    active=false; frame.hidden=true; board.inert=false; board.style.visibility=""
    focus?.focus?.({preventScroll:true})
    window.dispatchEvent(new Event("at-board-visible"))
  }
  async function showReader(){
    requested=true
    if(active || loading)return
    if(!frame){
      loading=true
      try{
        const {html,data}=await bridge.postMessage({action:'load'})
        window.readerSeed=data
        const page=document.createElement('iframe')
        page.id="at-reader";page.title="Still Reader";page.hidden=true
        const ready=new Promise(resolve=>page.onload=resolve)
        page.srcdoc=html
        document.body.append(page)
        await ready
        frame=page
        const doc=frame.contentDocument
        const mounted=new MutationObserver(watchBar)
        function watchBar(){
          const bar=doc.querySelector('.chrome')
          if(!bar)return
          mounted.disconnect()
          geometry()
          const controls=new MutationObserver(geometry)
          controls.observe(bar,{childList:true,subtree:true,characterData:true})
          controls.observe(bar.parentElement,{attributes:true,attributeFilter:['class']})
          bar.addEventListener('transitionend',geometry)
        }
        mounted.observe(doc.getElementById('root'),{childList:true});watchBar()
        frame.contentWindow.addEventListener('resize',geometry)
      }catch(error){console.error(error); document.getElementById('workspace-tabs').lastElementChild.textContent="Retry Reader";return}
      finally{loading=false}
    }
    if(!requested)return
    active=true;focus=document.activeElement;board.inert=true;board.style.visibility='hidden'
    frame.hidden=false;frame.contentWindow.focus();geometry()
    requestAnimationFrame(()=>{frame.contentWindow.dispatchEvent(new Event("resize"));geometry()})
  }
  function mount(){
    const brand=board.querySelector('.topbar .brand')
    if(!brand)return
    const tabs=document.createElement('nav')
    tabs.id="workspace-tabs"
    for(const [label,icon,action] of [
      ['Board','M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',showBoard],
      ['Reader','M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5Q16 3 12 6v15',showReader]
    ]){
      const button=document.createElement("button")
      button.innerHTML='<svg viewBox="0 0 24 24"><path d="'+icon+'"/></svg>'+label
      button.setAttribute("aria-pressed",String(label==='Board'))
      button.title=label+' · ⌘'+(label==='Board'?1:2)
      button.onclick=action; tabs.append(button)
    }
    brand.append(tabs)
    observer.disconnect()
  }
  const observer=new MutationObserver(mount)
  observer.observe(board,{childList:true,subtree:true});mount()
  addEventListener("at-board",showBoard)
  addEventListener("keydown",e=>{
    if(e.isComposing || !e.metaKey || !['1','2'].includes(e.key)) return
    e.preventDefault();e.stopImmediatePropagation()
    if(e.key==='2')showReader();else showBoard()
  },true)
})()
