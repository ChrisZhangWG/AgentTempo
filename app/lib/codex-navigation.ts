const launcherId = "agenttempo-codex-launcher";

/** Launch the native app without navigating AT's document or interrupting saves. */
export function openCodexUrl(url: string, owner: Document = document) {
  if (!/^codex:\/\//i.test(url)) return;
  let frame = owner.getElementById(launcherId) as HTMLIFrameElement | null;
  if (!frame) {
    frame = owner.createElement("iframe");
    frame.id = launcherId;
    frame.title = "Open Codex";
    frame.hidden = true;
    frame.setAttribute("aria-hidden", "true");
    owner.body.appendChild(frame);
  }
  frame.src = url;
}

/** Bubble after React's handlers so read-state and new-session intent still update. */
export function installCodexNavigation(owner: Document = document, openUnread?: (url: string) => boolean) {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as Element | null;
    const link = target?.closest?.("a[href]");
    const url = link?.getAttribute("href");
    if (!url || !/^codex:\/\//i.test(url)) return;
    event.preventDefault();
    if (!openUnread?.(url)) openCodexUrl(url, owner);
  };
  owner.addEventListener("click", onClick);
  return () => {
    owner.removeEventListener("click", onClick);
    owner.getElementById(launcherId)?.remove();
  };
}
