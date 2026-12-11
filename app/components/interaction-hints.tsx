"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Uiverse's delayed reveal, adapted for keyboard, touch and reduced motion. */
export function InteractionHints() {
  const [hint,setHint] = useState<{title:string;detail:string;left:number;top:number} | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer = 0;
    let owner: HTMLElement | null = null;
    let previousDescription: string | null = null;
    const clear = () => {
      window.clearTimeout(timer);
      if(owner) {
        if(previousDescription===null) owner.removeAttribute("aria-describedby");
        else owner.setAttribute("aria-describedby",previousDescription);
      }
      owner=null;setHint(null);
    };
    const show = (element: HTMLElement, delay: number) => {
      if(owner===element)return;
      clear();owner=element;previousDescription=element.getAttribute("aria-describedby");
      timer=window.setTimeout(()=>{
        if(!element.isConnected || document.body.classList.contains("studio-project-pointer-active"))return;
        const rect=element.getBoundingClientRect();
        element.setAttribute("aria-describedby",[previousDescription,"at-interaction-hint"].filter(Boolean).join(" "));
        setHint({title:element.dataset.atHintTitle??"",detail:element.dataset.atHint??"",left:Math.min(window.innerWidth-144,Math.max(144,rect.left+rect.width/2)),top:rect.bottom+10});
      },delay);
    };
    const trigger = (node: EventTarget | null) => node instanceof Element ? node.closest<HTMLElement>("[data-at-hint]") : null;
    const over = (event: globalThis.PointerEvent) => { if(event.pointerType!=="touch"){const element=trigger(event.target);if(element)show(element,420);} };
    const out = (event: globalThis.PointerEvent) => { if(owner && !(event.relatedTarget instanceof Node && owner.contains(event.relatedTarget)))clear(); };
    const focus = (event: FocusEvent) => {const element=trigger(event.target);if(element?.matches(":focus-visible"))show(element,0);};
    const blur = (event: FocusEvent) => {if(owner?.contains(event.target as Node))clear();};
    const key = (event: KeyboardEvent) => {if(event.key==="Escape")clear();};
    document.addEventListener("pointerover",over);document.addEventListener("pointerout",out);
    document.addEventListener("focusin",focus);document.addEventListener("focusout",blur);
    document.addEventListener("pointerdown",clear,true);document.addEventListener("scroll",clear,true);document.addEventListener("keydown",key);
    return ()=>{clear();document.removeEventListener("pointerover",over);document.removeEventListener("pointerout",out);document.removeEventListener("focusin",focus);document.removeEventListener("focusout",blur);document.removeEventListener("pointerdown",clear,true);document.removeEventListener("scroll",clear,true);document.removeEventListener("keydown",key);};
  },[]);
  useEffect(()=>{
    if(!hint || !box.current)return;
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const animation=box.current.animate([{opacity:0,transform:reduced?"none":"translateY(-3px)"},{opacity:1,transform:"none"}],{duration:140,easing:"cubic-bezier(.22,1,.36,1)"});
    return ()=>animation.cancel();
  },[hint]);
  return hint ? createPortal(<div ref={box} id="at-interaction-hint" className="studio-interaction-hint" role="tooltip" style={{left:hint.left,top:hint.top}}>
    {hint.title && <strong>{hint.title}</strong>}<span>{hint.detail}</span>
  </div>,document.body):null;
}
