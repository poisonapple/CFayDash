// Public Web application identifier. Google authenticates the account and enforces its registered origins.
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim()
  || '944869949060-sejimtq5h0aq59ikduacj4pq2v7tckvm.apps.googleusercontent.com';
