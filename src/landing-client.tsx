import { createRoot, hydrateRoot } from 'react-dom/client';
import { LandingPage } from './landing';
import './index.css';
import './landing.css';

const root = document.getElementById('root')!;
if (root.hasChildNodes()) hydrateRoot(root, <LandingPage />);
else createRoot(root).render(<LandingPage />);
