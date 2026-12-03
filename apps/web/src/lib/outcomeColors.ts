import type { OutcomeColor } from '@npd/shared';

/** `strong` for the label or a picked outcome, `soft` for what is behind it. */
export const TONES: Record<OutcomeColor, { strong: string; soft: string }> = {
  green: { strong: 'border-transparent bg-[#129a50] text-white', soft: 'bg-[#dcf7e6]' },
  light: { strong: 'border-transparent bg-[#8fe3ae] text-[#0c4526]', soft: 'bg-[#eefbf3]' },
  yellow: { strong: 'border-transparent bg-[#f8cb2e] text-[#3d2a00]', soft: 'bg-[#fef8dc]' },
  red: { strong: 'border-transparent bg-[#d03535] text-white', soft: 'bg-[#fdeaea]' },
  gray: { strong: 'border-transparent bg-[#9aa8bb] text-ink', soft: 'bg-[#e8edf3]' },
};
