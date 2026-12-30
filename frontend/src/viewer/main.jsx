import React from 'react';
import ReactDOM from 'react-dom/client';
import { LanguageProvider } from '../LanguageContext';
import '../index.css';
import LiveViewerApp from './LiveViewerApp';

document.documentElement.dataset.theme = 'dark';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <LanguageProvider>
      <LiveViewerApp />
    </LanguageProvider>
  </React.StrictMode>
);
