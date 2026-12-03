/** Desktop notifications, for when the dialer isn't the window in front. */
const supported = 'Notification' in window;

/** Call it from a click. The browser asks the agent only once. */
export const askForAlerts = () => void (supported && Notification.permission === 'default' && Notification.requestPermission());

export function desktopAlert(title: string, body: string) {
  if (!supported || Notification.permission !== 'granted') return;
  const note = new Notification(title, { body });
  note.onclick = () => {
    window.focus();
    note.close();
  };
}
