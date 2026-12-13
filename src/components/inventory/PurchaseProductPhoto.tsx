import React, { useState } from 'react';
import { ImageOff } from 'lucide-react';

interface PurchaseProductPhotoProps {
  src?: string;
  alt: string;
  className: string;
  lazy?: boolean;
  compact?: boolean;
}

/** A larger frame without changing the product's saved photo. */
export function PurchaseProductPhoto({ src, alt, className, lazy = true, compact = false }: PurchaseProductPhotoProps) {
  // Remount the small frame state when the source changes, e.g. after another photo is chosen.
  return <PhotoFrame key={src} src={src} alt={alt} className={className} lazy={lazy} compact={compact} />;
}

function PhotoFrame({ src, alt, className, lazy, compact }: PurchaseProductPhotoProps) {
  const [failed, setFailed] = useState(false);

  return (
    <div className={`relative flex min-w-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 ${className}`}>
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          loading={lazy ? 'lazy' : 'eager'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="absolute inset-0 block h-full w-full object-contain p-2"
        />
      ) : (
        <div className="flex flex-col items-center gap-1 text-slate-500" title={failed ? 'Foto no disponible' : 'Sin foto'}>
          <ImageOff className="h-6 w-6" aria-hidden="true" />
          <span className={compact ? 'sr-only' : 'text-[11px] font-medium'}>{failed ? 'Foto no disponible' : 'Sin foto'}</span>
        </div>
      )}
    </div>
  );
}
