// All requests go through Vite's same-origin proxy to the Java API.
// A new CSRF token is requested for every mutation, including after session rotation.
export class ApiError extends Error {
    constructor(message, status, field, details) {
        super(message);
        this.status = status;
        this.field = field;
        this.details = details;
    }
}

async function request(path, options = {}) {
    let response;
    try {
        response = await fetch('/api' + path, {
            ...options,
            credentials: 'same-origin',
            cache: 'no-store',
        });
    } catch {
        throw new ApiError('Cannot reach the Java backend. Check that port 8080 is running.', 0);
    }
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const healthMessage = path === '/health' && body?.backend === true
            ? (!body.database ? 'Java is running, but PostgreSQL is unavailable.' : 'PostgreSQL is reachable, but the clinic schema is not ready.')
            : null;
        const message = body?.message || healthMessage || ({
            400: 'Check the submitted information.',
            401: 'Please sign in.',
            403: 'Access denied or security token expired.',
            409: 'A duplicate or linked record prevents this operation.',
            429: 'Too many attempts. Try again later.',
            500: 'The Java API or Vite proxy reported an error. Check both terminals.',
            502: 'The Java backend is not reachable through Vite.',
            503: 'The backend or its database is not ready.',
        }[response.status] || `Request failed (${response.status})`);
        if (response.status === 401 && !['/login', '/register', '/csrf', '/activation'].includes(path)) {
            window.dispatchEvent(new Event('clinic-session-expired'));
        }
        if (response.status === 403 && path.startsWith('/records/')) {
            window.dispatchEvent(new Event('clinic-permissions-changed'));
        }
        throw new ApiError(message, response.status, body?.field, body);
    }
    if (response.status === 204) return null;
    try {
        return await response.json();
    } catch {
        throw new ApiError('Expected JSON from the Java API. Check the Vite proxy and backend port.', response.status);
    }
}

export async function checkHealth() {
    const result = await request('/health');
    if (result?.backend !== true || result?.ready !== true) {
        throw new ApiError('Java API is not ready. Check the backend terminal.', 503);
    }
    return result;
}

export async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = options.body instanceof FormData
        ? { ...options.headers }
        : { 'Content-Type': 'application/json', ...options.headers };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const csrf = await request('/csrf');
        headers['X-CSRF-TOKEN'] = csrf.token;
    }
    return request(path, { ...options, method, headers });
}

// Confirm the browser really received an authenticated session before routing.
async function authenticate(path, payload) {
    const result = await api(path, { method: 'POST', body: JSON.stringify(payload) });
    if (path === '/login' && result.activationRequired === true) return result;
    try {
        return await api('/me');
    } catch (error) {
        if (error.status === 401) {
            throw new ApiError('Account request succeeded, but the session was not retained. Sign in again and check cookie/proxy settings.', 401);
        }
        throw error;
    }
}

export function login(username, password, portal) {
    return authenticate('/login', { username, password, portal });
}

export function register(payload) {
    return authenticate('/register', payload);
}

export function activatePatient(payload) {
    return authenticate('/activation', payload);
}

export async function logout() {
    await api('/logout', { method: 'POST' });
}

export const money = v => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(v || 0));
export const today = () => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = type => parts.find(part => part.type === type).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
};
