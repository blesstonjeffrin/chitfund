// Force production mode before importing Vite so local/host NODE_ENV=development
// never leaks jsxDEV or dead-code-eliminates PWA service worker registration.
process.env.NODE_ENV = 'production';

const { build } = await import('vite');
await build({ mode: 'production' });
