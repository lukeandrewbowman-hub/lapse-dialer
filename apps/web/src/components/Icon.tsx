const PATHS = {
  home: 'M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  chart: 'M5 20v-8M12 20V4M19 20v-5',
  block: 'm5.6 5.6 12.8 12.8M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  upload: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  sliders: 'M4 7h8M18 7h2M4 17h2M12 17h8M18 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M12 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  phone: 'M21 16.5v2.6a2 2 0 0 1-2.2 2A18 18 0 0 1 3 5.2 2 2 0 0 1 5 3h2.6a1.5 1.5 0 0 1 1.5 1.2l.7 3a1.5 1.5 0 0 1-.5 1.5L7.9 9.9a14 14 0 0 0 6.2 6.2l1.2-1.4a1.5 1.5 0 0 1 1.5-.5l3 .7a1.5 1.5 0 0 1 1.2 1.6',
  repeat: 'M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3',
  pause: 'M9 5v14M15 5v14',
  play: 'M8 5.5v13l10-6.5z',
  keypad: 'M6 6h.01M12 6h.01M18 6h.01M6 12h.01M12 12h.01M18 12h.01M6 18h.01M12 18h.01M18 18h.01',
  transfer: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  plus: 'M12 5v14M5 12h14',
  park: 'M8 20V4h5a4.5 4.5 0 0 1 0 9H8',
  search: 'm20 20-4-4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  out: 'M7 17 17 7M9 7h8v8',
  in: 'M17 7 7 17M15 17H7V9',
  exit: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9',
  down: 'm6 9 6 6 6-6',
} as const;
export type IconName = keyof typeof PATHS;

/** Decoration only: the text beside it says what it means. */
export const Icon = ({ name, className = 'size-[18px]' }: { name: IconName; className?: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={name === 'keypad' ? 2.8 : 1.8} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}><path d={PATHS[name]} /></svg>
);

/** North Point's compass needle. */
export const Mark = ({ className = 'size-8' }: { className?: string }) => (
  <svg viewBox="0 0 32 32" aria-hidden="true" className={`shrink-0 ${className}`}>
    <rect width="32" height="32" rx="9" fill="#fff" fillOpacity="0.12" />
    <path d="M16 5.5 21 16h-5z" fill="#fff" /><path d="M16 5.5 11 16h5z" fill="#a9c8f2" /><path d="M16 26.5 21 16h-5zM16 26.5 11 16h5z" fill="#fff" fillOpacity="0.35" />
  </svg>
);
