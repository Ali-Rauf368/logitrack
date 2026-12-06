/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#f6f7f9", surface: "#ffffff", raised: "#f1f3f6", line: "#e3e7ec",
        ink: "#18202b", muted: "#5d6b7c", subtle: "#9aa6b4",
        accent: { DEFAULT: "#0f766e", soft: "#e6f4f2", strong: "#0b5d57" },
        ok: "#15803d", warn: "#b45309", bad: "#b91c1c", info: "#1d4ed8",
      },
      fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"], mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"] },
      boxShadow: { card: "0 1px 2px rgba(16,24,40,.05), 0 1px 3px rgba(16,24,40,.04)" },
    },
  },
  plugins: [],
};
