/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#FDF1E8",
          100: "#FAE3D1",
          200: "#F2C6A5",
          300: "#E8A474",
          400: "#E08B52",
          500: "#D97736",
          600: "#D97736",
          700: "#BF6326",
          800: "#9E4F1D",
          900: "#7C3D16",
          950: "#451F09",
        },
        ivory: "#F7F4EE",
        cream: "#EFEAE0",
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
      },
      boxShadow: {
        xs: "0 1px 2px 0 rgba(0, 0, 0, 0.05)",
        card: "0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)",
      },
      keyframes: {
        marquee: {
          "0%": { transform: "translateX(0%)" },
          "100%": { transform: "translateX(-33.333333%)" },
        },
      },
      animation: {
        marquee: "marquee 25s linear infinite",
      },
    },
  },
  plugins: [],
};
