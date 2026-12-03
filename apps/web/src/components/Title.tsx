import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** A card's heading. Anything inside goes on the right. */
export const Title = ({ icon, text, children }: { icon?: IconName; text: string; children?: ReactNode }) => (
  <div className="flex min-h-7 items-center gap-2.5">
    {icon && <Icon name={icon} className="size-5" />}
    <h2 className="mr-auto text-[16px] font-semibold tracking-[-0.01em] whitespace-nowrap">{text}</h2>
    {children}
  </div>
);
