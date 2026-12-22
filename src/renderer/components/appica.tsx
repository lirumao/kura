import React from 'react';
import { Button as AButton } from '@appica/ui-react/button';
import { Switch as ASwitch } from '@appica/ui-react/switch';
import { Input as AInput } from '@appica/ui-react/input';
import { Chip as AChip } from '@appica/ui-react/chip';
import { Meter as AMeter, MeterProgress } from '@appica/ui-react/meter';

/** Appica UI 局部换件的适配层：保持本应用的 prop 约定，内部映射到 Appica 变体。 */
export function Button({ variant, size, className, ...props }: any) {
  const v = variant === 'secondary' ? 'soft' : variant === 'ghost' ? 'ghost'
    : variant === 'outline' ? 'outline' : variant === 'destructive' ? 'destructive' : 'primary';
  const s = size === 'icon' ? 'icon-md' : size === 'sm' ? 'sm' : 'md';
  return <AButton variant={v} size={s} className={className} {...props} />;
}
export function Switch(props: any) {
  return <ASwitch size="md" {...props} />;
}
export function Input({ className, ...props }: any) {
  return <AInput variant="outline" inputSize="md" className={className} {...props} />;
}
export function Chip({ active, className, children, ...props }: any) {
  return <AChip variant={active ? 'primary' : 'soft'} size="sm" className={className} {...props}>{children}</AChip>;
}
export function Meter({ value, className }: { value: number; className?: string }) {
  return <AMeter value={Math.min(Math.max(value, 0), 100)} min={0} max={100} className={className}
    statusClassNames={{ default: 'bg-[var(--indigo)]' }}>
    <MeterProgress />
  </AMeter>;
}
