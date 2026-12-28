// Opens a file in a new tab from memory; nothing is kept. The tab is opened
// during the click, so the browser does not block it however long the
// download takes, and filled once it arrives.
export async function openFileTab(
  load: () => Promise<Blob>,
): Promise<'opened' | 'blocked' | 'failed'> {
  const tab = window.open('', '_blank');
  if (!tab) return 'blocked';
  tab.opener = null;
  try {
    const url = URL.createObjectURL(await load());
    tab.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'opened';
  } catch {
    tab.close();
    return 'failed';
  }
}
