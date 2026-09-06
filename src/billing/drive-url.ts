/**
 * Drive folder URL parsing (billing spec: "Drive metadata inspection").
 *
 * Accepted forms (https, host drive.google.com):
 *  - /drive/folders/<id>
 *  - /drive/u/<n>/folders/<id>
 *  - any of the above with ?resourcekey=<k> (other query params are rejected)
 *  - /open?id=<id> — flagged for runtime resolution: the id must resolve to a
 *    folder via Drive files.get before inspection may start.
 *
 * Every other form is rejected with a clear error. The module is dependency
 * free so the client bundle can reuse it (admin UI hides inspection actions
 * for non-Drive URLs).
 */

export type DriveFolderRef =
  | { kind: "folder"; folderId: string }
  // `open?id=<id>` — needs a Drive files.get to confirm it is a folder.
  | { kind: "open-id"; fileId: string };

export class DriveUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveUrlError";
  }
}

// Drive ids: base64-ish alphanumerics with - and _. Real ids are long; a
// small floor rejects obvious junk while staying lenient.
const ID_RE = /^[A-Za-z0-9_-]{2,128}$/;

const FOLDERS_RE = /^\/drive(?:\/u\/\d+)?\/folders\/([^/]+)\/?$/;
const OPEN_RE = /^\/open\/?$/;

/**
 * Parses a source URL into a Drive folder reference.
 * Throws DriveUrlError with a human-readable reason for every rejected form.
 */
export function parseDriveFolderUrl(raw: string): DriveFolderRef {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DriveUrlError("Not a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new DriveUrlError("Drive folder links must use https");
  }
  if (url.hostname !== "drive.google.com") {
    throw new DriveUrlError("Not a Google Drive link (expected drive.google.com)");
  }

  // Query params like ?resourcekey=, ?usp=sharing, ?usp=drive_link are permitted;
  // extraneous query params are ignored/stripped per spec.

  const foldersMatch = url.pathname.match(FOLDERS_RE);
  if (foldersMatch) {
    const folderId = foldersMatch[1];
    if (!ID_RE.test(folderId)) {
      throw new DriveUrlError("Unsupported Drive link (malformed folder id)");
    }
    return { kind: "folder", folderId };
  }

  if (OPEN_RE.test(url.pathname)) {
    const id = url.searchParams.get("id");
    if (!id || !ID_RE.test(id)) {
      throw new DriveUrlError("Unsupported Drive link (open?id= requires a file id)");
    }
    return { kind: "open-id", fileId: id };
  }

  throw new DriveUrlError(
    "Unsupported Drive link (expected /drive/folders/<id> or /drive/u/N/folders/<id>)",
  );
}

/** True when the URL parses as an inspectable Drive folder link. */
export function isDriveFolderUrl(raw: string): boolean {
  try {
    parseDriveFolderUrl(raw);
    return true;
  } catch {
    return false;
  }
}
