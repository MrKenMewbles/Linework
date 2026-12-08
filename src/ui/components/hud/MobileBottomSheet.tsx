import React from 'react';
import { X } from 'lucide-react';

interface MobileBottomSheetProps {
  open: boolean;
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Mobile bottom drawer (55-75dvh) for iOS WebKit / small screens.
 * Uses solid surface (no backdrop-blur over WebGL) and respects safe-area-inset-bottom.
 */
export const MobileBottomSheet: React.FC<MobileBottomSheetProps> = ({
  open,
  title,
  onClose,
  children,
}) => {
  if (!open) return null;

  return (
    <div
      className="md:hidden fixed inset-x-0 bottom-0 z-30 pointer-events-auto flex flex-col max-h-[74dvh] min-h-[52dvh] rounded-t-2xl bg-[#0D1628]/97 border-t border-x border-slate-700/85 shadow-2xl overflow-hidden text-xs pb-safe"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Grab handle */}
      <div className="flex justify-center pt-2 pb-1 shrink-0 bg-[#0A1120]">
        <div className="w-10 h-1 rounded-full bg-slate-600/80" />
      </div>

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-2 bg-[#0A1120] border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2 font-semibold text-white text-sm min-w-0">
          {title}
        </div>
        <button
          onClick={onClose}
          className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-300 hover:text-white active:bg-slate-800 cursor-pointer"
          aria-label="Закрыть панель"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 space-y-3">
        {children}
      </div>
    </div>
  );
};
