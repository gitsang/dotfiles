import type * as React from "react";
import type * as ReactDOM from "react-dom";
import type * as ReactDOMClient from "react-dom/client";
import type * as jsxRuntime from "react/jsx-runtime";

/** Host React platform shared with plugin web bundles through `/sdk/*.js`. */
export interface PiWebPlatform {
  readonly React: typeof React;
  readonly ReactDOM: typeof ReactDOM;
  readonly ReactDOMClient: typeof ReactDOMClient;
  readonly jsxRuntime: typeof jsxRuntime;
}

declare global {
  // eslint-disable-next-line no-var
  var __PI_WEB_PLATFORM__: PiWebPlatform | undefined;
}

export {};
