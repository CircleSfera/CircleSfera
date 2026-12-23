import { motion } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import React, { forwardRef } from 'react';
import { type ButtonSize, type ButtonVariant, buttonLook } from './buttonLook';

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className = '',
      variant = 'primary',
      size = 'action',
      isLoading,
      children,
      disabled,
      ...props
    },
    ref,
  ) => {
    return (
      <motion.button
        ref={ref}
        className={`${buttonLook(variant, size)} ${className}`}
        disabled={disabled || isLoading}
        aria-busy={isLoading}
        // Subtle press feedback — avoid dramatic movement
        whileTap={disabled || isLoading ? undefined : { scale: 0.97 }}
        whileHover={
          disabled || isLoading
            ? undefined
            : variant === 'primary'
              ? { scale: 1.02, y: -1 }
              : { scale: 1.01 }
        }
        {...(props as any)}
      >
        {isLoading && <Loader2 className="animate-spin -ml-1 mr-2 h-4 w-4" />}
        {children}
      </motion.button>
    );
  },
);

Button.displayName = 'Button';

export { Button };
