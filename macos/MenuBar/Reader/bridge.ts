// A single window owns this store. Keep the original Reader keys for reversible import.
export function native(action:string, value?:string) {
  return (window as any).webkit.messageHandlers.reader.postMessage({action,value:value??""})
}
const data:Record<string,string> = (parent as any).readerSeed
let queued = false, pending = 0, failed = false, generation = 0
function save() {
  queued = false
  const version = ++generation
  pending++
  native("save", JSON.stringify(data)).then(() => {
    if(version === generation) { failed=false; document.querySelector("#save-failed")?.remove() }
  }, () => {
    if(version !== generation)return
    failed = true
    if(document.querySelector("#save-failed"))return
    const retry = document.createElement("button")
    retry.id="save-failed"; retry.className="toast"; retry.textContent="Not saved · Retry"
    retry.onclick=save
    document.body.append(retry)
  }).finally(()=>pending--)
}
parent.addEventListener("beforeunload", e=>{ if(queued || pending || failed)e.preventDefault() })
export const store = {
  getItem(key:string){return data[key]??null},
  setItem(key:string,value:string){
    if(data[key]===value)return
    data[key]=value
    if(!queued){queued=true;queueMicrotask(save)}
  }
}
