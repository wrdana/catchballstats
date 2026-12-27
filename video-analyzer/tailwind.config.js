export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: { 900: '#0f2537', 800: '#16324a', 700: '#1f4361' },
        aqua: { 50: '#eef9f7', 100: '#d1f2ec', 200: '#a3e4d8', 400: '#35bca8', 500: '#169d8a', 600: '#117e6e', 700: '#0e675a' },
        ice: { 50: '#f3f8fb', 100: '#e3eff5', 200: '#c7dfe9' }
      }
    }
  },
  plugins: []
};
