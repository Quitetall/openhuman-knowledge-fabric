/**
 * What `/add` takes, decided without a server so the page can refuse before sending and say the
 * limits in words. Imported by the page itself (a client component) and by the server's checks,
 * so both hold the same numbers.
 */

/** Per file: what the web's server-action limit leaves room for after the form's framing. */
export const MAX_ADD_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Files in one folder import, after hidden and system files are set aside. A folder with more is
 * refused before anything is sent: the person picked the wrong folder far more often than they
 * meant to add a thousand files, and every one of them is an act recorded as them.
 */
export const MAX_FOLDER_FILES = 1000;

/**
 * Names a folder holds that are not the person's files: hidden entries, the operating system's
 * thumbnails and folder settings, Office's lock files, and the litter an archive tool leaves.
 * Set aside, and counted on the page, rather than added or refused one by one.
 */
export function isSystemFile(path: string): boolean {
  return path
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment) => segment !== '')
    .some((segment) => {
      const lower = segment.toLowerCase();
      return (
        segment.startsWith('.') ||
        segment.startsWith('~$') ||
        lower === 'thumbs.db' ||
        lower === 'desktop.ini' ||
        lower === '__macosx' ||
        lower === '$recycle.bin' ||
        lower === 'system volume information'
      );
    });
}
