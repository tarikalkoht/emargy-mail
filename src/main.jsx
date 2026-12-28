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

// A file or link dropped where nothing accepts it must not open in place of the app.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (event) => {
    const types = [...(event.dataTransfer?.types || [])];
    const editable = event.target?.closest?.('input, textarea, [contenteditable="true"]');
    if (event.defaultPrevented || !(types.includes('Files') || (types.includes('text/uri-list') && !editable))) return;
    event.preventDefault();
    if (type === 'dragover') event.dataTransfer.dropEffect = 'none';
  });
}
