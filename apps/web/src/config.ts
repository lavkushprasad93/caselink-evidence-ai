// Build-time settings (set in apps/web/.env.local or the environment; see .env.example).
export const config = {
  apiUrl: import.meta.env.VITE_API_URL ?? 'http://localhost:8000',
  oidcAuthority: import.meta.env.VITE_OIDC_AUTHORITY ?? 'http://localhost:8080/realms/copilot',
  oidcClientId: import.meta.env.VITE_OIDC_CLIENT_ID ?? 'copilot-web',
}

/** Mirrors the API limit so people are told before waiting for an upload (the API still enforces it). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
export const ACCEPTED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.tif', '.tiff']
