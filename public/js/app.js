// Shared UI helpers for Discord Sport Notifier.

function toggleTheme() {
  const root = document.documentElement;
  const dark = root.classList.toggle('dark');
  try {
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  } catch (e) {
    /* private browsing - the toggle still works for this page view */
  }
}

const TOAST_ICONS = {
  success: '<path d="m5 13 4 4L19 7"/>',
  error: '<path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/>',
  info: '<path d="M12 16v-5m0-3h.01"/><circle cx="12" cy="12" r="9"/>'
};

const TOAST_STYLES = {
  success: 'border-emerald-500/30 bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300',
  error: 'border-rose-500/30 bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-300',
  info: 'border-slate-300 bg-white text-slate-700 dark:border-ink-500 dark:bg-ink-700 dark:text-slate-200'
};

/**
 * Non-blocking replacement for the alert() calls the old UI used for every
 * success and failure.
 */
function showNotification(message, type = 'success') {
  const host = document.getElementById('toasts');
  if (!host) return;

  const toast = document.createElement('div');
  toast.className =
    'pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm shadow-lg ' +
    'transition-all duration-300 -translate-y-2 opacity-0 ' +
    (TOAST_STYLES[type] || TOAST_STYLES.info);

  toast.innerHTML =
    '<svg class="mt-0.5 h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    (TOAST_ICONS[type] || TOAST_ICONS.info) +
    '</svg><span class="flex-1"></span>';
  toast.querySelector('span').textContent = message;

  host.appendChild(toast);
  requestAnimationFrame(() => toast.classList.remove('-translate-y-2', 'opacity-0'));

  setTimeout(() => {
    toast.classList.add('-translate-y-2', 'opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, type === 'error' ? 6000 : 3500);
}

/** Readable text colour for a Discord role swatch. */
function contrastColor(hexColor) {
  if (!hexColor || hexColor === '#000000') return '#ffffff';
  if (!hexColor.startsWith('#') || hexColor.length < 7) return '#ffffff';

  const hex = hexColor.slice(1);
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  return luminance > 0.55 ? '#111827' : '#ffffff';
}
