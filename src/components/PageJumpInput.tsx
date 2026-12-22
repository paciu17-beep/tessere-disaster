import React, { useEffect, useState } from 'react';

interface PageJumpInputProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  ariaLabel?: string;
}

export function PageJumpInput({
  currentPage,
  totalPages,
  onPageChange,
  ariaLabel = 'Vai alla pagina',
}: PageJumpInputProps) {
  const [draft, setDraft] = useState(String(currentPage));

  useEffect(() => {
    setDraft(String(currentPage));
  }, [currentPage]);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(String(currentPage));
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
      setDraft(String(currentPage));
      return;
    }
    const clamped = Math.max(1, Math.min(totalPages, parsed));
    setDraft(String(clamped));
    if (clamped !== currentPage) {
      onPageChange(clamped);
    }
  };

  const digits = String(totalPages).length;
  const widthClass = digits >= 4 ? 'w-16' : digits === 3 ? 'w-14' : 'w-12';

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
      className="inline-flex items-center gap-1.5 text-xs text-zinc-400 tabular-nums"
    >
      <span className="hidden sm:inline">Pag.</span>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={draft}
        onChange={(e) => {
          const onlyDigits = e.target.value.replace(/[^\d]/g, '');
          setDraft(onlyDigits);
        }}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setDraft(String(currentPage));
            e.currentTarget.blur();
          }
        }}
        aria-label={ariaLabel}
        title="Digita il numero di pagina e premi Invio"
        className={`${widthClass} min-h-[36px] px-2 py-1 bg-[#171a21] border border-[#2d3240] rounded-md text-center font-medium text-zinc-100 tabular-nums focus:outline-none focus:border-amber-500`}
      />
      <span className="text-zinc-400 whitespace-nowrap">/ {totalPages}</span>
    </form>
  );
}
