import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { requestGrant, storedFilePath } from '../services/mediaGrants';

/**
 * Downloads a stored video in the native apps, where a link downloads
 * nothing: it is written on the phone and the system asks where to keep it.
 * Fails when it could not be downloaded, not when the person changes their
 * mind.
 */
export async function saveVideo(address: string): Promise<void> {
  const path = storedFilePath(address);
  const grant = path ? await requestGrant(path) : null;
  if (!path || !grant) throw new Error('The video could not be asked for');
  const file = path.slice(path.lastIndexOf('/') + 1);
  await Filesystem.downloadFile({
    url: grant.url,
    path: file,
    directory: Directory.Cache,
  });
  const { uri } = await Filesystem.getUri({
    path: file,
    directory: Directory.Cache,
  });
  try {
    await Share.share({ files: [uri] });
  } catch (error: unknown) {
    if (!(error instanceof Error && /cancel/i.test(error.message))) throw error;
  }
}
