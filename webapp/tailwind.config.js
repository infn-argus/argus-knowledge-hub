/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Text only (borders and backgrounds keep Tailwind's greys). Slate 300 and 400 as text on white were 1.5:1 and
      // 2.6:1, too pale to read for many people: every grey a page writes in is now at least 4.5:1, and the one used
      // for most notes 7.5:1. On a dark ground use `text-on-dark`.
      textColor: {
        slate: { 300: "#64748b", 400: "#64748b", 500: "#475569" },
        "on-dark": "#cbd5e1",
      },
    },
  },
  plugins: [],
};
