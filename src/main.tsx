import { render } from 'preact';
import { App } from './ui/app.tsx';
import { guardBack } from './ui/backguard.ts';
import './ui/style.css';

render(<App />, document.getElementById('app')!);
guardBack();
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => {});
