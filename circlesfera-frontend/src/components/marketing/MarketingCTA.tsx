import { clsx } from 'clsx';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buttonLook } from '../ui/buttonLook';

type Variant = 'primary' | 'secondary' | 'ghost';

interface BaseProps {
  variant?: Variant;
  className?: string;
  children: ReactNode;
}

type LinkProps = BaseProps & {
  to: string;
  type?: never;
  disabled?: never;
  onClick?: () => void;
};

type BtnProps = BaseProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'> & {
    to?: undefined;
  };

export type MarketingCTAProps = LinkProps | BtnProps;

export function MarketingCTA(props: MarketingCTAProps) {
  const { variant = 'primary', className, children } = props;
  const classes = clsx(buttonLook(variant), className);

  if ('to' in props && props.to) {
    return (
      <Link to={props.to} className={classes} onClick={props.onClick}>
        {children}
      </Link>
    );
  }

  // The look is already in `classes`: what is left over must not carry
  // the caller's class, or it would replace it.
  const {
    type = 'button',
    variant: _variant,
    className: _className,
    children: _children,
    ...btnRest
  } = props as BtnProps & BaseProps;
  return (
    <button type={type} className={classes} {...btnRest}>
      {children}
    </button>
  );
}
