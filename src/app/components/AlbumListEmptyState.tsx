import { useState } from "react";

import { EXAMPLE_ALBUM_URL } from "../lib/config";
import { ILLUSTRATION_BACKGROUNDS, ILLUSTRATION_SHAPES, seededRandom } from "../lib/illustration";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogCloseLink,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * No-albums empty state for the album list (design D2/D3/D4 of
 * add-empty-state-example-flow): a seeded blob illustration in the detail
 * page's visual language, one line of copy, and — only when the owner has
 * configured an example album URL — a "See an example" button. The button
 * opens a privacy-warning dialog before navigating anywhere: joining a
 * shared Google Photos album with a Google account exposes the joiner's
 * account name and profile photo to the album's members.
 */

// Fixed seed: with no album id available, every customer sees the same
// deterministic artwork (golden-ratio constant, design D2).
const EMPTY_STATE_SEED = 0x9e3779b9;

/** Pill button styling matching the album detail page action button. */
const PILL =
  "inline-flex h-14 items-center justify-center rounded-full px-8 font-heading text-base font-medium";

/** Seeded blob illustration, modest size — not the detail page's full-bleed hero. */
function EmptyStateIllustration() {
  const rand = seededRandom(EMPTY_STATE_SEED);
  const blobs = Array.from({ length: 5 }, (_, i) => ({
    cx: 8 + rand() * 84,
    cy: 6 + rand() * 60,
    r: 9 + rand() * 17,
    fill: ILLUSTRATION_SHAPES[(EMPTY_STATE_SEED + i) % ILLUSTRATION_SHAPES.length],
    opacity: 0.35 + rand() * 0.4,
  }));
  return (
    <svg
      // Decorative: the copy beside it carries the meaning. No
      // view-transition-name — the card↔hero pairing is the only shared
      // element the album-portal transition requirement allows.
      aria-hidden="true"
      viewBox="0 0 100 70"
      className="size-32"
    >
      <rect x="0" y="0" width="100" height="70" rx="12" className={ILLUSTRATION_BACKGROUNDS[0]} />
      {blobs.map((b, i) => (
        <circle key={i} cx={b.cx} cy={b.cy} r={b.r} fillOpacity={b.opacity} className={b.fill} />
      ))}
    </svg>
  );
}

export function AlbumListEmptyState() {
  const [dialogOpen, setDialogOpen] = useState(false);
  // Rendered only when non-blank, so the dialog's confirm anchor below
  // always has a real href.
  const exampleUrl = EXAMPLE_ALBUM_URL;

  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <EmptyStateIllustration />
      <p className="text-sm text-muted-foreground">
        No albums yet. Back up your first folder to get started.
      </p>
      {exampleUrl && (
        <>
          <Button
            className={cn(PILL, "mt-2 bg-primary text-primary-foreground shadow-lg")}
            onClick={() => setDialogOpen(true)}
          >
            See an example
          </Button>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen} showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>Open example album?</DialogTitle>
              {/* DialogDescription wires aria-describedby on the popup. */}
              <DialogDescription>
                This opens an example album in Google Photos.
                <br /> If you join it with your Google account, your account name and profile photo
                will be visible to all people in the joined album.
                <br />
                If you dont want, open it without logged in Google account or in Incognito.
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-center gap-2">
              <DialogClose>Cancel</DialogClose>
              {/* Confirm is the shared `DialogCloseLink` (design D4): a real
                  anchor composed into `Dialog.Close` — one click opens the new
                  tab AND closes the dialog. */}
              <DialogCloseLink href={exampleUrl} target="_blank" rel="noopener noreferrer">
                Open example
              </DialogCloseLink>
            </div>
          </Dialog>
        </>
      )}
    </div>
  );
}
