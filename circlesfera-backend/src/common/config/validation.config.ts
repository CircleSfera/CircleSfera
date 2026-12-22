import type { ValidationPipeOptions } from '@nestjs/common';

// How everything a client sends is checked, requests and realtime messages
// alike: a field its class does not declare refuses the whole of it.
export const APP_VALIDATION_OPTIONS = {
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
} as const satisfies ValidationPipeOptions;
