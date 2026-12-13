import React from 'react';

import portrait from '../../assets/lexx-avatar.webp';

export type AleAvatarStatus = 'idle' | 'thinking' | 'success' | 'error';
interface AleAvatarProps { status?: AleAvatarStatus; size?: 'sm' | 'md' | 'lg'; className?: string; }
const sizes = { sm: 'w-9 h-9', md: 'w-14 h-14', lg: 'w-20 h-20' };

export const AleAvatar: React.FC<AleAvatarProps> = ({ status = 'idle', size = 'md', className = '' }) => {
  const label = status === 'thinking' ? 'analizando' : status === 'error' ? 'requiere atención' : status === 'success' ? 'análisis completado' : 'disponible';
  const ring = status === 'error' ? 'border-rose-400/70' : 'border-cyan-300/70';
  return (
    <div className={'relative shrink-0 rounded-full ' + sizes[size] + ' ' + className} role="img" aria-label={'Lexx, asistente inteligente, estado: ' + label}>
      <div className={'absolute -inset-1 rounded-full border ' + ring + (status === 'thinking' ? ' animate-pulse' : '')} />
      <img src={portrait} alt="" width={80} height={80} decoding="async" className="relative block h-full w-full object-contain drop-shadow-md" />
      {status === 'thinking' && <span className="absolute -right-0.5 -bottom-0.5 h-3.5 w-3.5 rounded-full border-2 border-slate-950 bg-cyan-300 animate-pulse" />}
      {status === 'success' && <span className="absolute -right-0.5 -bottom-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-emerald-400" />}
      {status === 'error' && <span className="absolute -right-0.5 -bottom-0.5 h-3.5 w-3.5 rounded-full border-2 border-white bg-rose-500" />}
    </div>
  );
};
