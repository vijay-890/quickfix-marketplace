// Tanglish: Frontend API helper; access token attach pannum, expiry aana refresh token use pannum.

import axios from 'axios';
// Serve the React app from Render's static CDN so a sleeping API cannot block its first paint.
export const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
export const assetUrl = (path) =>
  path?.startsWith('http') || !API_ORIGIN
    ? path || ''
    : `${API_ORIGIN}${path.startsWith('/') ? '' : '/'}${path}`;
const api = axios.create({
  baseURL: API_ORIGIN ? `${API_ORIGIN}/api` : '/api',
  timeout: 20000,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});
let refreshPromise = null;

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('quickfix_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  if (['/auth/refresh', '/auth/logout'].includes(config.url)) {
    const csrfToken = localStorage.getItem('quickfix_csrf');
    if (csrfToken) config.headers['X-CSRF-Token'] = csrfToken;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const url = original?.url || '';
    const isAuthEndpoint = [
      '/auth/login',
      '/auth/register',
      '/auth/refresh',
      '/auth/logout',
    ].some((path) => url.includes(path));
    if (
      error.response?.status !== 401 ||
      !original ||
      original._retry ||
      isAuthEndpoint
    )
      return Promise.reject(error);

    original._retry = true;
    try {
      if (!refreshPromise) {
        refreshPromise = api
          .post('/auth/refresh', {}, { skipAuthRefresh: true })
          .then(({ data }) => {
            const next = data.data;
            localStorage.setItem('quickfix_token', next.token);
            localStorage.setItem('quickfix_csrf', next.csrfToken);
            return next.token;
          })
          .finally(() => {
            refreshPromise = null;
          });
      }
      const nextToken = await refreshPromise;
      original.headers = original.headers || {};
      original.headers.Authorization = `Bearer ${nextToken}`;
      return api(original);
    } catch (refreshError) {
      localStorage.removeItem('quickfix_token');
      localStorage.removeItem('quickfix_csrf');
      window.dispatchEvent(new Event('quickfix:session-expired'));
      return Promise.reject(refreshError);
    }
  },
);

export const dataOf = (response) => response.data.data;
export const errorText = (error) =>
  error?.response?.data?.message || error?.message || 'Something went wrong. Please try again.';
export default api;
