import { defineConfig } from 'vite';

// Use the same origin for session cookies and CSRF requests.
const proxy = {
    '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
        configure(serverProxy) {
            serverProxy.on('error', (error, request, response) => {
                if (!response.headersSent && typeof response.writeHead === 'function') {
                    response.writeHead(502, { 'Content-Type': 'application/json' });
                    response.end(JSON.stringify({ message: 'Vite cannot reach the Java API on port 8080. Check the backend terminal.' }));
                }
            });
        },
    },
};

export default defineConfig({
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 4173, strictPort: true, proxy },
});
