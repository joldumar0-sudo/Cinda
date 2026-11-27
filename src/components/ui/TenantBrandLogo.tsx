import React from 'react';

interface TenantBrandLogoProps {
  name: string;
  logoDataUrl?: string;
  primaryColor?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

const SIZE_CLASSES = {
  sm: 'h-8 w-8 text-xs rounded-lg',
  md: 'h-10 w-10 text-sm rounded-xl',
  lg: 'h-12 w-12 text-base rounded-xl',
};

export function TenantBrandLogo({
  name,
  logoDataUrl,
  primaryColor = '#047857',
  size = 'md',
  className = '',
}: TenantBrandLogoProps) {
  const dims = SIZE_CLASSES[size];

  if (logoDataUrl) {
    return (
      <img
        src={logoDataUrl}
        alt={name}
        referrerPolicy="no-referrer"
        className={`${dims} object-cover border border-slate-200 bg-white shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      className={`${dims} text-white font-bold flex items-center justify-center shrink-0 select-none ${className}`}
      style={{backgroundColor: primaryColor}}
      aria-hidden="true"
    >
      {getInitials(name)}
    </div>
  );
}
