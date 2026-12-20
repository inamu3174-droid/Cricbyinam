/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { DEFAULT: '#0b0f14', 2: '#0e141b' },
        navy: { DEFAULT: '#0c1624', 2: '#102038' },
        panel: { DEFAULT: '#121821', 2: '#17202b' },
        line: { DEFAULT: '#212c3a', 2: '#2b3a4d' },
        mute: { DEFAULT: '#8a99ad', 2: '#5f7088' },
        live: { DEFAULT: '#3ddc84', dim: '#1f6b43' },
        warn: '#e8b04a',
        bad: '#ef6b6b',
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      keyframes: { pulseDot: { '0%,100%': { opacity: '1' }, '50%': { opacity: '.35' } } },
      animation: { pulseDot: 'pulseDot 1.6s ease-in-out infinite' },
    },
  },
  plugins: [],
};
