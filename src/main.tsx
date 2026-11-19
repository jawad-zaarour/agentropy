import React from "react";
import ReactDOM from "react-dom/client";

// Fonts are bundled with the app: nothing is fetched from the network.
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "./theme/theme.css";

import App from "./app/App";
import { applyCrt, applyTheme, loadCrt, loadTheme } from "./theme/tokens";

// Apply the saved theme before the first paint, so there is no flash.
applyTheme(loadTheme());
applyCrt(loadCrt());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
