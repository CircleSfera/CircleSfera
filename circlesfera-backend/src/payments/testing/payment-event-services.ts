import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { DisputeEventsService } from '../dispute-events.service.js';
import { PaymentEventsService } from '../payment-events.service.js';
import { RefundEventsService } from '../refund-events.service.js';

/** The services of the provider's notices, joined as the module joins them. */
export function paymentEventServices(
  prisma: PrismaService,
  eventEmitter?: EventEmitter2,
) {
  const disputes = new DisputeEventsService(prisma);
  return {
    payments: new PaymentEventsService(disputes, prisma, eventEmitter),
    refunds: new RefundEventsService(prisma),
    disputes,
  };
}
