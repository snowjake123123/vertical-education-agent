import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import ParentPortal from './components/ParentPortal';
import PublicCampaign from './components/PublicCampaign';
import CheckinPage from './components/CheckinPage';
import TeacherMobile from './components/TeacherMobile';
import MiniProgram from './components/MiniProgram';
import { I18nProvider } from './i18n';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <RouteSwitch />
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>,
);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* PWA 注册失败不影响在线使用 */
    });
  });
}

function RouteSwitch() {
  const path = window.location.pathname;
  if (path.startsWith('/c/')) return <PublicCampaign />;
  if (path.startsWith('/checkin/')) return <CheckinPage />;
  if (path.startsWith('/h5')) return <ParentPortal />;
  if (path.startsWith('/mp')) return <MiniProgram />;
  if (path.startsWith('/m')) return <TeacherMobile />;
  if (path.startsWith('/offline')) return <TeacherMobile offline />;
  return <App />;
}
