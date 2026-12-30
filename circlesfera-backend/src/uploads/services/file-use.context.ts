import { AsyncLocalStorage } from 'node:async_hooks';

/** Who names stored files in a request, when not all of the Profile's own. */
export interface FileUser {
  /** Whether they may use the file an address names; true when it names none. */
  mayUse(address: string): Promise<boolean>;
}

const storage = new AsyncLocalStorage<FileUser>();

/**
 * Runs `work` as someone who may use only some of the files of the Profile
 * they act as: every check of ownership made meanwhile asks them too
 * (StoredFilesService.assertOwnedBy), whatever route it is made from.
 */
export function runAsFileUser<T>(user: FileUser, work: () => T): T {
  return storage.run(user, work);
}

/** The one of the request being served; none for a session of its owner. */
export function currentFileUser(): FileUser | undefined {
  return storage.getStore();
}
