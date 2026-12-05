import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { currentChannel, resolveAppCommit, resolveAppVersion } from "./channel/channel";
import { installErrorReporting, postErrorReport } from "./monitoring/clientReporting";
import { registerServiceWorker } from "./serviceWorker/register";
import "./app.css";

// Issue #45 — Next is marked wherever it is shown, browser tabs and
// bookmarks included: the same mark with the brass corner sash. One build
// serves both channels (ADR 0013), so the icon is chosen at runtime.
if (currentChannel() === "next") {
  document.querySelector('link[rel="icon"]')?.setAttribute("href", "/favicon-next.svg");
}

// Issue #164 — report uncaught errors to the app's own endpoint, built from
// an allowlist that never carries content (docs/error-reports.md). Deployed
// builds only: the dev server has no /api/report, and dev errors belong in
// the console.
if (import.meta.env.PROD) {
  installErrorReporting({
    target: window,
    appOrigin: window.location.origin,
    version: resolveAppVersion(),
    commit: resolveAppCommit(),
    send: (report) => postErrorReport(report),
  });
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
