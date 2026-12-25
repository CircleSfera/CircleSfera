/**
 * Whether the server records lives, as said when the app is built. Where it
 * does, whoever goes on air is told before, and their archive shows the
 * recordings.
 */
export const LIVES_RECORDED =
  import.meta.env.VITE_LIVE_RECORDING_ENABLED === 'true';
