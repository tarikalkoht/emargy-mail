import './bridge';
import React from 'react';
import ReactDOM from 'react-dom/client';
// Apply last-used theme immediately before first paint to prevent a light/dark flash on launch.
try {
  const savedTheme = localStorage.getItem('emargy.theme');
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch { /* ignore */ }
// Bundled with the app (no font service is contacted). Covers Arabic and Latin.
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import App from './App';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
