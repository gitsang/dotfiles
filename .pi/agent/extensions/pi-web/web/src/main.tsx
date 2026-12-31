import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import App from "./App.tsx";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TOOLTIP_DELAY_MS } from "@/components/kit/model.ts";
import "./styles.css";

// Shared React platform for plugin web facets. Plugin bundles are loaded with
// native dynamic import and resolve bare `react` / `react/jsx-runtime` /
// `react-dom` / `react-dom/client` specifiers through the document import map
// to `/sdk/*.js`, which re-export these exact host module namespaces.
globalThis.__PI_WEB_PLATFORM__ = { React, ReactDOM, ReactDOMClient, jsxRuntime };

const container = document.getElementById("root");
if (!container) throw new Error("pi-web: #root element is missing");

ReactDOMClient.createRoot(container).render(
  <React.StrictMode>
    {/* shadcn/ui tooltips (Radix) need a provider; 300ms keeps them snappy. */}
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <App />
      {/* Toast bridge: sonner renders the live-region list (`aria-live`), follows
          `data-theme` via `ui/sonner.tsx`, and keeps the old bottom-right corner
          (14px + safe-area offset on phones). */}
      <Toaster
        position="bottom-right"
        closeButton
        toastOptions={{ closeButtonAriaLabel: "Dismiss notification" }}
        offset={{ bottom: 14, right: 14 }}
        mobileOffset={{ bottom: "calc(14px + env(safe-area-inset-bottom, 0px))", right: 14 }}
      />
    </TooltipProvider>
  </React.StrictMode>,
);
