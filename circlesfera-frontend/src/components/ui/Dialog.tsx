import { X } from 'lucide-react';
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  overlayClassName?: string;
  closeOnOverlayClick?: boolean;
  placement?: 'center' | 'top';
  ariaLabel?: string;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'full';
  noPadding?: boolean;
  hideCloseButton?: boolean;
}

// The dialog stands on the app's flat base colour, as the page does.
const DIALOG_OVERLAY_BACKGROUND = 'var(--surface-base)';

export function Dialog({
  isOpen,
  onClose,
  title,
  children,
  className = '',
  overlayClassName = '',
  closeOnOverlayClick = true,
  placement = 'center',
  ariaLabel,
  maxWidth = 'md',
  noPadding = false,
  hideCloseButton = false,
}: DialogProps) {
  const { t } = useTranslation();
  const overlayRef = useFocusTrap<HTMLDivElement>(isOpen, undefined, {
    onEscape: onClose,
  });

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleEscape);

    return () => {
      document.body.style.removeProperty('overflow');
      window.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (!closeOnOverlayClick) return;
    if (e.target === overlayRef.current) onClose();
  };

  // On a phone a dialog stops short of the edges of the screen; from tablet
  // width it is as wide as what it holds asks for. Only the two widest, for
  // tables and lists beside each other, take the room a phone has.
  const maxWidthClasses = {
    sm: 'max-w-80 sm:max-w-sm',
    md: 'max-w-80 sm:max-w-md',
    lg: 'max-w-80 sm:max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    full: 'max-w-[95%]',
  };

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Backdrop click is mouse-only, keyboard handled globally via Escape
    <div
      ref={overlayRef}
      onMouseDown={handleOverlayClick}
      className={`fixed inset-0 z-50 flex justify-center p-4 backdrop-blur-sm animate-in fade-in duration-200 ${
        placement === 'top' ? 'items-start pt-[12vh]' : 'items-center'
      } ${overlayClassName}`}
      style={{ background: DIALOG_OVERLAY_BACKGROUND }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={
          title && typeof title === 'string' ? 'dialog-title' : undefined
        }
        aria-label={!title || typeof title !== 'string' ? ariaLabel : undefined}
        className={`w-full ${maxWidthClasses[maxWidth]} relative modal-glass rounded-xl shadow-2xl flex flex-col animate-in zoom-in-95 duration-200 ${
          // Never taller than the screen: what does not fit is scrolled inside.
          className.includes('max-h-') ? '' : 'max-h-full'
        } ${className}`}
      >
        {title && (
          <div className="flex items-center justify-between p-4 border-b border-white/10 shrink-0 bg-surface-elevated/95 rounded-t-xl">
            {typeof title === 'string' ? (
              <h2
                id="dialog-title"
                className="text-lg font-bold text-white tracking-tight"
              >
                {title}
              </h2>
            ) : (
              <div className="flex-1 min-w-0 flex items-center">{title}</div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close_dialog')}
              className="p-2 ml-4 min-h-11 min-w-11 flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 rounded-full transition-colors shrink-0"
            >
              <X size={20} />
            </button>
          </div>
        )}
        {!title && !hideCloseButton && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close_dialog')}
            className="absolute top-4 right-4 z-10 p-2 min-h-11 min-w-11 flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 rounded-full transition-colors"
          >
            <X size={20} />
          </button>
        )}
        <div
          className={`${noPadding ? '' : 'p-4'} overflow-y-auto custom-scrollbar`}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
