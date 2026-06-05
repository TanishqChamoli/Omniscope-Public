import * as React from 'react';
import { cn } from '@/lib/utils';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'ghost' | 'outline';
  size?: 'default' | 'sm' | 'icon';
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', ...props }, ref) => {
    return (
      <button
        ref={ref}
        className={cn(
          'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-sm text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-cyan] disabled:pointer-events-none disabled:opacity-50',
          variant === 'default' &&
            'bg-[--bg-panel] border border-[--border-subtle] text-[--text-primary] hover:bg-[--border-subtle]',
          variant === 'ghost' &&
            'text-[--text-muted] hover:text-[--text-primary] hover:bg-[--border-subtle]/50',
          variant === 'outline' &&
            'border border-[--border-subtle] bg-transparent text-[--text-muted] hover:text-[--accent-cyan] hover:border-[--accent-cyan]/50',
          size === 'default' && 'h-8 px-3 py-1.5',
          size === 'sm' && 'h-6 px-2 text-xs',
          size === 'icon' && 'h-6 w-6',
          className,
        )}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { Button };
