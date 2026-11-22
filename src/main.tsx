import React from "react";
import ReactDOM from "react-dom/client";

// The typeface is bundled with the app: nothing is fetched from the network.
// One variable file covers every weight.
import "@fontsource-variable/geist-mono/wght.css";
import "./theme/theme.css";

import App from "./app/App";
import { applyTheme, loadTheme } from "./theme/tokens";

// Apply the saved theme before the first paint, so there is no flash.
applyTheme(loadTheme());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
