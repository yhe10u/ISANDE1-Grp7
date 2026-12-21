import axios from 'axios';

export const api = axios.create({ baseURL: import.meta.env.VITE_API_BASE_URL || '/api' });

let accessToken = null;
let onUnauthorized = null;
let authGeneration = 0;

export function configureApiAuth(token, unauthorizedHandler) {
  authGeneration++;
  accessToken = token;
  onUnauthorized = unauthorizedHandler;
}

api.interceptors.request.use(config => {
  // Capture identity synchronously at dispatch, before another account can sign in.
  config.iciAuthGeneration = authGeneration;
  config.iciAuthenticated = Boolean(accessToken);
  if (accessToken) config.headers.set('Authorization', `Bearer ${accessToken}`);
  return config;
}, undefined, { synchronous: true });

api.interceptors.response.use(response => response, error => {
  const request = error.config;
  // A response can expire only the session that actually dispatched its request.
  if (error.response?.status === 401 && request?.iciAuthenticated && accessToken &&
      request.iciAuthGeneration === authGeneration && !request.url?.endsWith('/auth/login')) onUnauthorized?.();
  return Promise.reject(error);
});
