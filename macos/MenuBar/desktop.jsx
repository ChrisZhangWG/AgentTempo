import { createRoot } from "react-dom/client";
import Home from "../../app/page";
import "../../app/globals.css";
import "../../app/tempo.css";
import "./desktop.css";

createRoot(document.getElementById("root")).render(<Home />);

// Keep AppKit's hit map synchronized with the actual responsive toolbar.
// Only geometry crosses the bridge. No button labels or project data do.
const titlebar = window.webkit?.messageHandlers?.titlebar;
if (titlebar && document.documentElement.classList.contains("desktop")) {
  const controls = "button, a, input, select, summary, [role=button], [contenteditable=true]";
  const publish = () => {
    if (document.getElementById("root")?.inert) return;
    const bar = document.querySelector(".topbar");
    if (!bar) return;
    const bounds = bar.getBoundingClientRect();
    const regions = Array.from(bar.querySelectorAll(controls), (node) => node.getBoundingClientRect())
      .filter(r => r.width && r.height && r.top < bounds.bottom)
      .map(r => [r.left, r.top, r.width, r.height]);
    titlebar.postMessage([[bounds.width, bounds.height], ...regions]);
  };
  window.addEventListener("at-board-visible", publish);
  const mount = new MutationObserver(() => {
    if (document.getElementById("root")?.inert) return;
    const bar = document.querySelector(".topbar");
    if (!bar) return;
    mount.disconnect();
    const resize = new ResizeObserver(publish);
    resize.observe(bar);
    for (const child of bar.children) resize.observe(child);
    new MutationObserver(publish).observe(bar, {childList: true, subtree: true});
    publish();
  });
  mount.observe(document.getElementById("root"), {childList: true});
}
