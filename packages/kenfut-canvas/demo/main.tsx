import "@xyflow/react/dist/style.css";
import "../src/engine/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KenFutCanvasDemo } from "../src/demo/KenFutCanvasDemo.js";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Missing #root container for KenFutCanvas demo.");
}

createRoot(container).render(
  <StrictMode>
    <KenFutCanvasDemo />
  </StrictMode>,
);
