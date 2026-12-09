import React from "react";
import { createRoot } from "react-dom/client";
import { loadFonts } from "../fonts";
import { App } from "./App";
import { drawRibbonForPreview } from "../gradient/preview";

/* The film's three faces, from public/fonts — the same files the render
   loads, served by scripts/live.mjs at the site root. */
loadFonts();

/* The ribbon at half size on each side: at the render's 2x it starved the
   camera of GPU time (src/gradient/preview.ts). */
drawRibbonForPreview(0.5);

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
);
