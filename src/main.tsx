import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/overview.css';
import './styles/vms.css';
import './styles/storage.css';
import './styles/migrations.css';
import './styles/wizard.css';
import './styles/panels.css';
import './styles/console.css';
import './styles/login.css';
import './styles/responsive.css';
import App from './App';
import { applyPrefs, loadPrefs } from './lib/prefs';

// Apply saved appearance before the first React paint so the scale does not jump on load.
applyPrefs(loadPrefs());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
