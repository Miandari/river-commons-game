// The play site's browser entry (play.html).
// First, before any schema exists (see the file).
import '../zod-setup.js';
import '../app/styles.js';
import './play.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PlayApp } from './PlayApp.js';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PlayApp />
  </StrictMode>,
);
