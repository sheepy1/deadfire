import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { getMedeoClient } from './platform/medeoClient';
import { App } from './ui/App';
import './ui/styles.css';

// Initialize Medeo SDK synchronously before mounting UI or preloading assets
getMedeoClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
