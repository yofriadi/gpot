import { useState, type ComponentProps, type ReactNode } from "react";

import { useI18n } from "../../i18n";
import { EXAMPLE_ALBUM_URL } from "../../lib/config";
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
 * "Explore a sample album" action, shared by the hero and the closing CTA.
 *
 * It is not a plain link: joining a Google Photos shared album with a Google
 * account exposes the joiner's account name and profile photo to everyone in
 * the album. The portal already warns about this before its own example link
 * (`AlbumListEmptyState`), so the marketing page must not be the one place that
 * navigates silently.
 */
type SampleAlbumLinkProps = Omit<ComponentProps<typeof Button>, "onClick" | "children"> & {
  children: ReactNode;
};

export function SampleAlbumLink({ children, ...buttonProps }: SampleAlbumLinkProps) {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();

  return (
    <>
      <Button {...buttonProps} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t.landing.sampleDialog.title}</DialogTitle>
          {/* DialogDescription wires aria-describedby on the popup. */}
          <DialogDescription>
            {t.landing.sampleDialog.line1}
            <br />
            {t.landing.sampleDialog.line2}
            <br />
            {t.landing.sampleDialog.line3}
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-center gap-2">
          <DialogClose>{t.common.cancel}</DialogClose>
          <DialogCloseLink href={EXAMPLE_ALBUM_URL} target="_blank" rel="noopener noreferrer">
            {t.landing.sampleDialog.confirm}
          </DialogCloseLink>
        </div>
      </Dialog>
    </>
  );
}
