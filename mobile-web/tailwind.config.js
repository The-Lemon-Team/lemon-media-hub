/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        lemon: {
          400: '#facc15',
          500: '#eab308',
        },
      },
    },
  },
  plugins: [],
};
