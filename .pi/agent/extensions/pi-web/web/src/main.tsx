import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import App from "./App.tsx";
import { TooltipProvider } from "@/components/ui/tooltip";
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
    <TooltipProvider delayDuration={300}>
      <App />
    </TooltipProvider>
  </React.StrictMode>,
);
