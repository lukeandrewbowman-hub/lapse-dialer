import type { OutcomeColor } from '@npd/shared';

/** `strong` for the label or a picked outcome, `soft` for what is behind it. */
export const TONES: Record<OutcomeColor, { strong: string; soft: string }> = {
  green: { strong: 'border-transparent bg-[#16a34a] text-white', soft: 'bg-[#cdf5da]' },
  light: { strong: 'border-transparent bg-[#86e5a8] text-[#14532d]', soft: 'bg-[#ebfbf0]' },
  yellow: { strong: 'border-transparent bg-[#facc15] text-[#422006]', soft: 'bg-[#fef7cd]' },
  red: { strong: 'border-transparent bg-[#dc2626] text-white', soft: 'bg-[#fde3e3]' },
  gray: { strong: 'border-transparent bg-[#94a3b8] text-ink', soft: 'bg-[#e2e7ee]' },
};
