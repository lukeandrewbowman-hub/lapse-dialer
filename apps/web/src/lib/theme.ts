/** Light or dark, remembered on this computer. */
export const isDark = () => document.documentElement.dataset.theme === 'dark';
export function setDark(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  localStorage.setItem('npd.theme', dark ? 'dark' : 'light');
}
if (localStorage.getItem('npd.theme') === 'dark') setDark(true);
