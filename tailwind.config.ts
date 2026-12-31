import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"Share Tech Mono"', '"JetBrains Mono"', '"Fira Code"', 'Consolas', '"Courier New"', 'monospace'],
      },
      colors: {
        // Hacker / green-terminal semantic tokens
        'hacker-green': '#00ff41',
        'hacker-green-bright': '#39ff14',
        'hacker-green-dim': '#009926',
        'hacker-aqua': '#00ffa3',
        'hacker-amber': '#ffb300',
        'hacker-bg': '#030a05',
        'hacker-panel': '#0a120c',
        'hacker-border': '#1c3a24',
        // Compat aliases (any existing neon-*/dark-* usages now read as hacker green)
        'neon-cyan': '#00ff41',
        'neon-purple': '#00ffa3',
        'dark-bg': '#030a05',
        'dark-card': '#0a120c',
        'dark-border': '#1c3a24',
        // Override the default cyan scale -> phosphor green (drives every `cyan-*` utility)
        cyan: {
          50: '#ecfff1',
          100: '#d0ffdd',
          200: '#a4ffbf',
          300: '#74ffb0',
          400: '#40ff8c',
          500: '#00ff41',
          600: '#00dd33',
          700: '#00b328',
          800: '#00801d',
          900: '#004d12',
          950: '#002609',
        },
        // Override the default purple scale -> aqua-green (drives every `purple-*` utility)
        purple: {
          50: '#eafff6',
          100: '#d0fff0',
          200: '#a4ffe4',
          300: '#74ffd9',
          400: '#40ffc0',
          500: '#00ffa3',
          600: '#00dd85',
          700: '#00b368',
          800: '#00804a',
          900: '#004d2d',
          950: '#002618',
        },
      },
      boxShadow: {
        'neon-glow': '0 0 15px rgba(0, 255, 65, 0.5), 0 0 30px rgba(0, 255, 65, 0.25)',
        'neon-glow-lg': '0 0 20px rgba(0, 255, 65, 0.7), 0 0 40px rgba(0, 255, 65, 0.4)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'ping-slow': 'ping 4s cubic-bezier(0, 0, 0.2, 1) infinite',
      },
    },
  },
  plugins: [],
  darkMode: 'class',
};

export default config;