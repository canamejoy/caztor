import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { readLaunchToken } from "./api/token.ts";
import "./styles/tokens.css";
import "./styles/base.css";

const root = document.getElementById("root");
if (root === null) throw new Error("The page has no #root element.");

const token = readLaunchToken(document);

createRoot(root).render(
  <StrictMode>
    <p>{token === null ? "This page was not opened through the Caztor server." : "Caztor"}</p>
  </StrictMode>,
);
