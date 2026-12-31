import type {
  ClientEventPayload,
  ClientToServerEvents,
} from '@circlesfera/shared';
import { SubscribeMessage } from '@nestjs/websockets';

/** What the handler of an event answers: nothing, unless the app waits. */
type AnswerTo<E extends keyof ClientToServerEvents> =
  Parameters<ClientToServerEvents[E]> extends [
    unknown,
    (answer: infer Answer) => void,
  ]
    ? Answer | undefined
    : ReturnType<ClientToServerEvents[E]>;

/**
 * The handler of an event of the apps, as the shared contract has it: one the
 * contract does not know, one that would not take what the apps send, or one
 * that answers something else does not compile.
 */
export const Hears =
  <E extends keyof ClientToServerEvents>(event: E) =>
  <
    H extends (
      payload: ClientEventPayload<E>,
      ...rest: never[]
    ) => AnswerTo<E> | Promise<AnswerTo<E>>,
  >(
    target: object,
    key: string | symbol,
    descriptor: TypedPropertyDescriptor<H>,
  ): void => {
    SubscribeMessage(event)(target, key, descriptor);
  };
