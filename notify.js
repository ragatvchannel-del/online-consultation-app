// Switches notifications on for this device (used by the website, the video link page and the
// admin panel). `save` sends the subscription to the server and returns true when it is kept.
// Result: 'on', 'blocked' (the person said no), 'unsupported' (e.g. iPhone without the app) or 'failed'.
window.vicNotify = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  async enable(save) {
    if (!this.supported) return 'unsupported';
    try {
      if (await Notification.requestPermission() !== 'granted') return 'blocked';
      await navigator.serviceWorker.register('/sw.js');
      const worker = await navigator.serviceWorker.ready;
      const { key } = await (await fetch('/api/push', { cache: 'no-store' })).json();
      const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const options = { userVisibleOnly: true, applicationServerKey: raw };
      let sub;
      try { sub = await worker.pushManager.subscribe(options); } catch (e) {
        // Left over from an older key: start again
        const old = await worker.pushManager.getSubscription();
        if (!old) throw e;
        await old.unsubscribe();
        sub = await worker.pushManager.subscribe(options);
      }
      return await save(sub.toJSON()) ? 'on' : 'failed';
    } catch (e) { return 'failed'; }
  }
};
