import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { currentChannel } from "./channel/channel";
import { registerServiceWorker } from "./serviceWorker/register";
import "./app.css";

// Issue #45 — Next is marked wherever it is shown, browser tabs and
// bookmarks included: the same mark with the brass corner sash. One build
// serves both channels (ADR 0013), so the icon is chosen at runtime.
if (currentChannel() === "next") {
  document.querySelector('link[rel="icon"]')?.setAttribute("href", "/favicon-next.svg");
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Issue #159 — offline launch for the installed app (production only).
registerServiceWorker();
