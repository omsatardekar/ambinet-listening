/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', '"Inter"', "ui-sans-serif", "system-ui", "sans-serif"],
        display: ['"Manrope Variable"', '"Sora"', '"Inter"', "ui-sans-serif", "sans-serif"],
      },
      colors: {
        // ---- web app design system (light, clinical) ----
        ink: { DEFAULT: "#0B1B2B", soft: "#33465B", muted: "#64748B", faint: "#94A3B8" },
        canvas: "#F3F6FA",
        hairline: "#E3E9F1",
        brand: { 50: "#ECFEFF", 100: "#CFFAFE", 200: "#A5F3FC", 300: "#67E8F9", 400: "#22D3EE", 500: "#06B6D4", 600: "#0891B2", 700: "#0E7490", 800: "#155E75", 900: "#164E63" },
        navy: { 700: "#14274A", 800: "#0E1D38", 900: "#0A1428", 950: "#060D1C" },
        ai: { 50: "#F5F3FF", 100: "#EDE9FE", 200: "#DDD6FE", 400: "#A78BFA", 500: "#8B5CF6", 600: "#7C3AED", 700: "#6D28D9" },
        night: "#050812",
        panel: "#0b1020",
        aqua: "#22d3ee",
        mint: "#34d399",
        iris: "#8b5cf6",
        rose2: "#f472b6",
      },
      boxShadow: {
        soft: "0 1px 2px rgba(11,27,43,0.04), 0 10px 28px -14px rgba(11,27,43,0.14)",
        lift: "0 2px 4px rgba(11,27,43,0.05), 0 24px 48px -20px rgba(11,27,43,0.28)",
        glow: "0 0 60px -12px rgba(34, 211, 238, 0.45)",
        card: "0 24px 60px -24px rgba(0, 0, 0, 0.7)",
      },
      keyframes: {
        drift: {
          "0%, 100%": { transform: "translate3d(0,0,0) scale(1)" },
          "33%": { transform: "translate3d(6%, -8%, 0) scale(1.12)" },
          "66%": { transform: "translate3d(-7%, 6%, 0) scale(0.94)" },
        },
        shimmer: {
          "0%": { transform: "translateX(-100%)" },
          "100%": { transform: "translateX(100%)" },
        },
        spinSlow: { to: { transform: "rotate(360deg)" } },
        bar: {
          "0%, 100%": { transform: "scaleY(0.3)" },
          "50%": { transform: "scaleY(1)" },
        },
        ring: {
          "0%": { transform: "scale(0.7)", opacity: "0.7" },
          "100%": { transform: "scale(1.9)", opacity: "0" },
        },
      },
      animation: {
        drift: "drift 22s ease-in-out infinite",
        "drift-slow": "drift 32s ease-in-out infinite reverse",
        shimmer: "shimmer 2.2s linear infinite",
        "spin-slow": "spinSlow 14s linear infinite",
        bar: "bar 1.1s ease-in-out infinite",
        ring: "ring 2.4s ease-out infinite",
      },
    },
  },
  plugins: [],
};
