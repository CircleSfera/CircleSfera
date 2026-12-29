import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';
import { runAsFileUser } from '../uploads/services/file-use.context.js';
import { MediaAuthService } from './media-auth.service.js';

// A session acting as a Profile the person works on as a team member uses
// only the files of the Profile they may open themselves. Otherwise they
// would open one of a closed area by making something of it: a post, a
// picture, a Frame put together from it. Every request of such a session runs
// under this, so that no route has to remember it.
@Injectable()
export class MemberFilesInterceptor implements NestInterceptor {
  constructor(
    @Inject(MediaAuthService) private readonly mediaAuth: MediaAuthService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const user = context
      .switchToHttp()
      .getRequest<{ user?: CurrentUserData }>().user;
    const memberRole = user?.memberRole;
    if (!user || !memberRole) return next.handle();

    const { userId, profileId } = user;
    const mayUse = (address: string) =>
      this.mediaAuth.mayMemberUse(address, { userId, profileId, memberRole });
    return new Observable((subscriber) =>
      runAsFileUser({ mayUse }, () => next.handle().subscribe(subscriber)),
    );
  }
}
