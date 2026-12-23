/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        pitch: {
          950: "#070B10",
          900: "#0B1118",
          850: "#101822",
          800: "#151F2C",
          700: "#1E2B3D",
          600: "#2B3C54",
        },
        turf: {
          400: "#2EE59D",
          500: "#10C77F",
          600: "#099E64",
        },
        gold: {
          400: "#FBBF24",
          500: "#F59E0B",
        },
        flare: {
          400: "#FB7185",
          500: "#F43F5E",
          600: "#E11D48",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      keyframes: {
        popIn: {
          "0%": { opacity: "0", transform: "translateY(-8px) scale(0.97)" },
          "100%": { opacity: "1", transform: "translateY(0) scale(1)" },
        },
        pulseGlow: {
          "0%, 100%": { opacity: "1" },
          "50%": { opacity: "0.45" },
        },
      },
      animation: {
        "pop-in": "popIn 0.28s cubic-bezier(0.16, 1, 0.3, 1)",
        "pulse-glow": "pulseGlow 1.6s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
