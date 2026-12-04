import type { OutcomeColor } from '@npd/shared';

/** `strong` for the label or a picked outcome, `soft` for what is behind it. */
export const TONES: Record<OutcomeColor, { strong: string; soft: string }> = {
  green: { strong: 'border-transparent bg-[#129a50] text-white', soft: 'bg-soft-green' },
  light: { strong: 'border-transparent bg-[#8fe3ae] text-[#0c4526]', soft: 'bg-soft-light' },
  yellow: { strong: 'border-transparent bg-[#f8cb2e] text-[#3d2a00]', soft: 'bg-soft-yellow' },
  red: { strong: 'border-transparent bg-[#d03535] text-white', soft: 'bg-soft-red' },
  gray: { strong: 'border-transparent bg-[#9aa8bb] text-[#132039]', soft: 'bg-soft-gray' },
};
export const pill = (tone: OutcomeColor) => `inline-block max-w-full truncate rounded-full px-2.5 py-0.5 align-middle text-[12px] font-semibold ${TONES[tone].strong}`;
