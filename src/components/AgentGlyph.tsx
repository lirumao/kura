import React from 'react';
import logoUrl from '../assets/logo.svg';

/** Crisp brand mark using the user's Kura storehouse emblem */
export function KuraLogo({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <img
      src={logoUrl}
      width={size}
      height={size}
      alt="Kura"
      draggable={false}
      className={className}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.22) }}
    />
  );
}

const AGENT_MONOGRAM: Record<string, string> = {
  'Claude Code': 'CC',
  Codex: 'CX',
  Cursor: 'CR',
  Gemini: 'GM',
  Antigravity: 'AG',
  Copilot: 'CP',
  OpenCode: 'OC',
  Windsurf: 'WS',
  Cline: 'CL',
  Roo: 'RO',
  Kiro: 'KR',
  Trae: 'TR',
};

/**
 * Uniform editorial monogram marks for all 12 supported Agents.
 * Legible at every Windows DPI scale (100%-200%), monochrome, zero trademark clutter.
 */
export function AgentGlyph({
  agent,
  size = 16,
  className,
}: {
  agent: string;
  size?: number;
  className?: string;
}) {
  const code = AGENT_MONOGRAM[agent] ?? agent.slice(0, 2).toUpperCase();
  const box = Math.max(15, size + 2);
  return (
    <span
      aria-hidden="true"
      style={{ width: box, height: box, fontSize: Math.max(8, Math.round(box * 0.48)) }}
      className={`inline-flex items-center justify-center rounded-[4px] border border-current/25 font-semibold leading-none tracking-[-0.04em] shrink-0 select-none ${className ?? ''}`}
    >
      {code}
    </span>
  );
}
