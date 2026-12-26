/* eslint-disable react-refresh/only-export-components */

import type { ReactNode } from "react";
import { createContext, useContext, useEffect } from "react";

interface ThemeContextType {
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function applyDarkClass(next: boolean) {
  document.documentElement.classList.toggle("dark", next);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // The head script already set `html.dark` before paint; this effect agrees
  // with that class (and sessionStorage / system preference) after hydrate.
  useEffect(() => {
    const stored = sessionStorage.getItem("theme");
    const manual = stored === "dark" || stored === "light";
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const next = manual ? stored === "dark" : mediaQuery.matches;
    applyDarkClass(next);

    if (manual) return;

    const handleChange = (event: MediaQueryListEvent) => {
      applyDarkClass(event.matches);
    };

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }

    const legacyHandler = () => {
      applyDarkClass(mediaQuery.matches);
    };
    mediaQuery.addListener(legacyHandler);
    return () => mediaQuery.removeListener(legacyHandler);
  }, []);

  const toggleTheme = () => {
    const next = !document.documentElement.classList.contains("dark");
    applyDarkClass(next);
    // Save user's manual choice for current session only
    sessionStorage.setItem("theme", next ? "dark" : "light");
  };

  return (
    <ThemeContext.Provider value={{ toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
