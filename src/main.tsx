import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { VehicleShowroomView } from './ui/components/VehicleShowroomView.tsx';
import './index.css';

const isShowroom =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('showroom') === '1';

createRoot(document.getElementById('root')!).render(
  isShowroom ? <VehicleShowroomView /> : <App />
);
