import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AdminApiProvider } from './api/AdminApiContext.tsx';
import { applyAdminTheme, readAdminTheme } from './lib/theme.ts';
import './styles.css';
import './i18n.ts';

// Apply the saved theme before the first React render so the boot/loading
// screen does not flash the dark base palette in light mode.
applyAdminTheme(readAdminTheme());

const container = document.getElementById('root');
if (!container) throw new Error('缺少 #root 挂载点');

createRoot(container).render(
  <StrictMode>
    <AdminApiProvider>
      <App />
    </AdminApiProvider>
  </StrictMode>,
);
