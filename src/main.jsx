import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { installStorageShim } from "./storage.js";
import AuthGate from "./AuthGate.jsx";

// Install window.storage (Supabase-backed) before rendering App
installStorageShim();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <AuthGate />
  </StrictMode>
);
