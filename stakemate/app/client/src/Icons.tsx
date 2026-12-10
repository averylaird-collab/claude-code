// Thin-stroke icons drawn for Stakemate (no icon library needed).
import type { ReactNode } from 'react';

const S = ({ children, className }: { children: ReactNode; className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const Bolt = (p: { className?: string }) => <S {...p}><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" /></S>;
export const Timer = (p: { className?: string }) => <S {...p}><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></S>;
export const Hourglass = (p: { className?: string }) => <S {...p}><path d="M6 2h12M6 22h12M7 2c0 5 10 6 10 10S7 17 7 22M17 2c0 5-10 6-10 10s10 5 10 10" /></S>;
export const Arrow = (p: { className?: string }) => <S {...p}><path d="M5 12h14M13 6l6 6-6 6" /></S>;
export const Check = (p: { className?: string }) => <svg className={p.className} viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>;
export const Scale = (p: { className?: string }) => <S {...p}><path d="M12 3v18M7 21h10M4 7h16M4 7l-2.5 6a3 3 0 0 0 5 0L4 7zm16 0-2.5 6a3 3 0 0 0 5 0L20 7z" /></S>;
export const Shield = (p: { className?: string }) => <S {...p}><path d="M12 2 4 5v6c0 5 3.5 9 8 11 4.5-2 8-6 8-11V5l-8-3z" /><path d="m9 12 2 2 4-4" /></S>;
export const Trend = (p: { className?: string }) => <S {...p}><path d="M3 17l6-6 4 4 8-8M15 7h6v6" /></S>;
export const Gear = (p: { className?: string }) => <S {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></S>;
export const Chat = (p: { className?: string }) => <S {...p}><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z" /></S>;
export const Pawn = (p: { className?: string }) => <svg className={p.className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3a3.2 3.2 0 0 1 2 5.7c1.5.9 2.3 2.4 2.3 4.1h-2l1.1 4H8.6l1.1-4h-2c0-1.7.8-3.2 2.3-4.1A3.2 3.2 0 0 1 12 3zM7 18.5h10a1 1 0 0 1 1 1V21H6v-1.5a1 1 0 0 1 1-1z" /></svg>;

/** The Stakemate mark: a pawn in a circle with a thin gold ring. */
export const Logo = () => (
  <svg viewBox="0 0 40 40" aria-hidden="true">
    <circle cx="20" cy="20" r="19" fill="var(--btn)" />
    <circle cx="20" cy="20" r="16.4" fill="none" stroke="var(--gold)" strokeWidth="0.9" />
    <path d="M24.3 12.2a4.3 4.3 0 1 1-8.6 0 4.3 4.3 0 0 1 8.6 0zM15.6 17.4h8.8a1 1 0 0 1 0 2h-8.8a1 1 0 0 1 0-2zM17.6 19.4h4.8c0 3.4 1.6 5.6 3.6 7.6H14c2-2 3.6-4.2 3.6-7.6zM12.6 27.6h14.8a1.4 1.4 0 0 1 1.4 1.4v1.4H11.2V29a1.4 1.4 0 0 1 1.4-1.4z" fill="var(--onBtn)" transform="translate(0 -0.8)" />
  </svg>
);
