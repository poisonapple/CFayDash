// Only thread IDs and user-made organizational choices are retained on this browser.
export function readPreferences(source) {
  try {
    const prefs = JSON.parse(localStorage.getItem('fayfolio.preferences.' + source));
    if (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) return prefs;
  } catch { /* Browser storage is optional. */ }
  return {};
}

export function writePreferences(source, prefs) {
  try { localStorage.setItem('fayfolio.preferences.' + source, JSON.stringify(prefs)); } catch { /* In-memory edits still work. */ }
}
