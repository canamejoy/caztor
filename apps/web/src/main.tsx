import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApiClient } from "./api/client.ts";
import { readLaunchToken } from "./api/token.ts";
import "./styles/tokens.css";
import "./styles/base.css";

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no #root element.");

const token = readLaunchToken(document);
const api = token === null ? null : createApiClient({ token });

createRoot(root).render(
  <StrictMode>
    <p>{api === null ? "This page was not opened through the Caztor server." : "Caztor"}</p>
  </StrictMode>,
);
