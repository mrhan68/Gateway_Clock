const shades = (name, keys) =>
  Object.fromEntries(keys.map((k) => [k, `rgb(var(--${name}-${k}) / <alpha-value>)`]))

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Be Vietnam Pro"',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'monospace',
        ],
      },
      spacing: {
        4.5: '1.125rem',
      },
      colors: {
        primary: '#3b82f6',
        secondary: '#10b981',
        danger: '#ef4444',
        warning: '#f59e0b',
        'gateway-online': '#10b981',
        'gateway-offline': '#ef4444',
        // Values live in src/index.css
        zinc: shades('zinc', [50, 100, 200, 300, 400, 500, 600, 700, 750, 800, 850, 900, 950]),
        dark: shades('dark', [700, 800, 850, 900, 950]),
        emerald: shades('emerald', [300, 400, 500, 600]),
        amber: shades('amber', [300, 400, 500]),
        rose: shades('rose', [300, 400, 500]),
      },
    },
  },
  plugins: [],
}
