// Share the home page's per-tab visit count so later navigation won't lose the original source.
if (location.hostname === 'figcn.rainforest.org.cn') {
  try {
    if (!sessionStorage.getItem('figcn_pv_sent')) {
      const referrer = document.referrer ? new URL(document.referrer).origin : '';
      fetch('/api/track', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({event: 'pv', referrer})
      }).catch(() => {});
      sessionStorage.setItem('figcn_pv_sent', '1');
    }
  } catch { /* Private browsing may disable storage. */ }
}
