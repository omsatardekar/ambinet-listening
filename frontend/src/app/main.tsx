import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import "../index.css";
import "../mock/mock.css";
import "./clinical-light.css";
import { App } from "./App";
import { AuthProvider } from "./auth";

// HashRouter while the web app lives next to the old demo page (app.html). It becomes BrowserRouter when the web app takes over index.html.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HashRouter>
      <AuthProvider>
        <div className="mock-root"><App /></div>
      </AuthProvider>
    </HashRouter>
  </React.StrictMode>,
);
