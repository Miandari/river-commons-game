// Pill buttons: one filled (primary) per screen, the rest outlined. The accent fill is kept for the
// one moment that must not be missed (Start on a ready check).
import type { AnchorHTMLAttributes, ComponentPropsWithRef } from 'react';

type Kind = 'primary' | 'secondary' | 'accent';

interface Look {
  kind?: Kind;
  /** The ready check's Start. */
  large?: boolean;
  /** A tool at the edge of the screen (the sound switch). */
  small?: boolean;
}

function classes({ kind = 'secondary', large, small }: Look, extra?: string): string {
  return ['button', kind !== 'secondary' && `button--${kind}`, large && 'button--large', small && 'button--small', extra].filter(Boolean).join(' ');
}

export interface ButtonProps extends ComponentPropsWithRef<'button'>, Look {
  /** Waiting for the server: the button is disabled and says so to screen readers. */
  busy?: boolean;
}

export function Button({ kind, large, small, busy, className, type = 'button', disabled, children, ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} className={classes({ kind, large, small }, className)} disabled={disabled || busy} aria-busy={busy || undefined}>
      {children}
    </button>
  );
}

export interface LinkButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement>, Look {}

/** A link that looks like a pill button (it goes somewhere rather than doing something here). */
export function ButtonLink({ kind, large, small, className, children, ...rest }: LinkButtonProps) {
  return (
    <a {...rest} className={classes({ kind, large, small }, className)}>
      {children}
    </a>
  );
}

/** A quiet action written as underlined text. */
export function TextButton({ className, type = 'button', ...rest }: ComponentPropsWithRef<'button'>) {
  return <button {...rest} type={type} className={['link-button', className].filter(Boolean).join(' ')} />;
}
